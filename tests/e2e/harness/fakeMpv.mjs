import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function getTmpBase() {
  const base = process.env.CORA_E2E_TMPDIR || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return base;
}

/**
 * Creates an executable fake `mpv` script that:
 * - logs CLI argv JSON to argsLogPath
 * - responds to --version and --audio-device=help
 * - binds a Unix IPC server on --input-ipc-server=<socket>
 * - logs all IPC commands to ipcLogPath and replies accurately to get_property/set_property/sub-add/seek/ao-reload
 */
export async function createFakeMpv(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(getTmpBase(), "coraos-fake-mpv-"));
  const binPath = path.join(tmpDir, "fake-mpv");
  const argsLogPath = path.join(tmpDir, "mpv-args.json");
  const ipcLogPath = path.join(tmpDir, "mpv-ipc.ndjson");

  const initialProps = {
    "time-pos": opts.initialTimePos ?? 12.5,
    duration: opts.duration ?? 120.0,
    pause: opts.initialPaused ?? false,
    "eof-reached": false,
    "core-idle": false,
    "sub-delay": 0,
    aid: 1,
    sid: 1,
    af: "",
    "sub-text": "测试字幕",
    "current-ao": "coreaudio",
    "container-fps": 23.976,
    "video-params": { primaries: "bt.2020", gamma: "pq" },
    "audio-out-params": { format: "floatp", "channel-count": 2, samplerate: 48000 },
    "track-list": opts.trackList ?? [
      { id: 1, type: "audio", title: "中文原声", lang: "zh", codec: "aac", "demux-channel-count": 2, selected: true },
      { id: 2, type: "audio", title: "English Atmos", lang: "en", codec: "eac3", "demux-channel-count": 6, selected: false },
      { id: 1, type: "sub", title: "简体中文", lang: "zh", codec: "subrip", selected: true },
      { id: 2, type: "sub", title: "English", lang: "en", codec: "subrip", selected: false }
    ]
  };

  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");

const argv = process.argv.slice(2);
if (argv.includes("--version")) {
  process.stdout.write("mpv 0.39.0-cora-fake\\n");
  process.exit(0);
}
if (argv.includes("--audio-device=help")) {
  process.stdout.write("List of detected audio devices:\\n");
  process.stdout.write("  'auto' (Autoselect device)\\n");
  process.stdout.write("  'coreaudio/HDMI-AVR' (Denon AVR HDMI)\\n");
  process.stdout.write("  'alsa/hdmi:CARD=PCH,DEV=0' (HDMI 0)\\n");
  process.exit(0);
}

fs.writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(argv, null, 2));

const props = ${JSON.stringify(initialProps)};
const ipcArg = argv.find((a) => a.startsWith("--input-ipc-server="));
const sockPath = ipcArg ? ipcArg.slice("--input-ipc-server=".length) : "";

let server = null;
if (sockPath) {
  try { fs.unlinkSync(sockPath); } catch {}
  server = net.createServer((socket) => {
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          fs.appendFileSync(${JSON.stringify(ipcLogPath)}, line + "\\n");
          try {
            const msg = JSON.parse(line);
            const cmd = Array.isArray(msg.command) ? msg.command : [];
            const reqId = msg.request_id;
            let data = null;
            let error = "success";
            if (cmd[0] === "get_property") {
              data = Object.prototype.hasOwnProperty.call(props, cmd[1]) ? props[cmd[1]] : null;
            } else if (cmd[0] === "set_property") {
              props[cmd[1]] = cmd[2];
            } else if (cmd[0] === "cycle" && cmd[1] === "pause") {
              props.pause = !props.pause;
            } else if (cmd[0] === "seek") {
              const delta = Number(cmd[1] || 0);
              const mode = cmd[2] || "relative";
              props["time-pos"] = mode === "absolute" ? Math.max(0, delta) : Math.max(0, Number(props["time-pos"] || 0) + delta);
            } else if (cmd[0] === "sub-add") {
              const list = Array.isArray(props["track-list"]) ? props["track-list"] : [];
              const nextSubId = list.filter((t) => t.type === "sub").length + 1;
              list.push({ id: nextSubId, type: "sub", title: cmd[3] || "External", lang: cmd[4] || "zh", external: true, "external-filename": cmd[1], selected: true });
              props["track-list"] = list;
              props.sid = nextSubId;
            }
            if (typeof reqId === "number") {
              socket.write(JSON.stringify({ request_id: reqId, data, error }) + "\\n");
            }
          } catch {}
        }
        nl = buf.indexOf("\\n");
      }
    });
  });
  server.listen(sockPath);
}

const keepAlive = setInterval(() => {}, 1000);
function shutdown() {
  clearInterval(keepAlive);
  try { server && server.close(); } catch {}
  try { if (sockPath && fs.existsSync(sockPath)) fs.unlinkSync(sockPath); } catch {}
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
`;

  fs.writeFileSync(binPath, script, { encoding: "utf8", mode: 0o755 });
  fs.chmodSync(binPath, 0o755);

  return {
    binPath,
    argsLogPath,
    ipcLogPath,
    readArgs() {
      if (!fs.existsSync(argsLogPath)) return [];
      return JSON.parse(fs.readFileSync(argsLogPath, "utf8"));
    },
    readIpc() {
      if (!fs.existsSync(ipcLogPath)) return [];
      return fs
        .readFileSync(ipcLogPath, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    },
    cleanup() {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };
}

/**
 * Creates an executable fake `uxplay` binary that logs argv and stays alive until SIGTERM.
 */
export async function createFakeUxplay(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(getTmpBase(), "coraos-fake-uxplay-"));
  const binPath = path.join(tmpDir, "uxplay");
  const argsLogPath = path.join(tmpDir, "uxplay-args.json");

  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv.includes("-v") || argv.includes("--version")) {
  process.stdout.write("UxPlay 1.70-fake\\n");
  process.exit(0);
}
fs.writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(argv, null, 2));
const timer = setInterval(() => {}, 1000);
function stop() {
  clearInterval(timer);
  process.exit(0);
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
`;

  fs.writeFileSync(binPath, script, { encoding: "utf8", mode: 0o755 });
  fs.chmodSync(binPath, 0o755);

  return {
    binPath,
    argsLogPath,
    readArgs() {
      if (!fs.existsSync(argsLogPath)) return [];
      return JSON.parse(fs.readFileSync(argsLogPath, "utf8"));
    },
    cleanup() {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };
}
