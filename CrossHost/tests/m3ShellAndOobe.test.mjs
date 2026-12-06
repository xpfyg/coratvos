import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { LocalControlServer } from "../dist/server/controlServer.js";
import { CecBridge } from "../dist/system/cecBridge.js";
import { computeDisplayAudioCapabilities, resolveMacAudioDeviceName } from "../dist/system/osBridge.js";

function httpJson(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const bodyStr = opts.body ? JSON.stringify(opts.body) : null;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: opts.method || "GET",
        headers: {
          ...(bodyStr ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(bodyStr) } : {}),
          ...(opts.headers || {})
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode, json: JSON.parse(text) });
          } catch {
            resolve({ status: res.statusCode, text });
          }
        });
      }
    );
    req.on("error", reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

describe("M3 CrossHost F5 Audio, F6 CEC/RemoteWeb, and F9 OOBE Capabilities", () => {
  it("resolves macOS SwitchAudioSource device names from coreaudio/* IDs and device names (F5)", () => {
    const available = ["Mac mini Speakers", "LG UltraFine Display Audio", "AirPods Pro"];
    assert.equal(
      resolveMacAudioDeviceName("coreaudio/AppleUSBAudioEngine:LG", available, "LG UltraFine Display Audio"),
      "LG UltraFine Display Audio"
    );
    assert.equal(
      resolveMacAudioDeviceName("coreaudio/airpods-pro-123", available, "airpods pro"),
      "AirPods Pro"
    );
    assert.equal(resolveMacAudioDeviceName("Mac mini Speakers", available), "Mac mini Speakers");
    assert.equal(
      resolveMacAudioDeviceName("coreaudio/BuiltInSpeakerDevice", ["Mac mini Speakers", "USB Audio"]),
      "Mac mini Speakers"
    );
    assert.equal(resolveMacAudioDeviceName("auto", available), null);
  });

  it("computes hdrSupported and audioPassthroughSupported cleanly (F9)", () => {
    assert.deepEqual(
      computeDisplayAudioCapabilities({ tvosMode: true, platform: "linux", primaryColorDepth: 24, mpvAvailable: true }),
      { hdrSupported: true, audioPassthroughSupported: true }
    );
    assert.deepEqual(
      computeDisplayAudioCapabilities({ tvosMode: false, platform: "darwin", primaryColorDepth: 30, mpvAvailable: false }),
      { hdrSupported: true, audioPassthroughSupported: false }
    );
    assert.deepEqual(
      computeDisplayAudioCapabilities({ tvosMode: false, platform: "linux", primaryColorDepth: 24, mpvAvailable: false }),
      { hdrSupported: false, audioPassthroughSupported: false }
    );
  });

  it("parses expanded CEC volume, menu, transport, and hold-release commands without breaking short presses (F6)", () => {
    const cec = new CecBridge();
    const emitted = [];
    cec.onCommand = (cmd) => emitted.push(cmd);

    // Volume & mute (must NOT be misclassified as nav up/down)
    cec.parseLine("TRAFFIC: key pressed: volume up (41)");
    cec.parseLine("TRAFFIC: key pressed: volume down (42)");
    cec.parseLine("TRAFFIC: key pressed: mute (43)");

    // Menu / Home / Control Center
    cec.parseLine("TRAFFIC: key pressed: root menu (9)");
    cec.parseLine("TRAFFIC: key pressed: setup menu (a)");

    // Media transport
    cec.parseLine("TRAFFIC: key pressed: fast forward (49)");
    cec.parseLine("TRAFFIC: key pressed: rewind (48)");
    cec.parseLine("TRAFFIC: key pressed: stop (45)");
    cec.parseLine("TRAFFIC: key pressed: play (44)");

    // Standard short-press navigation
    cec.parseLine("TRAFFIC: key pressed: up (1)");
    cec.parseLine("TRAFFIC: key pressed: down (2)");
    cec.parseLine("TRAFFIC: key pressed: left (3)");
    cec.parseLine("TRAFFIC: key pressed: right (4)");
    cec.parseLine("TRAFFIC: key pressed: select (0)");

    // Short press exit vs >=500ms hold release exit
    cec.parseLine("TRAFFIC: key pressed: exit (d)", 1000);
    cec.parseLine("TRAFFIC: key released: exit (d)", 1150);
    cec.parseLine("TRAFFIC: key pressed: exit (d)", 2000);
    cec.parseLine("TRAFFIC: key released: exit (d)", 2600);

    // Long press root menu via explicit duration
    cec.parseLine("TRAFFIC: key released: root menu (9) (duration:650)");

    assert.deepEqual(emitted, [
      { type: "audio", action: "volume_up" },
      { type: "audio", action: "volume_down" },
      { type: "audio", action: "mute" },
      { type: "home" },
      { type: "control_center", action: "toggle" },
      { type: "player", action: "seekDelta", value: 15 },
      { type: "player", action: "seekDelta", value: -15 },
      { type: "player", action: "stop" },
      { type: "player", action: "togglePlay" },
      { type: "nav", key: "up" },
      { type: "nav", key: "down" },
      { type: "nav", key: "left" },
      { type: "nav", key: "right" },
      { type: "nav", key: "select" },
      { type: "nav", key: "back" },
      { type: "nav", key: "back" },
      { type: "home", action: "force_quit" },
      { type: "control_center", action: "toggle" }
    ]);
  });

  it("deduplicates CEC key repeats while held for long-press and avoids display-information false play match (F6)", () => {
    const cec = new CecBridge();
    const emitted = [];
    cec.onCommand = (cmd) => emitted.push(cmd);

    // Repeated exit frames while held -> 1 back + 1 force_quit on release at +650ms
    cec.parseLine("TRAFFIC: key pressed: exit (d)", 1000);
    cec.parseLine("TRAFFIC: key pressed: exit (d)", 1250);
    cec.parseLine("TRAFFIC: key pressed: exit (d)", 1500);
    cec.parseLine("TRAFFIC: key released: exit (d)", 1650);

    // Repeated root menu frames while held -> 1 home (NO double-tap AppSwitcher) + 1 control_center/toggle on release at +650ms
    cec.parseLine("TRAFFIC: key pressed: root menu (9)", 2000);
    cec.parseLine("TRAFFIC: key pressed: root menu (9)", 2250);
    cec.parseLine("TRAFFIC: key pressed: root menu (9)", 2500);
    cec.parseLine("TRAFFIC: key released: root menu (9)", 2650);

    // Substring "display information" must NOT match "play"
    const beforeDisplay = emitted.length;
    cec.parseLine("TRAFFIC: key pressed: display information (43)", 3000);
    assert.deepEqual(emitted.slice(beforeDisplay), []);

    // Volume repeats still emit normally
    cec.parseLine("TRAFFIC: key pressed: volume up (41)", 3100);
    cec.parseLine("TRAFFIC: key pressed: volume up (41)", 3200);

    assert.deepEqual(emitted, [
      { type: "nav", key: "back" },
      { type: "home", action: "force_quit" },
      { type: "home" },
      { type: "control_center", action: "toggle" },
      { type: "audio", action: "volume_up" },
      { type: "audio", action: "volume_up" }
    ]);
  });

  it("exposes hdrSupported, audioPassthroughSupported, and refreshAudio on /api/system/status and routes /api/system/audio-device", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coraos-m3-server-"));
    const remoteDir = path.join(tmpDir, "remote");
    fs.mkdirSync(remoteDir, { recursive: true });
    fs.writeFileSync(path.join(remoteDir, "index.html"), "<html></html>", "utf8");

    const server = new LocalControlServer({
      userDataDir: tmpDir,
      remoteWebRoot: remoteDir,
      tvWebUIRoot: remoteDir,
      gamesRoot: remoteDir
    });
    if (server.mdnsResponder) {
      server.mdnsResponder.rebindResponders = () => {};
      server.mdnsResponder.scheduleGratuitousAnnouncements = () => {};
    }
    let lastRefreshFlag = false;
    let selectedDevice = null;

    server.systemHandlers = {
      getStatus: (opts) => {
        lastRefreshFlag = Boolean(opts?.refreshAudio);
        return {
          platform: "darwin",
          arch: "arm64",
          hostname: "cora-test",
          mpvAvailable: true,
          hdrSupported: true,
          hdrEnabled: true,
          audioPassthroughSupported: true,
          audioPassthrough: false,
          audioDevices: [
            { id: "auto", name: "Auto", active: false },
            { id: "coreaudio/HDMI", name: "Denon AVR", active: true, isHdmi: true }
          ]
        };
      },
      setAudioPassthrough: (enabled) => ({ ok: true, audioPassthrough: enabled }),
      selectAudioDevice: async (id) => {
        selectedDevice = id;
        return { ok: true };
      },
      scanWifi: async () => ({ supported: true, networks: [] }),
      connectWifi: async () => ({ ok: true }),
      scanBluetooth: async () => ({ supported: false, devices: [] }),
      pairBluetooth: async () => ({ ok: false }),
      powerAction: async () => ({ ok: true })
    };

    try {
      const port = await server.start(24600);
      const statusRes = await httpJson(`http://127.0.0.1:${port}/api/system/status?refreshAudio=1`);
      assert.equal(statusRes.status, 200);
      assert.equal(lastRefreshFlag, true);
      assert.equal(statusRes.json.hdrSupported, true);
      assert.equal(statusRes.json.audioPassthroughSupported, true);
      assert.equal(statusRes.json.audioDevices.length, 2);

      const devRes = await httpJson(`http://127.0.0.1:${port}/api/system/audio-device`, {
        method: "POST",
        body: { id: "coreaudio/HDMI" }
      });
      assert.equal(devRes.status, 200);
      assert.equal(devRes.json.ok, true);
      assert.equal(selectedDevice, "coreaudio/HDMI");
    } finally {
      server.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("ensures RemoteWeb Home long-press sends control_center/toggle and includes OOBE Wi-Fi & AI Key setup UI", () => {
    const repoRoot = path.resolve(process.cwd(), "..");
    const appJs = fs.readFileSync(path.join(repoRoot, "RemoteWeb/app.js"), "utf8");
    const indexHtml = fs.readFileSync(path.join(repoRoot, "RemoteWeb/index.html"), "utf8");

    assert.match(appJs, /if\s*\(c\s*===\s*"home"\)\s*sendCmd\(\{\s*type:\s*"control_center",\s*action:\s*"toggle"\s*\}\)/);
    assert.match(indexHtml, /id="oobe-setup-sheet"/);
    assert.match(indexHtml, /id="oobe-wifi-form"/);
    assert.match(indexHtml, /id="btn-open-oobe-setup"/);
  });
});
