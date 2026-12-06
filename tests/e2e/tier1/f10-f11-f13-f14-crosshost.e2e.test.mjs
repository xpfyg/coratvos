import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { startMockOpenSubtitles, startMockWebDav } from "../harness/mockServers.mjs";
import { createFakeMpv } from "../harness/fakeMpv.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const requireCrossHost = createRequire(path.join(REPO_ROOT, "CrossHost", "package.json"));

describe("Tier 1 CrossHost", () => {
  // =========================================================================
  // F10 — Native Wireless Casting (DLNA + AirPlay UxPlay)
  // =========================================================================
  it("F10-T1-01 DLNA UPnP device.xml exposes MediaRenderer:1 and AVTransport:1", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const res = await fetch(`${ch.baseUrl}/dlna/device.xml`);
      const ct = res.headers.get("content-type") || "";
      const text = await res.text();
      assertRequirement(
        res.status === 200 &&
          /xml/i.test(ct) &&
          text.includes("urn:schemas-upnp-org:device:MediaRenderer:1") &&
          text.includes("urn:schemas-upnp-org:service:AVTransport:1") &&
          /<controlURL>[^<]+<\/controlURL>/i.test(text),
        "F10",
        "CrossHost must serve XML DLNA device.xml with MediaRenderer:1, AVTransport:1, and <controlURL>"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T1-02 SSDP M-SEARCH responder answers MediaRenderer:1 discovery", async () => {
    const ch = await startIsolatedCrossHost();
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    try {
      let castingMod = null;
      for (const candidate of ["./dist/casting/dlnaRenderer.js", "./dist/casting/dlnaServer.js"]) {
        try {
          castingMod = requireCrossHost(candidate);
          break;
        } catch {
          castingMod = null;
        }
      }
      assertRequirement(Boolean(castingMod), "F10", "CrossHost must build casting/dlnaRenderer.js for SSDP M-SEARCH");

      const msg = Buffer.from(
        [
          "M-SEARCH * HTTP/1.1",
          "HOST: 239.255.255.250:1900",
          'MAN: "ssdp:discover"',
          "MX: 1",
          "ST: urn:schemas-upnp-org:device:MediaRenderer:1",
          "",
          ""
        ].join("\r\n")
      );
      await new Promise((r) => setTimeout(r, 80));
      const reply = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(""), 1500);
        sock.on("message", (buf) => {
          const text = buf.toString("utf8");
          if (text.includes("MediaRenderer:1")) {
            clearTimeout(timer);
            resolve(text);
          }
        });
        sock.send(msg, 1900, "127.0.0.1", () => {});
        const retry = setTimeout(() => {
          try {
            sock.send(msg, 1900, "127.0.0.1", () => {});
          } catch {
            /* ignore */
          }
        }, 350);
        retry.unref?.();
      });
      assertRequirement(
        String(reply).includes("urn:schemas-upnp-org:device:MediaRenderer:1") && String(reply).includes("LOCATION:"),
        "F10",
        "SSDP M-SEARCH must respond with MediaRenderer:1 ST and LOCATION"
      );
    } finally {
      sock.close();
      await ch.stop();
    }
  });

  it("F10-T1-03 GET /api/system/status contract includes dlna and airplay fields", async () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "CrossHost", "src", "main.ts"), "utf8");
    const srvSrc = fs.readFileSync(path.join(REPO_ROOT, "CrossHost", "src", "server", "controlServer.ts"), "utf8");
    assertRequirement(
      mainSrc.includes("dlna:") && mainSrc.includes("airplay:") && srvSrc.includes("status.dlna") && srvSrc.includes("status.airplay"),
      "F10",
      "CrossHost /api/system/status must expose dlna and airplay status fields"
    );
    const ch = await startIsolatedCrossHost();
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/system/status`);
      assertRequirement(
        res.status === 200 && Boolean(res.data?.dlna) && Boolean(res.data?.airplay),
        "F10",
        "Runtime GET /api/system/status must include dlna and airplay objects"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F10-T1-04 LinuxTVOS integrates UxPlay installation and session wiring", () => {
    const installScript = fs.readFileSync(path.join(REPO_ROOT, "LinuxTVOS", "install-tvos.sh"), "utf8");
    const sessionScript = fs.readFileSync(path.join(REPO_ROOT, "LinuxTVOS", "session", "cora-session.sh"), "utf8");
    assertRequirement(
      /uxplay/i.test(installScript) || /uxplay/i.test(sessionScript),
      "F10",
      "LinuxTVOS install/session scripts must wire UxPlay AirPlay receiver"
    );
  });

  it("F10-T1-05 UxPlay controller degrades gracefully when uxplay binary is absent", async () => {
    let airplayMod = null;
    for (const candidate of ["./dist/casting/uxplayManager.js", "./dist/casting/airplayService.js", "./dist/casting/uxplayService.js"]) {
      try {
        airplayMod = requireCrossHost(candidate);
        break;
      } catch {
        airplayMod = null;
      }
    }
    assertRequirement(Boolean(airplayMod), "F10", "CrossHost must expose AirPlay/UxPlay service module");
    const ServiceCtor = airplayMod.UxPlayManager || airplayMod.AirPlayService || airplayMod.UxPlayService || Object.values(airplayMod)[0];
    const prevPath = process.env.PATH;
    process.env.PATH = "";
    try {
      const svc = new ServiceCtor({ binaryPath: "/nonexistent/uxplay", locateFn: () => null });
      const st = svc.getStatus ? svc.getStatus() : svc;
      assertRequirement(st.available === false && st.running === false, "F10", "Missing uxplay must report available=false, running=false");
    } finally {
      process.env.PATH = prevPath;
    }
  });

  // =========================================================================
  // F11 — mpvEngine & NativeBridge.player Extensions
  // =========================================================================
  it("F11-T1-01 MpvEngine.open preserves positional (url, authHeader, startSeconds) compatibility", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      await mpv.open("http://nas.local/a.mp4", "Basic dXNlcjpwYXNz", 45);
      const args = fake.readArgs();
      assertRequirement(args.includes("--start=45"), "F11", "Positional MpvEngine.open must pass --start=45");
      assertRequirement(args.some((a) => a.includes("user:pass@nas.local")), "F11", "Positional authHeader must embed Basic credentials");
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T1-02 MpvEngine.open supports OpenPlayerOptions audioUrl (--audio-file) and custom headers", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      await mpv.open({
        url: "https://cdn.example/v.m4s",
        audioUrl: "https://cdn.example/a.m4s",
        headers: { Referer: "https://www.bilibili.com/", "User-Agent": "Mozilla/5.0" }
      });
      const args = fake.readArgs();
      assertRequirement(
        args.some((a) => a === "--audio-file=https://cdn.example/a.m4s"),
        "F11",
        "MpvEngine.open({ audioUrl }) must pass --audio-file=..."
      );
      const hasReferer =
        args.some((a) => a.startsWith("--referrer=") && a.includes("https://www.bilibili.com/")) ||
        args.some(
          (a) =>
            (a.startsWith("--http-header-fields=") || a.startsWith("--http-header-fields-append=")) &&
            a.includes("Referer: https://www.bilibili.com/")
        );
      const hasUserAgent =
        args.some((a) => a.startsWith("--user-agent=") && a.includes("Mozilla/5.0")) ||
        args.some(
          (a) =>
            (a.startsWith("--http-header-fields=") || a.startsWith("--http-header-fields-append=")) &&
            a.includes("User-Agent: Mozilla/5.0")
        );
      assertRequirement(
        hasReferer && hasUserAgent,
        "F11",
        "MpvEngine.open({ headers }) must forward Referer and User-Agent via --referrer/--user-agent or --http-header-fields(-append)"
      );
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T1-03 MpvEngine.open supports audioFilter (nightMode & dialogueEnhance) --af startup args", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      await mpv.open({
        url: "http://127.0.0.1:9999/v.mp4",
        audioFilter: { nightMode: true, dialogueEnhance: true }
      });
      const args = fake.readArgs();
      const afArg = args.find((a) => a.startsWith("--af=")) || "";
      assertRequirement(
        afArg.length > 5 && /(?:acompressor|dynaudnorm)/i.test(afArg) && /(?:equalizer|firequalizer|highpass)/i.test(afArg),
        "F11",
        "MpvEngine.open({ audioFilter }) must emit --af with night compression and dialogue enhancement"
      );
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F11-T1-04 NativeBridge.player exposes addSubtitle, setSubtitleTrack, setSubtitleDelay, setAudioFilter", () => {
    const nbSrc = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI", "src", "system", "bridge", "nativeBridge.ts"), "utf8");
    for (const fn of ["addSubtitle", "setSubtitleTrack", "setSubtitleDelay", "setAudioFilter"]) {
      assertRequirement(nbSrc.includes(`${fn}(`), "F11", `NativeBridge.player must expose ${fn}()`);
    }
  });

  it("F11-T1-05 NativeBridge.player.open handles both options object and positional arguments", () => {
    const nbSrc = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI", "src", "system", "bridge", "nativeBridge.ts"), "utf8");
    assertRequirement(
      nbSrc.includes("OpenPlayerOptions") || nbSrc.includes("audioUrl"),
      "F11",
      "NativeBridge.player.open must accept OpenPlayerOptions object with audioUrl & headers"
    );
  });

  // =========================================================================
  // F13 — CrossHost WebDAV LAN Discovery
  // =========================================================================
  it("F13-T1-01 GET /api/nas/discover-webdav returns 200 application/json schema", async () => {
    const ch = await startIsolatedCrossHost();
    if (process.env.RUN_LIVE_E2E !== "1") {
      ch.server.discoverWebdavHandler = async () => [
        {
          name: "Mock OpenList",
          host: "127.0.0.1",
          port: 5244,
          path: "/dav",
          url: "http://127.0.0.1:5244/dav",
          protocol: "http",
          vendorHint: "AList / OpenList",
          source: "probe"
        }
      ];
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(
        res.status === 200 && res.data !== null && res.data.ok === true && Array.isArray(res.data.services),
        "F13",
        "GET /api/nas/discover-webdav must return 200 JSON { ok: true, services: [] }"
      );
      if (process.env.RUN_LIVE_E2E !== "1") {
        const svc = res.data.services[0];
        assertRequirement(
          Boolean(
            svc &&
              typeof svc.name === "string" &&
              typeof svc.host === "string" &&
              typeof svc.port === "number" &&
              typeof svc.path === "string" &&
              typeof svc.url === "string" &&
              (svc.protocol === "http" || svc.protocol === "https") &&
              (svc.source === "mdns" || svc.source === "probe")
          ),
          "F13",
          "discover-webdav service entries must conform to DiscoveredWebDAVService schema"
        );
      }
    } finally {
      await ch.stop();
    }
  });

  it("F13-T1-02 discovers mock AList/OpenList WebDAV server via PROPFIND /dav", async () => {
    const dav = await startMockWebDav({ bindHost: "127.0.0.1", rootPath: "/dav" });
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [{ host: "127.0.0.1", port: dav.port, protocol: "http", paths: ["/dav"], vendorHint: "AList / OpenList" }]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(res.status === 200 && res.data?.ok === true, "F13", "discover-webdav must succeed with JSON");
      const hit = (res.data.services || []).find((s) => Number(s.port) === dav.port);
      assertRequirement(
        Boolean(hit && hit.path === "/dav" && hit.protocol === "http"),
        "F13",
        "discover-webdav must detect mock WebDAV /dav service via PROPFIND"
      );
    } finally {
      await ch.stop();
      await dav.stop();
    }
  });

  it("F13-T1-03 detects auth-protected WebDAV returning 401 with DAV header", async () => {
    const dav = await startMockWebDav({
      bindHost: "127.0.0.1",
      rootPath: "/",
      username: "admin",
      password: "secret"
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
      assertRequirement(res.status === 200 && res.data?.ok === true, "F13", "discover-webdav must return JSON");
      const hit = (res.data.services || []).find((s) => Number(s.port) === dav.port);
      assertRequirement(Boolean(hit), "F13", "discover-webdav must surface 401 DAV-challenged WebDAV servers");
    } finally {
      await ch.stop();
      await dav.stop();
    }
  });

  it("F13-T1-04 ignores plain HTTP servers without 207 Multi-Status or DAV header", async () => {
    const plainSrv = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>not webdav</html>");
    });
    await new Promise((r) => plainSrv.listen(0, "127.0.0.1", r));
    const plainPort = plainSrv.address().port;

    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [{ host: "127.0.0.1", port: plainPort, protocol: "http", paths: ["/dav", "/"] }]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(res.status === 200 && res.data?.ok === true, "F13", "discover-webdav must return JSON");
      const falseHit = (res.data.services || []).find((s) => Number(s.port) === plainPort);
      assertRequirement(!falseHit, "F13", "Plain HTTP server must not be reported as WebDAV");
    } finally {
      await ch.stop();
      await new Promise((r) => plainSrv.close(r));
    }
  });

  it("F13-T1-05 deduplicates identical (protocol, host, port, path) WebDAV candidates", async () => {
    const dav = await startMockWebDav({ bindHost: "127.0.0.1", rootPath: "/dav" });
    const nd = requireCrossHost("./dist/server/networkDiscovery.js");
    const ch = await startIsolatedCrossHost();
    if (typeof nd.discoverWebDAVServices === "function") {
      ch.server.discoverWebdavHandler = () =>
        nd.discoverWebDAVServices({
          disableMdns: true,
          probeTargets: [
            { host: "127.0.0.1", port: dav.port, protocol: "http", paths: ["/dav"] },
            { host: "127.0.0.1", port: dav.port, protocol: "http", paths: ["/dav"] }
          ]
        });
    }
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/nas/discover-webdav`);
      assertRequirement(res.status === 200 && res.data?.ok === true, "F13", "discover-webdav must return JSON");
      const matches = (res.data.services || []).filter((s) => Number(s.port) === dav.port);
      assertRequirement(matches.length === 1, "F13", "Duplicate probe targets must deduplicate to 1 service entry");
    } finally {
      await ch.stop();
      await dav.stop();
    }
  });

  // =========================================================================
  // F14 — CrossHost OpenSubtitles Proxy
  // =========================================================================
  it("F14-T1-01 GET /api/subtitles/search without API key returns structured JSON error", async () => {
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        OPENSUBTITLES_API_KEY: "",
        VITE_OPENSUBTITLES_API_KEY: ""
      }
    });
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?query=Dune`);
      assertRequirement(
        res.data !== null && res.data.ok === false && (res.status === 400 || res.status === 401),
        "F14",
        "Missing OpenSubtitles API key must return 400/401 JSON { ok: false, error }"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F14-T1-02 GET /api/subtitles/search without query/imdbId/tmdbId returns 400 JSON error", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search`, {
        headers: { "X-OpenSubtitles-Api-Key": "test-key" }
      });
      assertRequirement(
        res.status === 400 && res.data !== null && res.data.ok === false,
        "F14",
        "Search without query/imdbId/tmdbId must return 400 JSON { ok: false }"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F14-T1-03 POST /api/subtitles/download with missing/invalid fileId returns 400 JSON error", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const r1 = await jsonFetch(`${ch.baseUrl}/api/subtitles/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-OpenSubtitles-Api-Key": "test-key" },
        body: JSON.stringify({})
      });
      const r2 = await jsonFetch(`${ch.baseUrl}/api/subtitles/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-OpenSubtitles-Api-Key": "test-key" },
        body: JSON.stringify({ fileId: "not-a-number" })
      });
      assertRequirement(
        r1.status === 400 && r1.data?.ok === false && r2.status === 400 && r2.data?.ok === false,
        "F14",
        "Missing/invalid fileId on POST /api/subtitles/download must return 400 JSON { ok: false }"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F14-T1-04 GET /api/subtitles/search normalizes OpenSubtitles response items schema", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?query=Inception&languages=zh-cn,en`, {
        headers: { "X-OpenSubtitles-Api-Key": "test-key" }
      });
      assertRequirement(
        res.status === 200 && res.data?.ok === true && Array.isArray(res.data.items) && res.data.items.length > 0,
        "F14",
        "Search must return 200 { ok: true, items: [...] }"
      );
      const item = res.data.items[0];
      assertRequirement(
        typeof item.fileId === "number" &&
          typeof item.fileName === "string" &&
          typeof item.language === "string" &&
          typeof item.downloadCount === "number",
        "F14",
        "Normalized subtitle item must contain fileId, fileName, language, downloadCount"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });

  it("F14-T1-05 X-OpenSubtitles-Api-Key header overrides .env key and sends User-Agent", async () => {
    const osMock = await startMockOpenSubtitles();
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_OPENSUBTITLES_BASE_URL: `${osMock.baseUrl}/api/v1`,
        OPENSUBTITLES_API_KEY: "env-key-old"
      }
    });
    ch.server.openSubtitlesBaseUrl = `${osMock.baseUrl}/api/v1`;
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/subtitles/search?query=Dune`, {
        headers: { "X-OpenSubtitles-Api-Key": "header-key-new" }
      });
      assertRequirement(res.status === 200 && res.data?.ok === true, "F14", "Search must succeed");
      const req = osMock.requests.find((r) => r.path === "/api/v1/subtitles");
      assertRequirement(
        req?.headers["api-key"] === "header-key-new" && Boolean(req?.headers["user-agent"]),
        "F14",
        "Header X-OpenSubtitles-Api-Key must override env key and include User-Agent"
      );
    } finally {
      await ch.stop();
      await osMock.stop();
    }
  });
});
