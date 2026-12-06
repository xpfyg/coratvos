import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..");
const CROSSHOST_PKG = path.join(REPO_ROOT, "CrossHost", "package.json");
const requireCrossHost = createRequire(CROSSHOST_PKG);

function canBindHost(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const actualPort = addr && typeof addr === "object" ? addr.port : port;
      srv.close(() => resolve(actualPort));
    });
  });
}

async function canBindPort(candidate) {
  const port = await canBindHost(candidate, "127.0.0.1");
  if (!port) return false;
  const both = await canBindHost(port, "0.0.0.0");
  if (!both || both !== port) return false;
  return port;
}

/**
 * Allocates a free ephemeral port >= 19000 (never 8765).
 */
export async function allocateEphemeralPort() {
  for (let i = 0; i < 40; i++) {
    const candidate = 19000 + Math.floor(Math.random() * 25000);
    if (candidate === 8765) continue;
    const bound = await canBindPort(candidate);
    if (bound && bound >= 19000 && bound !== 8765) {
      return bound;
    }
  }
  for (let i = 0; i < 20; i++) {
    const bound = await canBindPort(0);
    if (bound && bound >= 19000 && bound !== 8765) {
      return bound;
    }
  }
  throw new Error("Failed to allocate ephemeral port >= 19000");
}

function getTmpBase() {
  const base = process.env.CORA_E2E_TMPDIR || os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return base;
}

/**
 * Starts an isolated CrossHost LocalControlServer on an ephemeral port (>= 19000)
 * with an isolated temporary userDataDir and zero interference with port 8765.
 */
export async function startIsolatedCrossHost(opts = {}) {
  const {
    extraAppsRoot,
    appsRoot,
    systemHandlers,
    onCommand,
    stateProvider,
    envOverrides,
    port: requestedPort
  } = opts;

  const savedEnv = new Map();
  if (envOverrides && typeof envOverrides === "object") {
    for (const [k, v] of Object.entries(envOverrides)) {
      savedEnv.set(k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined);
      if (v === undefined || v === null) {
        delete process.env[k];
      } else {
        process.env[k] = String(v);
      }
    }
  }

  const userDataDir = fs.mkdtempSync(path.join(getTmpBase(), "coraos-e2e-host-"));
  const remoteWebRoot = path.join(REPO_ROOT, "RemoteWeb");
  const tvWebUIRoot = path.join(REPO_ROOT, "TVWebUI", "dist");
  const gamesRoot = path.join(REPO_ROOT, "TVWebUI", "public", "games");

  const { LocalControlServer } = requireCrossHost("./dist/server/controlServer.js");

  const server = new LocalControlServer({
    remoteWebRoot,
    tvWebUIRoot,
    gamesRoot,
    appsRoot: appsRoot ?? undefined,
    extraAppsRoot: extraAppsRoot ?? path.join(userDataDir, "Apps"),
    userDataDir
  });

  const stateLog = [];
  const commands = [];

  if (systemHandlers) {
    server.systemHandlers = systemHandlers;
  }

  server.stateProvider = () => {
    const snap = stateProvider ? stateProvider() : {
      type: "state",
      activeAppName: "CoraOS",
      scene: "launcher",
      volume: 50,
      isMuted: false,
      players: server.connectedPlayers
    };
    stateLog.push(snap);
    return snap;
  };

  server.onCommand = (cmd) => {
    commands.push(cmd);
    onCommand?.(cmd);
  };

  const port = requestedPort && requestedPort !== 8765 && requestedPort >= 19000
    ? requestedPort
    : await allocateEphemeralPort();

  // Prevent isolated E2E CrossHost instances from broadcasting coraos.local on LAN mDNS
  // and hijacking live hardware probes (e.g. T4-E2E-12 --live -> coraos.local:8765).
  if (server.mdnsResponder) {
    server.mdnsResponder.rebindResponders = () => {};
    server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
  }

  const actualPort = await server.start(port);
  if (actualPort === 8765) {
    server.stop();
    throw new Error("Safety violation: isolated CrossHost must never bind port 8765");
  }
  await server.listInstalledApps();

  const baseUrl = `http://127.0.0.1:${actualPort}`;
  const wsUrl = `ws://127.0.0.1:${actualPort}/ws`;

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    try {
      const httpSrv = server.server;
      if (server.clients && typeof server.clients.values === "function") {
        for (const c of server.clients.values()) {
          try {
            c.ws?.terminate?.();
          } catch {
            /* ignore */
          }
        }
      }
      server.stop();
      httpSrv?.closeAllConnections?.();
    } finally {
      for (const [k, prev] of savedEnv.entries()) {
        if (prev === undefined) delete process.env[k];
        else process.env[k] = prev;
      }
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup race */
      }
    }
  }

  return {
    server,
    port: actualPort,
    baseUrl,
    wsUrl,
    userDataDir,
    stateLog,
    commands,
    stop
  };
}
