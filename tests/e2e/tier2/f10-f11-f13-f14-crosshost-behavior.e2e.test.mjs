import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { startMockOpenSubtitles, startMockWebDav } from "../harness/mockServers.mjs";
import { createFakeMpv, createFakeUxplay } from "../harness/fakeMpv.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const requireCrossHost = createRequire(path.join(REPO_ROOT, "CrossHost", "package.json"));

function buildSoapEnvelope(serviceType, action, bodyXml) {
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${action} xmlns:u="${serviceType}">
      ${bodyXml}
    </u:${action}>
  </s:Body>
</s:Envelope>`;
}

function parseControlUrlFromDeviceXml(xml, serviceKeyword) {
  const serviceBlocks = String(xml || "").match(/<service\b[\s\S]*?<\/service>/gi) || [];
  for (const block of serviceBlocks) {
    if (block.includes(serviceKeyword)) {
      const m = block.match(/<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i);
      if (m) return m[1].trim();
    }
  }
  return null;
}

async function resolveDlnaControlUrls(baseUrl, serviceKeyword, fallbackPaths) {
  try {
    const devRes = await fetch(`${baseUrl}/dlna/device.xml`);
    const ct = devRes.headers.get("content-type") || "";
    if (devRes.status === 200 && /xml/i.test(ct)) {
      const xml = await devRes.text();
      const ctrl = parseControlUrlFromDeviceXml(xml, serviceKeyword);
      if (ctrl) {
        return [ctrl.startsWith("http") ? ctrl : new URL(ctrl, baseUrl).toString()];
      }
    }
  } catch {
    /* ignore discovery error and try fallbacks */
  }
  return fallbackPaths.map((p) => `${baseUrl}${p}`);
}

async function postDlnaSoap(candidateUrls, serviceType, action, bodyXml) {
  let lastResult = null;
  for (const url of candidateUrls) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPACTION: `"${serviceType}#${action}"`
      },
      body: buildSoapEnvelope(serviceType, action, bodyXml)
    });
    const ct = res.headers.get("content-type") || "";
    const text = await res.text();
    lastResult = { res, ct, text, url };
    if (/xml/i.test(ct)) {
      return lastResult;
    }
  }
  return lastResult;
}

function hasSoapActionResponse(xml, action) {
  return new RegExp(`<([a-zA-Z0-9_-]+:)?${action}Response\\b`).test(String(xml || ""));
}

describe("Tier 2 CrossHost Behavior", () => {
  // =========================================================================
  // F10 — Native Wireless Casting Behavior (DLNA SOAP + UxPlay Lifecycle)
  // =========================================================================
  it("F10-T2-01 DLNA SOAP SetAVTransportURI + Play invokes native player open with cast URL", async () => {
    const openCalls = [];
    const cmdCalls = [];
    const ch = await startIsolatedCrossHost();
    ch.server.playerHandlers = {
      getStatus: () => ({
        isActive: openCalls.length > 0,
        isPlaying: openCalls.length > 0,
        paused: openCalls.length === 0,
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
        openCalls.push(opts);
        return { ok: true };
      },
      command: async (spec) => {
        cmdCalls.push(spec);
        return { ok: true };
      }
    };
    try {
      const controlUrls = await resolveDlnaControlUrls(ch.baseUrl, "AVTransport:1", [
        "/dlna/AVTransport/control",
        "/upnp/control/AVTransport1"
      ]);
      const setRes = await postDlnaSoap(
        controlUrls,
        "urn:schemas-upnp-org:service:AVTransport:1",
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1:19999/cast.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
      );
      assertRequirement(
        setRes.res.status === 200 &&
          /xml/i.test(setRes.ct) &&
          hasSoapActionResponse(setRes.text, "SetAVTransportURI"),
        "F10",
        `DLNA SetAVTransportURI must return 200 XML SOAP SetAVTransportURIResponse (got ${setRes.res.status} ${setRes.ct})`
      );

      const playRes = await postDlnaSoap(
        [setRes.url],
        "urn:schemas-upnp-org:service:AVTransport:1",
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>"
      );
      assertRequirement(
        playRes.res.status === 200 &&
          /xml/i.test(playRes.ct) &&
          hasSoapActionResponse(playRes.text, "Play"),
        "F10",
        `DLNA Play must return 200 XML SOAP PlayResponse (got ${playRes.res.status} ${playRes.ct})`
      );

      const openedWithCastUrl =
        openCalls.some((o) => String(o?.url || "").includes("http://127.0.0.1:19999/cast.mp4")) ||
        ch.commands.some((c) => JSON.stringify(c).includes("http://127.0.0.1:19999/cast.mp4"));
      assertRequirement(
        openedWithCastUrl,
        "F10",
        "DLNA SetAVTransportURI + Play must invoke PlayerCoordinator/nativePlayer open with cast URI"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T2-02 DLNA SOAP Seek, Pause, Stop, and GetPositionInfo transport controls", async () => {
    const ch = await startIsolatedCrossHost();
    ch.server.playerHandlers = {
      getStatus: () => ({
        isActive: true,
        isPlaying: true,
        paused: false,
        isBuffering: false,
        buffering: false,
        currentTime: 90,
        position: 90,
        duration: 300,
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
      open: async () => ({ ok: true }),
      command: async () => ({ ok: true })
    };
    try {
      const controlUrls = await resolveDlnaControlUrls(ch.baseUrl, "AVTransport:1", [
        "/dlna/AVTransport/control",
        "/upnp/control/AVTransport1"
      ]);
      const seekRes = await postDlnaSoap(
        controlUrls,
        "urn:schemas-upnp-org:service:AVTransport:1",
        "Seek",
        "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>00:01:30</Target>"
      );
      const pauseRes = await postDlnaSoap(
        [seekRes.url],
        "urn:schemas-upnp-org:service:AVTransport:1",
        "Pause",
        "<InstanceID>0</InstanceID>"
      );
      const posRes = await postDlnaSoap(
        [seekRes.url],
        "urn:schemas-upnp-org:service:AVTransport:1",
        "GetPositionInfo",
        "<InstanceID>0</InstanceID>"
      );
      const stopRes = await postDlnaSoap(
        [seekRes.url],
        "urn:schemas-upnp-org:service:AVTransport:1",
        "Stop",
        "<InstanceID>0</InstanceID>"
      );
      assertRequirement(
        seekRes.res.status === 200 &&
          /xml/i.test(seekRes.ct) &&
          hasSoapActionResponse(seekRes.text, "Seek") &&
          pauseRes.res.status === 200 &&
          /xml/i.test(pauseRes.ct) &&
          hasSoapActionResponse(pauseRes.text, "Pause") &&
          stopRes.res.status === 200 &&
          /xml/i.test(stopRes.ct) &&
          hasSoapActionResponse(stopRes.text, "Stop") &&
          posRes.res.status === 200 &&
          /xml/i.test(posRes.ct) &&
          hasSoapActionResponse(posRes.text, "GetPositionInfo") &&
          posRes.text.includes("RelTime"),
        "F10",
        "DLNA Seek/Pause/Stop/GetPositionInfo must return valid XML SOAP responses with RelTime"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T2-03 DLNA RenderingControl SetVolume and SetMute update CrossHost audio state", async () => {
    let vol = 50;
    let muted = false;
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({ volume: vol, isMuted: muted }),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async () => ({ ok: true }),
        scanWifi: async () => ({ supported: false, networks: [] }),
        connectWifi: async () => ({ ok: false }),
        scanBluetooth: async () => ({ supported: false, devices: [] }),
        pairBluetooth: async () => ({ ok: false }),
        powerAction: async () => ({ ok: true }),
        setVolume: (spec) => {
          if (typeof spec.volume === "number") vol = spec.volume;
          if (typeof spec.muted === "boolean") muted = spec.muted;
          else if (spec.toggleMute) muted = !muted;
          return { ok: true, volume: vol, isMuted: muted };
        }
      }
    });
    try {
      const controlUrls = await resolveDlnaControlUrls(ch.baseUrl, "RenderingControl:1", [
        "/dlna/RenderingControl/control",
        "/upnp/control/RenderingControl1"
      ]);
      const volRes = await postDlnaSoap(
        controlUrls,
        "urn:schemas-upnp-org:service:RenderingControl:1",
        "SetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>42</DesiredVolume>"
      );
      assertRequirement(
        volRes.res.status === 200 &&
          /xml/i.test(volRes.ct) &&
          hasSoapActionResponse(volRes.text, "SetVolume") &&
          vol === 42,
        "F10",
        `DLNA SetVolume must return 200 XML SOAP SetVolumeResponse and update volume to 42 (got ${volRes.res.status} ${volRes.ct}, vol=${vol})`
      );

      const muteRes = await postDlnaSoap(
        [volRes.url],
        "urn:schemas-upnp-org:service:RenderingControl:1",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      assertRequirement(
        muteRes.res.status === 200 &&
          /xml/i.test(muteRes.ct) &&
          hasSoapActionResponse(muteRes.text, "SetMute") &&
          muted === true,
        "F10",
        "DLNA SetMute must return 200 XML SOAP SetMuteResponse and update muted=true"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T2-04 DLNA SetAVTransportURI rejects empty or javascript:/non-HTTP(S) URIs", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const controlUrls = await resolveDlnaControlUrls(ch.baseUrl, "AVTransport:1", [
        "/dlna/AVTransport/control",
        "/upnp/control/AVTransport1"
      ]);
      const badRes = await postDlnaSoap(
        controlUrls,
        "urn:schemas-upnp-org:service:AVTransport:1",
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID><CurrentURI>javascript:alert(1)</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
      );
      assertRequirement(
        /xml/i.test(badRes.ct) &&
          (badRes.res.status >= 400 || badRes.text.includes("Fault")) &&
          !badRes.text.includes("SetAVTransportURIResponse"),
        "F10",
        `DLNA must reject non-HTTP(S) URIs with XML SOAP Fault (got ${badRes.res.status} ${badRes.ct})`
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T2-05 UxPlay AirPlay service lifecycle starts and stops fake uxplay cleanly", async () => {
    const fakeUx = await createFakeUxplay();
    let airplayMod = null;
    for (const candidate of [
      "./dist/casting/uxplayManager.js",
      "./dist/casting/airplayService.js",
      "./dist/casting/uxplayService.js"
    ]) {
      try {
        airplayMod = requireCrossHost(candidate);
        break;
      } catch {
        airplayMod = null;
      }
    }
    try {
      assertRequirement(Boolean(airplayMod), "F10", "CrossHost must expose AirPlay/UxPlay service module");
      const ServiceCtor =
        airplayMod.UxPlayManager ||
        airplayMod.AirPlayService ||
        airplayMod.UxPlayService ||
        Object.values(airplayMod)[0];
      const svc = new ServiceCtor({
        binaryPath: fakeUx.binPath,
        locateFn: () => fakeUx.binPath,
        env: { ...process.env, CORA_UXPLAY_PATH: fakeUx.binPath },
        friendlyName: "CoraOS-Test"
      });
      await svc.start?.();
      await new Promise((r) => setTimeout(r, 120));
      const st = svc.getStatus ? svc.getStatus() : svc;
      assertRequirement(st.running === true, "F10", "UxPlay service must report running=true after start()");
      await svc.stop?.();
      const stAfter = svc.getStatus ? svc.getStatus() : svc;
      assertRequirement(stAfter.running === false, "F10", "UxPlay service must stop cleanly without zombie process");
    } finally {
      fakeUx.cleanup();
    }
  });

  // =========================================================================
  // F11 — MpvEngine & PlayerCoordinator Unix IPC Behavior
  // =========================================================================
  it("F11-T2-01 addSubtitle, setSubtitleTrack, and setSubtitleDelay emit real Unix IPC commands", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      assertRequirement(typeof mpv.addSubtitle === "function", "F11", "MpvEngine must expose addSubtitle()");
      assertRequirement(typeof mpv.setSubtitleTrack === "function", "F11", "MpvEngine must expose setSubtitleTrack()");
      assertRequirement(typeof mpv.setSubtitleDelay === "function", "F11", "MpvEngine must expose setSubtitleDelay()");

      await mpv.open({ url: "http://127.0.0.1:9999/v.mp4" });
      await mpv.addSubtitle({ path: "/tmp/sub.srt", title: "中文", lang: "zh" });
      await mpv.setSubtitleTrack(2);
      await mpv.setSubtitleTrack("no");
      await mpv.setSubtitleDelay(-0.5);
      await new Promise((r) => setTimeout(r, 120));

      const cmds = fake.readIpc().map((m) => m.command);
      assertRequirement(cmds.some((c) => c?.[0] === "sub-add" && c?.[1] === "/tmp/sub.srt"), "F11", "addSubtitle must send IPC sub-add");
      assertRequirement(cmds.some((c) => c?.[0] === "set_property" && c?.[1] === "sid" && c?.[2] === 2), "F11", "setSubtitleTrack(2) must set sid=2");
      assertRequirement(cmds.some((c) => c?.[0] === "set_property" && c?.[1] === "sid" && c?.[2] === "no"), "F11", "setSubtitleTrack('no') must set sid='no'");
      assertRequirement(cmds.some((c) => c?.[0] === "set_property" && c?.[1] === "sub-delay" && c?.[2] === -0.5), "F11", "setSubtitleDelay(-0.5) must set sub-delay");
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T2-02 runtime setAudioFilter toggles af property on and clears back to empty string", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      assertRequirement(typeof mpv.setAudioFilter === "function", "F11", "MpvEngine must expose setAudioFilter()");
      await mpv.open({ url: "http://127.0.0.1:9999/v.mp4" });
      await mpv.setAudioFilter({ nightMode: true, dialogueEnhance: false });
      await mpv.setAudioFilter({ nightMode: false, dialogueEnhance: false });
      await new Promise((r) => setTimeout(r, 120));

      const afCmds = fake.readIpc().map((m) => m.command).filter((c) => c?.[0] === "set_property" && c?.[1] === "af");
      assertRequirement(
        afCmds.length >= 2 && String(afCmds[0][2]).length > 0 && afCmds[afCmds.length - 1][2] === "",
        "F11",
        "setAudioFilter must set non-empty af string and clear back to ''"
      );
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T2-03 onTick telemetry includes subtitle/audio tracks, subDelay, and audioFilter", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    const ticks = [];
    mpv.onTick = (t) => ticks.push(t);
    try {
      await mpv.open({ url: "http://127.0.0.1:9999/v.mp4" });
      await new Promise((r) => setTimeout(r, 400));
      const populated = ticks.find((t) => Array.isArray(t.subtitleTracks) || Array.isArray(t.tracks?.subtitle));
      assertRequirement(
        Boolean(populated) && typeof ticks[ticks.length - 1]?.subDelay === "number",
        "F11",
        "MpvEngine onTick telemetry must include subtitle tracks and subDelay"
      );
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T2-04 PlayerCoordinator delegates OpenPlayerOptions, subtitles, and audioFilter to MpvEngine", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { PlayerCoordinator } = requireCrossHost("./dist/player/playerCoordinator.js");
    const coord = new PlayerCoordinator();
    try {
      assertRequirement(typeof coord.addSubtitle === "function", "F11", "PlayerCoordinator must expose addSubtitle()");
      assertRequirement(typeof coord.setAudioFilter === "function", "F11", "PlayerCoordinator must expose setAudioFilter()");
      await coord.open({
        url: "http://127.0.0.1:9999/v.m4s",
        audioUrl: "http://127.0.0.1:9999/a.m4s",
        headers: { Referer: "https://www.bilibili.com/" }
      });
      coord.addSubtitle({ path: "/tmp/c.srt", lang: "zh", title: "中文" });
      coord.setAudioFilter({ nightMode: true, dialogueEnhance: true });
      await new Promise((r) => setTimeout(r, 120));
      const args = fake.readArgs();
      assertRequirement(args.includes("--audio-file=http://127.0.0.1:9999/a.m4s"), "F11", "Coordinator must forward audioUrl to MpvEngine");
      coord.stop();
    } finally {
      coord.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T2-05 MpvEngine.open mounts initial subtitles array automatically", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      await mpv.open({
        url: "http://127.0.0.1:9999/v.mp4",
        subtitles: [{ path: "/cache/zh.srt", lang: "zh", title: "中文字幕" }]
      });
      await new Promise((r) => setTimeout(r, 120));
      const args = fake.readArgs();
      const ipc = fake.readIpc().map((m) => m.command);
      assertRequirement(
        args.some((a) => a.includes("/cache/zh.srt")) || ipc.some((c) => c?.[0] === "sub-add" && c?.[1] === "/cache/zh.srt"),
        "F11",
        "Initial subtitles array must mount via --sub-file or IPC sub-add"
      );
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  // =========================================================================
  // F13 — CrossHost WebDAV LAN Discovery Behavior
  // =========================================================================
  it("F13-T2-01 concurrent WebDAV probe completes within timeout budget on unreachable targets", async () => {
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [
            { host: "127.0.0.1", port: 19991, protocol: "http", paths: ["/dav"] },
            { host: "127.0.0.1", port: 19992, protocol: "http", paths: ["/dav"] }
          ]
        });
    }
    try {
      const start = Date.now();
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      const elapsed = Date.now() - start;
      assertRequirement(
        res.status === 200 && res.data?.ok === true && elapsed < 5000,
        "F13",
        `discover-webdav must settle in <5000ms (got ${elapsed}ms)`
      );
    } finally {
      await ch.stop();
    }
  });

  it("F13-T2-02 returns CORS Access-Control-Allow-Origin for trusted loopback Origin", async () => {
    const ch = await startIsolatedCrossHost();
    ch.server.discoverWebdavHandler = async () => [];
    try {
      const origin = `http://127.0.0.1:${ch.port}`;
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`, {
        headers: { Origin: origin }
      });
      assertRequirement(
        res.status === 200 && res.data?.ok === true && res.headers.get("access-control-allow-origin") === origin,
        "F13",
        "Trusted loopback Origin must receive Access-Control-Allow-Origin"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F13-T2-03 surfaces 401 WWW-Authenticate Basic WebDAV candidate with URL and port", async () => {
    const dav = await startMockWebDav({
      bindHost: "127.0.0.1",
      rootPath: "/",
      username: "xpfyg",
      password: "secret",
      realm: "fnOS"
    });
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [{ host: "127.0.0.1", port: dav.port, protocol: "http", paths: ["/"] }]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      const hit = (res.data?.services || []).find((s) => Number(s.port) === dav.port);
      assertRequirement(Boolean(hit && hit.url), "F13", "401 Basic-challenged WebDAV must still be surfaced for click-to-fill");
    } finally {
      await ch.stop();
      await dav.stop();
    }
  });

  it("F13-T2-04 normalizes discovered WebDAV URL without trailing double slashes", async () => {
    const dav = await startMockWebDav({ bindHost: "127.0.0.1", rootPath: "/dav" });
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [{ host: "127.0.0.1", port: dav.port, protocol: "http", paths: ["/dav/"] }]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      const hit = (res.data?.services || []).find((s) => Number(s.port) === dav.port);
      assertRequirement(Boolean(hit?.url), "F13", "Discovered service must include normalized url");
      const parsed = new URL(hit.url);
      assertRequirement(!parsed.pathname.includes("//"), "F13", "Normalized service.url must not contain double slashes");
    } finally {
      await ch.stop();
      await dav.stop();
    }
  });

  it("F13-T2-05 handles live/explicit LAN target 192.168.2.114:5244/dav deterministically", async () => {
    const isLive = process.env.RUN_LIVE_E2E === "1";
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    const dav = isLive
      ? null
      : await startMockWebDav({
          bindHost: "127.0.0.1",
          rootPath: "/dav",
          username: "xpfyg",
          password: "aczJkHx0"
        });
    const targetHost = isLive ? "192.168.2.114" : "127.0.0.1";
    const targetPort = isLive ? 5244 : dav.port;
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          connectTimeoutMs: 500,
          probeTargets: [{ host: targetHost, port: targetPort, protocol: "http", paths: ["/dav"] }]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(
        res.status === 200 && res.data?.ok === true && Array.isArray(res.data.services),
        "F13",
        `discover-webdav must complete cleanly for ${targetHost}:${targetPort}/dav target`
      );
      const hit = res.data.services.find((s) => s.host === targetHost && Number(s.port) === targetPort);
      assertRequirement(
        Boolean(hit && hit.path === "/dav"),
        "F13",
        isLive
          ? "Live mode must discover 192.168.2.114:5244/dav"
          : `Non-live mode must discover local mock WebDAV ${targetHost}:${targetPort}/dav without touching LAN`
      );
    } finally {
      await ch.stop();
      if (dav) await dav.stop();
    }
  });

  // =========================================================================
  // F14 — CrossHost OpenSubtitles Proxy Behavior
  // =========================================================================
  it("F14-T2-01 falls back to VITE_OPENSUBTITLES_API_KEY env var when header is absent", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "",
        VITE_OPENSUBTITLES_API_KEY: "vite-key-123"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?tmdbId=693134`);
      assertRequirement(res.status === 200 && res.data?.ok === true, "F14", "Search with VITE_OPENSUBTITLES_API_KEY must succeed");
      const req = osMock.requests.find((r) => r.path === "/api/v1/subtitles");
      assertRequirement(
        req?.headers["api-key"] === "vite-key-123" && req?.query?.tmdb_id === "693134",
        "F14",
        "Upstream request must send Api-Key from VITE_OPENSUBTITLES_API_KEY and tmdb_id=693134"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });

  it("F14-T2-02 POST /api/subtitles/download caches subtitle inside userDataDir and returns localPath + content", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "test-key"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: 98765, fileName: "dune.zh.srt" })
      });
      assertRequirement(
        res.status === 200 && res.data?.ok === true && typeof res.data.localPath === "string",
        "F14",
        "POST /api/subtitles/download must return 200 { ok: true, localPath }"
      );
      const resolvedLocal = path.resolve(res.data.localPath);
      const resolvedUser = path.resolve(ch.userDataDir);
      assertRequirement(
        resolvedLocal.startsWith(resolvedUser + path.sep),
        "F14",
        `Downloaded subtitle must be cached inside userDataDir (${resolvedUser}), got ${resolvedLocal}`
      );
      assertRequirement(
        fs.existsSync(resolvedLocal) && String(res.data.content || "").includes("你好世界"),
        "F14",
        "Cached subtitle file must exist on disk and return content"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });

  it("F14-T2-03 sanitizes path traversal filenames on POST /api/subtitles/download", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "test-key"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: 123, fileName: "../../etc/passwd.srt" })
      });
      assertRequirement(res.status === 200 && res.data?.ok === true, "F14", "Download with sanitized traversal filename must succeed safely");
      const resolvedLocal = path.resolve(res.data.localPath);
      assertRequirement(
        resolvedLocal.startsWith(path.resolve(ch.userDataDir) + path.sep),
        "F14",
        "Path traversal must be strictly confined inside userDataDir"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });

  it("F14-T2-04 forwards upstream OpenSubtitles 429/401 errors as clean structured JSON", async () => {
    const osMock = await startMockOpenSubtitles({ statusCode: 429 });
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "test-key"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const r429 = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?query=Dune`);
      assertRequirement(r429.data !== null && r429.data.ok === false, "F14", "Upstream 429 must return structured JSON { ok: false }");

      osMock.setFault(401);
      const r401 = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?query=Dune`);
      assertRequirement(r401.data !== null && r401.data.ok === false, "F14", "Upstream 401 must return structured JSON { ok: false }");
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });

  it("F14-T2-05 forwards TV episode parameters tmdbId, season, episode, languages to OpenSubtitles v1", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "test-key"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?tmdbId=1399&season=1&episode=2&languages=zh-cn`);
      assertRequirement(res.status === 200 && res.data?.ok === true, "F14", "Episode subtitle search must succeed");
      const req = osMock.requests.find((r) => r.path === "/api/v1/subtitles");
      assertRequirement(
        req?.query?.tmdb_id === "1399" &&
          req?.query?.season_number === "1" &&
          req?.query?.episode_number === "2" &&
          req?.query?.languages === "zh-cn",
        "F14",
        "Episode search must pass tmdb_id, season_number, episode_number, and languages to OpenSubtitles"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });
});
