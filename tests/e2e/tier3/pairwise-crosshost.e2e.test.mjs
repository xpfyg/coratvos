import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { getLanIpv4, startMockOpenSubtitles, startMockWebDav } from "../harness/mockServers.mjs";
import { createFakeMpv } from "../harness/fakeMpv.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAC_CONTROL_ROOT = path.resolve(__dirname, "../../..");
const CORATVOS_APPS_ROOT = path.resolve(MAC_CONTROL_ROOT, "../coratvos-apps");
const BILI_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-bilibili");
const QQVIDEO_DIR = path.join(CORATVOS_APPS_ROOT, "coratvos-qqvideo");

// =========================================================================
// T3-PW-08: F13 (WebDAV LAN Discovery) × F18 (NAS Cinema Proxy PROPFIND)
// =========================================================================
test("[T3-PW-08] F13 x F18: LAN WebDAV discovery feeds CrossHost /api/proxy PROPFIND", async () => {
  const lanIp = getLanIpv4();
  assertRequirement(Boolean(lanIp), "T3-PW-08", "No non-loopback LAN IPv4 interface available for proxy test");

  const dav = await startMockWebDav({
    bindHost: lanIp,
    port: 0,
    username: "xpfyg",
    password: "aczJkHx0"
  });

  const host = await startIsolatedCrossHost();
  host.server.discoverWebdavHandler = async () => [
    {
      name: "MockAList",
      host: lanIp,
      port: dav.port,
      path: "/dav",
      url: `http://${lanIp}:${dav.port}/dav`,
      protocol: "http",
      vendorHint: "AList",
      source: "probe"
    }
  ];
  try {
    const disc = await jsonFetch(`${host.baseUrl}/api/nas/discover-webdav`);
    assertRequirement(
      disc.status === 200 && disc.data?.ok === true && Array.isArray(disc.data?.services),
      "T3-PW-08",
      `GET /api/nas/discover-webdav not implemented or returned ${disc.status}`
    );

    const matchedSvc = disc.data.services.find((s) => s.host === lanIp && Number(s.port) === dav.port);
    assertRequirement(
      Boolean(matchedSvc),
      "T3-PW-08",
      `Expected discovered mock WebDAV at ${lanIp}:${dav.port}, got: ${JSON.stringify(disc.data.services)}`
    );
    const discoveredUrl = String(matchedSvc.url);

    const auth = "Basic " + Buffer.from("xpfyg:aczJkHx0").toString("base64");
    const prop = await jsonFetch(`${host.baseUrl}/api/proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: discoveredUrl.endsWith("/") ? discoveredUrl : `${discoveredUrl}/`,
        method: "PROPFIND",
        headers: { Depth: "1", Authorization: auth }
      })
    });
    assertRequirement(
      prop.status === 200 && prop.data?.status === 207 && String(prop.data?.body).includes("Movies"),
      "T3-PW-08",
      `CrossHost /api/proxy PROPFIND failed: ${JSON.stringify(prop.data)}`
    );
  } finally {
    await host.stop();
    await dav.stop();
  }
});

// =========================================================================
// T3-PW-09: F14 (OpenSubtitles Proxy) × F12 (<TVPlayerViewController /> Subtitle Mount)
// =========================================================================
test("[T3-PW-09] F14 x F12: OpenSubtitles search -> download produces local .srt path for player mount", async () => {
  const mockSub = await startMockOpenSubtitles();
  const mockBaseV1 = `${mockSub.baseUrl}/api/v1`;
  const host = await startIsolatedCrossHost({
    envOverrides: {
      OPENSUBTITLES_API_KEY: "test_os_key_pw09",
      CORA_OPENSUBTITLES_BASE_URL: mockBaseV1
    }
  });
  host.server.openSubtitlesBaseUrl = mockBaseV1;
  try {
    const search = await jsonFetch(
      `${host.baseUrl}/api/subtitles/search?query=The+Dark+Knight&languages=zh-cn,en`,
      { headers: { "X-OpenSubtitles-Api-Key": "test_os_key_pw09" } }
    );
    assertRequirement(
      search.status === 200 && search.data?.ok === true && Array.isArray(search.data?.items) && search.data.items.length > 0,
      "T3-PW-09",
      `GET /api/subtitles/search failed: status=${search.status} body=${JSON.stringify(search.data)}`
    );

    const first = search.data.items[0];
    const dl = await jsonFetch(`${host.baseUrl}/api/subtitles/download`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-OpenSubtitles-Api-Key": "test_os_key_pw09"
      },
      body: JSON.stringify({ fileId: first.fileId, fileName: first.fileName })
    });
    assertRequirement(
      dl.status === 200 && dl.data?.ok === true && typeof dl.data?.localPath === "string" && fs.existsSync(dl.data.localPath),
      "T3-PW-09",
      `POST /api/subtitles/download must cache local subtitle file: ${JSON.stringify(dl.data)}`
    );
  } finally {
    await host.stop();
    await mockSub.stop();
  }
});

// =========================================================================
// T3-PW-10: F11 (mpvEngine audioUrl + headers) × F20 (Bilibili playUrl RPC)
// =========================================================================
test("[T3-PW-10] F11 x F20: Bilibili playUrl DASH payload drives MpvEngine --audio-file & --http-header-fields", async () => {
  const appsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora_pw10_apps_"));
  fs.symlinkSync(BILI_DIR, path.join(appsRoot, "coratvos-bilibili"), "dir");
  const fakeMpv = await createFakeMpv();
  const prevMpvEnv = process.env.CORA_MPV_PATH;
  process.env.CORA_MPV_PATH = fakeMpv.binPath;

  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    await jsonFetch(`${host.baseUrl}/api/apps`);
    host.server.pluginHost.setElectronBridge({
      sessionFetch: async (url) => {
        const u = new URL(String(url));
        if (u.pathname === "/x/web-interface/nav") {
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                wbi_img: {
                  img_url: "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                  sub_url: "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png"
                }
              }
            })
          );
        }
        if (u.pathname === "/x/frontend/finger/spi") {
          return new Response(JSON.stringify({ code: 0, data: { b_3: "B3", b_4: "B4" } }));
        }
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              timelength: 120000,
              dash: {
                duration: 120,
                video: [{ id: 120, baseUrl: "https://upos.bilivideo.com/pw10-video.m4s", codecs: "hev1" }],
                audio: [{ id: 30280, baseUrl: "https://upos.bilivideo.com/pw10-audio.m4s", codecs: "mp4a" }]
              }
            }
          })
        );
      },
      cookies: { get: async () => [], set: async () => {}, remove: async () => {}, flushStore: async () => {} }
    });

    const rpc = await jsonFetch(`${host.baseUrl}/api/app-rpc/bilibili`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ operation: "playUrl", params: { bvid: "BV1PW10", cid: 12345, qn: 120, fnval: 4048 } })
    });
    assertRequirement(
      rpc.data?.ok === true && rpc.data?.videoUrl && rpc.data?.audioUrl,
      "T3-PW-10",
      `Bilibili playUrl RPC did not return DASH streams: ${JSON.stringify(rpc.data)}`
    );

    const mpvMod = await import(pathToFileURL(path.join(MAC_CONTROL_ROOT, "CrossHost/dist/player/mpvEngine.js")).href);
    const MpvEngine = mpvMod.MpvEngine;
    const engine = new MpvEngine(MAC_CONTROL_ROOT);
    await engine.open({
      url: rpc.data.videoUrl,
      audioUrl: rpc.data.audioUrl,
      headers: rpc.data.headers,
      startSeconds: 0
    });
    await new Promise((r) => setTimeout(r, 250));
    await engine.stop();

    const argsText = fs.existsSync(fakeMpv.argsLogPath) ? fs.readFileSync(fakeMpv.argsLogPath, "utf8") : "";
    assertRequirement(
      argsText.includes("--audio-file=") && argsText.includes("pw10-audio.m4s"),
      "T3-PW-10",
      `MpvEngine did not pass --audio-file for DASH audioUrl: ${argsText}`
    );
    const args = argsText ? JSON.parse(argsText) : [];
    const hasReferer = args.some(
      (a) =>
        (a.startsWith("--referrer=") && a.includes("https://www.bilibili.com/")) ||
        ((a.startsWith("--http-header-fields=") || a.startsWith("--http-header-fields-append=")) &&
          /referer/i.test(a) &&
          a.includes("https://www.bilibili.com/"))
    );
    const hasUserAgent = args.some(
      (a) =>
        (a.startsWith("--user-agent=") && a.length > "--user-agent=".length) ||
        ((a.startsWith("--http-header-fields=") || a.startsWith("--http-header-fields-append=")) &&
          /user-agent/i.test(a))
    );
    assertRequirement(
      hasReferer && hasUserAgent,
      "T3-PW-10",
      `MpvEngine did not pass Referer (https://www.bilibili.com/) and User-Agent via --referrer=/--user-agent= or --http-header-fields*: ${argsText}`
    );
  } finally {
    if (prevMpvEnv === undefined) delete process.env.CORA_MPV_PATH;
    else process.env.CORA_MPV_PATH = prevMpvEnv;
    await host.stop();
    await fakeMpv.cleanup();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// T3-PW-17: F7 (Uninstall App) × F19 (coratvos-market Reinstall)
// =========================================================================
test("[T3-PW-17] F7 x F19: uninstalling bilibili removes from /api/apps; local market reinstall restores cora-react", async () => {
  const appsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora_pw17_apps_"));
  const biliCopy = path.join(appsRoot, "bilibili");
  fs.cpSync(BILI_DIR, biliCopy, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== "node_modules" && base !== ".git";
    }
  });

  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const before = await jsonFetch(`${host.baseUrl}/api/apps`);
    assertRequirement(
      (before.data?.apps || []).some((a) => a.id === "bilibili"),
      "T3-PW-17",
      "bilibili must initially appear in /api/apps (requires cora-react dist/bundle.js or valid manifest)"
    );

    const del = await jsonFetch(`${host.baseUrl}/api/apps?id=bilibili`, { method: "DELETE" });
    assertRequirement(del.status === 200 && del.data?.ok === true, "T3-PW-17", `DELETE /api/apps?id=bilibili failed: ${JSON.stringify(del.data)}`);
    assertRequirement(!(del.data?.apps || []).some((a) => a.id === "bilibili"), "T3-PW-17", "bilibili still listed after uninstall");

    const installRes = await jsonFetch(`${host.baseUrl}/api/market/install`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app: {
          id: "bilibili",
          name: "哔哩哔哩 TV",
          runtime: "cora-react",
          version: "1.3.0",
          gitUrl: BILI_DIR,
          branch: "main"
        }
      })
    });
    assertRequirement(
      installRes.status === 200 && installRes.data?.ok === true,
      "T3-PW-17",
      `POST /api/market/install failed: ${JSON.stringify(installRes.data)}`
    );
    const after = await jsonFetch(`${host.baseUrl}/api/apps`);
    const restored = (after.data?.apps || []).find((a) => a.id === "bilibili");
    assertRequirement(Boolean(restored) && restored.runtime === "cora-react", "T3-PW-17", "reinstalled bilibili must have runtime cora-react");
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// T3-PW-21: F4 (Red Line: QQVideo DRM) × F12 (<TVPlayerViewController />)
// =========================================================================
test("[T3-PW-21] F4 x F12: QQVideo DRM TVVideoPlayer & drmProvider remain intact alongside TVPlayerViewController", async () => {
  execFileSync("npm", ["--prefix", QQVIDEO_DIR, "test"], { stdio: "pipe" });

  const qqManifest = JSON.parse(fs.readFileSync(path.join(QQVIDEO_DIR, "app.json"), "utf8"));
  assertRequirement(qqManifest.drmProvider === "server/drmProvider.cjs", "T3-PW-21", "qqvideo drmProvider modified");
  assertRequirement(fs.existsSync(path.join(QQVIDEO_DIR, "server", "drmProvider.cjs")), "T3-PW-21", "qqvideo drmProvider.cjs missing");

  const appsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora_pw21_apps_"));
  fs.symlinkSync(QQVIDEO_DIR, path.join(appsRoot, "coratvos-qqvideo"), "dir");
  const host = await startIsolatedCrossHost({ extraAppsRoot: appsRoot });
  try {
    const apps = await jsonFetch(`${host.baseUrl}/api/apps`);
    const qq = (apps.data?.apps || []).find((a) => a.id === "qqvideo");
    assertRequirement(Boolean(qq) && qq.runtime === "cora-react", "T3-PW-21", "qqvideo failed to register in LocalControlServer");
    assertRequirement(
      Boolean(host.server.pluginHost.matchMediaProxy("v.qq.com")),
      "T3-PW-21",
      "qqvideo mediaProxy rule not loaded"
    );
  } finally {
    await host.stop();
    fs.rmSync(appsRoot, { recursive: true, force: true });
  }
});

// =========================================================================
// T3-PW-24: F10 (DLNA + UxPlay Casting) × F12 (System Player Invocation)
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

test("[T3-PW-24] F10 x F12: CrossHost DLNA AVTransport SOAP SetAVTransportURI + Play invokes native player", async () => {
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
    const statusPayload = statusRes.data;
    assertRequirement(
      Boolean(statusPayload?.dlna?.running) &&
        typeof statusPayload?.dlna?.friendlyName === "string" &&
        statusPayload.dlna.friendlyName.length > 0,
      "T3-PW-24",
      `CrossHost DLNA MediaRenderer { running, friendlyName } not exposed in /api/system/status (M4): ${JSON.stringify(statusPayload)}`
    );

    const devRes = await fetch(`${host.baseUrl}/dlna/device.xml`);
    const devCt = (devRes.headers.get("content-type") || "").toLowerCase();
    const devXml = await devRes.text();
    assertRequirement(
      devRes.status === 200 &&
        devCt.includes("xml") &&
        devXml.includes("<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>"),
      "T3-PW-24",
      `GET /dlna/device.xml invalid: status=${devRes.status} ct=${devCt}`
    );

    const avControlUrl = parseAvTransportControlUrl(host.baseUrl, devXml);
    const soapSetUri = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <CurrentURI>http://127.0.0.1:19999/cast.mp4</CurrentURI>
      <CurrentURIMetaData></CurrentURIMetaData>
    </u:SetAVTransportURI>
  </s:Body>
</s:Envelope>`;
    const setRes = await fetch(avControlUrl, {
      method: "POST",
      headers: {
        "Content-Type": 'text/xml; charset="utf-8"',
        SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#SetAVTransportURI"'
      },
      body: soapSetUri
    });
    const setCt = (setRes.headers.get("content-type") || "").toLowerCase();
    const setBody = await setRes.text();
    assertRequirement(
      setRes.status === 200 && setCt.includes("xml") && setBody.includes("SetAVTransportURIResponse"),
      "T3-PW-24",
      `DLNA SetAVTransportURI invalid SOAP response: status=${setRes.status} ct=${setCt}`
    );

    const soapPlay = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:Play xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <Speed>1</Speed>
    </u:Play>
  </s:Body>
</s:Envelope>`;
    const playRes = await fetch(avControlUrl, {
      method: "POST",
      headers: {
        "Content-Type": 'text/xml; charset="utf-8"',
        SOAPAction: '"urn:schemas-upnp-org:service:AVTransport:1#Play"'
      },
      body: soapPlay
    });
    const playCt = (playRes.headers.get("content-type") || "").toLowerCase();
    const playBody = await playRes.text();
    assertRequirement(
      playRes.status === 200 && playCt.includes("xml") && playBody.includes("PlayResponse"),
      "T3-PW-24",
      `DLNA Play invalid SOAP response: status=${playRes.status} ct=${playCt}`
    );

    const invoked =
      playerEvents.some((e) => e.type === "open" && String(e.opts?.url || "").includes("cast.mp4")) ||
      host.commands.some((c) => JSON.stringify(c).includes("cast.mp4"));
    assertRequirement(invoked, "T3-PW-24", "DLNA SetAVTransportURI + Play did not invoke native player");
  } finally {
    await host.stop();
  }
});
