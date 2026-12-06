#!/usr/bin/env python3.13
"""Playwright Chromium 1255 & isolated LocalControlServer harness for CoraOS E2E tests."""

from __future__ import annotations

import base64
import html
import http.server
import json
import os
import random
import shutil
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable

from playwright.sync_api import Browser, BrowserContext, Page, Playwright, sync_playwright

REPO_ROOT = Path(__file__).resolve().parents[3]
APPS_ROOT = REPO_ROOT.parent / "coratvos-apps"
CROSSHOST_SERVER_JS = REPO_ROOT / "CrossHost" / "dist" / "server" / "controlServer.js"
TVWEBUI_DIST = REPO_ROOT / "TVWebUI" / "dist"
REMOTEWEB_DIR = REPO_ROOT / "RemoteWeb"
DEFAULT_CHROMIUM_BIN = Path(
    "/Users/chihuan/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/"
    "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
)


def find_chromium_executable() -> str | None:
    if DEFAULT_CHROMIUM_BIN.exists():
        return str(DEFAULT_CHROMIUM_BIN)
    ms_pw = Path.home() / "Library" / "Caches" / "ms-playwright"
    if ms_pw.exists():
        for match in sorted(ms_pw.glob("chromium-*/**/Google Chrome for Testing"), reverse=True):
            if match.is_file():
                return str(match)
    return None


def _can_bind_host(port: int, host: str) -> int | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind((host, port))
            sock.listen(1)
            return int(sock.getsockname()[1])
    except OSError:
        return None


def allocate_ephemeral_port(host: str = "127.0.0.1") -> int:
    for _ in range(40):
        candidate = random.randint(19000, 44000)
        if candidate == 8765:
            continue
        if _can_bind_host(candidate, "127.0.0.1") and _can_bind_host(candidate, "0.0.0.0"):
            return candidate
    for _ in range(20):
        bound = _can_bind_host(0, "127.0.0.1")
        if bound and bound >= 19000 and bound != 8765 and _can_bind_host(bound, "0.0.0.0"):
            return bound
    raise RuntimeError("Failed to allocate dual-bind ephemeral port >= 19000")


def get_lan_ipv4() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    return None


def create_minimal_mp4_bytes() -> bytes:
    # Minimal valid ftyp + moov header bytes suitable for non-empty HTTP stream responses
    return (
        b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41"
        b"\x00\x00\x00\x08free"
        b"\x00\x00\x00\x10mdat\x00\x00\x00\x00\x00\x00\x00\x00"
    )


