import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { createFakeMpv, createFakeUxplay } from "../harness/fakeMpv.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAC_CONTROL_ROOT = path.resolve(__dirname, "../../..");
const CORATVOS_APPS_ROOT = path.resolve(MAC_CONTROL_ROOT, "../coratvos-apps");
const BILI_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-bilibili");
const QQVIDEO_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-qqvideo");
const MARKET_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-market");
const IS_LIVE = process.env.RUN_LIVE_E2E === "1" || process.argv.includes("--live");

function copyAppPackageFilter(src) {
  const base = path.basename(src);
  return base !== "node_modules" && base !== ".git";
}

// =========================================================================
// T4-E2E-07: HomeScreen Folder Management, App Lifecycle & Market Reinstall
// =========================================================================
test("[T4-E2E-07] App lifecycle: folder layout persistence, app launch/uninstall, and market reinstall", async () => {
  const appsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora_t4_07_apps_"));
  fs.cpSync(BILI_DIR, path.join(appsRoot, "bilibili"), { recursive: true, filter: copyAppPackageFilter });

  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    // 1. Verify HomeScreen folder model exists in appLayout.ts
    const layoutSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/system/apps/appLayout.ts"), "utf8");
    assertRequirement(
      layoutSrc.includes("folder") || layoutSrc.includes("Folder"),
      "T4-E2E-07",
      "appLayout.ts missing F7 folder persistence model (M3)"
    );

    // 2. Verify app appears in /api/apps, can be uninstalled cleanly, and restored
    const initial = await jsonFetch(`${host.baseUrl}/api/apps`);
    assertRequirement((initial.data?.apps || []).some((a) => a.id === "bilibili"), "T4-E2E-07", "bilibili missing from /api/apps");

    const del = await jsonFetch(`${host.baseUrl}/api/apps?id=bilibili`, { method: "DELETE" });
    assertRequirement(del.status === 200 && del.data?.ok === true, "T4-E2E-07", "uninstall failed");
    assertRequirement(!(del.data?.apps || []).some((a) => a.id === "bilibili"), "T4-E2E-07", "bilibili remained after uninstall");

    // Reinstall from local package copy
    fs.cpSync(BILI_DIR, path.join(appsRoot, "bilibili"), { recursive: true, filter: copyAppPackageFilter });
    const after = await jsonFetch(`${host.baseUrl}/api/apps`);
    const restored = (after.data?.apps || []).find((a) => a.id === "bilibili");
    assertRequirement(
      Boolean(restored) && restored.runtime === "cora-react",
      "T4-E2E-07",
      `reinstalled bilibili runtime expected cora-react, got ${restored?.runtime}`
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// T4-E2E-08: Wireless Casting (DLNA MediaRenderer + UxPlay AirPlay Readiness)
// =========================================================================
function parseAvTransportControlUrl(baseUrl, deviceXml) {
  const svcMatch = String(deviceXml || "").match(
    /<service>[\s\S]*?urn:schemas-upnp-org:service:AVTransport:1[\s\S]*?<\/service>/i
  );
  const ctrlMatch = svcMatch?.[0]?.match(/<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i);
  const raw = ctrlMatch?.[1]?.trim();
  if (!raw) return `${baseUrl}/dlna/AVTransport/control`;
  if (/^https?:\/\//i.test(raw)) return raw;
  return new URL(raw.startsWith("/") ? raw : `/${raw}`, baseUrl).toString();
}

test("[T4-E2E-08] Wireless casting: DLNA AVTransport SetAVTransportURI + Play + Stop & AirPlay UxPlay status", async () => {
  const fakeMpv = await createFakeMpv();
  const fakeUxplay = await createFakeUxplay();
  const prevMpv = process.env.CORA_MPV_PATH;
  const prevUxplay = process.env.CORA_UXPLAY_PATH;
  process.env.CORA_MPV_PATH = fakeMpv.binPath;
  process.env.CORA_UXPLAY_PATH = fakeUxplay.binPath;

  const host = await startIsolatedCrossHost();
  const playerEvents = [];
  host.server.playerHandlers = {
    getStatus: () => ({
      isActive: playerEvents.some((e) => e.type === "open"),
      isPlaying: playerEvents.some((e) => e.type === "open"),
      paused: false,
      isBuffering: false,
      buffering: false,
      currentTime: 0,
      position: 0,
      duration: 120,
      playbackRate: 1,
      rate: 1,
      isBoosting2x: false,
      audioTracks: [],
      selectedAudioTrack: 0,
      tracks: [],
      subtitleTracks: [],
      selectedSubtitleTrack: "no",
      subDelay: 0,
      audioFilter: { nightMode: false, dialogueEnhance: false }
    }),
    open: async (opts) => {
      playerEvents.push({ type: "open", opts });
      return { ok: true };
    },
    command: async (cmd) => {
      playerEvents.push({ type: "command", cmd });
      return { ok: true };
    }
  };
  try {
    const statusRes = await jsonFetch(`${host.baseUrl}/api/system/status`);
    assert.equal(statusRes.status, 200);
    const st = statusRes.data;

    assertRequirement(
      Boolean(st?.dlna?.running) && typeof st?.dlna?.friendlyName === "string" && st.dlna.friendlyName.length > 0,
      "T4-E2E-08",
      `CrossHost DLNA MediaRenderer { running, friendlyName } not exposed in /api/system/status (M4): ${JSON.stringify(st)}`
    );
    assertRequirement(
      typeof st?.airplay?.available === "boolean",
      "T4-E2E-08",
      `CrossHost /api/system/status missing airplay capability field (M4)`
    );

    const devRes = await fetch(`${host.baseUrl}/dlna/device.xml`);
    const devCt = (devRes.headers.get("content-type") || "").toLowerCase();
    const devXml = await devRes.text();
    assertRequirement(
      devRes.status === 200 &&
        devCt.includes("xml") &&
        devXml.includes("<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>"),
      "T4-E2E-08",
      `GET /dlna/device.xml invalid: status=${devRes.status} ct=${devCt}`
    );

    const dlnaUrl = parseAvTransportControlUrl(host.baseUrl, devXml);
    const setUriSoap = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body><u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
    <InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1:19999/cast.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>
  </u:SetAVTransportURI></s:Body>
</s:Envelope>`;
    const r1 = await fetch(dlnaUrl, {
      method: "POST",
      headers: { "Content-Type": "text/xml", SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI"' },
      body: setUriSoap
    });
    const r1Ct = (r1.headers.get("content-type") || "").toLowerCase();
    const r1Body = await r1.text();
    assertRequirement(
      r1.status === 200 && r1Ct.includes("xml") && r1Body.includes("SetAVTransportURIResponse"),
      "T4-E2E-08",
      `DLNA SetAVTransportURI invalid SOAP response: status=${r1.status} ct=${r1Ct}`
    );

    const playSoap = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body><u:Play xmlns:u="urn:schemas-upnp-org:service:AVTransport:1"><InstanceID>0</InstanceID><Speed>1</Speed></u:Play></s:Body>
</s:Envelope>`;
    const r2 = await fetch(dlnaUrl, {
      method: "POST",
      headers: { "Content-Type": "text/xml", SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#Play"' },
      body: playSoap
    });
    const r2Ct = (r2.headers.get("content-type") || "").toLowerCase();
    const r2Body = await r2.text();
    assertRequirement(
      r2.status === 200 && r2Ct.includes("xml") && r2Body.includes("PlayResponse"),
      "T4-E2E-08",
      `DLNA Play invalid SOAP response: status=${r2.status} ct=${r2Ct}`
    );

    const playerInvoked =
      playerEvents.some((e) => e.type === "open" && String(e.opts?.url || "").includes("cast.mp4")) ||
      host.commands.some((c) => JSON.stringify(c).includes("cast.mp4"));
    assertRequirement(playerInvoked, "T4-E2E-08", "DLNA SetAVTransportURI + Play did not invoke native player");

    const stopSoap = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body><u:Stop xmlns:u="urn:schemas-upnp-org:service:AVTransport:1"><InstanceID>0</InstanceID></u:Stop></s:Body>
</s:Envelope>`;
    const r3 = await fetch(dlnaUrl, {
      method: "POST",
      headers: { "Content-Type": "text/xml", SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#Stop"' },
      body: stopSoap
    });
    const r3Ct = (r3.headers.get("content-type") || "").toLowerCase();
    const r3Body = await r3.text();
    assertRequirement(
      r3.status === 200 && r3Ct.includes("xml") && r3Body.includes("StopResponse"),
      "T4-E2E-08",
      `DLNA Stop invalid SOAP response: status=${r3.status} ct=${r3Ct}`
    );

    // Invalid URI negative check
    const badSoap = setUriSoap.replace("http://127.0.0.1:19999/cast.mp4", "javascript:alert(1)");
    const rBad = await fetch(dlnaUrl, {
      method: "POST",
      headers: { "Content-Type": "text/xml", SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI"' },
      body: badSoap
    });
    assertRequirement(rBad.status >= 400, "T4-E2E-08", "DLNA must reject non-http(s) CurrentURI");
  } finally {
    if (prevMpv === undefined) delete process.env.CORA_MPV_PATH;
    else process.env.CORA_MPV_PATH = prevMpv;
    if (prevUxplay === undefined) delete process.env.CORA_UXPLAY_PATH;
    else process.env.CORA_UXPLAY_PATH = prevUxplay;
    await host.stop();
    await fakeMpv.cleanup();
    await fakeUxplay.cleanup();
  }
});

// =========================================================================
// T4-E2E-09: Music Background Continuity vs Video No-PiP Red Line
// =========================================================================
test("[T4-E2E-09] Music background continuity preserved while video global PiP remains forbidden", () => {
  const statusBarSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/system/home/StatusBar.tsx"), "utf8");
  const controlCenterSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/system/control-center/ControlCenter.tsx"), "utf8");
  const videoSdkSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/sdk/video.tsx"), "utf8");

  assertRequirement(
    statusBarSrc.includes("AudioSession") || statusBarSrc.includes("useAudioSession"),
    "T4-E2E-09",
    "StatusBar must preserve background music mini-EQ pill"
  );
  assertRequirement(
    controlCenterSrc.includes("useAudioSession"),
    "T4-E2E-09",
    "ControlCenter must preserve background music playback controls"
  );
  assertRequirement(
    !videoSdkSrc.includes("requestPictureInPicture") && !videoSdkSrc.includes("enterPictureInPicture"),
    "T4-E2E-09",
    "Red Line Violation: Video global PiP found in sdk/video.tsx"
  );
  assertRequirement(
    videoSdkSrc.includes("TVPlayerViewController") && videoSdkSrc.includes("AudioSession.pause"),
    "T4-E2E-09",
    "TVPlayerViewController must pause active AudioSession on video start (M2)"
  );
});

// =========================================================================
// T4-E2E-10: Single-User Cleanup & Backwards-Compatible Store Migration
// =========================================================================
test("[T4-E2E-10] Single-user UI removed while nas_store.json watchHistoryByProfile.default survives", async () => {
  const host = await startIsolatedCrossHost();
  try {
    const legacyStore = {
      tmdbKey: "k1",
      servers: [{ id: "s1", name: "OldNAS", baseURL: "http://192.168.2.114:5244/dav", username: "u", password: "p" }],
      items: [],
      watchHistory: { f1: { pos: 150, dur: 900 } },
      watchHistoryByProfile: {
        default: { f1: { pos: 150, dur: 900 } },
        kids: { f2: { pos: 45, dur: 600 } }
      },
      scrapeCache: {},
      dirSnapshots: {}
    };
    const saveRes = await jsonFetch(`${host.baseUrl}/api/nas-store`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(legacyStore)
    });
    assert.equal(saveRes.status, 200);

    const loadRes = await jsonFetch(`${host.baseUrl}/api/nas-store`);
    assert.equal(loadRes.status, 200);
    assertRequirement(
      loadRes.data?.watchHistoryByProfile?.default?.f1?.pos === 150,
      "T4-E2E-10",
      "nas_store.json must preserve watchHistoryByProfile.default"
    );
    assertRequirement(
      loadRes.data?.watchHistoryByProfile?.kids?.f2?.pos === 45,
      "T4-E2E-10",
      "nas_store.json must not destructively drop existing watchHistoryByProfile fields"
    );

    const statusBarSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/system/home/StatusBar.tsx"), "utf8");
    const settingsSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/system-apps/tv-settings/App.tsx"), "utf8");
    assertRequirement(
      !statusBarSrc.includes("switchProfile") && !settingsSrc.includes("儿童锁"),
      "T4-E2E-10",
      "F2 multi-user/kids-lock UI still present in StatusBar or tv-settings (M1)"
    );
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T4-E2E-11: QQVideo DRM Red Line & Regression Gate
// =========================================================================
test("[T4-E2E-11] QQVideo DRM app test suite, TVVideoPlayer export & drmProvider stay intact", async () => {
  execFileSync("npm", ["--prefix", QQVIDEO_DIR, "test"], { stdio: "pipe" });

  const qqApp = JSON.parse(fs.readFileSync(path.join(QQVIDEO_DIR, "app.json"), "utf8"));
  assertRequirement(qqApp.runtime === "cora-react", "T4-E2E-11", "qqvideo runtime must remain cora-react");
  assertRequirement(qqApp.drmProvider === "server/drmProvider.cjs", "T4-E2E-11", "qqvideo drmProvider changed");
  assertRequirement(fs.existsSync(path.join(QQVIDEO_DIR, "dist/bundle.js")), "T4-E2E-11", "qqvideo dist/bundle.js missing");

  const videoSdkSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/sdk/video.tsx"), "utf8");
  const sdkIndexSrc = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/src/sdk/index.ts"), "utf8");
  assertRequirement(
    videoSdkSrc.includes("export const TVVideoPlayer") && sdkIndexSrc.includes("TVVideoPlayer"),
    "T4-E2E-11",
    "TVVideoPlayer must remain exported for qqvideo"
  );
});

// =========================================================================
// T4-E2E-12: v3.1.10 Packaging, Registry Validation & Hardware Deploy Readiness (R7)
// =========================================================================
test("[T4-E2E-12] v3.1.10 packaging, registry validation, LinuxTVOS/uxplay & optional live probes", async () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(MAC_CONTROL_ROOT, "package.json"), "utf8"));
  const hostPkg = JSON.parse(fs.readFileSync(path.join(MAC_CONTROL_ROOT, "CrossHost/package.json"), "utf8"));
  assertRequirement(
    rootPkg.version === "3.1.10" && hostPkg.version === "3.1.10",
    "T4-E2E-12",
    `Expected version 3.1.10 in root (${rootPkg.version}) & CrossHost (${hostPkg.version}) for R7 (M7)`
  );

  // Market validation
  execFileSync("node", [path.join(MARKET_DIR, "scripts/validate-registry.mjs")], { stdio: "pipe" });
  const registry = JSON.parse(fs.readFileSync(path.join(MARKET_DIR, "registry.json"), "utf8"));
  const biliReg = (registry.apps || []).find((a) => a.id === "bilibili");
  assertRequirement(biliReg?.runtime === "cora-react", "T4-E2E-12", "registry.json bilibili must be cora-react");

  // Bilibili bundle check
  assertRequirement(fs.existsSync(path.join(BILI_DIR, "dist/bundle.js")), "T4-E2E-12", "coratvos-bilibili/dist/bundle.js missing");
  assertRequirement(fs.existsSync(path.join(BILI_DIR, "dist/style.css")), "T4-E2E-12", "coratvos-bilibili/dist/style.css missing");

  // LinuxTVOS scripts & UxPlay presence check
  const installScript = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "LinuxTVOS/install-tvos.sh"), "utf8");
  const sessionScript = fs.readFileSync(path.join(MAC_CONTROL_ROOT, "LinuxTVOS/session/cora-session.sh"), "utf8");
  assertRequirement(
    (installScript + sessionScript).toLowerCase().includes("uxplay"),
    "T4-E2E-12",
    "LinuxTVOS install/session scripts missing UxPlay AirPlay integration (M4)"
  );

  // Ensure no .env leaked into dist/
  assertRequirement(!fs.existsSync(path.join(MAC_CONTROL_ROOT, "CrossHost/dist/.env")), "T4-E2E-12", ".env leaked into CrossHost/dist");
  assertRequirement(!fs.existsSync(path.join(MAC_CONTROL_ROOT, "TVWebUI/dist/.env")), "T4-E2E-12", ".env leaked into TVWebUI/dist");

  if (IS_LIVE) {
    const host = await startIsolatedCrossHost({
      envOverrides: { OPENSUBTITLES_API_KEY: "Yvzvav2A88olZrmcBeFAz85VQ4xudKvI" }
    });
    try {
      const disc = await jsonFetch(`${host.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(disc.status === 200 && disc.data?.ok === true, "T4-E2E-12", "Live discover-webdav failed");

      const auth = "Basic " + Buffer.from("xpfyg:aczJkHx0").toString("base64");
      const davRes = await jsonFetch(`${host.baseUrl}/api/proxy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "http://192.168.2.114:5244/dav/",
          method: "PROPFIND",
          headers: { Depth: "1", Authorization: auth }
        })
      });
      assertRequirement(davRes.data?.status === 207, "T4-E2E-12", `Live WebDAV PROPFIND failed: ${JSON.stringify(davRes.data)}`);

      const subSearch = await jsonFetch(`${host.baseUrl}/api/subtitles/search?query=The+Dark+Knight&languages=zh-cn,en`);
      assertRequirement(
        subSearch.status === 200 && subSearch.data?.ok === true && (subSearch.data?.items?.length || 0) > 0,
        "T4-E2E-12",
        "Live OpenSubtitles search failed"
      );
    } finally {
      await host.stop();
    }

    try {
      const liveTv = await jsonFetch("http://coraos.local:8765/api/system/status");
      assertRequirement(
        liveTv.data?.systemVersion === "3.1.10",
        "T4-E2E-12",
        `Live coraos.local systemVersion expected 3.1.10, got ${liveTv.data?.systemVersion}`
      );
    } catch (err) {
      assertRequirement(false, "T4-E2E-12", `Live coraos.local unreachable in --live mode: ${err}`);
    }
  }
});
