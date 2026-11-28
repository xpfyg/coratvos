import React, { useMemo } from "react";

const VERSION_SPEC: ReadonlyArray<{
  version: number;
  size: number;
  dataCodewords: number;
  ecCodewords: number;
  blocks: number;
  align: number[];
}> = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, blocks: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, blocks: 1, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, ecCodewords: 26, blocks: 1, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 136, ecCodewords: 18, blocks: 2, align: [6, 34] },
  { version: 7, size: 45, dataCodewords: 156, ecCodewords: 20, blocks: 2, align: [6, 22, 38] },
  { version: 8, size: 49, dataCodewords: 194, ecCodewords: 24, blocks: 2, align: [6, 24, 42] },
  { version: 9, size: 53, dataCodewords: 232, ecCodewords: 30, blocks: 2, align: [6, 26, 46] }
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function computeReedSolomonEC(data: number[], ecLen: number): number[] {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], factor);
    }
    gen = next;
  }

  const res = new Array<number>(ecLen).fill(0);
  for (const b of data) {
    const lead = b ^ res.shift()!;
    res.push(0);
    if (lead !== 0) {
      for (let j = 0; j < ecLen; j++) {
        res[j] ^= gfMul(gen[j + 1], lead);
      }
    }
  }
  return res;
}

function calcFormatBits(ecLevelBits: number, mask: number): number {
  const data = (ecLevelBits << 3) | mask;
  let rem = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function calcVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if (rem & (1 << i)) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function placeFinder(grid: (boolean | null)[][], row: number, col: number) {
  const n = grid.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || r >= n || c < 0 || c >= n) continue;
      if (dr === -1 || dr === 7 || dc === -1 || dc === 7) {
        grid[r][c] = false;
      } else if (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) {
        grid[r][c] = true;
      } else {
        grid[r][c] = false;
      }
    }
  }
}

function placeAlignment(grid: (boolean | null)[][], cr: number, cc: number) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const onBorder = Math.abs(dr) === 2 || Math.abs(dc) === 2;
      const isCenter = dr === 0 && dc === 0;
      grid[cr + dr][cc + dc] = onBorder || isCenter;
    }
  }
}