CORA_HOST_SPY_INIT_SCRIPT = r"""
(() => {
  const listeners = {
    remote: new Set(),
    playerTick: new Set(),
    drmTick: new Set(),
    drmAuth: new Set(),
    localFolder: new Set(),
    fallbackVideo: new Set(),
    aiEvent: new Set(),
    uiRpc: new Set()
  };

  const spy = {
    messages: [],
    clear() {
      this.messages.length = 0;
    },
    ofType(type) {
      return this.messages.filter((m) => m && m.type === type);
    },
    lastOfType(type) {
      const list = this.ofType(type);
      return list.length ? list[list.length - 1] : null;
    },
    emitRemote(cmd) {
      if (listeners.remote.size > 0) {
        listeners.remote.forEach((fn) => {
          try { fn(cmd); } catch (e) { console.error("spy emitRemote error", e); }
        });
      } else if (typeof window.__CORA_ON_REMOTE__ === "function") {
        try { window.__CORA_ON_REMOTE__(cmd); } catch (_) {}
      }
    },
    emitPlayerTick(tick) {
      if (listeners.playerTick.size > 0) {
        listeners.playerTick.forEach((fn) => {
          try { fn(tick); } catch (e) { console.error("spy emitPlayerTick error", e); }
        });
      } else if (typeof window.__CORA_ON_PLAYER_TICK__ === "function") {
        try { window.__CORA_ON_PLAYER_TICK__(tick); } catch (_) {}
      }
    },
    emitDrmTick(tick) {
      listeners.drmTick.forEach((fn) => {
        try { fn(tick); } catch (_) {}
      });
    },
    emitDrmAuth(status) {
      listeners.drmAuth.forEach((fn) => {
        try { fn(status); } catch (_) {}
      });
    }
  };

  window.__CORA_SPY__ = spy;

  window.coraHost = {
    postMessage(msg) {
      spy.messages.push(JSON.parse(JSON.stringify(msg || {})));
      if (typeof window.__CORA_TEST_ON_HOST_MSG__ === "function") {
        try { window.__CORA_TEST_ON_HOST_MSG__(msg); } catch (_) {}
      }
    },
    onRemote(fn) {
      listeners.remote.add(fn);
      return () => listeners.remote.delete(fn);
    },
    onPlayerTick(fn) {
      listeners.playerTick.add(fn);
      return () => listeners.playerTick.delete(fn);
    },
    onDrmTick(fn) {
      listeners.drmTick.add(fn);
      return () => listeners.drmTick.delete(fn);
    },
    onDrmAuth(fn) {
      listeners.drmAuth.add(fn);
      return () => listeners.drmAuth.delete(fn);
    },
    onLocalFolder(fn) {
      listeners.localFolder.add(fn);
      return () => listeners.localFolder.delete(fn);
    },
    onFallbackVideo(fn) {
      listeners.fallbackVideo.add(fn);
      return () => listeners.fallbackVideo.delete(fn);
    },
    onAIEvent(fn) {
      listeners.aiEvent.add(fn);
      return () => listeners.aiEvent.delete(fn);
    },
    onUIRpcRequest(fn) {
      listeners.uiRpc.add(fn);
      return () => listeners.uiRpc.delete(fn);
    },
    sendUIRpcResponse() {}
  };
})();
"""


