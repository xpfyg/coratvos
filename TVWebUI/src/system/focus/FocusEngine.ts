/**
 * FocusEngine —— CoraOS 桌面系统唯一的焦点真相来源（支持空间导航与 AI 语义树）。
 *
 * - Item：可聚焦元素（DOM 节点 + 回调 + AI 语义标签），属于若干 Scope，可选属于一个 Group
 * - Scope：互斥的焦点作用域栈（首页 / 应用 / Sheet / Cora HUD）。只有栈顶作用域内的元素可聚焦，
 *          作用域出栈时恢复进入前的焦点 —— 这同时实现了“焦点陷阱”和“返回时焦点记忆”
 * - Group：同组优先导航；rememberLast 的组从外部进入时恢复上次焦点
 */
import { NativeBridge } from "../bridge/nativeBridge";
import { getSoundPlaySeq } from "../prefs/systemPrefs";
import { getCompensatedRect } from "./scroll";
import { findNext, topLeftMost, type Candidate, type Direction } from "./spatial";

export type { Direction } from "./spatial";

export interface FocusHandlers {
  onSelect?: () => void;
  onLongPress?: () => void;
  /** 返回 true 表示已消费该方向键（例如轮播内部左右切换） */
  onNav?: (dir: Direction) => boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}

export interface SemanticFocusNode {
  id: string;
  label: string;
  role: string;
  group?: string;
  focused: boolean;
}

export interface SemanticFocusSnapshot {
  activeScope: string | null;
  focusedId: string | null;
  items: SemanticFocusNode[];
}

interface ItemRec {
  id: string;
  el: HTMLElement | null;
  scopes: string[];
  group?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  aiLabel?: string;
  aiRole?: string;
  handlers: FocusHandlers;
}

interface GroupRec {
  id: string;
  rememberLast: boolean;
  last?: string;
  count: number;
}

interface ScopeRec {
  id: string;
  restoreTo: string | null;
}

type Listener = () => void;
type NudgeListener = (id: string, dir: Direction) => void;

const warnedUnlabeledIds = new Set<string>();

class FocusEngineImpl {
  private items = new Map<string, ItemRec>();
  private groups = new Map<string, GroupRec>();
  private scopeStack: ScopeRec[] = [];
  private listeners = new Set<Listener>();
  private nudgeListeners = new Set<NudgeListener>();
  private ensureScheduled = false;
  private seq = 0;

  focusedId: string | null = null;

  /** 遥控器手指位置（-1..1）与时间戳，供视差使用 */
  tilt = { x: 0, y: 0, active: false, ts: 0 };
  /** 最近一次任意输入的时间戳，供“空闲呼吸”判断 */
  lastInputTs = performance.now();

