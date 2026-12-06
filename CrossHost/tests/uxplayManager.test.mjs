import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { DlnaRenderer } from "../dist/casting/dlnaRenderer.js";
import { UxPlayManager } from "../dist/casting/uxplayManager.js";
import { LocalControlServer } from "../dist/server/controlServer.js";

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      });
    }).on("error", reject);
  });
}

function createFakeChild() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.exitCode = null;
  proc.killed = false;
  proc.kill = (sig) => {
    proc.killed = true;
    proc.exitCode = 0;
    queueMicrotask(() => proc.emit("exit", 0, sig || "SIGTERM"));
    return true;
  };
  return proc;
}

describe("F10 UxPlayManager AirPlay Lifecycle & /api/system/status Exposure", () => {
  it("builds Wayland/Pulse CLI args on Linux TVOS and exposes airplay + dlna status on /api/system/status", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-uxplay-"));
    const spawnCalls = [];
    const mirrorEvents = [];

    const ux = new UxPlayManager({
      projectRoot: tmpRoot,
      friendlyName: "Living Room TV",
      isTvos: true,
      platform: "linux",
      arch: "x64",
      env: { XDG_SESSION_TYPE: "wayland" },
      locateFn: () => "/usr/bin/uxplay",
      spawnFn: (bin, args) => {
        const child = createFakeChild();
        spawnCalls.push({ bin, args, child });
        return child;
      },
      onMirrorStateChange: (active) => mirrorEvents.push(active)
    });

    assert.equal(ux.start(), true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].bin, "/usr/bin/uxplay");
    assert.deepEqual(spawnCalls[0].args, ["-n", "Living Room TV", "-vs", "waylandsink", "-as", "pulsesink", "-fs"]);

    // Mirroring stdout events
    spawnCalls[0].child.stdout.emit("data", Buffer.from("raop_rtp_mirror starting mirroring\n"));
    assert.equal(ux.isMirroring, true);
    assert.deepEqual(mirrorEvents, [true]);

    // Check /api/system/status exposure alongside dlna
    const server = new LocalControlServer({
      remoteWebRoot: tmpRoot,
      tvWebUIRoot: tmpRoot,
      gamesRoot: tmpRoot,
      userDataDir: tmpRoot
    });
    if (server.mdnsResponder) {
      server.mdnsResponder.rebindResponders = () => {};
      server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }
    const dlna = new DlnaRenderer({
      deviceId: "ux-test-dev",
      friendlyName: "Living Room TV",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => server.port,
      enableSsdp: false
    });
    dlna.start();
    server.uxplayManager = ux;
    server.dlnaRenderer = dlna;

    try {
      const port = await server.start(19920);
      const statusRes = await httpGetJson(`http://127.0.0.1:${port}/api/system/status`);
      assert.equal(statusRes.status, 200);
      assert.deepEqual(statusRes.json.airplay, {
        available: true,
        running: true,
        mirroring: true,
        enabled: true,
        name: "Living Room TV"
      });
      assert.equal(statusRes.json.dlna.running, true);
      assert.equal(statusRes.json.dlna.friendlyName, "Living Room TV");

      // Mirror stop stdout event
      spawnCalls[0].child.stdout.emit("data", Buffer.from("Connection closed by client\n"));
      assert.equal(ux.isMirroring, false);
      assert.deepEqual(mirrorEvents, [true, false]);

      // Clean stop does not respawn
      ux.stop();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(ux.getStatus().running, false);
      assert.equal(spawnCalls.length, 1);
    } finally {
      dlna.stop();
      server.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("retries with backoff on unexpected exit, falls back without -vs on waylandsink error, and respects CORA_DISABLE_UXPLAY=1", async () => {
    const disabled = new UxPlayManager({
      env: { CORA_DISABLE_UXPLAY: "1" },
      locateFn: () => "/usr/bin/uxplay",
      spawnFn: () => {
        throw new Error("should not spawn");
      }
    });
    assert.equal(disabled.start(), false);

    const spawns = [];
    const ux = new UxPlayManager({
      platform: "linux",
      isTvos: false,
      env: { XDG_SESSION_TYPE: "wayland" },
      locateFn: () => "/usr/local/bin/uxplay",
      restartDelayBaseMs: 25,
      spawnFn: (_bin, args) => {
        const child = createFakeChild();
        spawns.push({ args, child });
        return child;
      }
    });

    assert.equal(ux.start(), true);
    assert.equal(spawns.length, 1);
    assert.ok(spawns[0].args.includes("-vs"));

    // Simulate waylandsink failure + unexpected crash
    spawns[0].child.stderr.emit("data", Buffer.from('ERROR: no element "waylandsink"\n'));
    spawns[0].child.exitCode = 1;
    spawns[0].child.emit("exit", 1, null);

    // Wait for backoff restart
    for (let i = 0; i < 20; i++) {
      if (spawns.length >= 2) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(spawns.length, 2);
    assert.ok(!spawns[1].args.includes("-vs"), "fallback restart should omit -vs after waylandsink error");

    ux.stop();
  });

  it("ignores directories in locateBinary and ignores stale child exit after restart()", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-uxplay-locate-"));
    try {
      const dirPath = path.join(tmpRoot, "not-a-binary-dir");
      fs.mkdirSync(dirPath, { recursive: true });
      const badLocate = UxPlayManager.locateBinary(tmpRoot, "linux", "x64", { CORA_UXPLAY_PATH: dirPath });
      assert.notEqual(badLocate, dirPath);

      const binFile = path.join(tmpRoot, "uxplay");
      fs.writeFileSync(binFile, "#!/bin/sh\n", "utf8");
      assert.equal(
        UxPlayManager.locateBinary(tmpRoot, "linux", "x64", { CORA_UXPLAY_PATH: binFile }),
        binFile
      );

      // Stale child async exit must NOT clobber restarted child
      const children = [];
      const mirrorStates = [];
      const ux = new UxPlayManager({
        locateFn: () => binFile,
        restartDelayBaseMs: 25,
        spawnFn: () => {
          const child = new EventEmitter();
          child.stdout = new EventEmitter();
          child.stderr = new EventEmitter();
          child.exitCode = null;
          child.kill = () => {
            child.exitCode = 0;
            // Delay stale exit event until after restart() has spawned the replacement child
            setTimeout(() => child.emit("exit", 0, "SIGTERM"), 20);
            return true;
          };
          children.push(child);
          return child;
        },
        onMirrorStateChange: (active) => mirrorStates.push(active)
      });

      assert.equal(ux.start(), true);
      assert.equal(children.length, 1);
      ux.restart();
      assert.equal(children.length, 2);
      children[1].stdout.emit("data", Buffer.from("raop_rtp_mirror starting mirroring\n"));
      assert.equal(ux.isMirroring, true);

      // Wait for stale child[0] exit to fire
      await new Promise((r) => setTimeout(r, 45));
      assert.equal(ux.getStatus().running, true);
      assert.equal(ux.isMirroring, true);
      assert.deepEqual(mirrorStates, [true]);

      ux.stop();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
