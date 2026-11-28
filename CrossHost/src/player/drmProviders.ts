import type { Cookie } from "electron";
import type { DrmAuthStatus, DrmMediaRequest } from "../types";

export interface DrmKernelScripts {
  superPlayerUrl: string;
  demuxKernelUrl: string;
  hlsKernelUrl: string;
  loginCoreUrl: string;
}

/**
 * 标准版权视频平台 DRM 内核适配器契约（宿主侧）：
 * 任何存在商业 DRM 加密或平台私有签名校验的版权影视源，均在此注册独立同源壳页面，
 * 在不加载平台杂乱网页 DOM 的前提下完成官方内核解码、Cookie 鉴权与统一控制指令桥接。
 */
export interface DrmProviderSpec {
  id: string;
  displayName: string;
  origin: string;
  cookieDomains: string[];
  authCookieNames: string[];
  resolveScripts?: () => Promise<Partial<DrmKernelScripts>>;
  evaluateAuthCookies: (cookies: Cookie[]) => DrmAuthStatus;
  buildKernelHtml: (req: DrmMediaRequest, scripts?: Partial<DrmKernelScripts>) => string;
  buildAuthHtml: (scripts?: Partial<DrmKernelScripts>) => string;
}

const DEFAULT_QQ_SCRIPTS: DrmKernelScripts = {
  demuxKernelUrl: "https://vm.gtimg.cn/thumbplayer/core/1.72.0/demux2fmp4-kernel.js",
  hlsKernelUrl: "https://vm.gtimg.cn/thumbplayer/core/1.72.0/txhlsjs-kernel.js",
  superPlayerUrl: "https://vm.gtimg.cn/thumbplayer/superplayer/1.80.0/superplayer-txv-light.js",
  loginCoreUrl: "https://vfiles.gtimg.cn/tvideo_v1/script/play_optimize/txv.core.js"
};

let qqScriptsCache: { at: number; scripts: DrmKernelScripts } | null = null;
const SCRIPT_CACHE_TTL_MS = 6 * 3600 * 1000;

