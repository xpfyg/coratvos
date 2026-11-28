import type { AudioLyricLine, AudioLyricWord } from "@cora/sdk";

function parseLrcTimestamp(min: string, sec: string, frac: string): number {
  const m = Number(min) || 0;
  const s = Number(sec) || 0;
  const norm = frac.length === 2 ? Number(frac) / 100 : frac.length === 3 ? Number(frac) / 1000 : Number(`0.${frac}`);
  return m * 60 + s + (Number.isFinite(norm) ? norm : 0);
}

function parseLrcEntries(raw: string): Array<{ startTime: number; text: string }> {
  const entries: Array<{ startTime: number; text: string }> = [];
  for (const line of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const tagMatch = /^((?:\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\])+)(.*)$/.exec(trimmed);
    if (!tagMatch) continue;
    const text = tagMatch[2].replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, "").trim();
    if (!text) continue;
    const re = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(tagMatch[1])) !== null) {
      entries.push({ startTime: parseLrcTimestamp(m[1], m[2], m[3] || "0"), text });
    }
  }
  entries.sort((a, b) => a.startTime - b.startTime);
  return entries;
}

function decodeEmbeddedKrcTranslations(krcString: string): string[] {
  const match = /\[language:([^\]]*)\]/.exec(krcString);
  if (!match?.[1]) return [];
  try {
    let b64 = match[1].trim();
    while (b64.length % 4 !== 0) b64 += "=";
    let decodedStr = "";
    if (typeof atob === "function") {
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      decodedStr = new TextDecoder("utf-8").decode(bytes);
    }
    if (!decodedStr) return [];
    const parsed = JSON.parse(decodedStr) as { content?: Array<{ type?: number; lyricContent?: unknown[] }> };
    const track = parsed.content?.find((c) => c.type === 1);
    if (!track || !Array.isArray(track.lyricContent)) return [];
    return track.lyricContent.map((row) => (Array.isArray(row) ? row.join("").trim() : String(row ?? "").trim()));
  } catch {
    return [];
  }
}

export function parseLrcLyrics(content: string, translationContent = ""): AudioLyricLine[] {
  const entries = parseLrcEntries(content);
  if (!entries.length) return [];
  const trans = translationContent ? parseLrcEntries(translationContent) : [];

  return entries.map((entry, idx) => {
    const nextStart = entries[idx + 1]?.startTime ?? entry.startTime + 6;
    const trHit = trans.find((t) => Math.abs(t.startTime - entry.startTime) < 0.8);
    return {
      startTime: entry.startTime,
      endTime: Math.max(entry.startTime + 0.5, nextStart),
      text: entry.text,
      ...(trHit ? { translation: trHit.text } : {})
    };
  });
}

export function parseKrcLyrics(content: string, translationContent = ""): AudioLyricLine[] {
  const embedded = decodeEmbeddedKrcTranslations(content);
  const externalTrans = translationContent ? parseLrcEntries(translationContent) : [];
  const lines: AudioLyricLine[] = [];

  for (const rawLine of content.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const lineMatch = /^\[(\d+),(\d+)\](.*)$/.exec(rawLine.trim());
    if (!lineMatch) continue;

    const startMs = Number(lineMatch[1]);
    const durMs = Math.max(100, Number(lineMatch[2]));
    const startTime = startMs / 1000;
    const endTime = (startMs + durMs) / 1000;
    const body = lineMatch[3];

    const words: AudioLyricWord[] = [];
    let fullText = "";
    const wordRegex = /<(\d+),(\d+)(?:,\d+)?>([^<]*)/g;
    let wm: RegExpExecArray | null;
    while ((wm = wordRegex.exec(body)) !== null) {
      const wStartMs = startMs + Number(wm[1]);
      const wDurMs = Math.max(20, Number(wm[2]));
      const wordText = wm[3];
      words.push({
        text: wordText,
        startTime: wStartMs / 1000,
        endTime: (wStartMs + wDurMs) / 1000
      });
      fullText += wordText;
    }

    const cleanFull = (fullText || body.replace(/<[^>]*>/g, "")).trim();
    if (!cleanFull) continue;

    const lineIdx = lines.length;
    const extHit = externalTrans.find((t) => Math.abs(t.startTime - startTime) < 0.9)?.text;
    const transText = extHit || embedded[lineIdx] || undefined;

    lines.push({
      startTime,
      endTime,
      text: cleanFull,
      ...(transText ? { translation: transText } : {}),
      ...(words.length > 0 ? { words } : {})
    });
  }

  return lines;
}

/** 解析汽水音乐返回的 lyric_info（支持 KRC 逐字歌词 + LRC + 中文翻译） */
export function parseQishuiLyrics(raw: unknown): AudioLyricLine[] {
  if (!raw || typeof raw !== "object") return [];
  const info = raw as Record<string, unknown>;
  const entity = (info.lyric_entity as Record<string, unknown> | undefined) || {};
  const content = typeof entity.content === "string" ? entity.content.replace(/\u0000/g, "") : "";
  if (!content.trim()) return [];

  const translations = (info.lang_translations as Record<string, unknown> | undefined) || {};
  const picked = (translations["zh-CN"] || translations["ZH-HANS-CN"] || Object.values(translations)[0]) as
    | Record<string, unknown>
    | undefined;
  const transText = typeof picked?.content === "string" ? picked.content : "";

  if (entity.type === "krc" || /^\[\d+,\d+\]/m.test(content)) {
    const krc = parseKrcLyrics(content, transText);
    if (krc.length > 0) return krc;
  }
  return parseLrcLyrics(content, transText);
}
