import { NativeBridge } from "@cora/sdk";

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

export async function fetchAndParseSubtitles(
  subtitleURL: string,
  authHeader?: string
): Promise<SubtitleCue[]> {
  try {
    if (subtitleURL.startsWith("http://") || subtitleURL.startsWith("https://")) {
      const headers: Record<string, string> = {};
      if (authHeader) headers.Authorization = authHeader;
      const res = await NativeBridge.proxyFetch({ url: subtitleURL, method: "GET", headers });
      if (!res.ok) return [];
      return parseSubtitleText(res.body);
    }
    return [];
  } catch {
    return [];
  }
}

export function parseSubtitleText(raw: string): SubtitleCue[] {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.includes("[Events]") && normalized.includes("Dialogue:")) {
    return parseASS(normalized);
  }
  return parseSRT(normalized);
}

function parseSRT(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const block of text.split("\n\n")) {
    const lines = block.split("\n");
    const idx = lines.findIndex((l) => l.includes("-->"));
    if (idx < 0) continue;
    const [sRaw, eRaw] = lines[idx].split("-->");
    const start = parseTime(sRaw);
    const end = parseTime(eRaw);
    if (start === null || end === null || end <= start) continue;

    const body = lines
      .slice(idx + 1)
      .map((l) => l.replace(/<[^>]+>/g, "").replace(/\{[^}]*\}/g, "").trim())
      .filter(Boolean)
      .join("\n");
    if (body) cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function parseASS(text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("Dialogue:")) continue;
    const parts = line.slice("Dialogue:".length).split(",");
    if (parts.length < 10) continue;
    const start = parseTime(parts[1]);
    const end = parseTime(parts[2]);
    if (start === null || end === null || end <= start) continue;
    const rawBody = parts
      .slice(9)
      .join(",")
      .replace(/\{[^}]*\}/g, "")
      .replace(/\\N/g, "\n")
      .replace(/\\n/g, "\n")
      .trim();
    if (rawBody) cues.push({ start, end, text: rawBody });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function parseTime(raw?: string): number | null {
  if (!raw) return null;
  const token = raw.trim().split(/\s+/)[0].replace(",", ".");
  const parts = token.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export function findSubtitleAtTime(cues: SubtitleCue[], time: number): string | null {
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (time < c.start) hi = mid - 1;
    else if (time > c.end) lo = mid + 1;
    else return c.text;
  }
  return null;
}