_NODE_RUNNER_SCRIPT = r"""
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { LocalControlServer } = require(process.env.CORA_CONTROL_SERVER_JS);

const cfg = JSON.parse(process.env.CORA_TEST_CONFIG_JSON || "{}");
const commands = [];
const systemCalls = [];

let systemStatus = {
  ok: true,
  platform: process.platform,
  arch: process.arch,
  systemVersion: cfg.systemVersion || "3.1.6",
  memoryTier: cfg.memoryTier || "standard",
  hdrSupported: cfg.hdrSupported !== undefined ? cfg.hdrSupported : true,
  hdrEnabled: cfg.hdrEnabled !== undefined ? cfg.hdrEnabled : false,
  audioPassthroughSupported: cfg.audioPassthroughSupported !== undefined ? cfg.audioPassthroughSupported : true,
  audioPassthroughEnabled: false,
  volume: 50,
  isMuted: false,
  audioDevices: cfg.audioDevices || [
    { id: "hdmi-0", name: "HDMI TV Audio", type: "hdmi", active: true },
    { id: "avr-1", name: "Denon AVR Optical", type: "spdif", active: false },
    { id: "bt-2", name: "AirPods Pro", type: "bluetooth", active: false }
  ],
  selectedAudioDeviceId: "hdmi-0",
  bluetooth: cfg.bluetooth || { supported: true, powered: true, devices: [] },
  dlna: cfg.dlna || { running: true, friendlyName: "CoraOS Test TV" },
  airplay: cfg.airplay || { available: true, running: true, name: "CoraOS Test AirPlay" }
};

let stateSnapshot = Object.assign({
  type: "state",
  scene: "launcher",
  activeAppName: "CoraOS",
  locale: "zh-CN",
  volume: 50,
  isMuted: false,
  screenLocked: false,
  player: {},
  textInput: { active: false, sessionId: "", label: "", placeholder: "", value: "", secure: false },
  channels: [],
  apps: []
}, cfg.initialState || {});

const server = new LocalControlServer({
  tvWebUIRoot: cfg.tvWebUIRoot,
  remoteWebRoot: cfg.remoteWebRoot,
  gamesRoot: cfg.gamesRoot,
  appsRoot: cfg.appsRoot,
  extraAppsRoot: cfg.extraAppsRoot,
  userDataDir: cfg.userDataDir
});

if (server.mdnsResponder) {
  server.mdnsResponder.rebindResponders = () => {};
  server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
}

server.stateProvider = () => ({
  ...stateSnapshot,
  volume: systemStatus.volume,
  isMuted: systemStatus.isMuted,
  apps: server.listInstalledApps(),
  channels: server.getDynamicStreamingChannels()
});

server.onCommand = (cmd) => {
  commands.push({ ts: Date.now(), cmd });
  if (cmd && cmd.type === "volume") {
    if (cmd.action === "up") {
      systemStatus.volume = Math.min(100, (systemStatus.volume || 50) + (Number(cmd.step) || 5));
      systemStatus.isMuted = false;
    } else if (cmd.action === "down") {
      systemStatus.volume = Math.max(0, (systemStatus.volume || 50) - (Number(cmd.step) || 5));
      systemStatus.isMuted = false;
    } else if (cmd.action === "mute") {
      systemStatus.isMuted = !systemStatus.isMuted;
    }
    server.broadcastState(server.stateProvider());
  } else if (cmd && cmd.type === "audio") {
    if (cmd.action === "volume_up") {
      systemStatus.volume = Math.min(100, (systemStatus.volume || 50) + (Number(cmd.step) || 5));
      systemStatus.isMuted = false;
      server.broadcastState(server.stateProvider());
    } else if (cmd.action === "volume_down") {
      systemStatus.volume = Math.max(0, (systemStatus.volume || 50) - (Number(cmd.step) || 5));
      systemStatus.isMuted = false;
      server.broadcastState(server.stateProvider());
    } else if (cmd.action === "mute") {
      systemStatus.isMuted = !systemStatus.isMuted;
      server.broadcastState(server.stateProvider());
    }
  }
};

server.systemHandlers = {
  getStatus: () => ({ ...systemStatus }),
  listAudioDevices: async () => systemStatus.audioDevices,
  selectAudioDevice: async (id) => {
    systemCalls.push({ op: "selectAudioDevice", id, ts: Date.now() });
    systemStatus.selectedAudioDeviceId = id;
    systemStatus.audioDevices = systemStatus.audioDevices.map((d) => ({ ...d, active: d.id === id }));
    return { ok: true, id, activeId: id };
  },
  setAudioPassthrough: (enabled) => {
    systemCalls.push({ op: "setAudioPassthrough", enabled, ts: Date.now() });
    systemStatus.audioPassthroughEnabled = Boolean(enabled);
    return { ok: true, enabled: Boolean(enabled) };
  },
  setVolume: (body) => {
    systemCalls.push({ op: "setVolume", body, ts: Date.now() });
    if (typeof body.volume === "number") systemStatus.volume = Math.max(0, Math.min(100, body.volume));
    if (typeof body.delta === "number") systemStatus.volume = Math.max(0, Math.min(100, systemStatus.volume + body.delta));
    if (body.toggleMute) systemStatus.isMuted = !systemStatus.isMuted;
    server.broadcastState(server.stateProvider());
    return { ok: true, volume: systemStatus.volume, isMuted: systemStatus.isMuted, passthrough: Boolean(systemStatus.audioPassthroughEnabled) };
  },
  scanWifi: async () => ({ supported: true, networks: [{ ssid: "LivingRoom5G", signal: 92, secured: true }] }),
  connectWifi: async (ssid) => ({ ok: true, ssid }),
  scanBluetooth: async () => systemStatus.bluetooth,
  setBluetoothPower: async (enabled) => {
    systemStatus.bluetooth = { ...systemStatus.bluetooth, powered: Boolean(enabled) };
    return { ok: true, powered: Boolean(enabled) };
  },
  pairBluetooth: async (mac, action) => ({ ok: true, mac, action }),
  powerAction: async (action) => ({ ok: true, action }),
  savePrefs: async (patch) => ({ ok: true, prefs: patch }),
  listDisplayModes: async () => [{ width: 3840, height: 2160, refreshHz: 60 }],
  setDisplayMode: async (spec) => ({ ok: true, ...spec }),
  listDeps: () => [],
  listDrives: async () => [],
  getNetworkInfo: () => ({ lanIPs: ["127.0.0.1"], ok: true }),
  getLifecycle: () => ({ channels: [], hostMemoryMB: 128, systemFreeMB: 4096, systemTotalMB: 8192 }),
  lifecycleAction: () => ({ ok: true }),
  checkUpdate: async () => ({ hasUpdate: false, message: "Up to date" })
};

const ctlServer = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const send = (obj) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (req.method === "GET" && u.pathname === "/commands") {
      const since = Number(u.searchParams.get("since") || "0");
      return send({ commands: commands.slice(since), total: commands.length });
    }
    if (req.method === "GET" && u.pathname === "/system-calls") {
      return send({ calls: systemCalls });
    }
    if (req.method === "POST" && u.pathname === "/state") {
      const patch = JSON.parse(raw || "{}");
      stateSnapshot = { ...stateSnapshot, ...patch };
      server.broadcastState(server.stateProvider());
      return send({ ok: true, state: server.stateProvider() });
    }
    if (req.method === "POST" && u.pathname === "/system-status") {
      const patch = JSON.parse(raw || "{}");
      systemStatus = { ...systemStatus, ...patch };
      return send({ ok: true, status: systemStatus });
    }
    res.writeHead(404);
    res.end("Not Found");
  });
});

(async () => {
  const boundPort = await server.start(cfg.port || 19100);
  await new Promise((resolve) => ctlServer.listen(0, "127.0.0.1", resolve));
  const ctlPort = ctlServer.address().port;
  process.stdout.write(JSON.stringify({ ready: true, port: boundPort, controlPort: ctlPort }) + "\n");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

process.on("SIGTERM", () => {
  try { server.stop(); } catch {}
  try { ctlServer.close(); } catch {}
  process.exit(0);
});
"""


