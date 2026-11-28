(function () {
  if (window.__CORA_GENERIC_LOADED__) return;
  window.__CORA_GENERIC_LOADED__ = true;

  const Core = window.CoraCore || window.MacTVCore;
  if (!Core) return;

  let isForcedCinema = false;

  function refreshGenericFocusables() {
    const candidates = document.querySelectorAll(
      "a[href], button, [role='button'], .item, .card-item, .list-item, .qy-mod-li"
    );
    for (const el of candidates) {
      if (el.hasAttribute("data-tv-focusable")) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 72 && r.height >= 32 && r.bottom > 0 && r.top < window.innerHeight * 2) {
        el.setAttribute("data-tv-focusable", "true");
      }
    }
  }

  refreshGenericFocusables();
  setInterval(refreshGenericFocusables, 1500);

  function toggleForceVideoCinema() {
    const v = Core.findPrimaryVideo();
    if (!v) {
      Core.showOSD("🔍", "当前页面暂未检测到视频播放器");
      return false;
    }
    isForcedCinema = !isForcedCinema;
    let styleEl = document.getElementById("mactv-generic-cinema-style");
    if (isForcedCinema) {
      if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "mactv-generic-cinema-style";
        document.head.appendChild(styleEl);
      }
      v.classList.add("mactv-forced-video");
      styleEl.textContent = `
        video.mactv-forced-video {
          position: fixed !important;
          inset: 0 !important;
          width: 100vw !important;
          height: 100vh !important;
          max-width: 100vw !important;
          max-height: 100vh !important;
          background: #000 !important;
          z-index: 2147483640 !important;
          object-fit: contain !important;
        }
        body { overflow: hidden !important; background: #000 !important; }
      `;
      v.muted = false;
      v.play().catch(() => {});
      Core.showOSD("🖥️", "已强制全屏铺满播放器");
    } else {
      v.classList.remove("mactv-forced-video");
      if (styleEl) styleEl.textContent = "";
      Core.showOSD("🗗", "已退出强制全屏");
    }
    return true;
  }

  function runSearch(keyword) {
    const tpl = window.__CORA_CHANNEL_META__ && window.__CORA_CHANNEL_META__.searchUrlTemplate;
    if (typeof tpl === "string" && tpl.includes("{query}")) {
      location.href = tpl.replace("{query}", encodeURIComponent(keyword));
      return true;
    }
    const input = document.querySelector("input[type='search'], input[name*='search'], input[name*='q'], input[name*='keyword']");
    if (input) {
      input.focus();
      input.value = keyword;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const form = input.closest("form");
      if (form) form.requestSubmit();
      return true;
    }
    return false;
  }

  if (typeof Core.registerAIHandler === "function") {
    Core.registerAIHandler((tool, args) => {
      if (tool === "toggle_fullscreen") {
        const ok = toggleForceVideoCinema();
        return { ok, fullscreen: isForcedCinema };
      }
      if (tool === "search_videos") {
        const kw = String(args?.keyword || "").trim();
        if (!kw) return { ok: false, error: "keyword 不能为空" };
        const ok = runSearch(kw);
        return { ok, keyword: kw };
      }
      return undefined;
    });
  }

  Core.onCommand((cmd) => {
    if (cmd.type === "generic" && cmd.action === "fullscreen") {
      return toggleForceVideoCinema();
    }

    if (cmd.type === "nav") {
      const v = Core.findPrimaryVideo();
      const vRect = v ? v.getBoundingClientRect() : null;
      const isPlayingBigVideo = v && vRect && vRect.width > window.innerWidth * 0.55 && !v.paused;

      if (isPlayingBigVideo || isForcedCinema) {
        if (cmd.key === "left") return Core.controlVideo("seekDelta", -15);
        if (cmd.key === "right") return Core.controlVideo("seekDelta", 15);
        if (cmd.key === "select") return Core.controlVideo("togglePlay");
        if (cmd.key === "back" && isForcedCinema) {
          return toggleForceVideoCinema();
        }
      } else if (["up", "down", "left", "right"].includes(cmd.key)) {
        refreshGenericFocusables();
        const moved = Core.navigateSpatial(cmd.key);
        if (!moved) {
          if (cmd.key === "down") {
            window.scrollBy({ top: 420, behavior: "smooth" });
            return true;
          }
          if (cmd.key === "up") {
            window.scrollBy({ top: -420, behavior: "smooth" });
            return true;
          }
        }
        return moved;
      }
    }

    if (cmd.type === "search" && cmd.text) {
      return runSearch(cmd.text);
    }
    return false;
  });

  setInterval(() => {
    const v = Core.findPrimaryVideo();
    Core.postToNative("telemetry", {
      scene: "web.generic",
      telemetry: {
        title: document.title || location.hostname,
        duration: v?.duration || 0,
        currentTime: v?.currentTime || 0,
        paused: v ? v.paused : true,
        playbackRate: v ? v.playbackRate : 1.0,
        fullscreen: isForcedCinema
      }
    });
  }, 800);
})();
