import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  MpvEngine,
  buildAudioFilterSpec,
  buildHeaderArgs,
  buildMpvPlaybackArgs,
  normalizeOpenPlayerOptions,
  resolveBundledMpvLibraryPath,
  resolveEffectiveAudioOutput,
  resolveVideoColorTelemetry
} from "../dist/player/mpvEngine.js";
import { PlayerCoordinator } from "../dist/player/playerCoordinator.js";
import { LocalControlServer } from "../dist/server/controlServer.js";

function createMinimalWavBuffer(durationSec = 1, sampleRate = 8000) {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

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
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("F11 CrossHost MpvEngine, PlayerCoordinator & ControlServer /api/player/*", () => {
  const cleanupPaths = [];

  after(() => {
    for (const p of cleanupPaths) {
      try {
        if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it("normalizes legacy positional open() args and OpenPlayerOptions objects", () => {
    const legacy = normalizeOpenPlayerOptions("http://nas.local/movie.mkv", "Basic dXNlcjpwYXNz", 42);
    assert.equal(legacy.options.url, "http://nas.local/movie.mkv");
    assert.equal(legacy.options.authHeader, "Basic dXNlcjpwYXNz");
    assert.equal(legacy.options.startSeconds, 42);

    const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    const modern = normalizeOpenPlayerOptions(
      {
        url: "https://cdn.example.com/video.m4s",
        audioUrl: "https://cdn.example.com/audio.m4s",
        headers: { Referer: "https://www.bilibili.com/", "User-Agent": "CoraTV/3.1" },
        startSeconds: 15,
        title: "4K Test"
      },
      bounds
    );
    assert.equal(modern.options.audioUrl, "https://cdn.example.com/audio.m4s");
    assert.equal(modern.options.title, "4K Test");
    assert.deepEqual(modern.bounds, bounds);
  });

  it("builds exact lavfi audio filter specs across all nightMode/dialogueEnhance combinations", () => {
    assert.equal(buildAudioFilterSpec(undefined), "");
    assert.equal(buildAudioFilterSpec({ nightMode: false, dialogueEnhance: false }), "");
    assert.equal(buildAudioFilterSpec({ nightMode: true, dialogueEnhance: false }), "lavfi=[dynaudnorm=f=150:g=15]");
    assert.equal(
      buildAudioFilterSpec({ nightMode: false, dialogueEnhance: true }),
      "lavfi=[highpass=f=120,equalizer=f=1800:t=o:w=1.5:g=4,acompressor=threshold=-20dB:ratio=3:attack=5:release=150:makeup=3dB]"
    );
    assert.equal(
      buildAudioFilterSpec({ nightMode: true, dialogueEnhance: true }),
      "lavfi=[highpass=f=120,equalizer=f=1800:t=o:w=1.5:g=4,acompressor=threshold=-20dB:ratio=3:attack=5:release=150:makeup=3dB,dynaudnorm=f=150:g=15]"
    );
  });

  it("sanitizes custom headers case-insensitively and embeds Basic auth without duplicate Authorization", () => {
    const hdrs = buildHeaderArgs("http://nas.local:5244/dav/film.mkv", "Basic dXNlcjpwYXNz", {
      "user-agent": "CoraPlayer/1.0\r\nInjected: bad",
      Referer: "https://www.bilibili.com/video/BV1xx\n",
      "X-Custom": "a,b",
      authorization: "Basic dXNlcjpwYXNz"
    });
    assert.equal(hdrs.resolvedUrl, "http://user:pass@nas.local:5244/dav/film.mkv");
    assert.ok(hdrs.args.includes("--user-agent=CoraPlayer/1.0Injected: bad"));
    assert.ok(hdrs.args.includes("--referrer=https://www.bilibili.com/video/BV1xx"));
    assert.ok(hdrs.args.includes("--http-header-fields-append=X-Custom: a,b"));
    assert.equal(
      hdrs.args.filter((a) => a.includes("Authorization:")).length,
      0
    );

    const bearer = buildHeaderArgs("https://api.example.com/stream.m4s", "Bearer tok123", {
      Authorization: "Bearer override456"
    });
    assert.deepEqual(
      bearer.args.filter((a) => a.includes("Authorization:")),
      ["--http-header-fields-append=Authorization: Bearer override456"]
    );
  });

  it("builds mpv CLI args with --audio-file, custom headers, and --af (skipped during SPDIF passthrough)", () => {
    const built = buildMpvPlaybackArgs({
      options: {
        url: "https://cdn.example.com/v.m4s",
        audioUrl: "https://cdn.example.com/a.m4s",
        headers: { Referer: "https://www.bilibili.com/", "User-Agent": "Mozilla/5.0" },
        startSeconds: 30,
        audioFilter: { nightMode: true, dialogueEnhance: true }
      },
      socketPath: "/tmp/test.sock",
      platform: "darwin",
      spdif: ""
    });
    assert.ok(built.args.includes("--audio-file=https://cdn.example.com/a.m4s"));
    assert.ok(built.args.includes("--referrer=https://www.bilibili.com/"));
    assert.ok(built.args.includes("--user-agent=Mozilla/5.0"));
    assert.ok(built.args.some((a) => a.startsWith("--af=lavfi=[")));
    assert.ok(built.args.includes("--start=30"));
    assert.equal(built.args[built.args.length - 1], "https://cdn.example.com/v.m4s");

    const spdifBuilt = buildMpvPlaybackArgs({
      options: {
        url: "http://nas.local/bluray.mkv",
        audioFilter: { nightMode: true }
      },
      socketPath: "/tmp/test2.sock",
      platform: "linux",
      spdif: "ac3,eac3,dts,dts-hd,truehd"
    });
    assert.equal(
      spdifBuilt.args.some((a) => a.startsWith("--af=")),
      false
    );
  });

  it("polls full track/subtitle/filter telemetry and sends exact JSON IPC commands on mocked mpv socket", async () => {
    const sockPath = path.join(os.tmpdir(), `cora-mock-${process.pid}-${crypto.randomUUID().slice(0, 6)}.sock`);
    cleanupPaths.push(sockPath);

    const receivedCommands = [];
    let currentSid = 1;
    let currentSubDelay = 0;
    let currentSpeed = 1;
    const trackList = [
      { id: 1, type: "audio", title: "国语配音", lang: "chi", codec: "aac", selected: true, "demux-channel-count": 2 },
      { id: 2, type: "audio", title: "英语原声", lang: "eng", codec: "eac3", selected: false, "demux-channel-count": 6 },
      { id: 1, type: "sub", title: "简体中文", lang: "chi", codec: "subrip", selected: true, external: false }
    ];

    const ipcServer = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            receivedCommands.push(msg.command);
            const [cmd, arg1, arg2, arg3, arg4] = msg.command;
            let data = null;
            if (cmd === "get_property") {
              if (arg1 === "time-pos") data = 123.5;
              else if (arg1 === "duration") data = 2400;
              else if (arg1 === "pause") data = false;
              else if (arg1 === "eof-reached") data = false;
              else if (arg1 === "core-idle") data = false;
              else if (arg1 === "paused-for-cache") data = false;
              else if (arg1 === "track-list") data = trackList;
              else if (arg1 === "sub-text") data = "你好，世界";
              else if (arg1 === "aid") data = 1;
              else if (arg1 === "sid") data = currentSid;
              else if (arg1 === "sub-delay") data = currentSubDelay;
              else if (arg1 === "speed") data = currentSpeed;
            } else if (cmd === "sub-add") {
              const newId = 2;
              trackList.forEach((t) => {
                if (t.type === "sub") t.selected = false;
              });
              trackList.push({
                id: newId,
                type: "sub",
                title: arg3 || "External",
                lang: arg4 || "zh",
                codec: "subrip",
                selected: arg2 === "select",
                external: true
              });
              if (arg2 === "select") currentSid = newId;
            } else if (cmd === "set_property") {
              if (arg1 === "sid") {
                currentSid = arg2 === "no" ? false : Number(arg2);
                trackList.forEach((t) => {
                  if (t.type === "sub") t.selected = currentSid === t.id;
                });
              } else if (arg1 === "sub-delay") {
                currentSubDelay = Number(arg2);
              } else if (arg1 === "speed") {
                currentSpeed = Number(arg2);
              }
            }
            socket.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\n");
          }
          idx = buf.indexOf("\n");
        }
      });
    });
    await new Promise((resolve) => ipcServer.listen(sockPath, resolve));

    const engine = new MpvEngine();
    engine.socketPath = sockPath;
    engine.isActive = true;
    await engine.connectIPC();
    await engine.pollState();

    let status = engine.getStatus();
    assert.equal(status.isActive, true);
    assert.equal(status.isPlaying, true);
    assert.equal(status.paused, false);
    assert.equal(status.position, 123.5);
    assert.equal(status.duration, 2400);
    assert.equal(status.selectedSubtitleTrack, 1);
    assert.equal(status.subtitleTracks?.length, 1);
    assert.equal(status.tracks?.length, 3);

    const added = await engine.addSubtitle({ path: "/tmp/demo.srt", title: "外挂双语", lang: "zh" });
    assert.equal(added, true);
    status = engine.getStatus();
    assert.equal(status.subtitleTracks?.length, 2);
    assert.equal(status.selectedSubtitleTrack, 2);

    engine.setSubtitleTrack("no");
    await new Promise((r) => setTimeout(r, 30));
    await engine.pollState();
    assert.equal(engine.getStatus().selectedSubtitleTrack, "no");

    engine.setSubtitleDelay(-0.75);
    await new Promise((r) => setTimeout(r, 30));
    await engine.pollState();
    assert.equal(engine.getStatus().subDelay, -0.75);

    engine.setAudioFilter({ nightMode: true, dialogueEnhance: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(engine.getStatus().audioFilter, { nightMode: true, dialogueEnhance: true });
    assert.ok(
      receivedCommands.some(
        (c) => c[0] === "set_property" && c[1] === "af" && typeof c[2] === "string" && c[2].startsWith("lavfi=[")
      )
    );

    engine.ipcClient?.destroy();
    await closeServer(ipcServer);
  });

  it("verifies live mpv binary headers, --audio-file, sub-add, sid, sub-delay and lavfi af (if mpv installed)", async (t) => {
    const located = MpvEngine.locateBinary();
    if (!located.path) {
      t.skip("mpv binary not installed on host");
      return;
    }

    const wav = createMinimalWavBuffer(2);
    const srt = "1\n00:00:00,000 --> 00:00:01,500\nLive Subtitle Line\n";
    const observedHeaders = [];

    const mediaServer = http.createServer((req, res) => {
      observedHeaders.push({ url: req.url, headers: req.headers });
      if (req.url === "/audio.wav") {
        res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
        res.end(wav);
        return;
      }
      if (req.url === "/sub.srt") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(srt);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const mediaPort = await listenServer(mediaServer);

    const sockPath = path.join(os.tmpdir(), `cora-live-${process.pid}-${crypto.randomUUID().slice(0, 6)}.sock`);
    cleanupPaths.push(sockPath);

    const headerRes = buildHeaderArgs(`http://127.0.0.1:${mediaPort}/audio.wav`, undefined, {
      Referer: "https://www.bilibili.com/video/BV1test",
      "User-Agent": "CoraLiveProbe/3.1",
      "X-Extra": "one,two"
    });

    const args = [
      "--no-config",
      "--vo=null",
      "--ao=null",
      "--idle=yes",
      "--keep-open=yes",
      `--input-ipc-server=${sockPath}`,
      ...headerRes.args,
      `http://127.0.0.1:${mediaPort}/audio.wav`
    ];

    const proc = spawn(located.path, args, { stdio: "ignore" });
    try {
      let sock;
      for (let i = 0; i < 40; i++) {
        try {
          sock = await new Promise((resolve, reject) => {
            const s = net.createConnection(sockPath, () => resolve(s));
            s.once("error", reject);
          });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      assert.ok(sock, "connected to live mpv IPC socket");

      let reqId = 1;
      const sendIpc = (command) =>
        new Promise((resolve, reject) => {
          const id = reqId++;
          let buf = "";
          const onData = (chunk) => {
            buf += chunk.toString("utf8");
            const lines = buf.split("\n");
            buf = lines.pop() || "";
            for (const line of lines) {
              if (!line.trim()) continue;
              const msg = JSON.parse(line);
              if (msg.request_id === id) {
                sock.off("data", onData);
                resolve(msg);
                return;
              }
            }
          };
          sock.on("data", onData);
          sock.write(JSON.stringify({ command, request_id: id }) + "\n");
          setTimeout(() => {
            sock.off("data", onData);
            reject(new Error(`IPC timeout for ${JSON.stringify(command)}`));
          }, 2500);
        });

      // Wait for live mpv to finish opening /audio.wav before issuing sub-add
      for (let i = 0; i < 30; i++) {
        const durRes = await sendIpc(["get_property", "duration"]);
        if (durRes.error === "success" && typeof durRes.data === "number" && durRes.data > 0) {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      let subAddRes;
      for (let attempt = 0; attempt < 15; attempt++) {
        subAddRes = await sendIpc([
          "sub-add",
          `http://127.0.0.1:${mediaPort}/sub.srt`,
          "select",
          "TestSub",
          "zh"
        ]);
        if (subAddRes.error === "success") break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(subAddRes.error, "success");

      const sidDisableRes = await sendIpc(["set_property", "sid", "no"]);
      assert.equal(sidDisableRes.error, "success");
      const sidCheck = await sendIpc(["get_property", "sid"]);
      assert.equal(sidCheck.data, false);

      const delayRes = await sendIpc(["set_property", "sub-delay", -0.5]);
      assert.equal(delayRes.error, "success");

      const afRes = await sendIpc([
        "set_property",
        "af",
        buildAudioFilterSpec({ nightMode: true, dialogueEnhance: true })
      ]);
      assert.equal(afRes.error, "success");

      sock.destroy();
      assert.ok(observedHeaders.some((r) => r.url === "/audio.wav" && r.headers["referer"] === "https://www.bilibili.com/video/BV1test"));
      assert.ok(observedHeaders.some((r) => r.url === "/audio.wav" && r.headers["user-agent"] === "CoraLiveProbe/3.1"));
      assert.ok(observedHeaders.some((r) => r.url === "/sub.srt"));
    } finally {
      proc.kill("SIGTERM");
      await closeServer(mediaServer);
    }
  });

  it("handles GET /api/player/status, POST /api/player/open and POST /api/player/command in ControlServer", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-f11-http-"));
    cleanupPaths.push(tmpRoot);
    const staticDir = path.join(tmpRoot, "static");
    const userDataDir = path.join(tmpRoot, "userdata");
    fs.mkdirSync(staticDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });

    const coordinator = new PlayerCoordinator(tmpRoot);
    let lastOpenOpts = null;
    const executedCommands = [];

    const server = new LocalControlServer({
      remoteWebRoot: staticDir,
      tvWebUIRoot: staticDir,
      gamesRoot: staticDir,
      userDataDir
    });
    if (server.mdnsResponder) {
      server.mdnsResponder.rebindResponders = () => {};
      server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }
    server.playerHandlers = {
      getStatus: () => coordinator.getStatus(),
      open: async (opts) => {
        lastOpenOpts = opts;
        return { ok: true };
      },
      command: async (spec) => {
        executedCommands.push(spec);
        if (spec.action === "setAudioFilter") {
          coordinator.mpv.setAudioFilter(spec.filter || {});
        } else if (spec.action === "setSubtitleDelay") {
          coordinator.mpv.setSubtitleDelay(Number(spec.seconds ?? 0));
        } else if (spec.action === "setSubtitleTrack") {
          coordinator.mpv.setSubtitleTrack(spec.trackId === "no" ? "no" : Number(spec.trackId ?? 0));
        }
        return { ok: true };
      }
    };

    const port = await server.start(19200 + Math.floor(Math.random() * 4000));
    const base = `http://127.0.0.1:${port}`;
    try {
      const badOpen = await fetch(`${base}/api/player/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      assert.equal(badOpen.status, 400);

      const malformedOpen = await fetch(`${base}/api/player/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad json"
      });
      assert.equal(malformedOpen.status, 400);
      assert.equal((await malformedOpen.json()).ok, false);

      const malformedCmd = await fetch(`${base}/api/player/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad json"
      });
      assert.equal(malformedCmd.status, 400);
      assert.equal((await malformedCmd.json()).ok, false);

      const goodOpen = await fetch(`${base}/api/player/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://cdn.example.com/v.m4s",
          audioUrl: "https://cdn.example.com/a.m4s",
          headers: { Referer: "https://www.bilibili.com/" },
          title: "Test Stream"
        })
      });
      assert.equal(goodOpen.status, 200);
      assert.equal((await goodOpen.json()).ok, true);
      assert.equal(lastOpenOpts.audioUrl, "https://cdn.example.com/a.m4s");

      await fetch(`${base}/api/player/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "setAudioFilter",
          filter: { nightMode: true, dialogueEnhance: true }
        })
      });
      await fetch(`${base}/api/player/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setSubtitleDelay", seconds: 1.5 })
      });

      const statusRes = await fetch(`${base}/api/player/status`);
      assert.equal(statusRes.status, 200);
      const statusJson = await statusRes.json();
      assert.equal(statusJson.ok, true);
      assert.deepEqual(statusJson.audioFilter, { nightMode: true, dialogueEnhance: true });
      assert.equal(statusJson.subDelay, 1.5);
      assert.equal(executedCommands.length, 2);
    } finally {
      server.stop();
      coordinator.dispose();
    }
  });

  it("ignores non-finite seek/seekDelta and non-positive/NaN setRate without sending null over IPC", async () => {
    const sockPath = path.join(os.tmpdir(), `cora-guard-${process.pid}-${crypto.randomUUID().slice(0, 6)}.sock`);
    cleanupPaths.push(sockPath);

    const receivedCommands = [];
    const ipcServer = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            receivedCommands.push(msg.command);
            socket.write(JSON.stringify({ request_id: msg.request_id, data: null, error: "success" }) + "\n");
          }
          idx = buf.indexOf("\n");
        }
      });
    });
    await new Promise((resolve) => ipcServer.listen(sockPath, resolve));

    const engine = new MpvEngine();
    engine.socketPath = sockPath;
    engine.isActive = true;
    await engine.connectIPC();

    engine.seek(Number.NaN);
    engine.seek(Number.POSITIVE_INFINITY);
    engine.seekDelta(Number.NaN);
    engine.seekDelta(Number.NEGATIVE_INFINITY);
    engine.setRate(Number.NaN);
    engine.setRate(0);
    engine.setRate(-2);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(receivedCommands.length, 0);
    assert.equal(engine.getStatus().playbackRate, 1);

    engine.seek(45);
    engine.seekDelta(-15);
    engine.setRate(1.5);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(receivedCommands, [
      ["seek", 45, "absolute"],
      ["seek", -15, "relative"],
      ["set_property", "speed", 1.5]
    ]);
    assert.equal(engine.getStatus().playbackRate, 1.5);

    engine.ipcClient?.destroy();
    await closeServer(ipcServer);
  });

  it("preserves selectedSubtitleTrack === 'no' (even with no external subtitles) and OpenPlayerOptions across macOS syncBounds respawn", async (t) => {
    if (process.platform !== "darwin") {
      t.skip("macOS-specific syncBounds respawn");
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cora-respawn-"));
    cleanupPaths.push(tmpDir);
    const logFile = path.join(tmpDir, "mpv-log.jsonl");
    const fakeMpv = path.join(tmpDir, "fake-mpv.mjs");

    const script = `#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";

const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const ipcArg = args.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";
fs.appendFileSync(logFile, JSON.stringify({ event: "spawn", args }) + "\\n");

let sid = 1; // Simulate --slang auto-selecting embedded track 1 on startup
let subDelay = 0;
let speed = 1;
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
          fs.appendFileSync(logFile, JSON.stringify({ event: "ipc", command: msg.command }) + "\\n");
          if (arg1 === "sid") sid = arg2 === "no" ? false : Number(arg2);
          else if (arg1 === "sub-delay") subDelay = Number(arg2);
          else if (arg1 === "speed") speed = Number(arg2);
        }
        let data = null;
        if (cmd === "get_property") {
          if (arg1 === "time-pos") data = 25;
          else if (arg1 === "duration") data = 600;
          else if (arg1 === "pause") data = false;
          else if (arg1 === "eof-reached") data = false;
          else if (arg1 === "core-idle") data = false;
          else if (arg1 === "paused-for-cache") data = false;
          else if (arg1 === "track-list") {
            data = [
              { id: 1, type: "audio", title: "Audio", lang: "chi", selected: true },
              { id: 1, type: "sub", title: "Embedded Chi", lang: "chi", selected: sid === 1 }
            ];
          }
          else if (arg1 === "aid") data = 1;
          else if (arg1 === "sid") data = sid;
          else if (arg1 === "sub-delay") data = subDelay;
          else if (arg1 === "speed") data = speed;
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

    const engine = new MpvEngine();
    engine.binaryPath = fakeMpv;
    engine.socketPath = path.join(os.tmpdir(), `cora-rsp-${process.pid}-${crypto.randomUUID().slice(0, 6)}.sock`);
    cleanupPaths.push(engine.socketPath);

    try {
      await engine.open(
        {
          url: "http://nas.local/embedded.mkv",
          audioUrl: "http://nas.local/audio.m4a",
          headers: { Referer: "https://example.com/" },
          audioFilter: { nightMode: true, dialogueEnhance: false }
        },
        { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1, screenIndex: 0 }
      );
      // Initially --slang auto-selected embedded track 1
      assert.equal(engine.getStatus().selectedSubtitleTrack, 1);

      // Explicitly disable embedded subtitle track (addedSubtitles is empty!)
      engine.setSubtitleTrack("no");
      engine.setSubtitleDelay(-0.5);
      await new Promise((r) => setTimeout(r, 40));
      await engine.pollState();
      assert.equal(engine.getStatus().selectedSubtitleTrack, "no");

      // Trigger macOS syncBounds respawn
      engine.syncBounds({ x: 10, y: 10, width: 1600, height: 900, scaleFactor: 1, screenIndex: 0 });
      await new Promise((r) => setTimeout(r, 450));

      const statusAfterRespawn = engine.getStatus();
      assert.equal(statusAfterRespawn.selectedSubtitleTrack, "no");
      assert.equal(statusAfterRespawn.subDelay, -0.5);
      assert.deepEqual(statusAfterRespawn.audioFilter, { nightMode: true, dialogueEnhance: false });

      const entries = fs
        .readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const spawns = entries.filter((e) => e.event === "spawn");
      assert.equal(spawns.length, 2);
      assert.ok(spawns[1].args.includes("--audio-file=http://nas.local/audio.m4a"));
      assert.ok(spawns[1].args.includes("--referrer=https://example.com/"));
      assert.ok(spawns[1].args.some((a) => a.startsWith("--af=lavfi=[dynaudnorm=")));
      assert.ok(entries.some((e) => e.event === "ipc" && e.command[1] === "sid" && e.command[2] === "no"));
    } finally {
      engine.dispose();
    }
  });

  it("passes --no-config, --vo=gpu-next (Dolby Vision Profile 5), --target-colorspace-hint=no, and Linux Wayland non-occluding vsync flags in buildMpvPlaybackArgs", () => {
    const linuxHw = buildMpvPlaybackArgs({
      options: {
        url: "https://cdn.example.com/v.m4s",
        audioUrl: "https://cdn.example.com/a.m4s",
        headers: { Referer: "https://www.bilibili.com/", "User-Agent": "Mozilla/5.0" }
      },
      socketPath: "/tmp/linux-hw.sock",
      platform: "linux",
      isVM: false,
      isLinuxTvos: true
    });
    assert.equal(linuxHw.args[0], "--no-config");
    assert.ok(linuxHw.args.includes("--vo=gpu-next"));
    assert.equal(linuxHw.args.includes("--vo=gpu"), false);
    assert.ok(linuxHw.args.includes("--gpu-api=opengl"));
    assert.ok(linuxHw.args.includes("--gpu-context=wayland"));
    assert.ok(linuxHw.args.includes("--wayland-internal-vsync=no"));
    assert.ok(linuxHw.args.includes("--wayland-present=no"));
    assert.ok(linuxHw.args.includes("--target-colorspace-hint=no"));
    const refIdx = linuxHw.args.indexOf("--referrer=https://www.bilibili.com/");
    const uaIdx = linuxHw.args.indexOf("--user-agent=Mozilla/5.0");
    const audioIdx = linuxHw.args.indexOf("--audio-file=https://cdn.example.com/a.m4s");
    assert.ok(refIdx >= 0 && uaIdx >= 0 && audioIdx > refIdx && audioIdx > uaIdx);

    const linuxHdr = buildMpvPlaybackArgs({
      options: { url: "http://nas.local/dv.mkv" },
      socketPath: "/tmp/linux-hdr.sock",
      platform: "linux",
      isVM: false,
      hdrPassthrough: true
    });
    assert.ok(linuxHdr.args.includes("--vo=gpu-next"));
    assert.ok(linuxHdr.args.includes("--target-colorspace-hint=yes"));

    const linuxVm = buildMpvPlaybackArgs({
      options: { url: "http://nas.local/movie.mp4" },
      socketPath: "/tmp/linux-vm.sock",
      platform: "linux",
      isVM: true
    });
    assert.equal(linuxVm.args[0], "--no-config");
    assert.ok(linuxVm.args.includes("--vo=gpu"));
    assert.equal(linuxVm.args.includes("--wayland-internal-vsync=no"), false);

    const darwinBuilt = buildMpvPlaybackArgs({
      options: { url: "http://nas.local/movie.mp4" },
      socketPath: "/tmp/darwin.sock",
      platform: "darwin",
      isVM: false
    });
    assert.equal(darwinBuilt.args[0], "--no-config");
    assert.ok(darwinBuilt.args.includes("--vo=gpu-next"));
    assert.ok(darwinBuilt.args.includes("--target-colorspace-hint=yes"));
    assert.equal(darwinBuilt.args.includes("--wayland-internal-vsync=no"), false);
  });

  it("refines Linux resolveEffectiveAudioOutput so auto/pipewire/pulse never force exclusive or spdif", () => {
    assert.deepEqual(
      resolveEffectiveAudioOutput({ platform: "linux", audioPassthrough: true, audioDevice: "auto" }),
      { exclusive: "no", spdif: "", channels: "auto-safe" }
    );
    assert.deepEqual(
      resolveEffectiveAudioOutput({
        platform: "linux",
        audioPassthrough: true,
        audioDevice: "pipewire/alsa_output.pci-0000_00_1f.3.analog-stereo"
      }),
      { exclusive: "no", spdif: "", channels: "auto-safe" }
    );
    assert.deepEqual(
      resolveEffectiveAudioOutput({
        platform: "linux",
        audioPassthrough: true,
        audioDevice: "pulse/alsa_output.pci-0000_00_1f.3.analog-stereo"
      }),
      { exclusive: "no", spdif: "", channels: "auto-safe" }
    );
    assert.deepEqual(
      resolveEffectiveAudioOutput({
        platform: "linux",
        audioPassthrough: true,
        audioDevice: "alsa/hdmi:CARD=PCH,DEV=0"
      }),
      { exclusive: "yes", spdif: "ac3,eac3,dts,dts-hd,truehd", channels: "auto" }
    );
    assert.deepEqual(
      resolveEffectiveAudioOutput({
        platform: "linux",
        audioPassthrough: true,
        audioDevice: "alsa/iec958:CARD=PCH,DEV=0"
      }),
      { exclusive: "yes", spdif: "ac3,eac3,dts,dts-hd,truehd", channels: "auto" }
    );
  });

  it("downgrades audio output via IPC when stuck-clock watchdog detects frozen Frame 1 under exclusive/spdif", async () => {
    const sockPath = path.join(os.tmpdir(), `cora-stuck-${process.pid}-${crypto.randomUUID().slice(0, 6)}.sock`);
    cleanupPaths.push(sockPath);

    const receivedCommands = [];
    const ipcServer = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) {
            const msg = JSON.parse(line);
            receivedCommands.push(msg.command);
            const [cmd, arg1] = msg.command;
            let data = null;
            if (cmd === "get_property") {
              if (arg1 === "time-pos") data = 0;
              else if (arg1 === "duration") data = 224.6;
              else if (arg1 === "pause") data = false;
              else if (arg1 === "eof-reached") data = false;
              else if (arg1 === "core-idle") data = false;
              else if (arg1 === "paused-for-cache") data = false;
              else if (arg1 === "track-list") data = [];
            }
            socket.write(JSON.stringify({ request_id: msg.request_id, data, error: "success" }) + "\n");
          }
          idx = buf.indexOf("\n");
        }
      });
    });
    await new Promise((resolve) => ipcServer.listen(sockPath, resolve));

    const engine = new MpvEngine();
    engine.socketPath = sockPath;
    engine.isActive = true;
    engine.activeAudioExclusive = "yes";
    engine.activeAudioSpdif = "ac3,eac3,dts,dts-hd,truehd";
    await engine.connectIPC();

    try {
      // First poll starts the stuck-clock timer at time-pos=0
      await engine.pollState();
      // Simulate 2.1s elapsed with time-pos still stuck at 0
      engine.stuckClockStartMs = Date.now() - 2100;
      await engine.pollState();
      await new Promise((r) => setTimeout(r, 40));

      const setCmds = receivedCommands.filter((c) => c[0] === "set_property" || c[0] === "ao-reload");
      assert.deepEqual(setCmds, [
        ["set_property", "audio-spdif", ""],
        ["set_property", "audio-exclusive", "no"],
        ["set_property", "audio-channels", "auto-safe"],
        ["ao-reload"]
      ]);
    } finally {
      engine.ipcClient?.destroy();
      await closeServer(ipcServer);
    }
  });

  it("keeps LinuxTVOS mpv.conf safe and cora-session.sh reusing existing systemd user D-Bus socket", () => {
    const mpvConfPath = path.resolve(process.cwd(), "../LinuxTVOS/config/mpv.conf");
    const mpvConf = fs.readFileSync(mpvConfPath, "utf8");
    assert.ok(mpvConf.includes("vo=gpu-next"));
    assert.ok(mpvConf.includes("wayland-internal-vsync=no"));
    assert.ok(mpvConf.includes("target-colorspace-hint=no"));
    assert.equal(mpvConf.includes("target-colorspace-hint=yes"), false);

    const sessionPath = path.resolve(process.cwd(), "../LinuxTVOS/session/cora-session.sh");
    const sessionSh = fs.readFileSync(sessionPath, "utf8");
    const reuseIdx = sessionSh.indexOf('[[ -S "/run/user/${MY_UID}/bus" ]]');
    const dbusRunIdx = sessionSh.indexOf("exec dbus-run-session");
    assert.ok(reuseIdx > 0, "cora-session.sh checks /run/user/${MY_UID}/bus");
    assert.ok(sessionSh.includes('export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${MY_UID}/bus"'));
    assert.ok(dbusRunIdx > reuseIdx, "reuses existing user bus before falling back to dbus-run-session");
  });

  it("wires libplacebo cinema tone-mapping flags, RPU pre-seed args, bundled libavcodec probe, and video color telemetry", () => {
    const linuxDv = buildMpvPlaybackArgs({
      options: { url: "http://192.168.2.114:5244/dav/movie.mkv", startSeconds: 500 },
      socketPath: "/tmp/cora-dv.sock",
      platform: "linux",
      isVM: false,
      isLinuxTvos: true,
      deferInitialSeekForRpuSeed: true
    });
    assert.ok(linuxDv.args.includes("--vo=gpu-next"));
    assert.ok(linuxDv.args.includes("--tone-mapping=spline"));
    assert.ok(linuxDv.args.includes("--hdr-compute-peak=yes"));
    assert.ok(linuxDv.args.includes("--gamut-mapping-mode=perceptual"));
    assert.ok(linuxDv.args.includes("--hdr-contrast-recovery=0.30"));
    assert.equal(linuxDv.args.some((a) => a.startsWith("--dolbyvision")), false);
    assert.equal(linuxDv.args.some((a) => a.startsWith("--script=")), false);
    assert.equal(linuxDv.args.some((a) => a.startsWith("--start=")), false);
    assert.ok(linuxDv.args.includes("--pause=yes"));
    assert.ok(linuxDv.args.includes("--mute=yes"));

    const vmArgs = buildMpvPlaybackArgs({
      options: { url: "http://192.168.2.114:5244/dav/movie.mkv" },
      socketPath: "/tmp/cora-vm.sock",
      platform: "linux",
      isVM: true
    });
    assert.equal(vmArgs.args.includes("--tone-mapping=spline"), false);

    // Video color telemetry classification
    assert.deepEqual(resolveVideoColorTelemetry({ colormatrix: "dolbyvision", gamma: "pq", w: 3840 }), {
      dynamicRange: "dolbyvision",
      summary: "Dolby Vision · 动态映射"
    });
    assert.deepEqual(resolveVideoColorTelemetry({ colormatrix: "dolbyvision", gamma: "pq", w: 3840 }, true), {
      dynamicRange: "dolbyvision",
      summary: "Dolby Vision · HDR 直通"
    });
    assert.deepEqual(resolveVideoColorTelemetry({ colormatrix: "bt.2020-ncl", gamma: "pq", w: 3840 }), {
      dynamicRange: "hdr10",
      summary: "HDR10 · 动态映射"
    });
    assert.deepEqual(resolveVideoColorTelemetry({ colormatrix: "bt.2020-ncl", gamma: "hlg", w: 3840 }), {
      dynamicRange: "hlg",
      summary: "HLG · 动态映射"
    });
    assert.deepEqual(resolveVideoColorTelemetry({ colormatrix: "bt.709", gamma: "bt.1886", w: 1920 }), {
      dynamicRange: "sdr",
      summary: "SDR · BT.709"
    });
    assert.deepEqual(resolveVideoColorTelemetry(null), { dynamicRange: null, summary: null });

    // Bundled Linux libavcodec.so.61 directory resolver with ABI probe guard
    const tmpLibRoot = path.join(os.tmpdir(), `cora-mpv-lib-test-${process.pid}-${crypto.randomUUID().slice(0, 6)}`);
    const x64Dir = path.join(tmpLibRoot, "mpv-lib", "linux-x64");
    fs.mkdirSync(x64Dir, { recursive: true });
    fs.writeFileSync(path.join(x64Dir, "libavcodec.so.61"), "stub");
    cleanupPaths.push(tmpLibRoot);

    const probedPaths = [];
    const resolved = resolveBundledMpvLibraryPath("/usr/bin/mpv", {
      platform: "linux",
      arch: "x64",
      resourcesPath: tmpLibRoot,
      envDir: "",
      existingLdLibraryPath: "/usr/local/lib",
      probeRunner: (_bin, ldPath) => {
        probedPaths.push(ldPath);
        return true;
      }
    });
    assert.equal(resolved, x64Dir);
    assert.equal(probedPaths[0], `${x64Dir}:/usr/local/lib`);

    // ABI probe failure skips injection cleanly
    const failedResolve = resolveBundledMpvLibraryPath("/usr/bin/mpv", {
      platform: "linux",
      arch: "x64",
      resourcesPath: tmpLibRoot,
      envDir: "",
      probeRunner: () => false
    });
    assert.equal(failedResolve, null);

    // Non-Linux platforms never inject Linux libavcodec
    assert.equal(
      resolveBundledMpvLibraryPath("/opt/homebrew/bin/mpv", {
        platform: "darwin",
        arch: "arm64",
        resourcesPath: tmpLibRoot,
        probeRunner: () => true
      }),
      null
    );
  });

  it("patches FFmpeg 7.1 dovi_rpu.c, dovi_rpudec.c, and hevcdec.c cleanly and idempotently via scripts/patch-ffmpeg-dovi.py", () => {
    const tmpSrc = path.join(os.tmpdir(), `cora-ffmpeg-patch-test-${process.pid}-${crypto.randomUUID().slice(0, 6)}`);
    cleanupPaths.push(tmpSrc);
    fs.mkdirSync(path.join(tmpSrc, "libavcodec", "hevc"), { recursive: true });

    fs.writeFileSync(
      path.join(tmpSrc, "libavcodec", "dovi_rpu.c"),
      `void ff_dovi_ctx_flush(DOVIContext *s)
{
    ff_refstruct_unref(&s->dm);
    for (int i = 0; i < FF_ARRAY_ELEMS(s->vdr); i++)
        ff_refstruct_unref(&s->vdr[i]);
    ff_refstruct_unref(&s->ext_blocks);

    *s = (DOVIContext) {
        .logctx = s->logctx,
        .cfg = s->cfg,
        .rpu_buf = s->rpu_buf,
        .rpu_buf_sz = s->rpu_buf_sz,
    };
}
`
    );

    fs.writeFileSync(
      path.join(tmpSrc, "libavcodec", "dovi_rpudec.c"),
      `int ff_dovi_rpu_parse(DOVIContext *s, const uint8_t *rpu, size_t rpu_size, int err_recognition)
{
    if (1) {
        /* Strip trailing padding bytes */
        while (rpu_size && rpu[rpu_size - 1] == 0)
            rpu_size--;
    }

    if (!rpu_size || rpu[rpu_size - 1] != 0x80)
        return AVERROR_INVALIDDATA;

    if (profile == 5 && use_nlq) {
        ff_dovi_ctx_unref(s);
        return AVERROR_INVALIDDATA;
    }
    if (use_prev_vdr_rpu) {
        int prev_vdr_rpu_id = get_ue_golomb_31(gb);
        VALIDATE(prev_vdr_rpu_id, 0, DOVI_MAX_DM_ID);
        if (!s->vdr[prev_vdr_rpu_id])
            prev_vdr_rpu_id = 0;
        if (!s->vdr[prev_vdr_rpu_id]) {
            av_log(s->logctx, AV_LOG_ERROR, "Unknown previous RPU ID: %u\\n", prev_vdr_rpu_id);
            ff_dovi_ctx_unref(s);
            return AVERROR_INVALIDDATA;
        }
        s->mapping = s->vdr[prev_vdr_rpu_id];
    } else {
        AVDOVIDataMapping *mapping;
        int vdr_rpu_id = get_ue_golomb_31(gb);
        VALIDATE(vdr_rpu_id, 0, DOVI_MAX_DM_ID);
        if (!s->vdr[vdr_rpu_id]) {
            s->vdr[vdr_rpu_id] = ff_refstruct_allocz(sizeof(AVDOVIDataMapping));
        }
    }
    if (vdr_dm_metadata_present) {
        if (!s->dm) {
            s->dm = ff_refstruct_allocz(sizeof(AVDOVIColorMetadata));
        }
        /* Parse extension blocks */
        if (s->ext_blocks) {
            DOVIExt *ext = s->ext_blocks;
        }
    }
    return 0;
}
`
    );

    fs.writeFileSync(
      path.join(tmpSrc, "libavcodec", "hevc", "hevcdec.c"),
      `static int decode_nal_units(HEVCContext *s)
{
    if (s->pkt.nb_nals > 1 && s->pkt.nals[s->pkt.nb_nals - 1].type == HEVC_NAL_UNSPEC62 &&
        s->pkt.nals[s->pkt.nb_nals - 1].size > 2 && !s->pkt.nals[s->pkt.nb_nals - 1].nuh_layer_id
        && !s->pkt.nals[s->pkt.nb_nals - 1].temporal_id) {
        H2645NAL *nal = &s->pkt.nals[s->pkt.nb_nals - 1];
        (void)nal;
    }
    return 0;
}
`
    );

    const patchScript = path.resolve(process.cwd(), "../scripts/patch-ffmpeg-dovi.py");
    const run1 = spawnSync("python3", [patchScript, tmpSrc], { encoding: "utf8" });
    assert.equal(run1.status, 0, run1.stderr);

    const rpuC = fs.readFileSync(path.join(tmpSrc, "libavcodec", "dovi_rpu.c"), "utf8");
    assert.ok(rpuC.includes("CoraOS DOVI seek fix"));
    assert.equal(rpuC.includes("ff_refstruct_unref(&s->vdr[i])"), false);
    assert.equal(rpuC.includes("ff_refstruct_unref(&s->dm)"), false);

    const rpuDecC = fs.readFileSync(path.join(tmpSrc, "libavcodec", "dovi_rpudec.c"), "utf8");
    assert.ok(rpuDecC.includes("static void dovi_reset_frame_state(DOVIContext *s)"));
    assert.ok(rpuDecC.includes("CoraOS DOVI watermark trim"));
    assert.ok(rpuDecC.includes("av_crc(crc_tab, -1, rpu, trimmed - 1) == 0"));
    assert.equal(rpuDecC.includes("ff_dovi_ctx_unref(s);"), false);
    assert.ok(rpuDecC.includes("for (int i = 0; i <= DOVI_MAX_DM_ID; i++)"));
    assert.ok(rpuDecC.includes("AVDOVIDataMapping *neutral = ff_refstruct_allocz(sizeof(AVDOVIDataMapping));"));
    assert.ok(rpuDecC.includes("!ff_refstruct_exclusive(s->vdr[vdr_rpu_id])"));
    assert.ok(rpuDecC.includes("!ff_refstruct_exclusive(s->dm)"));
    assert.ok(rpuDecC.includes("!ff_refstruct_exclusive(s->ext_blocks)"));

    const hevcC = fs.readFileSync(path.join(tmpSrc, "libavcodec", "hevc", "hevcdec.c"), "utf8");
    assert.ok(hevcC.includes("CoraOS DOVI RPU scan"));
    assert.ok(hevcC.includes("cand->type == HEVC_NAL_UNSPEC62 && cand->size > 2 && cand->nuh_layer_id <= 1"));

    // Idempotent second run succeeds
    const run2 = spawnSync("python3", [patchScript, tmpSrc], { encoding: "utf8" });
    assert.equal(run2.status, 0, run2.stderr);
  });
});
