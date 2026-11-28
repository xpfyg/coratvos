(function () {
  if (window.CoraCore) return;

  let cursorTimer = null;
  let osdTimer = null;
  let currentFocused = null;
  let focusScopeSelector = null;
  let manageOwnHistory = false;
  const customCommandHandlers = [];
  const focusListeners = [];
  const aiHandlers = [];

  const ICONS = {
    play: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>`,
    forward: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 19 22 12 13 5 13 19"/><polygon points="2 19 11 12 2 5 2 19"/></svg>`,
    rewind: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 19 2 12 11 5 11 19"/><polygon points="22 19 13 12 22 5 22 19"/></svg>`,
    refresh: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
    sparkles: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
    search: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
    qr: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v3h-3M14 20h7"/></svg>`,
    user: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
    danmaku: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    danmakuOff: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="3" y1="3" x2="21" y2="21"/></svg>`,
    screenHalf: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="14" rx="2"/><line x1="2" y1="11" x2="22" y2="11"/><line x1="8" y1="21" x2="16" y2="21"/></svg>`,
    thumbsUp: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>`,
    flame: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>`,
    gauge: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`,
    film: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>`,
    back: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>`,
    close: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    check: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
    logout: `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`
  };

  function icon(name) {
    return ICONS[name] || "";
  }

  function postToNative(type, payload = {}) {
    try {
      if (window.coraChannelHost && typeof window.coraChannelHost.postMessage === "function") {
        window.coraChannelHost.postMessage({ type, ...payload });
      } else if (window.macTVChannelHost && typeof window.macTVChannelHost.postMessage === "function") {
        window.macTVChannelHost.postMessage({ type, ...payload });
      }
    } catch (err) {
      console.warn("[CoraCore] Bridge error:", err);
    }
  }

  // Cursor auto-hide for 10-foot TV immersion
  function hideCursor() {
    document.documentElement.classList.add("mactv-cursor-hidden");
  }

  function showCursorTemporarily() {
    document.documentElement.classList.remove("mactv-cursor-hidden");
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(hideCursor, 2400);
  }

  window.addEventListener("mousemove", showCursorTemporarily, { passive: true });
  setTimeout(hideCursor, 600);

  // Minimalist Frosted Toast OSD
  function ensureOSD() {
    let el = document.getElementById("mactv-osd-toast");
    if (!el && document.body) {
      el = document.createElement("div");
      el.id = "mactv-osd-toast";
      el.innerHTML = `<span class="osd-icon"></span><span class="osd-title"></span><span class="osd-sub"></span>`;
      document.body.appendChild(el);
    }
    return el;
  }

  function showOSD(iconKeyOrText, title, subtitle = "") {
    const el = ensureOSD();
    if (!el) return;
    const iconEl = el.querySelector(".osd-icon");
    if (ICONS[iconKeyOrText]) {
      iconEl.innerHTML = ICONS[iconKeyOrText];
    } else if (typeof iconKeyOrText === "string" && iconKeyOrText.trim().startsWith("<svg")) {
      iconEl.innerHTML = iconKeyOrText;
    } else {
      iconEl.textContent = iconKeyOrText || "";
    }
    el.querySelector(".osd-title").textContent = title || "";
    el.querySelector(".osd-sub").textContent = subtitle || "";
    el.classList.add("visible");
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => el.classList.remove("visible"), 1900);
  }

  function setSpeedPillVisible(visible, text = "2.0× 倍速播放中") {
    let pill = document.getElementById("mactv-speed-pill");
    if (!pill && document.body) {
      pill = document.createElement("div");
      pill.id = "mactv-speed-pill";
      document.body.appendChild(pill);
    }
    if (!pill) return;
    pill.textContent = text;
    pill.classList.toggle("visible", !!visible);
  }

  // =========================================================================
  // Built-in QR Code Encoder (ISO/IEC 18004 EC-L, Versions 1-9, up to 230B)
  // =========================================================================
  const QR_VERSIONS = [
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

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function computeRS(data, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gfMul(gen[j], factor);
      }
      gen = next;
    }
    const res = new Array(ecLen).fill(0);
    for (const b of data) {
      const lead = b ^ res.shift();
      res.push(0);
      if (lead !== 0) {
        for (let j = 0; j < ecLen; j++) {
          res[j] ^= gfMul(gen[j + 1], lead);
        }
      }
    }
    return res;
  }

  function calcFormatBits(ecLevelBits, mask) {
    const data = (ecLevelBits << 3) | mask;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if (rem & (1 << i)) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function calcVersionBits(version) {
    let rem = version << 12;
    for (let i = 17; i >= 12; i--) {
      if (rem & (1 << i)) rem ^= 0x1f25 << (i - 12);
    }
    return (version << 12) | rem;
  }

  function placeFinder(grid, row, col) {
    const n = grid.length;
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        if (dr === -1 || dr === 7 || dc === -1 || dc === 7) grid[r][c] = false;
        else if (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) grid[r][c] = true;
        else grid[r][c] = false;
      }
    }
  }

  function placeAlignment(grid, cr, cc) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        grid[cr + dr][cc + dc] = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
      }
    }
  }

  function evaluatePenalty(mat) {
    const n = mat.length;
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
      }
    }
    return score;
  }

  function encodeQRMatrix(text) {
    const bytes = Array.from(new TextEncoder().encode(String(text || "")));
    let spec = QR_VERSIONS.find((v) => bytes.length + 2 <= v.dataCodewords);
    const clippedBytes = spec ? bytes : bytes.slice(0, QR_VERSIONS[QR_VERSIONS.length - 1].dataCodewords - 2);
    if (!spec) spec = QR_VERSIONS[QR_VERSIONS.length - 1];

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(clippedBytes.length, 8);
    for (const b of clippedBytes) pushBits(b, 8);

    const maxBits = spec.dataCodewords * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataWords = [];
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
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = dataWords.slice(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(computeRS(slice, spec.ecCodewords));
    }
    const interleaved = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < spec.blocks; b++) interleaved.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecCodewords; i++) {
      for (let b = 0; b < spec.blocks; b++) interleaved.push(ecBlocks[b][i]);
    }

    const allBits = [];
    for (const w of interleaved) {
      for (let i = 7; i >= 0; i--) allBits.push(((w >> i) & 1) === 1);
    }

    const n = spec.size;
    const base = Array.from({ length: n }, () => new Array(n).fill(null));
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

    const isReserved = (r, c) => {
      if (base[r][c] !== null) return true;
      if (r === 8 && (c <= 8 || c >= n - 8)) return true;
      if (c === 8 && (r <= 8 || r >= n - 7)) return true;
      return false;
    };

    const dataCoords = [];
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

    let bestMatrix = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const mat = base.map((row) => row.map((v) => v ?? false));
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
      const c1 = [
        [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
        [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
      ];
      const c2 = [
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
    return bestMatrix;
  }

  function renderQRCodeSVG(text, className = "") {
    const mat = encodeQRMatrix(text);
    const n = mat.length;
    const qz = 2;
    const vb = n + qz * 2;
    const rects = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c]) {
          rects.push(`<rect x="${c + qz}" y="${r + qz}" width="1" height="1" fill="#050507"/>`);
        }
      }
    }
    const cls = className ? ` class="${className}"` : "";
    return `<svg viewBox="0 0 ${vb} ${vb}"${cls} shape-rendering="crispEdges" role="img" aria-label="扫码登录二维码"><rect width="${vb}" height="${vb}" fill="#ffffff"/>${rects.join("")}</svg>`;
  }

  // Scoped Spatial & Shelf Focus Engine
  function setFocusScope(selectorOrNull) {
    focusScopeSelector = selectorOrNull || null;
  }

  function setManageOwnHistory(managed) {
    manageOwnHistory = !!managed;
  }

  function getFocusableElements() {
    const root = (focusScopeSelector && document.querySelector(focusScopeSelector)) || document;
    const nodes = Array.from(root.querySelectorAll("[data-tv-focusable]"));
    return nodes.filter((el) => {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 8 && rect.height > 8;
    });
  }

  function setFocus(el, shouldScroll = true) {
    if (!el) return false;
    if (currentFocused && currentFocused !== el) {
      currentFocused.classList.remove("mactv-focused");
    }
    currentFocused = el;
    el.classList.add("mactv-focused");
    if (typeof el.focus === "function") {
      try {
        el.focus({ preventScroll: true });
      } catch (_) {}
    }

    if (shouldScroll) {
      const shelfTrack = el.closest(".atv-shelf-track, .atv-drawer-track");
      if (shelfTrack) {
        const trackRect = shelfTrack.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const targetLeft =
          shelfTrack.scrollLeft + (elRect.left - trackRect.left) - trackRect.width * 0.18;
        shelfTrack.scrollTo({ left: Math.max(0, targetLeft), behavior: "smooth" });
      }

      const mainScroller = el.closest(".atv-main-scroller");
      if (mainScroller) {
        const rowAttr = Number(el.dataset.tvRow ?? -1);
        if (rowAttr <= 1) {
          mainScroller.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          const scrollerRect = mainScroller.getBoundingClientRect();
          const elRect = el.getBoundingClientRect();
          const offsetTop = elRect.top - scrollerRect.top;
          if (offsetTop < 120 || offsetTop > scrollerRect.height - elRect.height - 80) {
            const targetTop = mainScroller.scrollTop + offsetTop - scrollerRect.height * 0.36;
            mainScroller.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
          }
        }
      } else if (!shelfTrack) {
        el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
      }
    }

    postToNative("focusTick", {});
    for (const fn of focusListeners) {
      try { fn(el); } catch (_) {}
    }
    return true;
  }

  function getCurrentFocused() {
    return currentFocused;
  }

  function ensureValidFocus() {
    const items = getFocusableElements();
    if (!items.length) return null;
    if (currentFocused && document.body.contains(currentFocused) && items.includes(currentFocused)) {
      return currentFocused;
    }
    const preferred = items.find((el) => el.dataset.tvDefault === "true") || items[0];
    setFocus(preferred, false);
    return preferred;
  }

  let lastUiSoundAt = 0;
  function emitUiSound(kind, dir) {
    const now = Date.now();
    if ((kind === "focus" || kind === "boundary") && now - lastUiSoundAt < 35) return;
    lastUiSoundAt = now;
    postToNative("uiSound", dir ? { kind, dir } : { kind });
  }

  function navigateSpatial(direction) {
    hideCursor();
    const items = getFocusableElements();
    if (!items.length) return false;

    const current = ensureValidFocus();
    if (!current) return false;

    const curRect = current.getBoundingClientRect();
    const cx = curRect.left + curRect.width / 2;
    const cy = curRect.top + curRect.height / 2;

    let bestCandidate = null;
    let bestScore = Infinity;

    for (const item of items) {
      if (item === current) continue;
      const r = item.getBoundingClientRect();
      const ix = r.left + r.width / 2;
      const iy = r.top + r.height / 2;
      const dx = ix - cx;
      const dy = iy - cy;

      let primary = 0;
      let orthogonal = 0;

      if (direction === "right" && dx > 10) {
        primary = dx;
        orthogonal = Math.abs(dy);
      } else if (direction === "left" && dx < -10) {
        primary = -dx;
        orthogonal = Math.abs(dy);
      } else if (direction === "down" && dy > 14) {
        primary = dy;
        orthogonal = Math.abs(dx);
      } else if (direction === "up" && dy < -14) {
        primary = -dy;
        orthogonal = Math.abs(dx);
      } else {
        continue;
      }

      const rowOverlap =
        direction === "left" || direction === "right"
          ? Math.max(0, Math.min(curRect.bottom, r.bottom) - Math.max(curRect.top, r.top))
          : Math.max(0, Math.min(curRect.right, r.right) - Math.max(curRect.left, r.left));

      const alignmentPenalty = rowOverlap > 6 ? 0 : 260;
      const score = primary + orthogonal * 2.4 + alignmentPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestCandidate = item;
      }
    }

    if (bestCandidate) {
      const ok = setFocus(bestCandidate, true);
      if (ok) emitUiSound("focus", direction);
      return ok;
    }
    emitUiSound("boundary", direction);
    return false;
  }

  function activateFocused() {
    const el = ensureValidFocus();
    if (!el) return false;
    postToNative("selectTick", {});
    emitUiSound("select");
    el.click();
    return true;
  }

  // Primary Video Discovery & Control
  function findPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    if (!videos.length) return null;
    let best = videos[0];
    let bestArea = 0;
    for (const v of videos) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  function controlVideo(action, value) {
    const v = findPrimaryVideo();
    if (!v) return false;
    switch (action) {
      case "togglePlay":
        if (v.paused) {
          v.play().catch(() => {});
          showOSD("play", "继续播放");
        } else {
          v.pause();
          showOSD("pause", "已暂停");
        }
        return true;
      case "seekDelta": {
        const delta = Number(value) || 0;
        v.currentTime = Math.max(0, Math.min(v.duration || Infinity, (v.currentTime || 0) + delta));
        const sign = delta >= 0 ? `+${delta}秒` : `${delta}秒`;
        showOSD(delta >= 0 ? "forward" : "rewind", sign, formatTime(v.currentTime) + " / " + formatTime(v.duration));
        return true;
      }
      case "seekTo": {
        const target = Number(value) || 0;
        v.currentTime = Math.max(0, Math.min(v.duration || Infinity, target));
        return true;
      }
      case "setRate": {
        const rate = Number(value) || 1.0;
        v.playbackRate = rate;
        if (rate > 1.5) {
          setSpeedPillVisible(true, `${rate.toFixed(1)}× 倍速播放中`);
        } else {
          setSpeedPillVisible(false);
          showOSD("gauge", `播放速度 ${rate}×`);
        }
        return true;
      }
      case "holdRateStart": {
        v.dataset.prevRate = String(v.playbackRate || 1.0);
        v.playbackRate = 2.0;
        setSpeedPillVisible(true, "2.0× 倍速快进中");
        return true;
      }
      case "holdRateEnd": {
        const prev = parseFloat(v.dataset.prevRate || "1.0") || 1.0;
        v.playbackRate = prev;
        setSpeedPillVisible(false);
        return true;
      }
      default:
        return false;
    }
  }

  function formatTime(sec) {
    if (!sec || !isFinite(sec)) return "00:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
  }

  // Linked Mobile Text Input Bridge inside Web Channels
  let activeTextEl = null;
  let activeTextSid = "";
  let textBlurTimer = null;
  let suppressTextEcho = false;

  function isEditableField(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag !== "INPUT") return false;
    const type = String(el.type || "text").toLowerCase();
    return !["range", "checkbox", "radio", "button", "submit", "hidden", "file"].includes(type);
  }

  function emitChannelTextSync(el) {
    if (!el || !isEditableField(el)) return;
    postToNative("textInputSync", {
      active: true,
      sessionId: activeTextSid,
      label: el.getAttribute("aria-label") || el.placeholder || "网页输入",
      placeholder: el.placeholder || "",
      value: el.value || "",
      secure: String(el.type || "").toLowerCase() === "password"
    });
  }

  document.addEventListener(
    "focusin",
    (e) => {
      if (!isEditableField(e.target)) return;
      clearTimeout(textBlurTimer);
      activeTextEl = e.target;
      activeTextSid = "ch-" + Math.random().toString(36).slice(2, 10);
      emitChannelTextSync(activeTextEl);
    },
    true
  );

  document.addEventListener(
    "input",
    (e) => {
      if (suppressTextEcho) return;
      if (e.target === activeTextEl && isEditableField(e.target)) {
        emitChannelTextSync(activeTextEl);
      }
    },
    true
  );

  document.addEventListener(
    "focusout",
    (e) => {
      if (e.target !== activeTextEl) return;
      clearTimeout(textBlurTimer);
      textBlurTimer = setTimeout(() => {
        if (!isEditableField(document.activeElement)) {
          activeTextEl = null;
          activeTextSid = "";
          postToNative("textInputSync", { active: false, sessionId: "" });
        }
      }, 60);
    },
    true
  );

  function applyLinkedTextCommand(cmd) {
    const el = isEditableField(document.activeElement) ? document.activeElement : activeTextEl;
    if (!el || !isEditableField(el)) return false;
    const action = cmd.action || (cmd.type === "type_text" ? "submit" : "update");
    if (action === "dismiss" || action === "close" || action === "cancel") {
      clearTimeout(textBlurTimer);
      el.blur();
      activeTextEl = null;
      activeTextSid = "";
      postToNative("textInputSync", { active: false, sessionId: "" });
      return true;
    }
    const val = typeof cmd.text === "string" ? cmd.text : "";
    if (cmd.type === "type_text" || action === "update" || action === "submit") {
      const prevVal = typeof el.value === "string" ? el.value : "";
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      suppressTextEcho = true;
      try {
        if (setter) setter.call(el, val);
        else el.value = val;
        el._valueTracker?.setValue?.(prevVal);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        suppressTextEcho = false;
      }
    }
    if (action === "submit") {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      const form = el.closest("form");
      if (form) form.requestSubmit();
      clearTimeout(textBlurTimer);
      el.blur();
      activeTextEl = null;
      activeTextSid = "";
      postToNative("textInputSync", { active: false, sessionId: "" });
    }
    return true;
  }

  function dispatchRemoteCommand(cmd) {
    if (cmd.type === "text_input" || cmd.type === "type_text") {
      if (applyLinkedTextCommand(cmd)) return true;
    }

    for (const handler of customCommandHandlers) {
      if (handler(cmd) === true) return true;
    }

    if (cmd.type === "nav") {
      if (["up", "down", "left", "right"].includes(cmd.key)) {
        return navigateSpatial(cmd.key);
      }
      if (cmd.key === "select") {
        return activateFocused();
      }
      if (cmd.key === "back") {
        if (!manageOwnHistory && window.history.length > 1) {
          emitUiSound("back");
          window.history.back();
          return true;
        }
      }
    }

    if (cmd.type === "player") {
      return controlVideo(cmd.action, cmd.value);
    }

    return false;
  }

  function getSemanticSnapshot() {
    const items = getFocusableElements().slice(0, 60).map((el, index) => {
      const titleEl = el.querySelector(".atv-card-title, h1, h2, h3, strong");
      const raw = titleEl?.textContent || el.getAttribute("aria-label") || el.dataset?.aiLabel || el.textContent || "";
      return {
        index,
        label: raw.replace(/\s+/g, " ").trim().slice(0, 80),
        url: el.dataset?.url || el.getAttribute("href") || undefined,
        focused: el === currentFocused
      };
    });
    const v = findPrimaryVideo();
    return {
      title: document.title || "",
      url: location.href,
      video: v
        ? {
            duration: v.duration || 0,
            currentTime: v.currentTime || 0,
            paused: v.paused,
            playbackRate: v.playbackRate || 1
          }
        : null,
      items
    };
  }

  async function executeAIAction(tool, args = {}) {
    for (const fn of aiHandlers) {
      const res = await fn(tool, args);
      if (res !== undefined) return res;
    }
    if (tool === "get_page_state") {
      return { ok: true, ...getSemanticSnapshot() };
    }
    if (tool === "focus_and_select") {
      const els = getFocusableElements();
      const idx = Number(args.index);
      const q = String(args.target || "").trim().toLowerCase();
      let picked = Number.isInteger(idx) && idx >= 0 && idx < els.length ? els[idx] : null;
      if (!picked && q) {
        picked = els.find((el) => (el.getAttribute("aria-label") || el.textContent || "").toLowerCase().includes(q)) || null;
      }
      if (!picked) return { ok: false, error: `未找到目标元素：${args.target ?? args.index}` };
      setFocus(picked, true);
      picked.click();
      return { ok: true, clicked: (picked.getAttribute("aria-label") || picked.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) };
    }
    if (tool === "video_control") {
      const ok = controlVideo(String(args.action || "togglePlay"), args.value);
      return { ok };
    }
    if (tool === "open_url" && args.url) {
      location.href = String(args.url);
      return { ok: true, url: String(args.url) };
    }
    return { ok: false, error: `当前网页频道暂未注册工具: ${tool}` };
  }

  window.CoraCore = {
    icons: ICONS,
    icon,
    postToNative,
    showOSD,
    setSpeedPillVisible,
    encodeQRMatrix,
    renderQRCodeSVG,
    setFocusScope,
    setManageOwnHistory,
    setFocus,
    getCurrentFocused,
    ensureValidFocus,
    navigateSpatial,
    activateFocused,
    findPrimaryVideo,
    controlVideo,
    formatTime,
    dispatchRemoteCommand,
    getSemanticSnapshot,
    executeAIAction,
    registerAIHandler(fn) {
      aiHandlers.unshift(fn);
    },
    onCommand(fn) {
      customCommandHandlers.unshift(fn);
    },
    onFocusChange(fn) {
      focusListeners.push(fn);
    }
  };
  window.MacTVCore = window.CoraCore;
})();
