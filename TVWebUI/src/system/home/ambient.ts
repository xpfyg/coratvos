export function hexToRgb(hex: string, dim = 1): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  const r = ((n >> 16) & 255) * dim;
  const g = ((n >> 8) & 255) * dim;
  const b = (n & 255) * dim;
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}
