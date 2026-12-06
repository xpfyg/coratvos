import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { CastSessionCoordinator } from "../dist/casting/castCoordinator.js";
import { DlnaRenderer } from "../dist/casting/dlnaRenderer.js";
import { FfmpegFallbackEngine } from "../dist/player/ffmpegFallback.js";
import { MpvEngine } from "../dist/player/mpvEngine.js";
import { parseNativePlayerOpenOptions } from "../dist/player/playerCoordinator.js";
import { LocalControlServer } from "../dist/server/controlServer.js";
import { importCustomGame } from "../dist/server/gameImporter.js";

describe("Tier 5 Adversarial Hardening: CrossHost HTTP Input Validation & Atomic Store", () => {
  let tmpRoot;
  let userDataDir;
  let server;
  let baseUrl;

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-crosshost-"));
    const staticDir = path.join(tmpRoot, "static");
    userDataDir = path.join(tmpRoot, "userdata");
    fs.mkdirSync(staticDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    server = new LocalControlServer({
      remoteWebRoot: staticDir,
      tvWebUIRoot: staticDir,
      gamesRoot: staticDir,
      userDataDir
    });
    if (server.mdnsResponder) {
      server.mdnsResponder.rebindResponders = () => {};
      server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }
    const port = await server.start(19100);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(() => {
    server?.stop();
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("Finding 6: POST /api/nas-store rejects malformed/non-object JSON with 400 and preserves existing nas_store.json atomically", async () => {
    const validStore = { tmdbKey: "k1", servers: [{ id: "s1", name: "NAS", baseURL: "http://127.0.0.1:5244/dav", username: "", password: "" }], items: [] };
    const initRes = await fetch(`${baseUrl}/api/nas-store`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validStore)
    });
    assert.equal(initRes.status, 200);
    assert.deepEqual(await initRes.json(), { ok: true });

    const storePath = path.join(userDataDir, "nas_store.json");
    assert.equal(fs.existsSync(storePath), true);

    for (const badBody of ["CORRUPT_TRUNCATED_{", "", "123", '"string"', "null", "true"]) {
      const badRes = await fetch(`${baseUrl}/api/nas-store`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: badBody
      });
      assert.equal(badRes.status, 400, `expected 400 for body=${JSON.stringify(badBody)}`);
      const badJson = await badRes.json();
      assert.equal(badJson.ok, false);
    }

    // Existing store on disk must remain intact and valid JSON
    const getRes = await fetch(`${baseUrl}/api/nas-store`);
    assert.equal(getRes.status, 200);
    const loaded = await getRes.json();
    assert.deepEqual(loaded, validStore);
    assert.deepEqual(JSON.parse(fs.readFileSync(storePath, "utf8")), validStore);

    // No leftover tmp files
    const leftovers = fs.readdirSync(userDataDir).filter((f) => f.startsWith("nas_store.json.tmp"));
    assert.deepEqual(leftovers, []);
  });

  it("Finding 7: malformed percent-encoding and malformed JSON return 400 across POST routes while preserving 413 on oversized bodies", async () => {
    const rpcBadPct = await fetch(`${baseUrl}/api/app-rpc/%ZZ`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(rpcBadPct.status, 400);

    const gameBadPct = await fetch(`${baseUrl}/games/imported/%ZZ`);
    assert.equal(gameBadPct.status, 400);

    const jsonRoutes = [
      "/api/cmd",
      "/api/proxy",
      "/api/app-rpc/bilibili",
      "/api/market/refresh",
      "/api/ai/chat",
      "/api/casting/toggle",
      "/api/system/prefs",
      "/api/player/open",
      "/api/player/command"
    ];

    for (const route of jsonRoutes) {
      const badJsonRes = await fetch(`${baseUrl}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{invalid"
      });
      assert.equal(badJsonRes.status, 400, `expected 400 for malformed JSON on ${route}`);

      const scalarRes = await fetch(`${baseUrl}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "123"
      });
      assert.equal(scalarRes.status, 400, `expected 400 for scalar JSON on ${route}`);
    }

    // PayloadTooLarge (> 4MB) must still return 413
    const huge = "x".repeat(4 * 1024 * 1024 + 64);
    const tooLargeRes = await fetch(`${baseUrl}/api/cmd`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: huge
    });
    assert.equal(tooLargeRes.status, 413);
  });

  it("Finding 3 (Iter2): GET /api/local-scan resolves file:// URLs, percent-encoded spaces, literal %, and raw POSIX paths", async () => {
    const mediaRoot = path.join(tmpRoot, "local-media");
    const subPct = path.join(mediaRoot, "100% Real Movies");
    fs.mkdirSync(subPct, { recursive: true });
    const vidPath = path.join(subPct, "Demo 50% Cut.mkv");
    const subPath = path.join(subPct, "Demo 50% Cut.srt");
    fs.writeFileSync(vidPath, "fake-video");
    fs.writeFileSync(subPath, "1\n00:00:01,000 --> 00:00:02,000\nhi\n");

    for (const queryPath of [
      mediaRoot,
      `file://${mediaRoot}`,
      `file://${subPct.replace(/ /g, "%20")}`,
      `file://${subPct}`,
      pathToFileURL(subPct).href
    ]) {
      const res = await fetch(`${baseUrl}/api/local-scan?path=${encodeURIComponent(queryPath)}`);
      assert.equal(res.status, 200);
      const list = await res.json();
      assert.equal(list.length, 1, `expected 1 video for path=${queryPath}, got ${JSON.stringify(list)}`);
      assert.equal(list[0].fileName, "Demo 50% Cut.mkv");
      assert.equal(list[0].fullURL, pathToFileURL(vidPath).href);
      assert.deepEqual(list[0].subtitleURLs, [pathToFileURL(subPath).href]);
    }

    // Finding 4 (Iter3): directories with literal %20 and # must scan & return valid RFC file:// URLs
    const pct20Dir = path.join(mediaRoot, "100%20Real");
    const hashDir = path.join(mediaRoot, "Movie #1");
    fs.mkdirSync(pct20Dir, { recursive: true });
    fs.mkdirSync(hashDir, { recursive: true });
    const ep1 = path.join(pct20Dir, "ep1.mkv");
    const ep2 = path.join(hashDir, "ep2.mkv");
    fs.writeFileSync(ep1, "v1");
    fs.writeFileSync(ep2, "v2");

    for (const q of [pct20Dir, `file://${pct20Dir}`, pathToFileURL(pct20Dir).href]) {
      const r = await fetch(`${baseUrl}/api/local-scan?path=${encodeURIComponent(q)}`);
      assert.equal(r.status, 200);
      const list = await r.json();
      assert.equal(list.length, 1, `expected 1 video for ${q}, got ${JSON.stringify(list)}`);
      assert.equal(list[0].fullURL, pathToFileURL(ep1).href);
    }
    for (const q of [hashDir, `file://${hashDir}`, pathToFileURL(hashDir).href]) {
      const r = await fetch(`${baseUrl}/api/local-scan?path=${encodeURIComponent(q)}`);
      assert.equal(r.status, 200);
      const list = await r.json();
      assert.equal(list.length, 1, `expected 1 video for ${q}, got ${JSON.stringify(list)}`);
      assert.equal(list[0].fullURL, pathToFileURL(ep2).href);
    }
  });

  it("Finding 1 & 5 (Iter3): tick payloads include url, parseNativePlayerOpenOptions forwards subDelay, and MpvEngine.resolveSubtitleTarget strips file:// on literal %", async () => {
    const openOpts = parseNativePlayerOpenOptions({
      url: "http://nas.local/ep1.mkv",
      subDelay: -1.75,
      startSeconds: 12
    });
    assert.equal(openOpts?.subDelay, -1.75);
    assert.equal(openOpts?.startSeconds, 12);

    const mpv = new MpvEngine(tmpRoot);
    const resolved = await mpv.resolveSubtitleTarget({ url: "file:///tmp/100% Real/sub%201.srt" });
    assert.equal(resolved, "/tmp/100% Real/sub 1.srt");
    const resolvedLocalhost = await mpv.resolveSubtitleTarget({ url: "file://localhost/tmp/Movie%20%231/sub.srt" });
    assert.equal(resolvedLocalhost, "/tmp/Movie #1/sub.srt");

    mpv.binaryPath = null;
    mpv.currentUrl = "http://nas.local/ep1.mkv";
    mpv.isActive = true;
    assert.equal(mpv.getStatus().url, "http://nas.local/ep1.mkv");

    const fb = new FfmpegFallbackEngine();
    fb.ffmpegPath = null;
    fb.ffprobePath = null;
    await fb.open("http://nas.local/fb.mp4", undefined, 0, { subDelay: -1.75 });
    assert.equal(fb.getStatus().url, "http://nas.local/fb.mp4");
    assert.equal(fb.getStatus().subDelay, -1.75);
    fb.stop();
  });

  it("Finding 5 (Iter2): FfmpegFallbackEngine and gameImporter handle literal % without throwing URIError", async () => {
    const engine = new FfmpegFallbackEngine();
    // Point ffmpeg/ffprobe at /usr/bin/true so probeMetadata & launchRemux run without real binaries
    engine.ffmpegPath = "/usr/bin/true";
    engine.ffprobePath = "/usr/bin/true";

    const pctFileUrl = "file:///tmp/100% Real/50% Cut.mkv";
    await assert.doesNotReject(async () => {
      await engine.open(pctFileUrl, undefined, 0, { subDelay: 2.5 });
      engine.seek(12);
    });
    assert.equal(engine.getStatus().subDelay, 2.5);
    engine.stop();

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      return new Response("<html><body>No Title</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" }
      });
    };
    try {
      const imported = await importCustomGame(userDataDir, {
        url: "https://example.com/100%Fun/index.html"
      });
      assert.equal(imported.title, "100%Fun");

      const importedFile = await importCustomGame(userDataDir, {
        url: "https://example.com/arcade/50%Off.html"
      });
      assert.equal(importedFile.title, "50%Off");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Finding 1 (Iter4): MpvEngine.addSubtitle() during startup IPC bind delay selects external sub cleanly (including with embedded tracks) and respects explicit sid='no'", async () => {
    const fakeDir = path.join(tmpRoot, "fake-mpv-r4");
    fs.mkdirSync(fakeDir, { recursive: true });
    const fakeMpv = path.join(fakeDir, "fake-mpv.mjs");
    const logPath = path.join(fakeDir, "ipc-log.jsonl");

    const script = `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
const logPath = ${JSON.stringify(logPath)};
const hasEmbedded = args.some((a) => a.includes("embedded.mkv"));

let sid = false;
const trackList = hasEmbedded
  ? [{ id: 1, type: "sub", title: "Embedded Eng", lang: "eng", codec: "subrip", selected: false, external: false }]
  : [];

const server = net.createServer((sock) => {
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx = buf.indexOf("\\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        const [cmd, arg1, arg2, arg3, arg4] = msg.command;
        if (cmd === "sub-add" || cmd === "set_property") {
          fs.appendFileSync(logPath, JSON.stringify(msg.command) + "\\n");
        }
        let data = null;
        if (cmd === "sub-add") {
          const newId = trackList.filter((t) => t.type === "sub").length + 1;
          if (arg2 === "select") {
            trackList.forEach((t) => { if (t.type === "sub") t.selected = false; });
            sid = newId;
          }
          trackList.push({
            id: newId,
            type: "sub",
            title: arg3 || "External",
            lang: arg4 || "",
            codec: "subrip",
            selected: arg2 === "select",
            external: true
          });
        } else if (cmd === "set_property" && arg1 === "sid") {
          sid = arg2 === "no" ? false : Number(arg2);
          trackList.forEach((t) => { if (t.type === "sub") t.selected = sid === t.id; });
        } else if (cmd === "get_property") {
          if (arg1 === "track-list") data = trackList;
          else if (arg1 === "sid") data = sid;
          else if (arg1 === "aid") data = 1;
          else if (arg1 === "pause") data = false;
          else if (arg1 === "eof-reached") data = false;
          else if (arg1 === "core-idle") data = false;
          else if (arg1 === "paused-for-cache") data = false;
          else if (arg1 === "time-pos") data = 1;
          else if (arg1 === "duration") data = 120;
          else if (arg1 === "speed") data = 1;
          else if (arg1 === "sub-delay") data = 0;
        }
        sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
      }
      idx = buf.indexOf("\\n");
    }
  });
});

// Wait for deterministic gate file before binding IPC socket so addSubtitle() always exercises the pre-connect race
const gatePath = sockPath + ".gate";
const gateTimer = setInterval(() => {
  if (fs.existsSync(gatePath)) {
    clearInterval(gateTimer);
    server.listen(sockPath);
  }
}, 15);
process.on("SIGTERM", () => {
  clearInterval(gateTimer);
  server.close();
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
    fs.writeFileSync(fakeMpv, script, { mode: 0o755 });

    // Scenario 1: No embedded tracks -> addSubtitle while IPC is still unbound -> sid=1, selected=true
    const engine = new MpvEngine(tmpRoot);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(fakeDir, "s1.sock");
    try {
      const openPromise = engine.open({ url: "http://127.0.0.1:9999/ep1.mkv" });
      await new Promise((r) => setTimeout(r, 120));
      const added = await engine.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      assert.equal(added, true);
      fs.writeFileSync(engine.socketPath + ".gate", "go");
      await openPromise;
      const st = engine.getStatus();
      assert.equal(st.selectedSubtitleTrack, 1);
      assert.equal(st.subtitleTracks?.length, 1);
      assert.equal(st.subtitleTracks?.[0]?.selected, true);

      const cmds = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.ok(cmds.some((c) => c[0] === "sub-add" && c[2] === "select"));
      assert.equal(cmds.some((c) => c[0] === "set_property" && c[1] === "sid" && c[2] === "no"), false);
    } finally {
      engine.dispose();
    }

    // Scenario 1B: With embedded track (id=1) -> external track gets id=2 and must NOT be clobbered back to sid=1
    fs.writeFileSync(logPath, "");
    const engineEmb = new MpvEngine(tmpRoot);
    engineEmb.binaryPath = fakeMpv;
    engineEmb.socketPath = path.join(fakeDir, "s2.sock");
    try {
      const openPromise = engineEmb.open({ url: "http://127.0.0.1:9999/embedded.mkv" });
      await new Promise((r) => setTimeout(r, 120));
      const added = await engineEmb.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      assert.equal(added, true);
      fs.writeFileSync(engineEmb.socketPath + ".gate", "go");
      await openPromise;
      const st = engineEmb.getStatus();
      assert.equal(st.selectedSubtitleTrack, 2);
      assert.equal(st.subtitleTracks?.find((t) => t.id === 2)?.selected, true);
      assert.equal(st.subtitleTracks?.find((t) => t.id === 1)?.selected, false);
    } finally {
      engineEmb.dispose();
    }

    // Scenario 1C: addSubtitle during bind delay followed by explicit setSubtitleTrack("no") before connect
    fs.writeFileSync(logPath, "");
    const engineOff = new MpvEngine(tmpRoot);
    engineOff.binaryPath = fakeMpv;
    engineOff.socketPath = path.join(fakeDir, "s3.sock");
    try {
      const openPromise = engineOff.open({ url: "http://127.0.0.1:9999/ep1.mkv" });
      await new Promise((r) => setTimeout(r, 120));
      await engineOff.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      engineOff.setSubtitleTrack("no");
      fs.writeFileSync(engineOff.socketPath + ".gate", "go");
      await openPromise;
      assert.equal(engineOff.getStatus().selectedSubtitleTrack, "no");
      const cmds = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.ok(cmds.some((c) => c[0] === "set_property" && c[1] === "sid" && c[2] === "no"));
    } finally {
      engineOff.dispose();
    }
  });

  it("Finding 2 & 3 (Iter4): POST /api/system/speedtest resolves encoded/UTF-8/space/#/percent file:// URLs and /api/local-scan avoids unencoded # fragment prefix collision", async () => {
    const media2 = path.join(tmpRoot, "media2-r4");
    const spaceDir = path.join(media2, "My Videos");
    const utf8Dir = path.join(media2, "中文电影");
    const prefixDir = path.join(media2, "Movie");
    const hashDir = path.join(media2, "Movie#1");
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.mkdirSync(utf8Dir, { recursive: true });
    fs.mkdirSync(prefixDir, { recursive: true });
    fs.mkdirSync(hashDir, { recursive: true });

    const payload = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const spaceFile = path.join(spaceDir, "my movie 50%.mp4");
    const utf8File = path.join(utf8Dir, "龙猫.mp4");
    const wrongFile = path.join(prefixDir, "wrong_folder.mp4");
    const rightFile = path.join(hashDir, "right_folder#cut 50%.mp4");
    fs.writeFileSync(spaceFile, payload);
    fs.writeFileSync(utf8File, payload);
    fs.writeFileSync(wrongFile, payload);
    fs.writeFileSync(rightFile, payload);

    // Finding 3: unencoded file:///.../Movie#1 and encoded file:///.../Movie%231 must scan Movie#1, never Movie/
    for (const scanTarget of [`file://${hashDir}`, pathToFileURL(hashDir).href]) {
      const scanRes = await fetch(`${baseUrl}/api/local-scan?path=${encodeURIComponent(scanTarget)}`);
      assert.equal(scanRes.status, 200);
      const scanned = await scanRes.json();
      assert.equal(scanned.length, 1, `expected 1 file for ${scanTarget}, got ${JSON.stringify(scanned)}`);
      assert.equal(scanned[0].fileName, "right_folder#cut 50%.mp4");
      assert.equal(scanned[0].fullURL, pathToFileURL(rightFile).href);
    }

    // Finding 2: runNetworkSpeedTest() must return numeric nasMbps for spaces, UTF-8, #, and %
    const storePath = path.join(userDataDir, "nas_store.json");
    const origStore = fs.existsSync(storePath) ? fs.readFileSync(storePath, "utf8") : null;
    try {
      for (const [label, filePath] of [
        ["SpaceDrive", spaceFile],
        ["Utf8Drive", utf8File],
        ["HashDrive", rightFile]
      ]) {
        fs.writeFileSync(
          storePath,
          JSON.stringify({
            servers: [{ id: "s1", name: label, baseURL: `file://${path.dirname(filePath)}` }],
            items: [{ id: "m1", files: [{ id: "f1", serverID: "s1", remoteURL: pathToFileURL(filePath).href, sizeBytes: payload.length }] }]
          })
        );
        const speedRes = await fetch(`${baseUrl}/api/system/speedtest`, { method: "POST" });
        assert.equal(speedRes.status, 200);
        const speedJson = await speedRes.json();
        assert.equal(speedJson.nasTarget, label);
        assert.equal(typeof speedJson.nasMbps, "number", `expected numeric nasMbps for ${label}, got ${JSON.stringify(speedJson)}`);
        assert.ok(speedJson.nasMbps > 0);
      }
    } finally {
      if (origStore !== null) fs.writeFileSync(storePath, origStore);
      else if (fs.existsSync(storePath)) fs.unlinkSync(storePath);
    }
  });

  it("Iter5 Finding 1: MpvEngine.connectIPC() aborts promptly when stop()/dispose() is called before IPC binds", async () => {
    const mpvTmp = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-ipc-abort-"));
    const idleBin = path.join(mpvTmp, "idle-mpv.mjs");
    fs.writeFileSync(idleBin, "#!/usr/bin/env node\nsetInterval(() => {}, 1000);\n", { mode: 0o755 });

    const engine = new MpvEngine(mpvTmp);
    engine.binaryPath = idleBin;
    engine.socketPath = path.join(mpvTmp, "never-bound.sock");
    try {
      const startMs = Date.now();
      const openPromise = engine.open({ url: "http://127.0.0.1:9999/video.mkv" });
      await new Promise((r) => setTimeout(r, 40));
      engine.stop();
      await openPromise;
      const elapsedMs = Date.now() - startMs;
      assert.ok(elapsedMs < 1000, `expected connectIPC() to abort promptly on stop(), took ${elapsedMs}ms`);
      assert.equal(engine.getStatus().isActive, false);
    } finally {
      engine.dispose();
      fs.rmSync(mpvTmp, { recursive: true, force: true });
    }
  });

  it("Iter6 Finding 1: MpvEngine playbackSessionSeq blocks cross-video subtitle injection and temp-file/state leaks across addSubtitle() and spawnForPlayback() (Probes 1A, 1B, 1C)", async () => {
    const raceDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-r6-sub-race-"));
    const fakeMpv = path.join(raceDir, "fake-mpv.mjs");
    const logPath = path.join(raceDir, "ipc-cmds.jsonl");

    const script = `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
const mediaUrl = [...args].reverse().find((a) => !a.startsWith("-")) || "";
const logPath = ${JSON.stringify(logPath)};

let sid = false;
const trackList = [];

const server = net.createServer((sock) => {
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx = buf.indexOf("\\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        const [cmd, arg1, arg2, arg3, arg4] = msg.command;
        if (cmd === "sub-add" || cmd === "set_property") {
          fs.appendFileSync(logPath, JSON.stringify({ mediaUrl, command: msg.command }) + "\\n");
        }
        let data = null;
        if (cmd === "sub-add") {
          const newId = trackList.filter((t) => t.type === "sub").length + 1;
          if (arg2 === "select") {
            trackList.forEach((t) => { if (t.type === "sub") t.selected = false; });
            sid = newId;
          }
          trackList.push({
            id: newId,
            type: "sub",
            title: arg3 || "External",
            lang: arg4 || "",
            codec: "subrip",
            selected: arg2 === "select",
            external: true
          });
        } else if (cmd === "set_property" && arg1 === "sid") {
          sid = arg2 === "no" ? false : Number(arg2);
          trackList.forEach((t) => { if (t.type === "sub") t.selected = sid === t.id; });
        } else if (cmd === "get_property") {
          if (arg1 === "track-list") data = trackList;
          else if (arg1 === "sid") data = sid;
          else if (arg1 === "aid") data = 1;
          else if (arg1 === "pause") data = false;
          else if (arg1 === "eof-reached") data = false;
          else if (arg1 === "core-idle") data = false;
          else if (arg1 === "paused-for-cache") data = false;
          else if (arg1 === "time-pos") data = 1;
          else if (arg1 === "duration") data = 120;
          else if (arg1 === "speed") data = 1;
          else if (arg1 === "sub-delay") data = 0;
        }
        sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
      }
      idx = buf.indexOf("\\n");
    }
  });
});

server.listen(sockPath);
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
    fs.writeFileSync(fakeMpv, script, { mode: 0o755 });

    let onSubRequest = null;
    let pendingSubRes = null;
    const subHttpServer = http.createServer((req, res) => {
      if (req.url?.startsWith("/subA.srt")) {
        pendingSubRes = res;
        if (onSubRequest) {
          const cb = onSubRequest;
          onSubRequest = null;
          cb();
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => subHttpServer.listen(0, "127.0.0.1", resolve));
    const subAddr = subHttpServer.address();
    const subAUrl = `http://127.0.0.1:${subAddr.port}/subA.srt`;

    const waitForSubRequest = () =>
      new Promise((resolve) => {
        if (pendingSubRes) {
          resolve();
          return;
        }
        onSubRequest = resolve;
      });
    const releaseSubResponse = () => {
      if (pendingSubRes) {
        const res = pendingSubRes;
        pendingSubRes = null;
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("1\n00:00:01,000 --> 00:00:02,000\nVideo A Subtitle\n");
      }
    };
    const listOwnTempSubs = () =>
      fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`coraos-sub-${process.pid}-`));

    const engine = new MpvEngine(raceDir);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(raceDir, "mpv.sock");
    const baselineTemps = new Set(listOwnTempSubs());

    try {
      // Probe 1A: addSubtitle(auth) on videoA racing with open(videoB)
      fs.writeFileSync(logPath, "");
      await engine.open({ url: "http://127.0.0.1:9999/videoA.mkv" });
      const add1aPromise = engine.addSubtitle({
        url: subAUrl,
        title: "VideoA-Auth-Sub",
        headers: { Authorization: "Basic dGVzdDp0ZXN0" }
      });
      await waitForSubRequest();
      await engine.open({ url: "http://127.0.0.1:9999/videoB.mkv" });
      releaseSubResponse();
      const addResult1a = await add1aPromise;
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(addResult1a, false);
      const cmds1a = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [];
      const videoBSubs1a = cmds1a.filter(
        (e) => e.mediaUrl === "http://127.0.0.1:9999/videoB.mkv" && e.command[0] === "sub-add"
      );
      assert.equal(videoBSubs1a.length, 0, `Video B unexpectedly received sub-add: ${JSON.stringify(videoBSubs1a)}`);
      assert.equal(engine.addedSubtitles.length, 0);
      assert.equal(engine.getStatus().selectedSubtitleTrack, "no");
      assert.equal(engine.getStatus().subtitleTracks?.length ?? 0, 0);
      const newTemps1a = listOwnTempSubs().filter((f) => !baselineTemps.has(f));
      assert.deepEqual(newTemps1a, []);

      // Probe 1B: addSubtitle(auth) racing with stop()
      fs.writeFileSync(logPath, "");
      await engine.open({ url: "http://127.0.0.1:9999/videoA2.mkv" });
      const add1bPromise = engine.addSubtitle({
        url: subAUrl,
        title: "VideoA-Stop-Sub",
        headers: { Authorization: "Basic dGVzdDp0ZXN0" }
      });
      await waitForSubRequest();
      engine.stop();
      releaseSubResponse();
      const addResult1b = await add1bPromise;
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(addResult1b, false);
      assert.equal(engine.addedSubtitles.length, 0);
      assert.equal(engine.subtitleSelectionExplicit, false);
      assert.equal(engine.tempSubtitleFiles.length, 0);
      const newTemps1b = listOwnTempSubs().filter((f) => !baselineTemps.has(f));
      assert.deepEqual(newTemps1b, []);

      // Probe 1C: post-connect spawnForPlayback(videoA, [authSub]) racing with open(videoB)
      fs.writeFileSync(logPath, "");
      const open1cPromise = engine.open({
        url: "http://127.0.0.1:9999/videoA3.mkv",
        subtitles: [
          {
            url: subAUrl,
            title: "VideoA-Init-Sub",
            headers: { Authorization: "Basic dGVzdDp0ZXN0" }
          }
        ]
      });
      await waitForSubRequest();
      await engine.open({ url: "http://127.0.0.1:9999/videoB3.mkv" });
      releaseSubResponse();
      await open1cPromise;
      await new Promise((r) => setTimeout(r, 30));

      const cmds1c = fs.existsSync(logPath)
        ? fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [];
      const videoBSubs1c = cmds1c.filter(
        (e) => e.mediaUrl === "http://127.0.0.1:9999/videoB3.mkv" && e.command[0] === "sub-add"
      );
      assert.equal(videoBSubs1c.length, 0, `Video B unexpectedly received initial sub from Video A: ${JSON.stringify(videoBSubs1c)}`);
      assert.equal(engine.getStatus().url, "http://127.0.0.1:9999/videoB3.mkv");
      assert.equal(engine.getStatus().subtitleTracks?.length ?? 0, 0);
      assert.equal(engine.getStatus().selectedSubtitleTrack, "no");
      const newTemps1c = listOwnTempSubs().filter((f) => !baselineTemps.has(f));
      assert.deepEqual(newTemps1c, []);
    } finally {
      releaseSubResponse();
      engine.dispose();
      await new Promise((resolve) => subHttpServer.close(resolve));
      fs.rmSync(raceDir, { recursive: true, force: true });
    }
  });

  it("Iter7 Finding 1: MpvEngine retries transient sub-add errors on slow stream load, resets selectedSubtitleTrack on permanent failure, and avoids addSubtitle state pollution", async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-r7-sub-"));
    const fakeMpv = path.join(testDir, "fake-mpv.mjs");

    const script = `#!/usr/bin/env node
import net from "node:net";

const args = process.argv.slice(2);
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
const mediaUrl = [...args].reverse().find((a) => !a.startsWith("-")) || "";

let subAddCalls = 0;
let sid = false;
const trackList = [];

const server = net.createServer((sock) => {
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx = buf.indexOf("\\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        const [cmd, arg1, arg2, arg3, arg4] = msg.command;
        if (cmd === "sub-add") {
          subAddCalls++;
          if (mediaUrl.includes("always-fail") || (mediaUrl.includes("slow-load") && subAddCalls <= 3)) {
            sock.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "error running command" }) + "\\n");
            idx = buf.indexOf("\\n");
            continue;
          }
          if (String(arg1).includes("bad-sub")) {
            sock.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "error running command" }) + "\\n");
            idx = buf.indexOf("\\n");
            continue;
          }
          const newId = trackList.filter((t) => t.type === "sub").length + 1;
          if (arg2 === "select") {
            trackList.forEach((t) => { if (t.type === "sub") t.selected = false; });
            sid = newId;
          }
          trackList.push({
            id: newId,
            type: "sub",
            title: arg3 || "External",
            lang: arg4 || "",
            codec: "subrip",
            selected: arg2 === "select",
            external: true
          });
          sock.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "success" }) + "\\n");
        } else {
          let data = null;
          if (cmd === "set_property" && arg1 === "sid") {
            sid = arg2 === "no" ? false : Number(arg2);
            trackList.forEach((t) => { if (t.type === "sub") t.selected = sid === t.id; });
          } else if (cmd === "get_property") {
            if (arg1 === "track-list") data = trackList;
            else if (arg1 === "sid") data = sid;
            else if (arg1 === "aid") data = 1;
            else if (arg1 === "pause") data = false;
            else if (arg1 === "eof-reached") data = false;
            else if (arg1 === "core-idle") data = false;
            else if (arg1 === "paused-for-cache") data = false;
            else if (arg1 === "time-pos") data = 1;
            else if (arg1 === "duration") data = 120;
            else if (arg1 === "speed") data = 1;
            else if (arg1 === "sub-delay") data = 0;
          }
          sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
        }
      }
      idx = buf.indexOf("\\n");
    }
  });
});

server.listen(sockPath);
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
    fs.writeFileSync(fakeMpv, script, { mode: 0o755 });

    const engine = new MpvEngine(testDir);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(testDir, "mpv.sock");

    try {
      // 1A: Slow stream load: first 3 sub-add attempts fail transiently -> retry succeeds on 4th
      await engine.open({
        url: "http://127.0.0.1:9999/slow-load.mkv",
        subtitles: [{ url: "http://127.0.0.1:9999/sub1.srt", title: "SlowSub", lang: "zh" }]
      });
      const stSlow = engine.getStatus();
      assert.equal(stSlow.subtitleTracks?.length, 1);
      assert.equal(stSlow.selectedSubtitleTrack, 1);

      // 1B: addSubtitle() when IPC is connected & sub-add fails must return false without polluting state
      await engine.open({ url: "http://127.0.0.1:9999/normal.mkv" });
      assert.equal(engine.addedSubtitles.length, 0);
      assert.equal(engine.subtitleSelectionExplicit, false);
      const okBad = await engine.addSubtitle({ path: "/tmp/bad-sub.srt", title: "Bad" });
      assert.equal(okBad, false);
      assert.equal(engine.addedSubtitles.length, 0);
      assert.equal(engine.subtitleSelectionExplicit, false);
      assert.equal(engine.getStatus().selectedSubtitleTrack, "no");

      // 1C: Permanent sub-add failure during open() must not leave selectedSubtitleTrack pointing to 1
      await engine.open({
        url: "http://127.0.0.1:9999/always-fail.mkv",
        subtitles: [{ path: "/tmp/fail.srt", title: "Fail" }]
      });
      assert.equal(engine.getStatus().selectedSubtitleTrack, "no");
      assert.equal(engine.getStatus().subtitleTracks?.length ?? 0, 0);

      // 1D: Live mpv (if installed) with 450ms delayed HTTP media + immediate SRT mounts subtitle reliably via retry
      const liveLoc = MpvEngine.locateBinary();
      if (liveLoc.path) {
        const headlessWrapper = path.join(testDir, "mpv-headless.mjs");
        fs.writeFileSync(
          headlessWrapper,
          `#!/usr/bin/env node
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
if (args.includes("--version") || args.includes("--audio-device=help")) {
  const p = spawn(${JSON.stringify(liveLoc.path)}, args, { stdio: "inherit" });
  p.on("exit", (c) => process.exit(c ?? 0));
} else {
  const injected = args.length > 0 ? [...args.slice(0, -1), "--no-config", "--vo=null", "--ao=null", args[args.length - 1]] : args;
  const p = spawn(${JSON.stringify(liveLoc.path)}, injected, { stdio: "ignore" });
  process.on("SIGTERM", () => { try { p.kill("SIGTERM"); } catch {} });
  p.on("exit", (c) => process.exit(c ?? 0));
}
`,
          { mode: 0o755 }
        );
        const sampleRate = 8000;
        const numSamples = sampleRate * 2;
        const dataSize = numSamples * 2;
        const wav = Buffer.alloc(44 + dataSize);
        wav.write("RIFF", 0);
        wav.writeUInt32LE(36 + dataSize, 4);
        wav.write("WAVE", 8);
        wav.write("fmt ", 12);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(sampleRate, 24);
        wav.writeUInt32LE(sampleRate * 2, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write("data", 36);
        wav.writeUInt32LE(dataSize, 40);

        const slowServer = http.createServer((req, res) => {
          if (req.url === "/slow.wav") {
            setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
                res.end(wav);
              }
            }, 450);
            return;
          }
          if (req.url === "/sub.srt") {
            res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("1\n00:00:00,000 --> 00:00:01,500\nDelayed Media Subtitle\n");
            return;
          }
          res.writeHead(404);
          res.end();
        });
        await new Promise((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
        const slowPort = slowServer.address().port;
        const liveEngine = new MpvEngine(testDir);
        liveEngine.binaryPath = headlessWrapper;
        liveEngine.socketPath = path.join(testDir, "live-slow.sock");
        try {
          await liveEngine.open({
            url: `http://127.0.0.1:${slowPort}/slow.wav`,
            subtitles: [{ url: `http://127.0.0.1:${slowPort}/sub.srt`, title: "DelayedSub", lang: "zh" }]
          });
          const liveStatus = liveEngine.getStatus();
          assert.ok((liveStatus.subtitleTracks?.length ?? 0) >= 1, `expected live mpv subtitleTracks >= 1, got ${JSON.stringify(liveStatus)}`);
          assert.notEqual(liveStatus.selectedSubtitleTrack, "no");
        } finally {
          liveEngine.dispose();
          slowServer.closeAllConnections?.();
          await new Promise((resolve) => slowServer.close(resolve));
        }
      }
    } finally {
      engine.dispose();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("Iter7 Finding 2: MpvEngine syncs setAudioFilter/setRate/setPaused during connectIPC startup window and preserves paused state across darwin syncBounds respawn", async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-r7-sync-"));
    const fakeMpv = path.join(testDir, "fake-mpv.mjs");
    const logPath = path.join(testDir, "cmds.jsonl");

    const script = `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
const logPath = ${JSON.stringify(logPath)};
fs.appendFileSync(logPath, JSON.stringify({ event: "spawn", args }) + "\\n");

let paused = args.includes("--pause=yes");
let speed = 1;
const speedArg = args.find((a) => a.startsWith("--speed="));
if (speedArg) speed = Number(speedArg.slice("--speed=".length)) || 1;
let af = "";

const server = net.createServer((sock) => {
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx = buf.indexOf("\\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        const [cmd, arg1, arg2] = msg.command;
        if (cmd === "set_property") {
          fs.appendFileSync(logPath, JSON.stringify({ event: "ipc", command: msg.command }) + "\\n");
          if (arg1 === "pause") paused = Boolean(arg2);
          else if (arg1 === "speed") speed = Number(arg2);
          else if (arg1 === "af") af = String(arg2 ?? "");
        }
        let data = null;
        if (cmd === "get_property") {
          if (arg1 === "pause") data = paused;
          else if (arg1 === "speed") data = speed;
          else if (arg1 === "af") data = af;
          else if (arg1 === "time-pos") data = 10;
          else if (arg1 === "duration") data = 200;
          else if (arg1 === "eof-reached") data = false;
          else if (arg1 === "core-idle") data = false;
          else if (arg1 === "paused-for-cache") data = false;
          else if (arg1 === "track-list") data = [];
          else if (arg1 === "aid") data = 1;
          else if (arg1 === "sid") data = false;
          else if (arg1 === "sub-delay") data = 0;
        }
        sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
      }
      idx = buf.indexOf("\\n");
    }
  });
});

const gatePath = sockPath + ".gate";
const useGate = fs.existsSync(sockPath + ".usegate");
if (useGate) {
  const timer = setInterval(() => {
    if (fs.existsSync(gatePath)) {
      clearInterval(timer);
      server.listen(sockPath);
    }
  }, 15);
} else {
  server.listen(sockPath);
}
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
    fs.writeFileSync(fakeMpv, script, { mode: 0o755 });

    const engine = new MpvEngine(testDir);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(testDir, "mpv.sock");

    try {
      // 2A: Startup connectIPC window desync
      fs.writeFileSync(engine.socketPath + ".usegate", "1");
      const openPromise = engine.open({ url: "http://127.0.0.1:9999/startup.mkv" });
      engine.setAudioFilter({ nightMode: true, dialogueEnhance: true });
      engine.setRate(1.75);
      engine.setPaused(true);
      await new Promise((r) => setTimeout(r, 80));
      fs.writeFileSync(engine.socketPath + ".gate", "go");
      await openPromise;

      const st2a = engine.getStatus();
      assert.deepEqual(st2a.audioFilter, { nightMode: true, dialogueEnhance: true });
      assert.equal(st2a.playbackRate, 1.75);
      assert.equal(st2a.isPlaying, false);
      assert.equal(st2a.paused, true);

      const log2a = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.ok(log2a.some((e) => e.event === "ipc" && e.command[1] === "af" && String(e.command[2]).startsWith("lavfi=[")));
      assert.ok(log2a.some((e) => e.event === "ipc" && e.command[1] === "speed" && e.command[2] === 1.75));
      assert.ok(log2a.some((e) => e.event === "ipc" && e.command[1] === "pause" && e.command[2] === true));

      // 2B: darwin syncBounds respawn preserves paused state
      if (process.platform === "darwin") {
        try { fs.unlinkSync(engine.socketPath + ".usegate"); } catch {}
        try { fs.unlinkSync(engine.socketPath + ".gate"); } catch {}
        fs.writeFileSync(logPath, "");
        await engine.open(
          { url: "http://127.0.0.1:9999/resize.mkv" },
          { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1, screenIndex: 0 }
        );
        assert.equal(engine.getStatus().isPlaying, true);
        engine.setPaused(true);
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(engine.getStatus().isPlaying, false);

        engine.syncBounds({ x: 20, y: 20, width: 1600, height: 900, scaleFactor: 1, screenIndex: 0 });
        await new Promise((r) => setTimeout(r, 450));

        const st2b = engine.getStatus();
        assert.equal(st2b.isPlaying, false);
        assert.equal(st2b.paused, true);
        const log2b = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
        const spawns = log2b.filter((e) => e.event === "spawn");
        assert.equal(spawns.length, 2);
        assert.ok(spawns[1].args.includes("--pause=yes"));
      }
    } finally {
      engine.dispose();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("Iter7 Finding 3: DlnaRenderer async Play does not overwrite concurrent Stop or SetAVTransportURI", async () => {
    let releasePlay = null;
    const dlna = new DlnaRenderer({
      deviceId: "dlna-t5-r7-race",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => 0,
      enableSsdp: false,
      callbacks: {
        onPlay: () =>
          new Promise((resolve) => {
            releasePlay = resolve;
          })
      }
    });
    dlna.start();

    const httpServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString("utf8");
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      const handled = await dlna.handleHttpRequest(req, res, pathname, body);
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = httpServer.address().port;
    const soapUrl = `http://127.0.0.1:${port}/dlna/avtransport/control`;

    const callSoap = (action, innerXml) =>
      fetch(soapUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPACTION: `"urn:schemas-upnp-org:service:AVTransport:1#${action}"`
        },
        body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${innerXml}</u:${action}></s:Body></s:Envelope>`
      });

    try {
      // Case A: Play(uri1) -> Stop while onPlay is awaiting -> Stop state must survive
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const play1Promise = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await new Promise((r) => setTimeout(r, 40));
      await callSoap("Stop", "<InstanceID>0</InstanceID>");
      releasePlay?.();
      await play1Promise;
      const stAfterStop = dlna.getStatus();
      assert.equal(stAfterStop.transportState, "STOPPED");
      assert.equal(stAfterStop.sessionId, null);

      // Case B: Play(uri1) -> SetAVTransportURI(uri2) while onPlay is awaiting -> uri2 & sid2 must survive
      releasePlay = null;
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const play2Promise = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await new Promise((r) => setTimeout(r, 40));
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri2.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const sid2 = dlna.getStatus().sessionId;
      releasePlay?.();
      await play2Promise;
      const stAfterReplace = dlna.getStatus();
      assert.equal(stAfterReplace.currentUri, "http://127.0.0.1/uri2.mp4");
      assert.equal(stAfterReplace.sessionId, sid2);
      assert.notEqual(stAfterReplace.transportState, "PLAYING");
    } finally {
      releasePlay?.();
      dlna.stop();
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  it("Iter8 Finding 1: MpvEngine.togglePlay() preserves pause intent during connectIPC() (1x/2x) and mid-sub-add-retry before first pollState()", async () => {
    const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-r8-toggle-"));
    const fakeMpv = path.join(testDir, "fake-mpv.mjs");
    const logPath = path.join(testDir, "cmds.jsonl");

    const script = `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
const mediaUrl = [...args].reverse().find((a) => !a.startsWith("-")) || "";
const logPath = ${JSON.stringify(logPath)};

let paused = args.includes("--pause=yes");
let subAddCalls = 0;
let sid = false;
const trackList = [];

const server = net.createServer((sock) => {
  let buf = "";
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx = buf.indexOf("\\n");
    while (idx >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        const msg = JSON.parse(line);
        const [cmd, arg1, arg2, arg3, arg4] = msg.command;
        if (cmd === "sub-add") {
          subAddCalls++;
          if (subAddCalls === 1) {
            fs.writeFileSync(sockPath + ".substarted", "1");
          }
          if (mediaUrl.includes("sub-retry") && subAddCalls <= 3) {
            sock.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "error running command" }) + "\\n");
            idx = buf.indexOf("\\n");
            continue;
          }
          const newId = trackList.filter((t) => t.type === "sub").length + 1;
          trackList.push({
            id: newId,
            type: "sub",
            title: arg3 || "External",
            lang: arg4 || "",
            codec: "subrip",
            selected: arg2 === "select",
            external: true
          });
          if (arg2 === "select") sid = newId;
          sock.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "success" }) + "\\n");
          idx = buf.indexOf("\\n");
          continue;
        }
        if (cmd === "cycle" && arg1 === "pause") {
          paused = !paused;
          fs.appendFileSync(logPath, JSON.stringify({ event: "cycle_pause", paused }) + "\\n");
        } else if (cmd === "set_property" && arg1 === "pause") {
          paused = Boolean(arg2);
          fs.appendFileSync(logPath, JSON.stringify({ event: "set_pause", paused }) + "\\n");
        }
        let data = null;
        if (cmd === "get_property") {
          if (arg1 === "pause") data = paused;
          else if (arg1 === "track-list") data = trackList;
          else if (arg1 === "sid") data = sid;
          else if (arg1 === "aid") data = 1;
          else if (arg1 === "time-pos") data = 1;
          else if (arg1 === "duration") data = 120;
          else if (arg1 === "speed") data = 1;
          else if (arg1 === "sub-delay") data = 0;
          else if (arg1 === "eof-reached") data = false;
          else if (arg1 === "core-idle") data = false;
          else if (arg1 === "paused-for-cache") data = false;
        }
        sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
      }
      idx = buf.indexOf("\\n");
    }
  });
});

