import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { LocalControlServer } from "../dist/server/controlServer.js";
import { discoverWebDAVServices } from "../dist/server/networkDiscovery.js";

const execFileAsync = promisify(execFile);

function listenServer(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

describe("R4 CrossHost WebDAV discovery, OpenSubtitles proxy & status.memoryTier", () => {
  let tmpRoot;
  let userDataDir;
  let controlServer;
  let controlPort;
  let controlBase;

  let openlistServer;
  let openlistPort;
  let dav207Server;
  let dav207Port;
  let plainHttpServer;
  let plainHttpPort;

  let mockOsServer;
  let mockOsPort;
  const recordedOsRequests = [];

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-r4-test-"));
    const staticDir = path.join(tmpRoot, "static");
    userDataDir = path.join(tmpRoot, "userdata");
    fs.mkdirSync(staticDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    // 1. Mock OpenList WebDAV (405 on /, 401 + Basic realm="openlist" on /dav)
    openlistServer = http.createServer((req, res) => {
      if (req.url === "/dav" && req.method === "PROPFIND") {
        res.writeHead(401, { "WWW-Authenticate": 'Basic realm="openlist"' });
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
    openlistPort = await listenServer(openlistServer);

    // 2. Mock Anonymous WebDAV (207 Multi-Status on /)
    dav207Server = http.createServer((req, res) => {
      if (req.url === "/" && req.method === "PROPFIND") {
        res.writeHead(207, { "Content-Type": "text/xml; charset=utf-8", Server: "Synology/DSM" });
        res.end('<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"></D:multistatus>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
    dav207Port = await listenServer(dav207Server);

    // 3. Mock Plain non-WebDAV HTTP server
    plainHttpServer = http.createServer((req, res) => {
      if (req.method === "PROPFIND") {
        res.writeHead(405);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html><body>Not WebDAV</body></html>");
    });
    plainHttpPort = await listenServer(plainHttpServer);

    // 4. Mock OpenSubtitles REST API v1 server
    mockOsServer = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        const parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${mockOsPort}`);
        recordedOsRequests.push({
          method: req.method,
          pathname: parsedUrl.pathname,
          search: parsedUrl.search,
          headers: req.headers,
          body: bodyText
        });

        if (parsedUrl.pathname === "/api/v1/subtitles" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              total_count: 1,
              data: [
                {
                  id: "4859512",
                  type: "subtitle",
                  attributes: {
                    language: "en",
                    download_count: 7809,
                    ratings: 5.0,
                    fps: 23.976,
                    release: "Inception.2010.1080p",
                    hearing_impaired: false,
                    files: [{ file_id: 4982777, file_name: "Inception" }]
                  }
                }
              ]
            })
          );
          return;
        }

        if (parsedUrl.pathname === "/api/v1/download" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              link: `http://127.0.0.1:${mockOsPort}/subfile/Inception.srt`,
              file_name: "../../etc/passwd.srt"
            })
          );
          return;
        }

        if (parsedUrl.pathname === "/subfile/Inception.srt" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("1\n00:00:01,000 --> 00:00:03,000\nDreams feel real while we are in them.\n");
          return;
        }

        res.writeHead(404);
        res.end("Not found");
      });
    });
    mockOsPort = await listenServer(mockOsServer);

    controlServer = new LocalControlServer({
      remoteWebRoot: staticDir,
      tvWebUIRoot: staticDir,
      gamesRoot: staticDir,
      userDataDir
    });
    if (controlServer.mdnsResponder) {
      controlServer.mdnsResponder.rebindResponders = () => {};
      controlServer.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }
    controlServer.openSubtitlesBaseUrl = `http://127.0.0.1:${mockOsPort}/api/v1`;
    controlServer.discoverWebdavHandler = () =>
      discoverWebDAVServices({
        disableMdns: true,
        probeTargets: [
          { host: "127.0.0.1", port: openlistPort, protocol: "http", paths: ["/", "/dav"] },
          { host: "127.0.0.1", port: openlistPort, protocol: "http", paths: ["/", "/dav"] },
          { host: "127.0.0.1", port: dav207Port, protocol: "http", paths: ["/", "/dav"] },
          { host: "127.0.0.1", port: plainHttpPort, protocol: "http", paths: ["/", "/dav"] }
        ]
      });

    controlPort = await controlServer.start(19100 + Math.floor(Math.random() * 5000));
    controlBase = `http://127.0.0.1:${controlPort}`;
  });

  after(async () => {
    controlServer?.stop();
    await Promise.all([
      closeServer(openlistServer),
      closeServer(dav207Server),
      closeServer(plainHttpServer),
      closeServer(mockOsServer)
    ]);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("discovers 401 OpenList /dav and 207 WebDAV servers while excluding plain HTTP and deduplicating", async () => {
    const resp = await fetch(`${controlBase}/api/nas/discover-webdav`);
    assert.equal(resp.status, 200);
    const data = await resp.json();
    assert.equal(data.ok, true);
    assert.equal(data.services.length, 2);

    const openlistSvc = data.services.find((s) => s.port === openlistPort);
    assert.ok(openlistSvc);
    assert.equal(openlistSvc.path, "/dav");
    assert.equal(openlistSvc.url, `http://127.0.0.1:${openlistPort}/dav`);
    assert.equal(openlistSvc.vendorHint, "OpenList");
    assert.equal(openlistSvc.source, "probe");

    const synologySvc = data.services.find((s) => s.port === dav207Port);
    assert.ok(synologySvc);
    assert.equal(synologySvc.path, "/");
    assert.equal(synologySvc.vendorHint, "Synology");

    const plainSvc = data.services.find((s) => s.port === plainHttpPort);
    assert.equal(plainSvc, undefined);
  });

  it("allows X-OpenSubtitles-Api-Key in CORS preflight and proxies search & download with fallback and traversal protection", async () => {
    const preflight = await fetch(`${controlBase}/api/subtitles/search`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://127.0.0.1:5173",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "X-OpenSubtitles-Api-Key"
      }
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-headers") || "", /X-OpenSubtitles-Api-Key/i);

    const prevKey = process.env.OPENSUBTITLES_API_KEY;
    const prevViteKey = process.env.VITE_OPENSUBTITLES_API_KEY;
    delete process.env.OPENSUBTITLES_API_KEY;
    delete process.env.VITE_OPENSUBTITLES_API_KEY;

    try {
      // Missing API key -> 400
      const missingRes = await fetch(`${controlBase}/api/subtitles/search?tmdbId=27205`);
      assert.equal(missingRes.status, 400);
      const missingJson = await missingRes.json();
      assert.equal(missingJson.ok, false);

      // Search with header key, mixed-case query, imdbId, tmdbId, season, episode, languages
      recordedOsRequests.length = 0;
      const searchRes = await fetch(
        `${controlBase}/api/subtitles/search?query=Inception&tmdbId=27205&imdbId=tt1375666&season=1&episode=2&languages=EN,zh-CN`,
        {
          headers: { "X-OpenSubtitles-Api-Key": "header-test-key" }
        }
      );
      assert.equal(searchRes.status, 200);
      const searchJson = await searchRes.json();
      assert.equal(searchJson.ok, true);
      assert.equal(searchJson.items.length, 1);
      assert.deepEqual(searchJson.items[0], {
        fileId: 4982777,
        fileName: "Inception",
        language: "en",
        downloadCount: 7809,
        ratings: 5,
        fps: 23.976,
        release: "Inception.2010.1080p",
        hearingImpaired: false
      });

      const osSearchReq = recordedOsRequests.find((r) => r.pathname === "/api/v1/subtitles");
      assert.ok(osSearchReq);
      assert.equal(osSearchReq.headers["api-key"], "header-test-key");
      assert.match(String(osSearchReq.headers["user-agent"] || ""), /CoraOS/i);
      assert.equal(
        osSearchReq.search,
        "?episode_number=2&imdb_id=1375666&languages=en%2Czh-cn&query=inception&season_number=1&tmdb_id=27205"
      );

      // Fallback to VITE_OPENSUBTITLES_API_KEY when header & OPENSUBTITLES_API_KEY are absent
      process.env.VITE_OPENSUBTITLES_API_KEY = "vite-fallback-key";
      const fallbackRes = await fetch(`${controlBase}/api/subtitles/search?tmdbId=27205`);
      assert.equal(fallbackRes.status, 200);
      const lastSearch = recordedOsRequests[recordedOsRequests.length - 1];
      assert.equal(lastSearch.headers["api-key"], "vite-fallback-key");

      // Download with body.apiKey overriding env, plus path traversal sanitization
      const dlRes = await fetch(`${controlBase}/api/subtitles/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileId: 4982777, apiKey: "body-override-key" })
      });
      assert.equal(dlRes.status, 200);
      const dlJson = await dlRes.json();
      assert.equal(dlJson.ok, true);
      assert.equal(dlJson.format, "srt");
      assert.match(dlJson.content, /Dreams feel real/);

      const cacheDir = path.resolve(userDataDir, "subtitle_cache");
      const resolvedLocal = path.resolve(dlJson.localPath);
      assert.ok(resolvedLocal.startsWith(cacheDir + path.sep));
      assert.ok(!dlJson.fileName.includes(".."));
      assert.equal(fs.existsSync(resolvedLocal), true);
      assert.equal(fs.readFileSync(resolvedLocal, "utf8"), dlJson.content);

      const dlReq = recordedOsRequests.find((r) => r.pathname === "/api/v1/download");
      assert.equal(dlReq.headers["api-key"], "body-override-key");
      assert.deepEqual(JSON.parse(dlReq.body), { file_id: 4982777 });
    } finally {
      if (prevKey === undefined) delete process.env.OPENSUBTITLES_API_KEY;
      else process.env.OPENSUBTITLES_API_KEY = prevKey;
      if (prevViteKey === undefined) delete process.env.VITE_OPENSUBTITLES_API_KEY;
      else process.env.VITE_OPENSUBTITLES_API_KEY = prevViteKey;
    }
  });

  it("exposes status.memoryTier consistent with detectMemoryProfile across compact and full tiers", async () => {
    const runProbe = async (tierEnv) => {
      const script = `
        import fs from "node:fs";
        import path from "node:path";
        import { LocalControlServer } from ${JSON.stringify(path.resolve("dist/server/controlServer.js"))};
        import { detectMemoryProfile } from ${JSON.stringify(path.resolve("dist/system/runtimeEnv.js"))};
        const dir = ${JSON.stringify(path.join(tmpRoot, `tier-${tierEnv}`))};
        fs.mkdirSync(dir, { recursive: true });
        const srv = new LocalControlServer({ remoteWebRoot: dir, tvWebUIRoot: dir, gamesRoot: dir, userDataDir: dir });
        if (srv.mdnsResponder) {
          srv.mdnsResponder.rebindResponders = () => {};
          srv.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
        }
        srv.systemHandlers = {
          getStatus: () => ({ memoryTier: detectMemoryProfile().tier === "compact" ? "compact" : "standard" }),
          setAudioPassthrough: () => ({ ok: true, audioPassthrough: true }),
          selectAudioDevice: async () => ({ ok: true }),
          scanWifi: async () => ({}),
          connectWifi: async () => ({ ok: true }),
          scanBluetooth: async () => ({}),
          pairBluetooth: async () => ({ ok: true }),
          powerAction: async () => ({ ok: true }),
          getLifecycle: () => ({ memoryTier: detectMemoryProfile().tier })
        };
        const port = await srv.start(${24000 + (tierEnv === "compact" ? 10 : 20)});
        const statusRes = await fetch("http://127.0.0.1:" + port + "/api/system/status").then((r) => r.json());
        const lifecycleRes = await fetch("http://127.0.0.1:" + port + "/api/system/lifecycle").then((r) => r.json());
        srv.stop();
        console.log(JSON.stringify({ statusRes, lifecycleRes }));
      `;
      const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, CORA_MEM_TIER: tierEnv }
      });
      return JSON.parse(stdout.trim());
    };

    const compactOut = await runProbe("compact");
    assert.equal(compactOut.lifecycleRes.memoryTier, "compact");
    assert.equal(compactOut.statusRes.memoryTier, "compact");

    const fullOut = await runProbe("full");
    assert.equal(fullOut.lifecycleRes.memoryTier, "full");
    assert.equal(fullOut.statusRes.memoryTier, "standard");
  });
});
