(function () {
  if (window.__CORA_YTTV_LOADED__) return;
  window.__CORA_YTTV_LOADED__ = true;

  const Core = window.CoraCore || window.MacTVCore;
  if (!Core) return;

  function dispatchKey(key, keyCode) {
    const target = document.activeElement || document.body || document;
    const opts = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true };
    target.dispatchEvent(new KeyboardEvent("keydown", opts));
    target.dispatchEvent(new KeyboardEvent("keyup", opts));
  }

  Core.onCommand((cmd) => {
    if (cmd.type === "nav") {
      switch (cmd.key) {
        case "up": dispatchKey("ArrowUp", 38); return true;
        case "down": dispatchKey("ArrowDown", 40); return true;
        case "left": dispatchKey("ArrowLeft", 37); return true;
        case "right": dispatchKey("ArrowRight", 39); return true;
        case "select": dispatchKey("Enter", 13); return true;
        case "back": dispatchKey("Escape", 27); return true;
      }
    }
    return false;
  });

  setInterval(() => {
    const v = Core.findPrimaryVideo();
    Core.postToNative("telemetry", {
      scene: "youtube.tv",
      telemetry: {
        title: document.title || "YouTube TV",
        duration: v?.duration || 0,
        currentTime: v?.currentTime || 0,
        paused: v ? v.paused : true,
        playbackRate: v ? v.playbackRate : 1.0,
        fullscreen: true
      }
    });
  }, 800);
})();
