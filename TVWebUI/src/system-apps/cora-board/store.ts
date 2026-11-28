import { createAppStore } from "@cora/sdk";

export interface BoardCard {
  id: string;
  tag: string;
  title: string;
  note: string;
  createdAt?: number;
}

const DEFAULT_CARDS: BoardCard[] = [
  {
    id: "c1",
    tag: "今晚片单",
    title: "银翼杀手 2049",
    note: "4K HDR10 + 杜比全景声源码直通"
  },
  {
    id: "c2",
    tag: "客厅提醒",
    title: "按 Tab / ⌘K 随时呼出 Cora",
    note: "对 Cora 说“往看板加一张周末露营计划”即可自动写入"
  },
  {
    id: "c3",
    tag: "系统提示",
    title: "./cora status",
    note: "终端原生控制全部 CoraOS 系统应用、焦点与播放进度"
  }
];

function sanitizeCards(raw: unknown): BoardCard[] {
  if (!Array.isArray(raw)) return DEFAULT_CARDS.map((c) => ({ ...c }));
  return raw.filter(
    (x): x is BoardCard =>
      Boolean(x && typeof x === "object" && typeof (x as BoardCard).id === "string" && typeof (x as BoardCard).title === "string")
  );
}

export const boardStore = createAppStore<{ cards: BoardCard[] }>("cora-board", {
  cards: DEFAULT_CARDS.map((c) => ({ ...c }))
});

export function subscribeBoard(fn: () => void): () => void {
  return boardStore.subscribe(fn);
}

export function loadBoardCards(): BoardCard[] {
  return sanitizeCards(boardStore.get().cards);
}

export function saveBoardCards(cards: BoardCard[]): void {
  boardStore.set({ cards: sanitizeCards(cards) });
}

export function addBoardCard(input: { title: string; tag?: string; note?: string }): BoardCard {
  const cards = loadBoardCards();
  const card: BoardCard = {
    id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    tag: (input.tag || "AI 备忘").trim() || "AI 备忘",
    title: input.title.trim(),
    note: (input.note || "").trim(),
    createdAt: Date.now()
  };
  const next = [card, ...cards];
  saveBoardCards(next);
  return card;
}

export function removeBoardCard(query: string): { removed: number; remaining: number } {
  const q = query.trim().toLowerCase();
  const cards = loadBoardCards();
  const next = cards.filter((c) => c.id.toLowerCase() !== q && !c.title.toLowerCase().includes(q));
  saveBoardCards(next);
  return { removed: cards.length - next.length, remaining: next.length };
}

export function clearBoardCards(): void {
  saveBoardCards([]);
}
