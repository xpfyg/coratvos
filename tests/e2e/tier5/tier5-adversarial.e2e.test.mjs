import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

// =========================================================================
// T5-ADV-01: Finding 6 — POST /api/nas-store JSON validation & atomic write
// =========================================================================
test("[T5-ADV-01] [F18] CrossHost POST /api/nas-store rejects corrupt/non-object payloads with 400 and preserves disk state atomically", async () => {
  const host = await startIsolatedCrossHost();
  try {
    const valid = { tmdbKey: "t5-key", servers: [], items: [{ id: "m1", title: "KeepMe" }] };
    const seed = await jsonFetch(`${host.baseUrl}/api/nas-store`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(valid)
    });
    assertRequirement(seed.status === 200 && seed.data?.ok === true, "F18", `expected 200 seeding /api/nas-store, got ${seed.status}`);

    for (const badBody of ["CORRUPT_TRUNCATED_{", "", "123", '"raw"', "null"]) {
      const res = await fetch(`${host.baseUrl}/api/nas-store`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: badBody
      });
      assertRequirement(res.status === 400, "F18", `expected 400 on /api/nas-store for ${JSON.stringify(badBody)}, got ${res.status}`);
    }

    const verify = await jsonFetch(`${host.baseUrl}/api/nas-store`);
    assertRequirement(verify.status === 200, "F18", `GET /api/nas-store failed: ${verify.status}`);
    assert.deepEqual(verify.data, valid);

    const storeFiles = fs.readdirSync(host.userDataDir);
    assert.equal(
      storeFiles.some((f) => f.startsWith("nas_store.json.tmp")),
      false,
      "leftover temp file in userDataDir"
    );
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-02: Finding 7 — Unguarded JSON.parse & decodeURIComponent return 400
// =========================================================================
test("[T5-ADV-02] [F20] CrossHost routes return 400 (never 500) on malformed %ZZ path encoding and malformed JSON while preserving 413", async () => {
  const host = await startIsolatedCrossHost();
  try {
    const badPct = await fetch(`${host.baseUrl}/api/app-rpc/%ZZ`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assertRequirement(badPct.status === 400, "F20", `expected 400 on /api/app-rpc/%ZZ, got ${badPct.status}`);

    const badGamePct = await fetch(`${host.baseUrl}/games/imported/%ZZ`);
    assertRequirement(badGamePct.status === 400, "F20", `expected 400 on /games/imported/%ZZ, got ${badGamePct.status}`);

    for (const route of ["/api/cmd", "/api/proxy", "/api/app-rpc/bilibili", "/api/ai/chat", "/api/casting/toggle"]) {
      const badJson = await fetch(`${host.baseUrl}${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{invalid"
      });
      assertRequirement(badJson.status === 400, "F20", `expected 400 on ${route} for malformed JSON, got ${badJson.status}`);
    }

    const oversized = "a".repeat(4 * 1024 * 1024 + 128);
    const res413 = await fetch(`${host.baseUrl}/api/cmd`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversized
    });
    assertRequirement(res413.status === 413, "F20", `expected 413 on oversized /api/cmd, got ${res413.status}`);
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-06: Iter2 Finding 3 — /api/local-scan resolves file:// & literal %
// =========================================================================
test("[T5-ADV-06] [F17] GET /api/local-scan resolves file:// URLs, percent-encoded spaces, literal %, and raw POSIX paths", async () => {
  const host = await startIsolatedCrossHost();
  try {
    const mediaDir = path.join(host.userDataDir, "100% Media");
    fs.mkdirSync(mediaDir, { recursive: true });
    const vid = path.join(mediaDir, "Cut 50%.mkv");
    const sub = path.join(mediaDir, "Cut 50%.srt");
    fs.writeFileSync(vid, "video");
    fs.writeFileSync(sub, "1\n00:00:01,000 --> 00:00:02,000\nsub\n");

    for (const target of [mediaDir, `file://${mediaDir}`, `file://${mediaDir.replace(/ /g, "%20")}`, pathToFileURL(mediaDir).href]) {
      const res = await jsonFetch(`${host.baseUrl}/api/local-scan?path=${encodeURIComponent(target)}`);
      assertRequirement(res.status === 200 && Array.isArray(res.data), "F17", `expected 200 array for ${target}`);
      assertRequirement(
        res.data.length === 1 && res.data[0].fullURL === pathToFileURL(vid).href,
        "F17",
        `expected 1 video for ${target}, got ${JSON.stringify(res.data)}`
      );
    }
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-12: Iter3 Findings 1, 4 & 5 — %20/# local-scan, subDelay IPC, mpv subtitle file:// strip, tick url
// =========================================================================
test("[T5-ADV-12] [F11] [F17] CrossHost local-scan handles %20 & # dirs, nativePlayer.open forwards subDelay, MpvEngine strips file:// on literal %, and ticks include url", async () => {
  const { MpvEngine } = await import("../../../CrossHost/dist/player/mpvEngine.js");
  const { FfmpegFallbackEngine } = await import("../../../CrossHost/dist/player/ffmpegFallback.js");
  const { parseNativePlayerOpenOptions } = await import("../../../CrossHost/dist/player/playerCoordinator.js");
  const host = await startIsolatedCrossHost();
  try {
    const pct20Dir = path.join(host.userDataDir, "100%20Real");
    const hashDir = path.join(host.userDataDir, "Movie #1");
    fs.mkdirSync(pct20Dir, { recursive: true });
    fs.mkdirSync(hashDir, { recursive: true });
    const ep1 = path.join(pct20Dir, "ep1.mkv");
    const ep2 = path.join(hashDir, "ep2.mkv");
    fs.writeFileSync(ep1, "v1");
    fs.writeFileSync(ep2, "v2");

    for (const target of [pct20Dir, `file://${pct20Dir}`, pathToFileURL(pct20Dir).href]) {
      const res = await jsonFetch(`${host.baseUrl}/api/local-scan?path=${encodeURIComponent(target)}`);
      assertRequirement(res.status === 200 && Array.isArray(res.data) && res.data.length === 1, "F17", `100%20Real scan failed for ${target}`);
      assertRequirement(res.data[0].fullURL === pathToFileURL(ep1).href, "F17", `unexpected fullURL: ${res.data[0].fullURL}`);
    }
    for (const target of [hashDir, `file://${hashDir}`, pathToFileURL(hashDir).href]) {
      const res = await jsonFetch(`${host.baseUrl}/api/local-scan?path=${encodeURIComponent(target)}`);
      assertRequirement(res.status === 200 && Array.isArray(res.data) && res.data.length === 1, "F17", `Movie #1 scan failed for ${target}`);
      assertRequirement(res.data[0].fullURL === pathToFileURL(ep2).href, "F17", `unexpected fullURL: ${res.data[0].fullURL}`);
    }

    const parsedOpen = parseNativePlayerOpenOptions({ url: "http://nas.local/ep1.mkv", subDelay: -1.75 });
    assertRequirement(parsedOpen?.subDelay === -1.75, "F11", `expected subDelay -1.75, got ${parsedOpen?.subDelay}`);

    const mpv = new MpvEngine(host.userDataDir);
    const subPath = await mpv.resolveSubtitleTarget({ url: "file:///tmp/100% Real/sub%201.srt" });
    assertRequirement(subPath === "/tmp/100% Real/sub 1.srt", "F11", `expected /tmp/100% Real/sub 1.srt, got ${subPath}`);

    mpv.currentUrl = "http://nas.local/ep1.mkv";
    mpv.isActive = true;
    assertRequirement(mpv.getStatus().url === "http://nas.local/ep1.mkv", "F11", "expected MpvEngine tick payload to include url");

    const fb = new FfmpegFallbackEngine();
    fb.ffmpegPath = null;
    fb.ffprobePath = null;
    await fb.open("http://nas.local/fb.mp4", undefined, 0, { subDelay: -1.75 });
    assertRequirement(fb.getStatus().url === "http://nas.local/fb.mp4", "F11", "expected FfmpegFallbackEngine tick payload to include url");
    fb.stop();
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-07: Iter2 Finding 5 — FfmpegFallbackEngine & gameImporter literal %
// =========================================================================
test("[T5-ADV-07] [F11] FfmpegFallbackEngine and gameImporter handle literal % without throwing URIError", async () => {
  const { FfmpegFallbackEngine } = await import("../../../CrossHost/dist/player/ffmpegFallback.js");
  const { importCustomGame } = await import("../../../CrossHost/dist/server/gameImporter.js");
  const host = await startIsolatedCrossHost();
  const origFetch = globalThis.fetch;
  try {
    const engine = new FfmpegFallbackEngine();
    engine.ffmpegPath = "/usr/bin/true";
    engine.ffprobePath = "/usr/bin/true";
    await engine.open("file:///tmp/100% Real/50% Cut.mkv", undefined, 0, { subDelay: 2.5 });
    engine.seek(10);
    assertRequirement(engine.getStatus().subDelay === 2.5, "F11", "expected subDelay 2.5 preserved");
    engine.stop();

    globalThis.fetch = async () =>
      new Response("<html><body>Arcade</body></html>", { status: 200, headers: { "content-type": "text/html" } });
    const game = await importCustomGame(host.userDataDir, { url: "https://example.com/100%Fun/index.html" });
    assertRequirement(game.title === "100%Fun", "F11", `unexpected title: ${game.title}`);
  } finally {
    globalThis.fetch = origFetch;
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-16: Iter4 Finding 1 — MpvEngine.addSubtitle() startup IPC race
// =========================================================================
test("[T5-ADV-16] [F11] Iter4 Finding 1: MpvEngine.addSubtitle() during startup IPC bind delay selects external subtitle cleanly and respects explicit sid='no'", async () => {
  const { MpvEngine } = await import("../../../CrossHost/dist/player/mpvEngine.js");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-r4-mpv-"));
  const fakeMpv = path.join(tmpDir, "fake-mpv.mjs");
  const logPath = path.join(tmpDir, "ipc.jsonl");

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

  try {
    // Case A: addSubtitle while IPC is still unbound -> selectedSubtitleTrack === 1 & selected === true
    const engine = new MpvEngine(tmpDir);
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(tmpDir, "s1.sock");
    try {
      const p = engine.open({ url: "http://127.0.0.1:9999/ep1.mkv" });
      const added = await engine.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      assertRequirement(added === true, "F11", "addSubtitle returned false during startup IPC bind");
      fs.writeFileSync(engine.socketPath + ".gate", "go");
      await p;
      const st = engine.getStatus();
      assertRequirement(st.selectedSubtitleTrack === 1, "F11", `expected selectedSubtitleTrack 1, got ${st.selectedSubtitleTrack}`);
      assertRequirement(st.subtitleTracks?.[0]?.selected === true, "F11", `expected subtitle track selected=true, got ${JSON.stringify(st.subtitleTracks)}`);
      const cmds = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assertRequirement(
        !cmds.some((c) => c[0] === "set_property" && c[1] === "sid" && c[2] === "no"),
        "F11",
        `connectIPC overwrote external subtitle with sid no: ${JSON.stringify(cmds)}`
      );
    } finally {
      engine.dispose();
    }

    // Case B: Embedded subtitle present -> external subtitle gets id=2 and stays selected
    fs.writeFileSync(logPath, "");
    const engineEmb = new MpvEngine(tmpDir);
    engineEmb.binaryPath = fakeMpv;
    engineEmb.socketPath = path.join(tmpDir, "s2.sock");
    try {
      const p = engineEmb.open({ url: "http://127.0.0.1:9999/embedded.mkv" });
      await engineEmb.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      fs.writeFileSync(engineEmb.socketPath + ".gate", "go");
      await p;
      const st = engineEmb.getStatus();
      assertRequirement(st.selectedSubtitleTrack === 2, "F11", `expected selectedSubtitleTrack 2 with embedded track, got ${st.selectedSubtitleTrack}`);
      assertRequirement(st.subtitleTracks?.find((t) => t.id === 2)?.selected === true, "F11", "external track 2 not selected");
    } finally {
      engineEmb.dispose();
    }

    // Case C: addSubtitle during bind delay followed by explicit setSubtitleTrack("no") before IPC connects
    fs.writeFileSync(logPath, "");
    const engineOff = new MpvEngine(tmpDir);
    engineOff.binaryPath = fakeMpv;
    engineOff.socketPath = path.join(tmpDir, "s3.sock");
    try {
      const p = engineOff.open({ url: "http://127.0.0.1:9999/ep1.mkv" });
      await engineOff.addSubtitle({ url: "http://127.0.0.1:9999/ep1.srt", title: "中文外挂" });
      engineOff.setSubtitleTrack("no");
      fs.writeFileSync(engineOff.socketPath + ".gate", "go");
      await p;
      assertRequirement(engineOff.getStatus().selectedSubtitleTrack === "no", "F11", "explicit setSubtitleTrack('no') was overridden");
    } finally {
      engineOff.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// T5-ADV-17: Iter4 Findings 2 & 3 — Speedtest file:// URL decoding & # collision
// =========================================================================
test("[T5-ADV-17] [F17] [F18] Iter4 Findings 2 & 3: speedtest returns numeric nasMbps on space/UTF-8/#/% file:// URLs and /api/local-scan avoids unencoded # fragment collision", async () => {
  const host = await startIsolatedCrossHost();
  try {
    const mediaRoot = path.join(host.userDataDir, "media2");
    const spaceDir = path.join(mediaRoot, "My Videos");
    const utf8Dir = path.join(mediaRoot, "中文电影");
    const prefixDir = path.join(mediaRoot, "Movie");
    const hashDir = path.join(mediaRoot, "Movie#1");
    fs.mkdirSync(spaceDir, { recursive: true });
    fs.mkdirSync(utf8Dir, { recursive: true });
    fs.mkdirSync(prefixDir, { recursive: true });
    fs.mkdirSync(hashDir, { recursive: true });

    const buf = Buffer.alloc(1024 * 1024, 0x55);
    const spaceVid = path.join(spaceDir, "my movie 50%.mp4");
    const utf8Vid = path.join(utf8Dir, "龙猫.mp4");
    const wrongVid = path.join(prefixDir, "wrong_folder.mp4");
    const rightVid = path.join(hashDir, "right_folder.mp4");
    fs.writeFileSync(spaceVid, buf);
    fs.writeFileSync(utf8Vid, buf);
    fs.writeFileSync(wrongVid, buf);
    fs.writeFileSync(rightVid, buf);

    // Finding 3: unencoded file:///.../Movie#1 must NOT collide with sibling Movie/
    for (const q of [`file://${hashDir}`, pathToFileURL(hashDir).href]) {
      const res = await jsonFetch(`${host.baseUrl}/api/local-scan?path=${encodeURIComponent(q)}`);
      assertRequirement(res.status === 200 && Array.isArray(res.data), "F17", `local-scan failed for ${q}`);
      assertRequirement(
        res.data.length === 1 && res.data[0].fileName === "right_folder.mp4",
        "F17",
        `# fragment prefix collision for ${q}: ${JSON.stringify(res.data)}`
      );
    }

    // Finding 2: POST /api/system/speedtest resolves encoded file:// URLs
    const storePath = path.join(host.userDataDir, "nas_store.json");
    for (const [driveName, filePath] of [
      ["SpaceDrive", spaceVid],
      ["Utf8Drive", utf8Vid],
      ["HashDrive", rightVid]
    ]) {
      fs.writeFileSync(
        storePath,
        JSON.stringify({
          servers: [{ id: "s1", name: driveName, baseURL: `file://${path.dirname(filePath)}` }],
          items: [{ id: "m1", files: [{ id: "f1", serverID: "s1", remoteURL: pathToFileURL(filePath).href, sizeBytes: buf.length }] }]
        })
      );
      const speedRes = await jsonFetch(`${host.baseUrl}/api/system/speedtest`, { method: "POST" });
      assertRequirement(
        speedRes.status === 200 && typeof speedRes.data?.nasMbps === "number" && speedRes.data.nasMbps > 0,
        "F18",
        `speedtest returned null nasMbps for ${driveName}: ${JSON.stringify(speedRes.data)}`
      );
    }
  } finally {
    await host.stop();
  }
});

// =========================================================================
// T5-ADV-19: Iter6 Finding 1 — MpvEngine playbackSessionSeq subtitle race
// =========================================================================
test("[T5-ADV-19] [F11] Iter6 Finding 1: MpvEngine playbackSessionSeq blocks cross-video subtitle injection and temp-file/state leaks across addSubtitle() and spawnForPlayback() (Probes 1A, 1B, 1C)", async () => {
  const { MpvEngine } = await import("../../../CrossHost/dist/player/mpvEngine.js");
  const raceDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-adv19-sub-race-"));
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

    assertRequirement(addResult1a === false, "F11", `Probe 1A: expected addSubtitle to return false after open(videoB), got ${addResult1a}`);
    const cmds1a = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const videoBSubs1a = cmds1a.filter(
      (e) => e.mediaUrl === "http://127.0.0.1:9999/videoB.mkv" && e.command[0] === "sub-add"
    );
    assertRequirement(videoBSubs1a.length === 0, "F11", `Probe 1A: Video B received stale sub-add: ${JSON.stringify(videoBSubs1a)}`);
    assertRequirement(engine.addedSubtitles.length === 0, "F11", `Probe 1A: stale subtitle mutated addedSubtitles (${engine.addedSubtitles.length})`);
    assertRequirement(engine.getStatus().selectedSubtitleTrack === "no", "F11", `Probe 1A: unexpected selectedSubtitleTrack ${engine.getStatus().selectedSubtitleTrack}`);
    assertRequirement(listOwnTempSubs().filter((f) => !baselineTemps.has(f)).length === 0, "F11", "Probe 1A: leaked temp subtitle file on disk");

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

    assertRequirement(addResult1b === false, "F11", `Probe 1B: expected addSubtitle to return false after stop(), got ${addResult1b}`);
    assertRequirement(engine.addedSubtitles.length === 0, "F11", `Probe 1B: addedSubtitles not empty after stop() (${engine.addedSubtitles.length})`);
    assertRequirement(engine.subtitleSelectionExplicit === false, "F11", "Probe 1B: subtitleSelectionExplicit mutated after stop()");
    assertRequirement(engine.tempSubtitleFiles.length === 0, "F11", "Probe 1B: tempSubtitleFiles leaked after stop()");
    assertRequirement(listOwnTempSubs().filter((f) => !baselineTemps.has(f)).length === 0, "F11", "Probe 1B: leaked temp subtitle file on disk after stop()");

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
    assertRequirement(videoBSubs1c.length === 0, "F11", `Probe 1C: Video B received stale initial sub from Video A: ${JSON.stringify(videoBSubs1c)}`);
    assertRequirement(engine.getStatus().url === "http://127.0.0.1:9999/videoB3.mkv", "F11", `Probe 1C: expected url videoB3.mkv, got ${engine.getStatus().url}`);
    assertRequirement((engine.getStatus().subtitleTracks?.length ?? 0) === 0, "F11", "Probe 1C: Video B subtitleTracks polluted");
    assertRequirement(listOwnTempSubs().filter((f) => !baselineTemps.has(f)).length === 0, "F11", "Probe 1C: leaked temp subtitle file on disk");
  } finally {
    releaseSubResponse();
    engine.dispose();
    await new Promise((resolve) => subHttpServer.close(resolve));
    fs.rmSync(raceDir, { recursive: true, force: true });
  }
});

// =========================================================================
// T5-ADV-20: Iter7 Findings 1 & 2 — sub-add retry/non-pollution & startup/darwin sync
// =========================================================================
test("[T5-ADV-20] [F11] Iter7 Findings 1 & 2: MpvEngine retries transient sub-add errors, avoids addSubtitle pollution, syncs startup window controls, and preserves pause on darwin syncBounds", async () => {
  const { MpvEngine } = await import("../../../CrossHost/dist/player/mpvEngine.js");
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-adv20-"));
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
fs.appendFileSync(logPath, JSON.stringify({ event: "spawn", args }) + "\\n");

let subAddCalls = 0;
let sid = false;
let paused = args.includes("--pause=yes");
let speed = 1;
const speedArg = args.find((a) => a.startsWith("--speed="));
if (speedArg) speed = Number(speedArg.slice("--speed=".length)) || 1;
let af = "";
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
          if ((mediaUrl.includes("slow-load") && subAddCalls <= 3) || String(arg1).includes("bad-sub")) {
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
          if (cmd === "set_property") {
            fs.appendFileSync(logPath, JSON.stringify({ event: "ipc", command: msg.command }) + "\\n");
            if (arg1 === "sid") {
              sid = arg2 === "no" ? false : Number(arg2);
              trackList.forEach((t) => { if (t.type === "sub") t.selected = sid === t.id; });
            } else if (arg1 === "pause") {
              paused = Boolean(arg2);
            } else if (arg1 === "speed") {
              speed = Number(arg2);
            } else if (arg1 === "af") {
              af = String(arg2 ?? "");
            }
          }
          let data = null;
          if (cmd === "get_property") {
            if (arg1 === "track-list") data = trackList;
            else if (arg1 === "sid") data = sid;
            else if (arg1 === "aid") data = 1;
            else if (arg1 === "pause") data = paused;
            else if (arg1 === "speed") data = speed;
            else if (arg1 === "af") data = af;
            else if (arg1 === "eof-reached") data = false;
            else if (arg1 === "core-idle") data = false;
            else if (arg1 === "paused-for-cache") data = false;
            else if (arg1 === "time-pos") data = 15;
            else if (arg1 === "duration") data = 240;
            else if (arg1 === "sub-delay") data = 0;
          }
          sock.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\\n");
        }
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
    // 1. Slow-load sub-add retry + failed addSubtitle non-pollution
    await engine.open({
      url: "http://127.0.0.1:9999/slow-load.mkv",
      subtitles: [{ url: "http://127.0.0.1:9999/sub.srt", title: "SlowSub", lang: "zh" }]
    });
    assertRequirement(engine.getStatus().subtitleTracks?.length === 1, "F11", "expected slow-load sub-add retry to mount 1 subtitle track");
    assertRequirement(engine.getStatus().selectedSubtitleTrack === 1, "F11", `expected selectedSubtitleTrack 1, got ${engine.getStatus().selectedSubtitleTrack}`);

    await engine.open({ url: "http://127.0.0.1:9999/ready.mkv" });
    const badRes = await engine.addSubtitle({ path: "/tmp/bad-sub.srt", title: "Bad" });
    assertRequirement(badRes === false, "F11", "expected addSubtitle to return false on error running command");
    assertRequirement(engine.addedSubtitles.length === 0, "F11", "failed addSubtitle polluted addedSubtitles");
    assertRequirement(engine.subtitleSelectionExplicit === false, "F11", "failed addSubtitle polluted subtitleSelectionExplicit");

    // 2. Startup connectIPC window sync for setAudioFilter/setRate/setPaused(true)
    fs.writeFileSync(logPath, "");
    fs.writeFileSync(engine.socketPath + ".usegate", "1");
    const openPromise = engine.open({ url: "http://127.0.0.1:9999/startup.mkv" });
    engine.setAudioFilter({ nightMode: true, dialogueEnhance: true });
    engine.setRate(1.75);
    engine.setPaused(true);
    await new Promise((r) => setTimeout(r, 80));
    fs.writeFileSync(engine.socketPath + ".gate", "go");
    await openPromise;

    const stStartup = engine.getStatus();
    assertRequirement(stStartup.audioFilter?.nightMode === true && stStartup.audioFilter?.dialogueEnhance === true, "F11", "startup audioFilter desynced");
    assertRequirement(stStartup.playbackRate === 1.75, "F11", `startup rate desynced: ${stStartup.playbackRate}`);
    assertRequirement(stStartup.isPlaying === false && stStartup.paused === true, "F11", "startup paused state desynced");

    // 3. darwin syncBounds respawn preserves paused state
    if (process.platform === "darwin") {
      try { fs.unlinkSync(engine.socketPath + ".usegate"); } catch {}
      try { fs.unlinkSync(engine.socketPath + ".gate"); } catch {}
      fs.writeFileSync(logPath, "");
      await engine.open(
        { url: "http://127.0.0.1:9999/resize.mkv" },
        { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1, screenIndex: 0 }
      );
      engine.setPaused(true);
      await new Promise((r) => setTimeout(r, 300));
      engine.syncBounds({ x: 10, y: 10, width: 1600, height: 900, scaleFactor: 1, screenIndex: 0 });
      await new Promise((r) => setTimeout(r, 450));

      const stResize = engine.getStatus();
      assertRequirement(stResize.isPlaying === false && stResize.paused === true, "F11", "darwin syncBounds respawn dropped paused state");
      const entries = fs.readFileSync(logPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      const spawns = entries.filter((e) => e.event === "spawn");
      assertRequirement(spawns.length === 2 && spawns[1].args.includes("--pause=yes"), "F11", "darwin syncBounds respawn missing --pause=yes");
    }
  } finally {
    engine.dispose();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

// =========================================================================
// T5-ADV-21: Iter7 Finding 3 — DlnaRenderer async Play vs Stop/SetAVTransportURI race
// =========================================================================
test("[T5-ADV-21] [F10] Iter7 Finding 3: DlnaRenderer async Play does not overwrite concurrent Stop or SetAVTransportURI", async () => {
  const { DlnaRenderer } = await import("../../../CrossHost/dist/casting/dlnaRenderer.js");
  let releasePlay = null;
  const dlna = new DlnaRenderer({
    deviceId: "dlna-t5-adv21",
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
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const play1Promise = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 40));
    await callSoap("Stop", "<InstanceID>0</InstanceID>");
    releasePlay?.();
    await play1Promise;
    const stAfterStop = dlna.getStatus();
    assertRequirement(stAfterStop.transportState === "STOPPED" && stAfterStop.sessionId === null, "F10", `stale Play overwrote Stop: ${JSON.stringify(stAfterStop)}`);

    releasePlay = null;
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const play2Promise = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 40));
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri2.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const sid2 = dlna.getStatus().sessionId;
    releasePlay?.();
    await play2Promise;
    const stAfterReplace = dlna.getStatus();
    assertRequirement(
      stAfterReplace.currentUri === "http://127.0.0.1/uri2.mp4" && stAfterReplace.sessionId === sid2 && stAfterReplace.transportState !== "PLAYING",
      "F10",
      `stale Play overwrote SetAVTransportURI: ${JSON.stringify(stAfterReplace)}`
    );
  } finally {
    releasePlay?.();
    dlna.stop();
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

// =========================================================================
// T5-ADV-22: Iter8 Finding 1 — MpvEngine.togglePlay() startup window
// =========================================================================
test("[T5-ADV-22] [F11] Iter8 Finding 1: MpvEngine.togglePlay() preserves pause intent during connectIPC() (1x/2x) and mid-sub-add-retry before first pollState()", async () => {
  const { MpvEngine } = await import("../../../CrossHost/dist/player/mpvEngine.js");
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-adv22-"));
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
    // 1x togglePlay() during connectIPC() -> paused
    fs.writeFileSync(logPath, "");
    fs.writeFileSync(engine.socketPath + ".usegate", "1");
    const p1 = engine.open({ url: "http://127.0.0.1:9999/toggle1.mkv" });
    engine.togglePlay();
    await new Promise((r) => setTimeout(r, 80));
    fs.writeFileSync(engine.socketPath + ".gate", "go");
    await p1;
    assertRequirement(engine.getStatus().paused === true && engine.getStatus().isPlaying === false, "F11", `1x togglePlay during connectIPC failed: ${JSON.stringify(engine.getStatus())}`);
    const cmds1 = fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assertRequirement(cmds1.some((c) => c.paused === true) && !cmds1.some((c) => c.paused === false), "F11", `1x togglePlay emitted pause=false: ${JSON.stringify(cmds1)}`);

    // 2x togglePlay() during connectIPC() -> playing
    try { fs.unlinkSync(engine.socketPath + ".gate"); } catch {}
    fs.writeFileSync(logPath, "");
    const p2 = engine.open({ url: "http://127.0.0.1:9999/toggle2.mkv" });
    engine.togglePlay();
    engine.togglePlay();
    await new Promise((r) => setTimeout(r, 80));
    fs.writeFileSync(engine.socketPath + ".gate", "go");
    await p2;
    assertRequirement(engine.getStatus().paused === false && engine.getStatus().isPlaying === true, "F11", `2x togglePlay during connectIPC failed: ${JSON.stringify(engine.getStatus())}`);

    // 1x togglePlay() mid-sub-add-retry (before first pollState()) -> paused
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
    assertRequirement(fs.existsSync(engine.socketPath + ".substarted"), "F11", "fake mpv did not enter sub-add retry");
    engine.togglePlay();
    await p3;
    assertRequirement(engine.getStatus().paused === true && engine.getStatus().isPlaying === false, "F11", `1x togglePlay mid-sub-add-retry failed: ${JSON.stringify(engine.getStatus())}`);
    const cmds3 = fs.readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assertRequirement(cmds3.some((c) => c.paused === true) && !cmds3.some((c) => c.paused === false), "F11", `1x togglePlay mid-sub-add-retry emitted pause=false: ${JSON.stringify(cmds3)}`);
  } finally {
    engine.dispose();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

// =========================================================================
// T5-ADV-23: Iter8 Finding 2 — CastSessionCoordinator async suspendChannel() fencing
// =========================================================================
test("[T5-ADV-23] [F10] Iter8 Finding 2: CastSessionCoordinator fences handleDlnaPlay() across async suspendChannel() against Stop, SetAVTransportURI replacement, and stopFromHost()", async () => {
  const { CastSessionCoordinator } = await import("../../../CrossHost/dist/casting/castCoordinator.js");
  const { DlnaRenderer } = await import("../../../CrossHost/dist/casting/dlnaRenderer.js");

  const pendingSuspends = [];
  const rendererCmds = [];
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
    broadcastCastState: () => {}
  });

  dlna = new DlnaRenderer({
    deviceId: "dlna-t5-adv23",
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
    // Case 1: Play(uri1) -> Stop during suspendChannel()
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const play1P = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 30));
    await callSoap("Stop", "<InstanceID>0</InstanceID>");
    pendingSuspends.shift()();
    await play1P;

    assertRequirement(dlna.getStatus().transportState === "STOPPED" && dlna.getStatus().sessionId === null, "F10", `Case 1 dlna status corrupted: ${JSON.stringify(dlna.getStatus())}`);
    assertRequirement(coordinator.activeSession === null, "F10", `Case 1 coordinator leaked activeSession: ${JSON.stringify(coordinator.activeSession)}`);
    assertRequirement(!rendererCmds.some((c) => c.action === "open"), "F10", `Case 1 sent stale open: ${JSON.stringify(rendererCmds)}`);

    // Case 2: Play(uri1) -> SetAVTransportURI(uri2) -> Play(uri2), uri2 resolves before uri1
    rendererCmds.length = 0;
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const playA = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 30));
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri2.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const playB = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 30));
    const resolveA = pendingSuspends.shift();
    const resolveB = pendingSuspends.shift();
    resolveB();
    await playB;
    resolveA();
    await playA;

    assertRequirement(dlna.getStatus().currentUri === "http://127.0.0.1/uri2.mp4", "F10", `Case 2 wrong dlna uri: ${JSON.stringify(dlna.getStatus())}`);
    assertRequirement(coordinator.activeSession?.uri === "http://127.0.0.1/uri2.mp4", "F10", `Case 2 stale uri1 overwrote activeSession: ${JSON.stringify(coordinator.activeSession)}`);
    const openUrls = rendererCmds.filter((c) => c.action === "open").map((c) => c.url);
    assertRequirement(openUrls.length === 1 && openUrls[0] === "http://127.0.0.1/uri2.mp4", "F10", `Case 2 stale open emitted: ${JSON.stringify(openUrls)}`);

    // Case 3: Play(uri1) -> stopFromHost() + forceStopFromHost() during suspendChannel()
    rendererCmds.length = 0;
    await callSoap("SetAVTransportURI", "<InstanceID>0</InstanceID><CurrentURI>http://127.0.0.1/uri1.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>");
    const play3P = callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    await new Promise((r) => setTimeout(r, 30));
    coordinator.stopFromHost();
    dlna.forceStopFromHost();
    pendingSuspends.shift()();
    await play3P;

    assertRequirement(dlna.getStatus().transportState === "STOPPED" && dlna.getStatus().sessionId === null, "F10", `Case 3 dlna status corrupted: ${JSON.stringify(dlna.getStatus())}`);
    assertRequirement(coordinator.activeSession === null, "F10", `Case 3 coordinator leaked activeSession: ${JSON.stringify(coordinator.activeSession)}`);
    assertRequirement(!rendererCmds.some((c) => c.action === "open"), "F10", `Case 3 sent stale open: ${JSON.stringify(rendererCmds)}`);
  } finally {
    while (pendingSuspends.length > 0) {
      pendingSuspends.shift()();
    }
    dlna.stop();
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(resolve));
  }
});

// =========================================================================
// T5-ADV-31: Iter12 Challenge 1 — CrossHost CastSessionCoordinator + PlayerCoordinator stopFromHost()
// =========================================================================
test("[T5-ADV-31] [F10] [F11] Iter12 Challenge 1: CrossHost stopFromHost() (returnToLauncher / force_quit) clears activeSession, stops PlayerCoordinator, sets DlnaRenderer STOPPED, emits cast:stop & broadcasts cast_state false", async () => {
  const { CastSessionCoordinator } = await import("../../../CrossHost/dist/casting/castCoordinator.js");
  const { DlnaRenderer } = await import("../../../CrossHost/dist/casting/dlnaRenderer.js");
  const { PlayerCoordinator } = await import("../../../CrossHost/dist/player/playerCoordinator.js");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-adv31-"));
  const player = new PlayerCoordinator(tmpDir);
  const rendererCmds = [];
  const castStates = [];
  let displayRestored = 0;
  let dlna = null;

  player.onPlaybackStopped = () => {
    displayRestored++;
  };

  const coordinator = new CastSessionCoordinator({
    getDlnaRenderer: () => dlna,
    isPlayerActive: () => player.isActive,
    pausePlayer: (paused) => player.setPaused(paused),
    seekPlayer: (seconds) => player.seek(seconds),
    stopPlayer: () => player.stop(),
    stopDrmPlayer: () => {},
    keepDisplayAwake: () => {},
    sendToRenderer: (cmd) => rendererCmds.push(cmd),
    broadcastCastState: (payload) => castStates.push(payload)
  });

  dlna = new DlnaRenderer({
    deviceId: "dlna-t5-adv31",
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
    // Verify main.ts returnToLauncher & force_quit route through castCoordinator.stopFromHost()
    const mainTsSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../../../CrossHost/src/main.ts"), "utf8");
    assertRequirement(
      mainTsSrc.includes("this.castCoordinator?.activeSession") &&
        mainTsSrc.includes("this.castCoordinator.stopFromHost()"),
      "F10",
      "CrossHost/src/main.ts missing castCoordinator.stopFromHost() guard in returnToLauncher / force_quit"
    );

    // Start DLNA cast session
    const mediaUri = "http://127.0.0.1:9999/cast-home-test.mp4";
    await callSoap(
      "SetAVTransportURI",
      `<InstanceID>0</InstanceID><CurrentURI>${mediaUri}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
    );
    await callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");

    assertRequirement(coordinator.activeSession !== null, "F10", "expected activeSession after Play");
    assertRequirement(dlna.getStatus().transportState === "PLAYING", "F10", "expected DlnaRenderer PLAYING");

    // Simulate renderer opening native player for the active cast
    player.activeEngine = "mpv";
    player.mpv.isActive = true;
    coordinator.handleNativePlayerOpen(mediaUri);
    assertRequirement(coordinator.activeSession?.playerOpenedForSession === true, "F10", "expected playerOpenedForSession=true");

    // Simulate CrossHost returnToLauncher() / force_quit stopping active cast via stopFromHost()
    const sid = coordinator.activeSession.sessionId;
    rendererCmds.length = 0;
    castStates.length = 0;
    coordinator.stopFromHost();

    assertRequirement(coordinator.activeSession === null, "F10", `expected activeSession === null after stopFromHost(), got ${JSON.stringify(coordinator.activeSession)}`);
    assertRequirement(player.isActive === false, "F11", "expected PlayerCoordinator.isActive === false after stopFromHost()");
    assertRequirement(displayRestored >= 1, "F10", "expected onPlaybackStopped / restoreDesktopMode callback");
    assertRequirement(
      dlna.getStatus().transportState === "STOPPED" && dlna.getStatus().sessionId === null,
      "F10",
      `expected DlnaRenderer STOPPED after stopFromHost(), got ${JSON.stringify(dlna.getStatus())}`
    );
    assertRequirement(
      rendererCmds.some((c) => c.type === "cast" && c.action === "stop" && c.sessionId === sid),
      "F10",
      `expected cast:stop sent to renderer, got ${JSON.stringify(rendererCmds)}`
    );
    assertRequirement(
      castStates.some((c) => c.type === "cast_state" && c.active === false),
      "F10",
      `expected cast_state { active: false } broadcast, got ${JSON.stringify(castStates)}`
    );
  } finally {
    player.dispose();
    dlna.stop();
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// =========================================================================
// T5-ADV-34: Iter13 Finding 1 — CastSessionCoordinator.handleNativePlayerStop()
// =========================================================================
test("[T5-ADV-34] [F10] [F11] Iter13 Finding 1: CastSessionCoordinator.handleNativePlayerStop() emits cast:stop to renderer, clears activeSession, sets DlnaRenderer STOPPED & broadcasts cast_state false", async () => {
  const { CastSessionCoordinator } = await import("../../../CrossHost/dist/casting/castCoordinator.js");
  const { DlnaRenderer } = await import("../../../CrossHost/dist/casting/dlnaRenderer.js");
  const { PlayerCoordinator } = await import("../../../CrossHost/dist/player/playerCoordinator.js");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-t5-adv34-"));
  const player = new PlayerCoordinator(tmpDir);
  const rendererCmds = [];
  const castStates = [];
  let displayAwake = false;
  let dlna = null;

  const coordinator = new CastSessionCoordinator({
    getDlnaRenderer: () => dlna,
    isPlayerActive: () => player.isActive,
    pausePlayer: (paused) => player.setPaused(paused),
    seekPlayer: (seconds) => player.seek(seconds),
    stopPlayer: () => player.stop(),
    stopDrmPlayer: () => {},
    keepDisplayAwake: (on) => {
      displayAwake = Boolean(on);
    },
    sendToRenderer: (cmd) => rendererCmds.push(cmd),
    broadcastCastState: (payload) => castStates.push(payload)
  });

  dlna = new DlnaRenderer({
    deviceId: "dlna-t5-adv34",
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
    const mediaUri = "http://127.0.0.1:9999/cast-quitall-test.mp4";
    await callSoap(
      "SetAVTransportURI",
      `<InstanceID>0</InstanceID><CurrentURI>${mediaUri}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
    );
    await callSoap("Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
    assertRequirement(coordinator.activeSession !== null && displayAwake === true, "F10", "expected active cast session");

    const sid = coordinator.activeSession.sessionId;
    player.activeEngine = "mpv";
    player.mpv.isActive = true;
    coordinator.handleNativePlayerOpen(mediaUri);

    rendererCmds.length = 0;
    castStates.length = 0;
    coordinator.handleNativePlayerStop();

    assertRequirement(coordinator.activeSession === null, "F10", `expected activeSession === null, got ${JSON.stringify(coordinator.activeSession)}`);
    assertRequirement(player.isActive === false, "F11", "expected player.isActive === false");
    assertRequirement(displayAwake === false, "F10", "expected displayAwake === false");
    assertRequirement(
      dlna.getStatus().transportState === "STOPPED" && dlna.getStatus().sessionId === null,
      "F10",
      `expected DlnaRenderer STOPPED, got ${JSON.stringify(dlna.getStatus())}`
    );
    assertRequirement(
      rendererCmds.some((c) => c.type === "cast" && c.action === "stop" && c.sessionId === sid),
      "F10",
      `expected cast:stop emitted to renderer, got ${JSON.stringify(rendererCmds)}`
    );
    assertRequirement(
      castStates.some((c) => c.type === "cast_state" && c.active === false),
      "F10",
      `expected cast_state { active: false } broadcast, got ${JSON.stringify(castStates)}`
    );
  } finally {
    player.dispose();
    dlna.stop();
    httpServer.closeAllConnections?.();
    await new Promise((resolve) => httpServer.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