const gatePath = sockPath + ".gate";
if (fs.existsSync(sockPath + ".usegate")) {
  const timer = setInterval(() => {
    if (fs.existsSync(gatePath)) {
      clearInterval(timer);
      server.listen(sockPath);
    }
  }, 15);
} else {
  server.listen(sockPath);
}
process.on("SIGTERM", () => {
  server.close();
  process.exit(0);
});
setInterval(() => {}, 1000);
`;
    fs.writeFileSync(fakeMpv, script, { mode: 0o755 });

    const engine = new MpvEngine(testDir);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(testDir, "mpv.sock");

    try {
      // 1A: 1x togglePlay() during connectIPC() -> must pause (paused=true, isPlaying=false)
      fs.writeFileSync(logPath, "");
      fs.writeFileSync(engine.socketPath + ".usegate", "1");
      const p1 = engine.open({ url: "http://127.0.0.1:9999/toggle1.mkv" });
      engine.togglePlay();
      await new Promise((r) => setTimeout(r, 80));
      fs.writeFileSync(engine.socketPath + ".gate", "go");
      await p1;
      assert.equal(engine.getStatus().paused, true);
      assert.equal(engine.getStatus().isPlaying, false);
      const cmds1 = fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      assert.ok(cmds1.some((c) => c.paused === true));
      assert.equal(cmds1.some((c) => c.paused === false), false);

      // 1B: 2x togglePlay() during connectIPC() -> pause then resume -> must end playing (paused=false, isPlaying=true)
      try { fs.unlinkSync(engine.socketPath + ".gate"); } catch {}
      fs.writeFileSync(logPath, "");
      const p2 = engine.open({ url: "http://127.0.0.1:9999/toggle2.mkv" });
      engine.togglePlay();
      engine.togglePlay();
      await new Promise((r) => setTimeout(r, 80));
      fs.writeFileSync(engine.socketPath + ".gate", "go");
      await p2;
      assert.equal(engine.getStatus().paused, false);
      assert.equal(engine.getStatus().isPlaying, true);

      // 1C: 1x togglePlay() mid-sub-add-retry (after connectIPC, before first pollState) -> must pause cleanly
      try { fs.unlinkSync(engine.socketPath + ".usegate"); } catch {}
      try { fs.unlinkSync(engine.socketPath + ".gate"); } catch {}
      try { fs.unlinkSync(engine.socketPath + ".substarted"); } catch {}
      fs.writeFileSync(logPath, "");
      const p3 = engine.open({
        url: "http://127.0.0.1:9999/sub-retry.mkv",
        subtitles: [{ url: "http://127.0.0.1:9999/s.srt", title: "Sub", lang: "zh" }]
      });
      const deadline = Date.now() + 2000;
      while (!fs.existsSync(engine.socketPath + ".substarted") && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(fs.existsSync(engine.socketPath + ".substarted"), true);
      engine.togglePlay();
      await p3;
      assert.equal(engine.getStatus().paused, true);
      assert.equal(engine.getStatus().isPlaying, false);
      const cmds3 = fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      assert.ok(cmds3.some((c) => c.paused === true));
      assert.equal(cmds3.some((c) => c.paused === false), false);
    } finally {
      engine.dispose();
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  });

  it("Iter8 Finding 2: CastSessionCoordinator fences handleDlnaPlay() across async suspendChannel() against Stop, SetAVTransportURI replacement, and stopFromHost()", async () => {
    const pendingSuspends = [];
    const rendererCmds = [];
    const castStates = [];

    let dlna = null;
    const coordinator = new CastSessionCoordinator({
      getDlnaRenderer: () => dlna,
      isPlayerActive: () => false,
      pausePlayer: () => {},
      seekPlayer: () => {},
      stopPlayer: () => {},
      stopDrmPlayer: () => {},
      suspendChannel: () =>
        new Promise((resolve) => {
          pendingSuspends.push(resolve);
        }),
      keepDisplayAwake: () => {},
      sendToRenderer: (cmd) => rendererCmds.push(cmd),
      broadcastCastState: (payload) => castStates.push(payload)
    });

    dlna = new DlnaRenderer({
      deviceId: "dlna-t5-r8-coord",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => 0,
      enableSsdp: false,
      callbacks: {
        onUriChange: (spec) => coordinator.handleDlnaUriChange(spec),
        onPlay: (spec) => coordinator.handleDlnaPlay(spec),
        onPause: () => coordinator.handleDlnaPause(),
        onSeek: (sec) => coordinator.handleDlnaSeek(sec),
        onStop: () => coordinator.handleDlnaStop()
      }
    });
    dlna.start();

    const httpServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString("utf8");
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      const handled = await dlna.handleHttpRequest(req, res, pathname, body);
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = httpServer.address().port;
    const soapUrl = `http://127.0.0.1:${port}/dlna/avtransport/control`;

    const callSoap = (action, innerXml) =>
      fetch(soapUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPACTION: `"urn:schemas-upnp-org:service:AVTransport:1#${action}"`
        },
        body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${innerXml}</u:${action}></s:Body></s:Envelope>`
      });

    const waitFor = async (cond, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (!cond()) {
        if (Date.now() >= deadline) {
          throw new Error(`waitFor timed out after ${timeoutMs}ms`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    try {
      // Case 1: Play(uri1) -> Stop while suspendChannel() is pending -> no stale open
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const play1P = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await waitFor(() => pendingSuspends.length >= 1);
      assert.equal(pendingSuspends.length, 1);
      await callSoap("Stop", "<InstanceID>0</InstanceID>");
      pendingSuspends.shift()();
      await play1P;

      assert.equal(dlna.getStatus().transportState, "STOPPED");
      assert.equal(dlna.getStatus().sessionId, null);
      assert.equal(coordinator.activeSession, null);
      assert.equal(rendererCmds.some((c) => c.action === "open"), false);

      // Case 2: Play(uri1) -> SetAVTransportURI(uri2) -> Play(uri2), uri2 resolves before stale uri1
      rendererCmds.length = 0;
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const playA = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await waitFor(() => pendingSuspends.length >= 1);
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri2.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const playB = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await waitFor(() => pendingSuspends.length >= 2);
      assert.equal(pendingSuspends.length, 2);
      const resolveA = pendingSuspends.shift();
      const resolveB = pendingSuspends.shift();
      resolveB();
      await playB;
      resolveA();
      await playA;

      assert.equal(dlna.getStatus().transportState, "PLAYING");
      assert.equal(dlna.getStatus().currentUri, "http://127.0.0.1/uri2.mp4");
      assert.equal(coordinator.activeSession?.uri, "http://127.0.0.1/uri2.mp4");
      const openUrls = rendererCmds.filter((c) => c.action === "open").map((c) => c.url);
      assert.deepEqual(openUrls, ["http://127.0.0.1/uri2.mp4"]);

      // Case 3: Play(uri1) -> stopFromHost() + forceStopFromHost() while suspendChannel() is pending -> no stale open
      rendererCmds.length = 0;
      await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
      const play3P = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      await waitFor(() => pendingSuspends.length >= 1);
      assert.equal(pendingSuspends.length, 1);
      coordinator.stopFromHost();
      dlna.forceStopFromHost();
      pendingSuspends.shift()();
      await play3P;

      assert.equal(dlna.getStatus().transportState, "STOPPED");
      assert.equal(dlna.getStatus().sessionId, null);
      assert.equal(coordinator.activeSession, null);
      assert.equal(rendererCmds.some((c) => c.action === "open"), false);
    } finally {
      while (pendingSuspends.length > 0) {
        pendingSuspends.shift()();
      }
      dlna.stop();
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });

  it("T5-ADV-34 (Iter13 Finding 1 & Caveat): CastSessionCoordinator.handleNativePlayerStop() emits cast:stop, clears activeSession, sets DlnaRenderer STOPPED & broadcasts cast_state false; main.ts preserves cast telemetry on openSwitcher", async () => {
    const rendererCmds = [];
    const castStates = [];
    let stopPlayerCalls = 0;
    let displayAwake = true;
    let dlna = null;

    const coordinator = new CastSessionCoordinator({
      getDlnaRenderer: () => dlna,
      isPlayerActive: () => true,
      pausePlayer: () => {},
      seekPlayer: () => {},
      stopPlayer: () => {
        stopPlayerCalls++;
      },
      stopDrmPlayer: () => {},
      keepDisplayAwake: (awake) => {
        displayAwake = awake;
      },
      sendToRenderer: (cmd) => rendererCmds.push(cmd),
      broadcastCastState: (ev) => castStates.push(ev)
    });

    dlna = new DlnaRenderer({
      deviceId: "dlna-t5-r13",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => 0,
      enableSsdp: false,
      callbacks: {
        onUriChange: (spec) => coordinator.handleDlnaUriChange(spec),
        onPlay: (spec) => coordinator.handleDlnaPlay(spec),
        onPause: () => coordinator.handleDlnaPause(),
        onSeek: (sec) => coordinator.handleDlnaSeek(sec),
        onStop: () => coordinator.handleDlnaStop()
      }
    });
    dlna.start();

    const httpServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString("utf8");
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      const handled = await dlna.handleHttpRequest(req, res, pathname, body);
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = httpServer.address().port;
    const soapUrl = `http://127.0.0.1:${port}/dlna/avtransport/control`;
    const callSoap = (action, innerXml) =>
      fetch(soapUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPACTION: `"urn:schemas-upnp-org:service:AVTransport:1#${action}"`
        },
        body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:${action} xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">${innerXml}</u:${action}></s:Body></s:Envelope>`
      });

    try {
      const mediaUri = "http://127.0.0.1:9999/cast-native-stop.mp4";
      await callSoap(
        "SetAVTransportURI",
        `<InstanceID>0</InstanceID><CurrentURI>${mediaUri}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
      );
      await callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");

      assert.ok(coordinator.activeSession !== null);
      const sid = coordinator.activeSession.sessionId;
      coordinator.handleNativePlayerOpen(mediaUri);
      assert.equal(coordinator.activeSession.playerOpenedForSession, true);

      rendererCmds.length = 0;
      castStates.length = 0;
      coordinator.handleNativePlayerStop();

      assert.equal(stopPlayerCalls, 1);
      assert.equal(displayAwake, false);
      assert.equal(coordinator.activeSession, null);
      assert.equal(dlna.getStatus().transportState, "STOPPED");
      assert.equal(dlna.getStatus().sessionId, null);
      assert.ok(
        rendererCmds.some((c) => c.type === "cast" && c.action === "stop" && c.sessionId === sid),
        `expected cast:stop emitted to renderer, got ${JSON.stringify(rendererCmds)}`
      );
      assert.ok(
        castStates.some((c) => c.type === "cast_state" && c.active === false),
        `expected cast_state { active: false }, got ${JSON.stringify(castStates)}`
      );

      // Verify CrossHost/src/main.ts caveat: returnToLauncher({ openSwitcher: true }) preserves telemetry/scene while cast is active
      const mainTsSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../src/main.ts"), "utf8");
      assert.ok(
        mainTsSrc.includes("preserveActiveCast") && mainTsSrc.includes("if (!castStillActive)"),
        "CrossHost/src/main.ts returnToLauncher({ openSwitcher: true }) must guard playerTelemetry/scene/activeAppName when cast session remains active"
      );
    } finally {
      dlna.stop();
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  });
});