  nextId(prefix = "f") {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  // ---------------- 订阅 ----------------
  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  onNudge(fn: NudgeListener) {
    this.nudgeListeners.add(fn);
    return () => {
      this.nudgeListeners.delete(fn);
    };
  }

  getFocused = () => this.focusedId;

  /** 当前焦点对应的 DOM 节点 */
  getFocusedElement(): HTMLElement | null {
    if (!this.focusedId) return null;
    return this.items.get(this.focusedId)?.el ?? null;
  }

  /** 当前焦点元素的屏幕矩形（供光灵视线追随） */
  getFocusedRect(): DOMRect | null {
    if (!this.focusedId) return null;
    const el = this.items.get(this.focusedId)?.el;
    return el ? el.getBoundingClientRect() : null;
  }

  /** 当前焦点元素的语义名称 */
  getFocusedLabel(): string {
    if (!this.focusedId) return "";
    const it = this.items.get(this.focusedId);
    return it ? this.labelOf(it) : "";
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  // ---------------- 注册 ----------------
  register(rec: ItemRec) {
    this.items.set(rec.id, rec);
    if (import.meta.env?.DEV && rec.el && !warnedUnlabeledIds.has(rec.id)) {
      const label = this.labelOf(rec);
      if (label === rec.id) {
        warnedUnlabeledIds.add(rec.id);
        console.warn(`[CoraOS FocusEngine] 焦点元素 "${rec.id}" 缺少文本与 aiLabel，AI 语义树将无法识别其用途。`);
      }
    }
    this.scheduleEnsure();
  }

  update(id: string, patch: Partial<ItemRec>) {
    const cur = this.items.get(id);
    if (cur) Object.assign(cur, patch);
  }

  unregister(id: string) {
    this.items.delete(id);
    warnedUnlabeledIds.delete(id);
    if (this.focusedId === id) {
      this.focusedId = null;
      this.emit();
    }
    this.scheduleEnsure();
  }

  registerGroup(id: string, rememberLast: boolean) {
    const g = this.groups.get(id);
    if (g) {
      g.rememberLast = rememberLast;
      g.count += 1;
    } else {
      this.groups.set(id, { id, rememberLast, count: 1 });
    }
  }

  unregisterGroup(id: string) {
    const g = this.groups.get(id);
    if (!g) return;
    g.count -= 1;
    if (g.count <= 0) {
      this.groups.delete(id);
    }
  }

  // ---------------- 作用域 ----------------
  pushScope(id: string) {
    this.scopeStack = this.scopeStack.filter((s) => s.id !== id);
    this.scopeStack.push({ id, restoreTo: this.focusedId });
    this.scheduleEnsure();
  }

  popScope(id: string) {
    const idx = this.scopeStack.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const wasTop = idx === this.scopeStack.length - 1;
    const [rec] = this.scopeStack.splice(idx, 1);
    if (wasTop && rec.restoreTo && this.isEligible(rec.restoreTo)) {
      this.setFocus(rec.restoreTo, { silent: true });
    }
    this.scheduleEnsure();
  }

  get topScope(): string | null {
    return this.scopeStack[this.scopeStack.length - 1]?.id ?? null;
  }

  private isEligible(id: string): boolean {
    const it = this.items.get(id);
    if (!it || it.disabled || !it.el) return false;
    const top = this.topScope;
    return top ? it.scopes.includes(top) : true;
  }

  private eligibleItems(): ItemRec[] {
    const out: ItemRec[] = [];
    for (const it of this.items.values()) if (this.isEligible(it.id)) out.push(it);
    return out;
  }

  private rectOf(it: ItemRec) {
    return getCompensatedRect(it.el);
  }

  private labelOf(it: ItemRec): string {
    if (it.aiLabel) return it.aiLabel;
    const el = it.el;
    if (el) {
      const aria = typeof el.getAttribute === "function" ? el.getAttribute("aria-label") : null;
      if (aria && aria.trim()) return aria.trim().slice(0, 80);
      const text = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (text) return text.slice(0, 80);
    }
    return it.id;
  }

  private scheduleEnsure() {
    if (this.ensureScheduled) return;
    this.ensureScheduled = true;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    raf(() => {
      this.ensureScheduled = false;
      this.ensureFocus();
    });
  }

  /** 若当前焦点不在栈顶作用域内，选择一个合理的新焦点 */
  ensureFocus() {
    if (this.focusedId && this.isEligible(this.focusedId)) return;
    const eligible = this.eligibleItems();
    if (eligible.length === 0) return;
    const auto = eligible.find((i) => i.autoFocus);
    if (auto) {
      this.setFocus(auto.id, { silent: true });
      return;
    }
    const cands: Candidate[] = eligible
      .map((i) => ({ id: i.id, rect: this.rectOf(i) }))
      .filter((c) => c.rect.width > 0 && c.rect.height > 0);
    const pick = topLeftMost(cands);
    if (pick) this.setFocus(pick, { silent: true });
  }

  // ---------------- AI 语义树与直控 ----------------
  getSemanticSnapshot(): SemanticFocusSnapshot {
    const items: SemanticFocusNode[] = this.eligibleItems().map((it) => ({
      id: it.id,
      label: this.labelOf(it),
      role: it.aiRole || "item",
      group: it.group,
      focused: it.id === this.focusedId
    }));
    return {
      activeScope: this.topScope,
      focusedId: this.focusedId,
      items
    };
  }

  actByTarget(
    target: string,
    action: "focus" | "select" | "longpress" = "select"
  ): { ok: boolean; id?: string; label?: string; error?: string } {
    const query = target.trim();
    if (!query) return { ok: false, error: "target 不能为空" };
    const eligible = this.eligibleItems();
    const lower = query.toLowerCase();

    const match =
      eligible.find((it) => it.id === query) ||
      eligible.find((it) => this.labelOf(it).toLowerCase() === lower) ||
      eligible.find((it) => this.labelOf(it).toLowerCase().includes(lower));

    if (!match) {
      return { ok: false, error: `当前界面未找到可聚焦元素：${target}` };
    }

    this.setFocus(match.id);
    if (action === "select") {
      match.handlers.onSelect?.();
    } else if (action === "longpress") {
      match.handlers.onLongPress?.();
    }
    return { ok: true, id: match.id, label: this.labelOf(match) };
  }

  // ---------------- 焦点操作 ----------------
  setFocus(id: string | null, opts: { silent?: boolean; dir?: Direction } = {}) {
    if (id === this.focusedId) return;
    const prev = this.focusedId ? this.items.get(this.focusedId) : undefined;
    const next = id ? this.items.get(id) : undefined;
    this.focusedId = id;
    if (next?.group) {
      const g = this.groups.get(next.group);
      if (g) g.last = id!;
    }
    prev?.handlers.onBlur?.();
    next?.handlers.onFocus?.();
    if (!opts.silent) NativeBridge.sound("focus", opts.dir ? { dir: opts.dir } : undefined);
    this.emit();
  }

  move(dir: Direction): boolean {
    this.markInput();
    const cur = this.focusedId ? this.items.get(this.focusedId) : undefined;
    if (!cur || !this.isEligible(cur.id)) {
      this.ensureFocus();
      return false;
    }
    if (cur.handlers.onNav?.(dir)) return true;

    const from = this.rectOf(cur);
    const all: Candidate[] = [];
    const sameGroup: Candidate[] = [];
    for (const it of this.eligibleItems()) {
      if (it.id === cur.id) continue;
      const rect = this.rectOf(it);
      if (rect.width <= 0 || rect.height <= 0) continue;
      all.push({ id: it.id, rect });
      if (cur.group && it.group === cur.group) sameGroup.push({ id: it.id, rect });
    }

    let next = cur.group ? findNext(from, sameGroup, dir) : null;
    if (!next) {
      next = findNext(from, all, dir);
      if (next) {
        const target = this.items.get(next)!;
        const g = target.group ? this.groups.get(target.group) : undefined;
        if (g?.rememberLast && g.last && g.last !== next && this.isEligible(g.last) && target.group !== cur.group) {
          next = g.last;
        }
      }
    }

    if (!next) {
      NativeBridge.sound("boundary", { dir });
      for (const fn of this.nudgeListeners) fn(cur.id, dir);
      return false;
    }
    this.setFocus(next, { dir });
    return true;
  }

  select() {
    this.markInput();
    const cur = this.focusedId ? this.items.get(this.focusedId) : undefined;
    if (!cur?.handlers.onSelect) return false;
    const beforeSeq = getSoundPlaySeq();
    cur.handlers.onSelect();
    if (getSoundPlaySeq() === beforeSeq) {
      NativeBridge.sound("select");
    }
    return true;
  }

  longPress() {
    this.markInput();
    const cur = this.focusedId ? this.items.get(this.focusedId) : undefined;
    if (!cur?.handlers.onLongPress) return false;
    cur.handlers.onLongPress();
    return true;
  }

  setTilt(x: number, y: number, active: boolean) {
    this.tilt = {
      x: Math.max(-1, Math.min(1, x)),
      y: Math.max(-1, Math.min(1, y)),
      active,
      ts: performance.now()
    };
    this.markInput();
  }

  markInput() {
    this.lastInputTs = performance.now();
  }
}

export const FocusEngine = new FocusEngineImpl();
