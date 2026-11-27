(function () {
  if (window.CoraCore) return;

  let cursorTimer = null;
  let osdTimer = null;
  let currentFocused = null;
  let focusScopeSelector = null;
  const customCommandHandlers = [];
  const focusListeners = [];
  const aiHandlers = [];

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

  // Apple TV+ Minimalist Frosted Toast OSD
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

  function showOSD(icon, title, subtitle = "") {
    const el = ensureOSD();
    if (!el) return;
    el.querySelector(".osd-icon").textContent = icon || "●";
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

  // Scoped Spatial & Shelf Focus Engine
  function setFocusScope(selectorOrNull) {
    focusScopeSelector = selectorOrNull || null;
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
      // Smoothly center horizontal shelf track if inside one
      const shelfTrack = el.closest(".atv-shelf-track, .atv-drawer-track");
      if (shelfTrack) {
        const trackRect = shelfTrack.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const targetLeft =
          shelfTrack.scrollLeft + (elRect.left - trackRect.left) - trackRect.width * 0.18;
        shelfTrack.scrollTo({ left: Math.max(0, targetLeft), behavior: "smooth" });
      }

      // Smoothly position vertical scroller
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
      } else {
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
      return setFocus(bestCandidate, true);
    }
    return false;
  }

  function activateFocused() {
    const el = ensureValidFocus();
    if (!el) return false;
    postToNative("selectTick", {});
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
          showOSD("▶", "继续播放");
        } else {
          v.pause();
          showOSD("❚❚", "已暂停");
        }
        return true;
      case "seekDelta": {
        const delta = Number(value) || 0;
        v.currentTime = Math.max(0, Math.min(v.duration || Infinity, (v.currentTime || 0) + delta));
        const sign = delta >= 0 ? `+${delta}秒` : `${delta}秒`;
        showOSD(delta >= 0 ? "⏩" : "⏪", sign, formatTime(v.currentTime) + " / " + formatTime(v.duration));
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
          showOSD("⚡", `播放速度 ${rate}×`);
        }
        return true;
      }
      case "holdRateStart": {
        v.dataset.prevRate = String(v.playbackRate || 1.0);
        v.playbackRate = 2.0;
        setSpeedPillVisible(true, "⏩ 2.0× 倍速快进中");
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

  function dispatchRemoteCommand(cmd) {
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
        if (window.history.length > 1) {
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
      const raw = titleEl?.textContent || el.getAttribute("aria-label") || el.textContent || "";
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
        picked = els.find((el) => (el.textContent || "").toLowerCase().includes(q)) || null;
      }
      if (!picked) return { ok: false, error: `未找到目标元素：${args.target ?? args.index}` };
      setFocus(picked, true);
      picked.click();
      return { ok: true, clicked: (picked.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) };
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
    postToNative,
    showOSD,
    setSpeedPillVisible,
    setFocusScope,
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
