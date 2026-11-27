import fs from "node:fs";
import path from "node:path";

export interface WatchRecord {
  title: string;
  app: string;
  position: number;
  duration: number;
  ts: number;
}

export interface ProfileMemory {
  watch: WatchRecord[];
  notes: Array<{ text: string; ts: number }>;
  lastGreetingDate?: string;
}

interface MemoryFile {
  version: 1;
  profiles: Record<string, ProfileMemory>;
}

const fmtMin = (sec: number) => `${Math.max(1, Math.round(sec / 60))} 分钟`;

/**
 * Cora 伴侣的轻量长期记忆（按家庭成员档案隔离）：
 * - 观看记录：片名、应用、进度（用于“上次没看完”）
 * - 偏好便签：由 Agent 的 remember 工具写入（“我不喜欢恐怖片”）
 */
export class CompanionMemory {
  private readonly filePath: string;
  private data: MemoryFile = { version: 1, profiles: {} };
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, "cora_memory.json");
    if (fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as MemoryFile;
        if (parsed && parsed.profiles) this.data = parsed;
      } catch {
        /* ignore corrupted */
      }
    }
  }

  private profile(id: string): ProfileMemory {
    const key = id || "default";
    if (!this.data.profiles[key]) this.data.profiles[key] = { watch: [], notes: [] };
    return this.data.profiles[key];
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), "utf8");
      } catch {
        /* ignore */
      }
    }, 1500);
  }

  public recordWatch(profileId: string, rec: Omit<WatchRecord, "ts">) {
    const title = rec.title.trim();
    if (!title) return;
    const p = this.profile(profileId);
    const existing = p.watch.find((w) => w.title === title);
    if (existing) {
      Object.assign(existing, rec, { title, ts: Date.now() });
    } else {
      p.watch.unshift({ ...rec, title, ts: Date.now() });
    }
    p.watch.sort((a, b) => b.ts - a.ts);
    p.watch = p.watch.slice(0, 40);
    this.scheduleSave();
  }

  public addNote(profileId: string, text: string) {
    const clean = text.trim().slice(0, 120);
    if (!clean) return;
    const p = this.profile(profileId);
    p.notes = p.notes.filter((n) => n.text !== clean);
    p.notes.unshift({ text: clean, ts: Date.now() });
    p.notes = p.notes.slice(0, 30);
    this.scheduleSave();
  }

  public forget(profileId: string) {
    this.data.profiles[profileId || "default"] = { watch: [], notes: [] };
    this.scheduleSave();
  }

  /** 最近一部没看完的内容（进度 5%–90%） */
  public unfinished(profileId: string): WatchRecord | null {
    return (
      this.profile(profileId).watch.find(
        (w) => w.duration > 300 && w.position / w.duration > 0.05 && w.position / w.duration < 0.9
      ) ?? null
    );
  }

  public markGreeted(profileId: string, date: string): boolean {
    const p = this.profile(profileId);
    if (p.lastGreetingDate === date) return false;
    p.lastGreetingDate = date;
    this.scheduleSave();
    return true;
  }

  public get(profileId: string): ProfileMemory {
    return this.profile(profileId);
  }

  public summary(profileId: string): string {
    const p = this.profile(profileId);
    const lines: string[] = [];
    const recent = p.watch.slice(0, 6).map((w) => {
      const remain = w.duration > 0 ? `，剩 ${fmtMin(w.duration - w.position)}` : "";
      return `《${w.title}》(${w.app}${remain})`;
    });
    if (recent.length) lines.push(`最近观看：${recent.join("、")}`);
    if (p.notes.length) lines.push(`用户偏好：${p.notes.slice(0, 8).map((n) => n.text).join("；")}`);
    return lines.join("\n");
  }
}