class IsolatedCrossHostServer:
    """Runs LocalControlServer in an isolated child process on an ephemeral port."""

    def __init__(
        self,
        *,
        memory_tier: str = "standard",
        copy_apps: list[str] | None = None,
        initial_state: dict[str, Any] | None = None,
        seed_files: dict[str, str] | None = None,
        env_overrides: dict[str, str] | None = None,
    ) -> None:
        self.memory_tier = memory_tier
        self.copy_apps = copy_apps or []
        self.initial_state = initial_state or {}
        self.seed_files = seed_files or {}
        self.env_overrides = env_overrides or {}
        self.temp_dir: Path | None = None
        self.user_data_dir: Path | None = None
        self.extra_apps_root: Path | None = None
        self.proc: subprocess.Popen[str] | None = None
        self.port: int = 0
        self.control_port: int = 0
        self.base_url: str = ""

    def __enter__(self) -> "IsolatedCrossHostServer":
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()

    def start(self) -> None:
        if not CROSSHOST_SERVER_JS.exists():
            raise RuntimeError(f"Missing compiled CrossHost server at {CROSSHOST_SERVER_JS}")

        self.temp_dir = Path(tempfile.mkdtemp(prefix="cora_e2e_host_"))
        self.user_data_dir = self.temp_dir / "userData"
        self.extra_apps_root = self.temp_dir / "Apps"
        self.user_data_dir.mkdir(parents=True, exist_ok=True)
        self.extra_apps_root.mkdir(parents=True, exist_ok=True)
        empty_games = self.temp_dir / "games"
        empty_apps = self.temp_dir / "builtin_apps"
        empty_games.mkdir(parents=True, exist_ok=True)
        empty_apps.mkdir(parents=True, exist_ok=True)

        for app_dir_name in self.copy_apps:
            src = APPS_ROOT / app_dir_name
            if src.exists():
                shutil.copytree(
                    src,
                    self.extra_apps_root / app_dir_name,
                    symlinks=True,
                    ignore=shutil.ignore_patterns("node_modules", ".git"),
                )

        for rel_path, content in self.seed_files.items():
            target = self.user_data_dir / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        preferred_port = allocate_ephemeral_port()
        cfg = {
            "port": preferred_port,
            "tvWebUIRoot": str(TVWEBUI_DIST),
            "remoteWebRoot": str(REMOTEWEB_DIR),
            "gamesRoot": str(empty_games),
            "appsRoot": str(empty_apps),
            "extraAppsRoot": str(self.extra_apps_root),
            "userDataDir": str(self.user_data_dir),
            "memoryTier": self.memory_tier,
            "initialState": self.initial_state,
        }
        env = os.environ.copy()
        env["CORA_CONTROL_SERVER_JS"] = str(CROSSHOST_SERVER_JS)
        env["CORA_TEST_CONFIG_JSON"] = json.dumps(cfg)
        env.update(self.env_overrides)

        self.proc = subprocess.Popen(
            ["node", "-e", _NODE_RUNNER_SCRIPT],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

        deadline = time.time() + 12.0
        assert self.proc.stdout is not None
        while time.time() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                if self.proc.poll() is not None:
                    stderr = self.proc.stderr.read() if self.proc.stderr else ""
                    raise RuntimeError(f"CrossHost test server exited early: {stderr}")
                time.sleep(0.05)
                continue
            try:
                info = json.loads(line.strip())
                if info.get("ready"):
                    self.port = int(info["port"])
                    self.control_port = int(info["controlPort"])
                    self.base_url = f"http://127.0.0.1:{self.port}"
                    return
            except json.JSONDecodeError:
                continue
        raise TimeoutError("Timed out waiting for IsolatedCrossHostServer ready line")

    def stop(self) -> None:
        if self.proc is not None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=3)
            except Exception:
                try:
                    self.proc.kill()
                except Exception:
                    pass
            for stream in (self.proc.stdout, self.proc.stderr, self.proc.stdin):
                if stream is not None:
                    try:
                        stream.close()
                    except Exception:
                        pass
            self.proc = None
        if self.temp_dir and self.temp_dir.exists():
            shutil.rmtree(self.temp_dir, ignore_errors=True)
            self.temp_dir = None

    def get_commands(self, since: int = 0) -> list[dict[str, Any]]:
        with urllib.request.urlopen(f"http://127.0.0.1:{self.control_port}/commands?since={since}", timeout=3) as r:
            return json.loads(r.read().decode("utf-8"))["commands"]

    def get_system_calls(self) -> list[dict[str, Any]]:
        with urllib.request.urlopen(f"http://127.0.0.1:{self.control_port}/system-calls", timeout=3) as r:
            return json.loads(r.read().decode("utf-8"))["calls"]

    def update_state(self, patch: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.control_port}/state",
            data=json.dumps(patch).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as r:
            return json.loads(r.read().decode("utf-8"))

    def update_system_status(self, patch: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.control_port}/system-status",
            data=json.dumps(patch).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=3) as r:
            return json.loads(r.read().decode("utf-8"))

    def fetch_json(self, path: str, method: str = "GET", body: Any = None) -> tuple[int, Any]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"Content-Type": "application/json"} if data is not None else {}
        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", errors="replace")
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, {"raw": raw}


