import type { TopShelfProvider } from "@cora/sdk";
import { loadBoardCards } from "./store";

function makeCardPosterSvg(tag: string, title: string, note: string, idx: number): string {
  const palettes = [
    ["#0EA5E9", "#082F49"],
    ["#6366F1", "#1E1B4B"],
    ["#14B8A6", "#042F2E"],
    ["#3B82F6", "#172554"]
  ];
  const [c1, c2] = palettes[idx % palettes.length];
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}" stop-opacity="0.45"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs>
    <rect width="800" height="450" fill="${c2}"/>
    <rect width="800" height="450" fill="url(#g)"/>
    <rect x="44" y="44" width="160" height="44" rx="22" fill="rgba(255,255,255,0.18)"/>
    <text x="124" y="73" text-anchor="middle" fill="#E0F2FE" font-family="sans-serif" font-size="22" font-weight="600">${esc(tag.slice(0, 8))}</text>
    <text x="48" y="210" fill="#FFFFFF" font-family="sans-serif" font-size="44" font-weight="700">${esc(title.slice(0, 16))}</text>
    <text x="48" y="276" fill="rgba(255,255,255,0.72)" font-family="sans-serif" font-size="26">${esc(note.slice(0, 26))}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export const provider: TopShelfProvider = {
  async load() {
    const cards = loadBoardCards();
    if (cards.length === 0) return null;
    return {
      style: "sectioned",
      sections: [
        {
          title: `客厅看板 · ${cards.length} 条备忘`,
          items: cards.slice(0, 8).map((c, idx) => ({
            id: c.id,
            title: c.title,
            aspect: "landscape",
            image: makeCardPosterSvg(c.tag, c.title, c.note, idx),
            action: { appId: "cora-board" }
          }))
        }
      ]
    };
  }
};