function evaluatePenalty(mat: boolean[][]): number {
  const n = mat.length;
  let score = 0;
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (mat[r][c] === mat[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (mat[r][c] === mat[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  return score;
}

/** 将 UTF-8 文本编码为 QR 矩阵（版本 1–9，EC-L，支持最高 230 字节） */
export function encodeQRMatrix(text: string): boolean[][] {
  const bytes = Array.from(new TextEncoder().encode(text));
  let spec = VERSION_SPEC.find((v) => bytes.length + 2 <= v.dataCodewords);
  const clippedBytes = spec ? bytes : bytes.slice(0, VERSION_SPEC[VERSION_SPEC.length - 1].dataCodewords - 2);
  if (!spec) spec = VERSION_SPEC[VERSION_SPEC.length - 1];

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(clippedBytes.length, 8);
  for (const b of clippedBytes) pushBits(b, 8);

  const maxBits = spec.dataCodewords * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let w = 0;
    for (let j = 0; j < 8; j++) w = (w << 1) | bits[i + j];
    dataWords.push(w);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataWords.length < spec.dataCodewords) {
    dataWords.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  const blockSize = spec.dataCodewords / spec.blocks;
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataWords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEC(slice, spec.ecCodewords));
  }

  const interleaved: number[] = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) interleaved.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecCodewords; i++) {
    for (let b = 0; b < spec.blocks; b++) interleaved.push(ecBlocks[b][i]);
  }

  const allBits: boolean[] = [];
  for (const w of interleaved) {
    for (let i = 7; i >= 0; i--) allBits.push(((w >> i) & 1) === 1);
  }

  const n = spec.size;
  const base: (boolean | null)[][] = Array.from({ length: n }, () => Array<boolean | null>(n).fill(null));
  placeFinder(base, 0, 0);
  placeFinder(base, 0, n - 7);
  placeFinder(base, n - 7, 0);

  if (spec.align.length > 0) {
    const last = spec.align[spec.align.length - 1];
    for (const r of spec.align) {
      for (const c of spec.align) {
        if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
        placeAlignment(base, r, c);
      }
    }
  }

  if (spec.version >= 7) {
    const verBits = calcVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = n - 11 + (i % 3);
      base[r][c] = bit;
      base[c][r] = bit;
    }
  }

  for (let i = 8; i < n - 8; i++) {
    const dark = i % 2 === 0;
    if (base[6][i] === null) base[6][i] = dark;
    if (base[i][6] === null) base[i][6] = dark;
  }
  base[4 * spec.version + 9][8] = true;

  const isReserved = (r: number, c: number): boolean => {
    if (base[r][c] !== null) return true;
    if (r === 8 && (c <= 8 || c >= n - 8)) return true;
    if (c === 8 && (r <= 8 || r >= n - 7)) return true;
    return false;
  };

  const dataCoords: Array<[number, number]> = [];
  let dir = -1;
  let col = n - 1;
  while (col > 0) {
    if (col === 6) col--;
    let row = dir === -1 ? n - 1 : 0;
    while (row >= 0 && row < n) {
      for (const dc of [0, -1]) {
        const c = col + dc;
        if (!isReserved(row, c)) dataCoords.push([row, c]);
      }
      row += dir;
    }
    dir = -dir;
    col -= 2;
  }

  let bestMatrix: boolean[][] | null = null;
  let bestScore = Infinity;

  for (let mask = 0; mask < 8; mask++) {
    const mat: boolean[][] = base.map((row) => row.map((v) => v ?? false));
    for (let i = 0; i < dataCoords.length; i++) {
      const [r, c] = dataCoords[i];
      const bit = i < allBits.length ? allBits[i] : false;
      let flip = false;
      switch (mask) {
        case 0: flip = (r + c) % 2 === 0; break;
        case 1: flip = r % 2 === 0; break;
        case 2: flip = c % 3 === 0; break;
        case 3: flip = (r + c) % 3 === 0; break;
        case 4: flip = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
        case 5: flip = ((r * c) % 2) + ((r * c) % 3) === 0; break;
        case 6: flip = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
        case 7: flip = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
      }
      mat[r][c] = flip ? !bit : bit;
    }

    const fmt = calcFormatBits(0b01, mask);
    const fmtBits = Array.from({ length: 15 }, (_, idx) => ((fmt >> (14 - idx)) & 1) === 1);
    const c1: Array<[number, number]> = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    const c2: Array<[number, number]> = [
      [n - 1, 8], [n - 2, 8], [n - 3, 8], [n - 4, 8], [n - 5, 8], [n - 6, 8], [n - 7, 8],
      [8, n - 8], [8, n - 7], [8, n - 6], [8, n - 5], [8, n - 4], [8, n - 3], [8, n - 2], [8, n - 1]
    ];
    for (let i = 0; i < 15; i++) {
      mat[c1[i][0]][c1[i][1]] = fmtBits[i];
      mat[c2[i][0]][c2[i][1]] = fmtBits[i];
    }

    const score = evaluatePenalty(mat);
    if (score < bestScore) {
      bestScore = score;
      bestMatrix = mat;
    }
  }
  return bestMatrix!;
}

export const QRCodeSVG: React.FC<{ value: string; className?: string }> = ({ value, className }) => {
  const matrix = useMemo(() => encodeQRMatrix(value || "http://coraos.local:8765"), [value]);
  const n = matrix.length;
  const qz = 2;
  const vb = n + qz * 2;

  return (
    <svg
      viewBox={`0 0 ${vb} ${vb}`}
      className={className}
      shapeRendering="crispEdges"
      role="img"
      aria-label={`二维码 ${value}`}
    >
      <rect width={vb} height={vb} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((on, c) =>
          on ? <rect key={`${r}-${c}`} x={c + qz} y={r + qz} width={1} height={1} fill="#0b0b0f" /> : null
        )
      )}
    </svg>
  );
};