class _ThreadedHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class MockExternalServices:
    """Thread-backed mock HTTP server for WebDAV, TMDB, and OpenSubtitles routes."""

    def __init__(self, tree: dict[str, bytes | str] | None = None, auth: tuple[str, str] | None = None) -> None:
        self.tree = tree or {}
        self.auth = auth
        self.requests: list[dict[str, Any]] = []
        self.tmdb_handler: Callable[[str, urllib.parse.ParseResult], tuple[int, Any]] | None = None
        self.opensub_handler: Callable[[str, str, bytes], tuple[int, Any]] | None = None
        self._srv: _ThreadedHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port: int = 0

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def __enter__(self) -> "MockExternalServices":
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()

    def start(self) -> None:
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def _read_body(self) -> bytes:
                length = int(self.headers.get("Content-Length") or "0")
                return self.rfile.read(length) if length > 0 else b""

            def _send_json(self, code: int, payload: Any) -> None:
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _handle_any(self) -> None:
                body = self._read_body()
                parsed = urllib.parse.urlparse(self.path)
                outer.requests.append({
                    "method": self.command,
                    "path": parsed.path,
                    "query": parsed.query,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                })

                if outer.auth and parsed.path.startswith("/dav"):
                    expected = "Basic " + base64.b64encode(f"{outer.auth[0]}:{outer.auth[1]}".encode()).decode()
                    if self.headers.get("Authorization") != expected:
                        self.send_response(401)
                        self.send_header("WWW-Authenticate", 'Basic realm="MockWebDAV"')
                        self.end_headers()
                        return

                if self.command == "PROPFIND":
                    req_path = urllib.parse.unquote(parsed.path)
                    if not req_path.endswith("/"):
                        req_path += "/"
                    children = []
                    seen_dirs: set[str] = set()
                    for k, val in outer.tree.items():
                        norm = k if k.startswith("/") else "/" + k
                        if not norm.startswith(req_path):
                            continue
                        rest = norm[len(req_path):]
                        if not rest:
                            continue
                        if "/" in rest:
                            sub_dir = rest.split("/", 1)[0]
                            if sub_dir not in seen_dirs:
                                seen_dirs.add(sub_dir)
                                children.append((req_path + sub_dir + "/", sub_dir, True, 0))
                        else:
                            size = len(val.encode("utf-8") if isinstance(val, str) else val)
                            children.append((norm, rest, False, size))
                    responses_xml = [
                        f"<D:response><D:href>{urllib.parse.quote(req_path)}</D:href>"
                        "<D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype>"
                        '<D:getetag>"dir-etag"</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>'
                    ]
                    for href, name, is_dir, size in children:
                        rt = "<D:collection/>" if is_dir else ""
                        responses_xml.append(
                            f"<D:response><D:href>{urllib.parse.quote(href)}</D:href>"
                            f"<D:propstat><D:prop><D:displayname>{html.escape(name)}</D:displayname>"
                            f"<D:getcontentlength>{size}</D:getcontentlength>"
                            f"<D:resourcetype>{rt}</D:resourcetype>"
                            f'<D:getetag>"{html.escape(name)}"-1</D:getetag>'
                            "<D:getlastmodified>Thu, 05 Dec 2026 00:00:00 GMT</D:getlastmodified>"
                            "</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                        )
                    xml = (
                        '<?xml version="1.0" encoding="utf-8"?>'
                        '<D:multistatus xmlns:D="DAV:">' + "".join(responses_xml) + "</D:multistatus>"
                    ).encode("utf-8")
                    self.send_response(207)
                    self.send_header("Content-Type", "application/xml; charset=utf-8")
                    self.send_header("Content-Length", str(len(xml)))
                    self.end_headers()
                    self.wfile.write(xml)
                    return

                if parsed.path.startswith("/tmdb/") and outer.tmdb_handler:
                    code, payload = outer.tmdb_handler(self.command, parsed)
                    self._send_json(code, payload)
                    return

                if parsed.path.startswith("/api/v1/") and outer.opensub_handler:
                    code, payload = outer.opensub_handler(self.command, parsed.path, body)
                    self._send_json(code, payload)
                    return

                req_path = urllib.parse.unquote(parsed.path)
                if req_path in outer.tree:
                    val = outer.tree[req_path]
                    raw = val.encode("utf-8") if isinstance(val, str) else val
                    ct = "application/octet-stream"
                    if req_path.endswith(".nfo") or req_path.endswith(".xml"):
                        ct = "application/xml; charset=utf-8"
                    elif req_path.endswith(".srt") or req_path.endswith(".ass"):
                        ct = "text/plain; charset=utf-8"
                    elif req_path.endswith(".jpg"):
                        ct = "image/jpeg"
                    elif req_path.endswith(".png"):
                        ct = "image/png"
                    elif req_path.endswith(".mp4") or req_path.endswith(".mkv"):
                        ct = "video/mp4"
                    self.send_response(200)
                    self.send_header("Content-Type", ct)
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return

                self.send_response(404)
                self.end_headers()

            do_GET = _handle_any
            do_POST = _handle_any
            do_PROPFIND = _handle_any

        self._srv = _ThreadedHTTPServer(("127.0.0.1", 0), Handler)
        self.port = int(self._srv.server_address[1])
        self._thread = threading.Thread(target=self._srv.serve_forever, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._srv:
            self._srv.shutdown()
            self._srv.server_close()
            self._srv = None
        if self._thread:
            self._thread.join(timeout=2)
            self._thread = None


class PlaywrightSession:
    """Manages Playwright Chromium 1255 + TVWebUI & RemoteWeb two-screen contexts."""

    def __init__(self) -> None:
        self._pw: Playwright | None = None
        self.browser: Browser | None = None
        self.contexts: list[BrowserContext] = []

    def __enter__(self) -> "PlaywrightSession":
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()

    def start(self) -> None:
        self._pw = sync_playwright().start()
        exe = find_chromium_executable()
        launch_kwargs: dict[str, Any] = {
            "headless": True,
            "args": ["--no-sandbox", "--disable-dev-shm-usage"],
        }
        if exe:
            launch_kwargs["executable_path"] = exe
        self.browser = self._pw.chromium.launch(**launch_kwargs)

    def stop(self) -> None:
        for ctx in self.contexts:
            try:
                ctx.close()
            except Exception:
                pass
        self.contexts.clear()
        if self.browser:
            try:
                self.browser.close()
            except Exception:
                pass
            self.browser = None
        if self._pw:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None

    def open_tv_page(
        self,
        base_url: str,
        *,
        local_storage: dict[str, str] | None = None,
        oobe_completed: bool = True,
        locale: str = "zh-CN",
    ) -> tuple[Page, list[str]]:
        assert self.browser is not None
        ctx = self.browser.new_context(viewport={"width": 1920, "height": 1080})
        self.contexts.append(ctx)
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))
        page.on(
            "console",
            lambda msg: errors.append(f"console.error: {msg.text} ({msg.location.get('url', '')})")
            if msg.type == "error"
            and "favicon.ico" not in str(msg.location.get("url", ""))
            and "/api/system/wallpaper/media" not in str(msg.location.get("url", ""))
            and "404 (Not Found)" not in msg.text
            else None,
        )

        page.add_init_script(CORA_HOST_SPY_INIT_SCRIPT)
        seed = dict(local_storage or {})
        if oobe_completed:
            if "coraos.oobe.done" not in seed:
                seed["coraos.oobe.done"] = "1"
            if "coraos_system_prefs_v1" not in seed:
                seed["coraos_system_prefs_v1"] = json.dumps({"language": locale})
        if seed:
            seed_json = json.dumps(seed)
            page.add_init_script(
                f"""(() => {{
                  const s = {seed_json};
                  for (const [k, v] of Object.entries(s)) {{
                    try {{ localStorage.setItem(k, v); }} catch (_) {{}}
                  }}
                }})();"""
            )

        page.goto(f"{base_url}/tv/", wait_until="domcontentloaded")
        page.wait_for_timeout(400)
        return page, errors

    def open_remote_page(self, base_url: str) -> tuple[Page, list[str]]:
        assert self.browser is not None
        ctx = self.browser.new_context(viewport={"width": 390, "height": 844})
        self.contexts.append(ctx)
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda err: errors.append(f"remote pageerror: {err}"))
        page.goto(f"{base_url}/?p=1", wait_until="domcontentloaded")
        page.wait_for_timeout(400)
        return page, errors


def launch_home_app(page: Page, app_id: str, label_text: str) -> None:
    """Clicks or activates an app icon in HomeScreen dock (avoiding TopShelf title collisions)."""
    loc = page.locator(f"[data-focus-id='icon:{app_id}'], #icon\\:{app_id}, .home-grid-items >> text={label_text}").first
    if loc.count() > 0:
        loc.click()
    else:
        page.locator(f"text={label_text}").last.click()
    page.wait_for_timeout(600)