async function resolveQQVideoScripts(): Promise<DrmKernelScripts> {
  if (qqScriptsCache && Date.now() - qqScriptsCache.at < SCRIPT_CACHE_TTL_MS) {
    return qqScriptsCache.scripts;
  }
  const resolved: DrmKernelScripts = { ...DEFAULT_QQ_SCRIPTS };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch("https://v.qq.com/x/cover/mzc00200p51jpn7.html", {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (res.ok) {
      const html = await res.text();
      const spMatch = html.match(/((?:https?:)?\/\/vm\.gtimg\.cn\/thumbplayer\/superplayer\/[^"'\s<>]+\.js)/i);
      const dmMatch = html.match(/((?:https?:)?\/\/vm\.gtimg\.cn\/thumbplayer\/core\/[^"'\s<>]*demux2fmp4[^"'\s<>]*\.js)/i);
      const hlsMatch = html.match(/((?:https?:)?\/\/vm\.gtimg\.cn\/thumbplayer\/core\/[^"'\s<>]*txhlsjs[^"'\s<>]*\.js)/i);
      if (spMatch?.[1]) resolved.superPlayerUrl = spMatch[1].startsWith("//") ? `https:${spMatch[1]}` : spMatch[1];
      if (dmMatch?.[1]) resolved.demuxKernelUrl = dmMatch[1].startsWith("//") ? `https:${dmMatch[1]}` : dmMatch[1];
      if (hlsMatch?.[1]) resolved.hlsKernelUrl = hlsMatch[1].startsWith("//") ? `https:${hlsMatch[1]}` : hlsMatch[1];
    }
  } catch {
    /* keep verified default CDN URLs */
  }
  qqScriptsCache = { at: Date.now(), scripts: resolved };
  return resolved;
}

function cookieValue(cookies: Cookie[], name: string): string {
  return cookies.find((c) => c.name === name && c.value.trim())?.value.trim() || "";
}

function safeJson(val: unknown): string {
  return JSON.stringify(val).replace(/</g, "\\u003c");
}

function escapeHtmlAttr(val: string): string {
  return val.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const QQVIDEO_DRM_PROVIDER: DrmProviderSpec = {
  id: "qqvideo",
  displayName: "腾讯视频",
  origin: "https://v.qq.com",
  cookieDomains: ["qq.com", "v.qq.com", "video.qq.com"],
  authCookieNames: [
    "vqq_vusession",
    "vusession",
    "vqq_access_token",
    "vqq_refresh_token",
    "vqq_vuserid",
    "vqq_openid",
    "vqq_appid",
    "main_login"
  ],
  resolveScripts: resolveQQVideoScripts,
  evaluateAuthCookies(cookies) {
    const sessionToken = cookieValue(cookies, "vqq_vusession") || cookieValue(cookies, "vusession");
    const vuserid = cookieValue(cookies, "vqq_vuserid");
    const mainLogin = cookieValue(cookies, "main_login");
    const loggedIn = Boolean(sessionToken && (vuserid || sessionToken.length > 8));
    return {
      provider: "qqvideo",
      loggedIn,
      userId: vuserid || undefined,
      loginType: mainLogin || undefined,
      vipLabel: loggedIn ? "腾讯视频账号已授权" : undefined
    };
  },
  buildKernelHtml(req, scripts) {
    const s = { ...DEFAULT_QQ_SCRIPTS, ...scripts };
    const initCfgJson = safeJson({
      provider: "qqvideo",
      mediaId: req.mediaId,
      collectionId: req.collectionId || "",
      quality: req.quality || "fhd",
      startSeconds: Number.isFinite(req.startSeconds) ? Math.max(0, Number(req.startSeconds)) : 0
    });
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CoraOS DRM Underlay · QQVideo</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #000000 !important;
  }
  #player {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    background: #000000;
    overflow: hidden;
  }
  #player video {
    width: 100% !important;
    height: 100% !important;
    object-fit: contain !important;
    background: #000000 !important;
  }
  /* 隐藏官方内核残留控件与提示，播控完全由上层 @cora/sdk TVVideoPlayer 接管 */
  [class*="txp_ctrl"], [class*="txp-ctrl"], .txp_center_play, .txp_water_mark,
  .txp_context_menu, [class*="txp_popup"], [class*="txp_tips"], [class*="txp_loading"],
  [class*="txp_error"], .txp_poster, .txp_none, .txp_ad_container {
    display: none !important;
    opacity: 0 !important;
    pointer-events: none !important;
  }
</style>
</head>
<body>
<div id="player"></div>
<script src="${escapeHtmlAttr(s.demuxKernelUrl)}"></script>
<script src="${escapeHtmlAttr(s.hlsKernelUrl)}"></script>
<script src="${escapeHtmlAttr(s.superPlayerUrl)}"></script>
<script>
(function () {
  var Bridge = window.coraDrmKernel;
  var initialReq = ${initCfgJson};
  var sp = null;
  var activeReq = initialReq;
  var lastVidEl = null;
  var pendingSeekSec = 0;
  var endedSent = false;
  var errorMsg = null;

  var DEFN_LABELS = {
    sd: "流畅 270P",
    hd: "高清 480P",
    shd: "超清 720P",
    fhd: "蓝光 1080P",
    uhd: "臻彩 4K",
    hdr10: "HDR10",
    dolby: "杜比视界"
  };

  function findVideo() {
    var list = document.querySelectorAll("#player video, video");
    for (var i = 0; i < list.length; i++) {
      if (list[i].readyState > 0 || list[i].src || list[i].currentSrc) return list[i];
    }
    return list[0] || null;
  }

  function mapQualities() {
    try {
      var list = sp && sp.levelList;
      if (Array.isArray(list) && list.length > 0) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
          var item = list[i];
          var id = typeof item === "string" ? item : (item && (item.defn || item.id || item.name)) || "";
          if (!id) continue;
          var label = (item && (item.cname || item.name)) || DEFN_LABELS[id] || id.toUpperCase();
          out.push({ id: String(id), label: String(label), vipOnly: Boolean(item && item.vip) });
        }
        if (out.length > 0) return out;
      }
    } catch (e) {}
    return [
      { id: "sd", label: "流畅 270P" },
      { id: "hd", label: "高清 480P" },
      { id: "shd", label: "超清 720P" },
      { id: "fhd", label: "蓝光 1080P" }
    ];
  }

  function bindVideoEvents(v) {
    if (!v || v === lastVidEl) return;
    lastVidEl = v;
    v.muted = false;
    v.volume = 1;
    v.addEventListener("loadedmetadata", function () {
      errorMsg = null;
      endedSent = false;
      v.muted = false;
      if (pendingSeekSec > 3 && (!Number.isFinite(v.duration) || pendingSeekSec < v.duration - 8)) {
        try {
          if (sp && typeof sp.seek === "function") sp.seek(pendingSeekSec);
          else v.currentTime = pendingSeekSec;
        } catch (e) {}
        pendingSeekSec = 0;
      }
      pushTick();
    });
    v.addEventListener("canplay", function () {
      v.muted = false;
      if (v.paused) v.play().catch(function () {});
      pushTick();
    });
    v.addEventListener("play", pushTick);
    v.addEventListener("pause", pushTick);
    v.addEventListener("seeking", pushTick);
    v.addEventListener("seeked", pushTick);
    v.addEventListener("waiting", pushTick);
    v.addEventListener("playing", function () {
      errorMsg = null;
      pushTick();
    });
    v.addEventListener("ended", function () {
      endedSent = true;
      pushTick();
    });
  }

  function pushTick() {
    if (!Bridge || typeof Bridge.sendTick !== "function") return;
    var v = findVideo();
    if (v) bindVideoEvents(v);
    var cur = 0;
    var dur = 0;
    var rate = 1;
    var playing = false;
    var buffering = true;
    var activeQuality = (activeReq && activeReq.quality) || "fhd";
    var previewDur = 0;

    try {
      if (sp) {
        if (typeof sp.playtime === "number" && Number.isFinite(sp.playtime)) cur = sp.playtime;
        if (typeof sp.duration === "number" && Number.isFinite(sp.duration)) dur = sp.duration;
        if (typeof sp.level === "string" && sp.level) activeQuality = sp.level;
        if (typeof sp.previewDuration === "number" && sp.previewDuration > 0) previewDur = sp.previewDuration;
      }
    } catch (e) {}

    if (v) {
      if (Number.isFinite(v.currentTime) && v.currentTime > 0) cur = v.currentTime;
      if (Number.isFinite(v.duration) && v.duration > 0) dur = v.duration;
      if (Number.isFinite(v.playbackRate) && v.playbackRate > 0) rate = v.playbackRate;
      playing = !v.paused && !v.ended && v.readyState >= 2;
      buffering = v.readyState < 3 && !v.ended && !errorMsg;
      if (v.ended) endedSent = true;
    }

    Bridge.sendTick({
      isActive: true,
      provider: "qqvideo",
      mediaId: activeReq ? activeReq.mediaId : null,
      isPlaying: playing,
      isBuffering: buffering,
      currentTime: cur,
      duration: dur,
      playbackRate: rate,
      activeQuality: activeQuality,
      qualities: mapQualities(),
      isPreview: previewDur > 0,
      previewDurationSec: previewDur,
      ended: endedSent,
      error: errorMsg
    });
  }

  function ensurePlayer() {
    if (sp) return sp;
    if (!window.SuperPlayerExport || !window.SuperPlayerExport.default) {
      throw new Error("腾讯官方解码内核加载失败，请检查网络连接");
    }
    var SP = window.SuperPlayerExport.default;
    sp = new SP({
      container: "#player",
      autoplay: true,
      disablePoster: true,
      disableCtrlbar: true,
      disableErrorPage: true,
      disableTips: true,
      disableLoading: true,
      disableCtxMenu: true,
      disableWatermark: true,
      muted: false
    });
    if (typeof sp.on === "function") {
      sp.on("error", function (ev) {
        var msg = (ev && (ev.message || ev.msg || ev.code)) ? String(ev.message || ev.msg || ev.code) : "视频播放失败";
        errorMsg = "腾讯内核播放受限或加载失败 (" + msg + ")";
        pushTick();
      });
      sp.on("ended", function () {
        endedSent = true;
        pushTick();
      });
    }
    return sp;
  }

  function loadMedia(req) {
    activeReq = req || initialReq;
    endedSent = false;
    errorMsg = null;
    pendingSeekSec = Number(activeReq.startSeconds || 0) > 3 ? Number(activeReq.startSeconds) : 0;
    try {
      var player = ensurePlayer();
      player.play(
        {
          vid: activeReq.mediaId,
          cid: activeReq.collectionId || ""
        },
        {
          videoReqInfoParam: {
            defn: activeReq.quality || "fhd"
          },
          startTime: pendingSeekSec
        }
      );
      pushTick();
    } catch (err) {
      errorMsg = err && err.message ? err.message : String(err);
      pushTick();
    }
  }

  if (Bridge && typeof Bridge.onCommand === "function") {
    Bridge.onCommand(function (cmd) {
      if (!cmd || !cmd.action) return;
      var v = findVideo();
      switch (cmd.action) {
        case "load":
          loadMedia(cmd.req);
          break;
        case "togglePlay":
          if (v) {
            if (v.paused) {
              v.muted = false;
              v.play().catch(function () {});
            } else {
              v.pause();
            }
          } else if (sp) {
            if (sp.play) sp.play();
          }
          pushTick();
          break;
        case "play":
          if (v) {
            v.muted = false;
            v.play().catch(function () {});
          }
          pushTick();
          break;
        case "pause":
          if (v) v.pause();
          else if (sp && typeof sp.pause === "function") sp.pause();
          pushTick();
          break;
        case "seek":
          if (typeof cmd.time === "number" && Number.isFinite(cmd.time)) {
            var target = Math.max(0, cmd.time);
            if (sp && typeof sp.seek === "function") {
              try { sp.seek(target); } catch (e) {}
            }
            if (v && Number.isFinite(v.duration)) {
              v.currentTime = Math.min(v.duration, target);
            }
          }
          pushTick();
          break;
        case "seekDelta":
          if (typeof cmd.delta === "number" && Number.isFinite(cmd.delta)) {
            var base = v && Number.isFinite(v.currentTime) ? v.currentTime : (sp && typeof sp.playtime === "number" ? sp.playtime : 0);
            var maxDur = v && Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 86400;
            var nextT = Math.max(0, Math.min(maxDur, base + cmd.delta));
            if (sp && typeof sp.seek === "function") {
              try { sp.seek(nextT); } catch (e) {}
            }
            if (v) v.currentTime = nextT;
          }
          pushTick();
          break;
        case "setRate":
          if (typeof cmd.rate === "number" && Number.isFinite(cmd.rate) && cmd.rate > 0) {
            if (sp && typeof sp.setPlaybackRate === "function") {
              try { sp.setPlaybackRate(cmd.rate); } catch (e) {}
            }
            if (v) v.playbackRate = cmd.rate;
          }
          pushTick();
          break;
        case "setQuality":
          if (typeof cmd.quality === "string" && cmd.quality) {
            activeReq = Object.assign({}, activeReq, { quality: cmd.quality });
            if (sp && typeof sp.setLevel === "function") {
              try { Promise.resolve(sp.setLevel(cmd.quality)).catch(function () {}); } catch (e) {}
            }
          }
          pushTick();
          break;
        case "stop":
          try {
            if (v) v.pause();
            if (sp && typeof sp.pause === "function") sp.pause();
            if (sp && typeof sp.destroy === "function") sp.destroy();
          } catch (e) {}
          sp = null;
          lastVidEl = null;
          break;
      }
    });
  }

  setInterval(pushTick, 250);
  loadMedia(initialReq);
})();
</script>
</body>
</html>`;
  },
  buildAuthHtml(scripts) {
    const s = { ...DEFAULT_QQ_SCRIPTS, ...scripts };
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>腾讯视频 VIP 账号授权 · CoraOS</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: radial-gradient(circle at 20% 15%, rgba(255, 138, 31, 0.16), transparent 46%),
      radial-gradient(circle at 80% 85%, rgba(30, 111, 255, 0.18), transparent 48%),
      #06070a;
    color: #f5f7fa;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif;
  }
  .cora-auth-header {
    position: fixed;
    top: 24px;
    left: 40px;
    right: 40px;
    z-index: 2147483647;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 22px;
    border-radius: 18px;
    background: rgba(18, 22, 32, 0.86);
    border: 1px solid rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(20px);
    -webkit-backdrop-filter: blur(20px);
  }
  .cora-auth-title {
    font-size: 18px;
    font-weight: 600;
  }
  .cora-auth-sub {
    font-size: 13px;
    color: rgba(245, 247, 250, 0.7);
    margin-top: 2px;
  }
  .cora-auth-close {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
    font-size: 15px;
    font-weight: 600;
    padding: 10px 20px;
    border-radius: 999px;
    cursor: pointer;
  }
  .cora-auth-close:hover {
    background: #ffffff;
    color: #0b0c10;
  }
  .cora-auth-status {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 18px;
    color: rgba(245, 247, 250, 0.72);
    pointer-events: none;
  }
</style>
</head>
<body>
<div class="cora-auth-header">
  <div>
    <div class="cora-auth-title">腾讯视频 VIP 扫码授权登录</div>
    <div class="cora-auth-sub">Cookie 仅保存在本地 CoraOS 安全会话，完成后自动返回原生剧集播控；按返回键 / Esc 关闭</div>
  </div>
  <button id="coraCloseBtn" class="cora-auth-close">取消并返回</button>
</div>
<div id="coraAuthHint" class="cora-auth-status">正在呼出腾讯官方扫码登录窗口…</div>
<script src="${escapeHtmlAttr(s.loginCoreUrl)}" crossorigin="anonymous"></script>
<script>
(function () {
  var Bridge = window.coraDrmKernel;
  var closeBtn = document.getElementById("coraCloseBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", function () {
      if (Bridge) Bridge.sendAuthEvent({ type: "close" });
    });
  }
  window.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" || ev.key === "Backspace") {
      ev.preventDefault();
      if (Bridge) Bridge.sendAuthEvent({ type: "close" });
    }
  });

  var opened = false;
  var tries = 0;
  function tryOpenLogin() {
    tries += 1;
    var loginApi = window.txv && window.txv.login;
    if (!loginApi) {
      if (tries < 60) {
        setTimeout(tryOpenLogin, 150);
      } else {
        var hint = document.getElementById("coraAuthHint");
        if (hint) hint.textContent = "未能加载腾讯登录组件，请检查网络或按返回键重试。";
      }
      return;
    }
    if (opened) return;
    opened = true;
    var hintEl = document.getElementById("coraAuthHint");
    if (hintEl) hintEl.style.display = "none";

    if (typeof loginApi.isLogin === "function" && loginApi.isLogin()) {
      if (Bridge) {
        Bridge.sendAuthEvent({
          type: "logged_in",
          info: typeof loginApi.getLoginInfo === "function" ? loginApi.getLoginInfo() : null
        });
      }
      return;
    }
    if (typeof loginApi.addLoginCallback === "function") {
      loginApi.addLoginCallback(function () {
        if (Bridge) {
          Bridge.sendAuthEvent({
            type: "logged_in",
            info: typeof loginApi.getLoginInfo === "function" ? loginApi.getLoginInfo() : null
          });
        }
      });
    }
    if (typeof loginApi.addCloseLoginCallback === "function") {
      loginApi.addCloseLoginCallback(function () {
        setTimeout(function () {
          if (typeof loginApi.isLogin === "function" && loginApi.isLogin()) return;
          if (Bridge) Bridge.sendAuthEvent({ type: "close" });
        }, 250);
      });
    }
    if (typeof loginApi.openLogin === "function") {
      loginApi.openLogin({ showPhoneLoginEntry: true });
    }
  }
  tryOpenLogin();
})();
</script>
</body>
</html>`;
  }
};

const registry = new Map<string, DrmProviderSpec>([[QQVIDEO_DRM_PROVIDER.id, QQVIDEO_DRM_PROVIDER]]);

export function registerDrmProvider(spec: DrmProviderSpec): void {
  registry.set(spec.id, spec);
}

export function getDrmProvider(providerId: string): DrmProviderSpec | undefined {
  return registry.get(providerId);
}

export function listDrmProviders(): DrmProviderSpec[] {
  return Array.from(registry.values());
}
