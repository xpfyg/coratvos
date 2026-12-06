import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { CastSessionCoordinator } from "../dist/casting/castCoordinator.js";
import { DlnaRenderer, deriveDeterministicUdn } from "../dist/casting/dlnaRenderer.js";
import { PlayerCoordinator } from "../dist/player/playerCoordinator.js";
import { LocalControlServer } from "../dist/server/controlServer.js";

function rawHttp(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const body = typeof opts.body === "string" ? opts.body : opts.body ? JSON.stringify(opts.body) : null;
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: opts.method || "GET",
        headers: {
          ...(body ? { "Content-Length": Buffer.byteLength(body, "utf8") } : {}),
          ...(opts.headers || {})
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* xml or text */
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body, "utf8");
    req.end();
  });
}

function soapCall(url, service, action, innerXml = "") {
  const envelope = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${action} xmlns:u="urn:schemas-upnp-org:service:${service}:1">${innerXml}</u:${action}>
  </s:Body>
</s:Envelope>`;
  return rawHttp(url, {
    method: "POST",
    headers: {
      "Content-Type": 'text/xml; charset="utf-8"',
      SOAPACTION: `"urn:schemas-upnp-org:service:${service}:1#${action}"`
    },
    body: envelope
  });
}

describe("F10 Built-in DLNA/UPnP MediaRenderer & Player Pause/Sync", () => {
  it("derives deterministic UDN and responds to SSDP M-SEARCH for ssdp:all and MediaRenderer:1", () => {
    assert.equal(deriveDeterministicUdn("dev-123"), deriveDeterministicUdn("dev-123"));
    assert.notEqual(deriveDeterministicUdn("dev-123"), deriveDeterministicUdn("dev-456"));

    const dlna = new DlnaRenderer({
      deviceId: "dev-123",
      friendlyName: "Living Room CoraOS",
      getPrimaryIP: () => "192.168.1.50",
      getPort: () => 8765,
      enableSsdp: false
    });
    dlna.start();

    const allReplies = [];
    const countAll = dlna.handleSsdpMessage(
      ["M-SEARCH * HTTP/1.1", "HOST: 239.255.255.250:1900", 'MAN: "ssdp:discover"', "MX: 2", "ST: ssdp:all", ""].join(
        "\r\n"
      ),
      { address: "192.168.1.99", port: 51234 },
      (buf, port, address) => allReplies.push({ text: buf.toString("utf8"), port, address })
    );
    assert.equal(countAll, 6);
    assert.equal(allReplies.length, 6);
    assert.ok(allReplies.every((r) => r.text.includes("LOCATION: http://192.168.1.50:8765/dlna/device.xml")));
    assert.ok(allReplies.some((r) => r.text.includes("ST: urn:schemas-upnp-org:device:MediaRenderer:1")));

    const mrReplies = [];
    const countMr = dlna.handleSsdpMessage(
      [
        "M-SEARCH * HTTP/1.1",
        "HOST: 239.255.255.250:1900",
        'MAN: "ssdp:discover"',
        "ST: urn:schemas-upnp-org:device:MediaRenderer:1",
        ""
      ].join("\r\n"),
      { address: "192.168.1.99", port: 51235 },
      (buf) => mrReplies.push(buf.toString("utf8"))
    );
    assert.equal(countMr, 1);
    assert.match(mrReplies[0], /HTTP\/1\.1 200 OK/);
    assert.ok(mrReplies[0].includes(`USN: uuid:${dlna.udn}::urn:schemas-upnp-org:device:MediaRenderer:1`));
    dlna.stop();
  });

  it("serves UPnP XMLs, handles GENA SUBSCRIBE, full AVTransport/RenderingControl SOAP lifecycle, and SOAP Fault 500", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-test-"));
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

    const events = [];
    let volState = { volume: 40, muted: false };

    const dlna = new DlnaRenderer({
      deviceId: "dlna-unit-device",
      friendlyName: "CoraOS Test TV",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => server.port,
      enableSsdp: false,
      callbacks: {
        onPlay: (spec) => events.push({ type: "play", ...spec }),
        onPause: (sid) => events.push({ type: "pause", sid }),
        onStop: (sid) => events.push({ type: "stop", sid }),
        onSeek: (sec, sid) => events.push({ type: "seek", sec, sid }),
        onSetVolume: (v) => {
          volState.volume = v;
          events.push({ type: "volume", v });
        },
        onSetMute: (m) => {
          volState.muted = m;
          events.push({ type: "mute", m });
        },
        getVolumeState: () => volState
      }
    });
    dlna.start();
    server.dlnaRenderer = dlna;

    try {
      const port = await server.start(19850);
      const base = `http://127.0.0.1:${port}`;

      // 1. Device & SCPD XML
      const devXml = await rawHttp(`${base}/dlna/device.xml`);
      assert.equal(devXml.status, 200);
      assert.ok(devXml.text.includes("urn:schemas-upnp-org:device:MediaRenderer:1"));
      assert.ok(devXml.text.includes("<friendlyName>CoraOS Test TV</friendlyName>"));
      assert.ok(devXml.text.includes(`uuid:${dlna.udn}`));

      for (const p of ["/dlna/avtransport.xml", "/dlna/renderingcontrol.xml", "/dlna/connectionmanager.xml"]) {
        const scpd = await rawHttp(`${base}${p}`);
        assert.equal(scpd.status, 200);
        assert.ok(scpd.text.includes("<scpd"));
      }

      // 2. GENA SUBSCRIBE
      const subRes = await rawHttp(`${base}/dlna/avtransport/event`, { method: "SUBSCRIBE" });
      assert.equal(subRes.status, 200);
      assert.match(String(subRes.headers.sid), /^uuid:/);

      // 3. Invalid URI SOAP Fault
      const badUriRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID><CurrentURI>file:///etc/passwd</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
      );
      assert.equal(badUriRes.status, 500);
      assert.ok(badUriRes.text.includes("<errorCode>714</errorCode>"));

      // 4. SetAVTransportURI with XML-escaped query string & DIDL-Lite metadata
      const escapedDidl =
        "&lt;DIDL-Lite xmlns:dc=&quot;http://purl.org/dc/elements/1.1/&quot; xmlns:upnp=&quot;urn:schemas-upnp-org:metadata-1-0/upnp/&quot;&gt;&lt;item&gt;&lt;dc:title&gt;Demo Movie &amp;amp; Chill&lt;/dc:title&gt;&lt;upnp:artist&gt;Cora Creator&lt;/upnp:artist&gt;&lt;/item&gt;&lt;/DIDL-Lite&gt;";
      const setUriRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        `<InstanceID>0</InstanceID><CurrentURI>http://192.168.1.20/video.mp4?token=abc&amp;hd=1</CurrentURI><CurrentURIMetaData>${escapedDidl}</CurrentURIMetaData>`
      );
      assert.equal(setUriRes.status, 200);

      // 5. Play -> GetTransportInfo = PLAYING
      const playRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>"
      );
      assert.equal(playRes.status, 200);
      const tInfo1 = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "GetTransportInfo", "<InstanceID>0</InstanceID>");
      assert.ok(tInfo1.text.includes("<CurrentTransportState>PLAYING</CurrentTransportState>"));

      // 6. Seek 00:01:30 -> GetPositionInfo
      const seekRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Seek",
        "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>00:01:30</Target>"
      );
      assert.equal(seekRes.status, 200);
      const posInfo = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "GetPositionInfo", "<InstanceID>0</InstanceID>");
      assert.ok(posInfo.text.includes("<RelTime>00:01:30</RelTime>"));
      assert.ok(posInfo.text.includes("http://192.168.1.20/video.mp4?token=abc&amp;hd=1"));

      // 7. Pause -> PAUSED_PLAYBACK
      const pauseRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Pause", "<InstanceID>0</InstanceID>");
      assert.equal(pauseRes.status, 200);
      const tInfo2 = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "GetTransportInfo", "<InstanceID>0</InstanceID>");
      assert.ok(tInfo2.text.includes("<CurrentTransportState>PAUSED_PLAYBACK</CurrentTransportState>"));

      // 8. Report state from TVWebUI client via /api/casting/dlna/state
      const reportRes = await rawHttp(`${base}/api/casting/dlna/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: { state: "PLAYING", position: 125, duration: 300 }
      });
      assert.equal(reportRes.status, 200);
      const posInfo2 = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "GetPositionInfo", "<InstanceID>0</InstanceID>");
      assert.ok(posInfo2.text.includes("<RelTime>00:02:05</RelTime>"));
      assert.ok(posInfo2.text.includes("<TrackDuration>00:05:00</TrackDuration>"));

      // 9. RenderingControl Volume & Mute
      await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>75</DesiredVolume>"
      );
      const volRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "GetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
      );
      assert.ok(volRes.text.includes("<CurrentVolume>75</CurrentVolume>"));

      await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      const muteRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "GetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
      );
      assert.ok(muteRes.text.includes("<CurrentMute>1</CurrentMute>"));

      // 10. ConnectionManager GetProtocolInfo
      const protoRes = await soapCall(`${base}/dlna/connectionmanager/control`, "ConnectionManager", "GetProtocolInfo");
      assert.equal(protoRes.status, 200);
      assert.ok(protoRes.text.includes("video/mp4"));

      // 11. Stop -> STOPPED
      const stopRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Stop", "<InstanceID>0</InstanceID>");
      assert.equal(stopRes.status, 200);
      const tInfo3 = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "GetTransportInfo", "<InstanceID>0</InstanceID>");
      assert.ok(tInfo3.text.includes("<CurrentTransportState>STOPPED</CurrentTransportState>"));

      // 12. Invalid action SOAP Fault 500
      const faultRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "NoSuchAction");
      assert.equal(faultRes.status, 500);
      assert.ok(faultRes.text.includes("<errorCode>401</errorCode>"));

      // Verify callback sequence
      assert.equal(events[0].type, "play");
      assert.equal(events[0].uri, "http://192.168.1.20/video.mp4?token=abc&hd=1");
      assert.equal(events[0].title, "Demo Movie & Chill");
      assert.equal(events[0].artist, "Cora Creator");
      assert.ok(events.some((e) => e.type === "seek" && e.sec === 90));
      assert.ok(events.some((e) => e.type === "pause"));
      assert.ok(events.some((e) => e.type === "volume" && e.v === 75));
      assert.ok(events.some((e) => e.type === "mute" && e.m === true));
      assert.ok(events.some((e) => e.type === "stop"));
    } finally {
      dlna.stop();
      server.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("exposes PlayerCoordinator.setPaused without throwing when inactive or active with fallback", () => {
    const coord = new PlayerCoordinator();
    assert.equal(typeof coord.setPaused, "function");
    coord.setPaused(true);
    coord.setPaused(false);
    coord.fallback.isActive = true;
    const directives = [];
    coord.onFallbackDirective = (d) => directives.push(d);
    // Force activeEngine via fallback path for test check
    coord.fallback.setPaused(true);
    coord.fallback.setPaused(false);
    assert.deepEqual(directives.map((d) => d.action), ["pause", "play"]);
    coord.dispose();
  });

  it("unwraps <![CDATA[...]]> CurrentURI / DIDL-Lite and accepts hyphenated soap-env:Body without SOAPACTION header", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-cdata-"));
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

    const played = [];
    const dlna = new DlnaRenderer({
      deviceId: "dlna-cdata-device",
      friendlyName: "CoraOS CDATA TV",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => server.port,
      enableSsdp: false,
      callbacks: {
        onPlay: (spec) => played.push(spec)
      }
    });
    dlna.start();
    server.dlnaRenderer = dlna;

    try {
      const port = await server.start(19860);
      const base = `http://127.0.0.1:${port}`;
      const rawSignedUrl = "http://192.168.1.20/stream.mp4?token=abc&hd=1&lt=2";
      const cdataDidl =
        '<![CDATA[<DIDL-Lite xmlns:dc="http://purl.org/dc/elements/1.1/"><item><dc:title><![CDATA[CDATA Movie & More]]></dc:title></item></DIDL-Lite>]]>';

      // Omit SOAPACTION header and use <soap-env:Body>
      const setRes = await rawHttp(`${base}/dlna/avtransport/control`, {
        method: "POST",
        headers: { "Content-Type": 'text/xml; charset="utf-8"' },
        body: `<?xml version="1.0" encoding="utf-8"?>
<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/">
  <soap-env:Body>
    <u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <CurrentURI><![CDATA[${rawSignedUrl}]]></CurrentURI>
      <CurrentURIMetaData>${cdataDidl}</CurrentURIMetaData>
    </u:SetAVTransportURI>
  </soap-env:Body>
</soap-env:Envelope>`
      });
      assert.equal(setRes.status, 200);

      const playRes = await rawHttp(`${base}/dlna/avtransport/control`, {
        method: "POST",
        headers: { "Content-Type": 'text/xml; charset="utf-8"' },
        body: `<?xml version="1.0" encoding="utf-8"?>
<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/">
  <soap-env:Body>
    <u:Play xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <Speed>1</Speed>
    </u:Play>
  </soap-env:Body>
</soap-env:Envelope>`
      });
      assert.equal(playRes.status, 200);
      assert.equal(played.length, 1);
      assert.equal(played[0].uri, rawSignedUrl);
      assert.equal(played[0].title, "CDATA Movie & More");

      const infoRes = await rawHttp(`${base}/dlna/avtransport/control`, {
        method: "POST",
        headers: { "Content-Type": 'text/xml; charset="utf-8"' },
        body: `<?xml version="1.0" encoding="utf-8"?>
<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/">
  <soap-env:Body>
    <u:GetTransportInfo xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
    </u:GetTransportInfo>
  </soap-env:Body>
</soap-env:Envelope>`
      });
      assert.equal(infoRes.status, 200);
      assert.ok(infoRes.text.includes("<CurrentTransportState>PLAYING</CurrentTransportState>"));
    } finally {
      dlna.stop();
      server.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("preserves active DLNA cast session across app-exit nativePlayer.stop, mid-cast URI switch, and identical-URI SetAVTransportURI restart", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-race-"));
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

    const rendererCmds = [];
    const castStates = [];
    const awakeEvents = [];
    let playerActive = true;
    let stopPlayerCalls = 0;

    let dlna = null;
    const coordinator = new CastSessionCoordinator({
      getDlnaRenderer: () => dlna,
      isPlayerActive: () => playerActive,
      pausePlayer: () => {},
      seekPlayer: () => {},
      stopPlayer: () => {
        stopPlayerCalls++;
        playerActive = false;
      },
      stopDrmPlayer: () => {},
      keepDisplayAwake: (awake) => awakeEvents.push(awake),
      sendToRenderer: (cmd) => rendererCmds.push(cmd),
      broadcastCastState: (payload) => castStates.push(payload)
    });

    dlna = new DlnaRenderer({
      deviceId: "dlna-race-device",
      friendlyName: "CoraOS Race TV",
      getPrimaryIP: () => "127.0.0.1",
      getPort: () => server.port,
      enableSsdp: false,
      callbacks: {
        onPlay: (spec) => coordinator.handleDlnaPlay(spec),
        onPause: () => coordinator.handleDlnaPause(),
        onSeek: (sec) => coordinator.handleDlnaSeek(sec),
        onStop: () => coordinator.handleDlnaStop()
      }
    });
    dlna.start();
    server.dlnaRenderer = dlna;

    try {
      const port = await server.start(19870);
      const base = `http://127.0.0.1:${port}`;
      const uriA = "http://192.168.1.20/movieA.mp4";
      const uriB = "http://192.168.1.20/movieB.mp4";

      // 1. Cast Movie A while an app's player is active
      await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        `<InstanceID>0</InstanceID><CurrentURI>${uriA}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
      );
      await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      const sessA = dlna.getStatus().sessionId;
      assert.ok(sessA);
      assert.equal(coordinator.activeSession?.sessionId, sessA);
      assert.equal(coordinator.activeSession?.playerOpenedForSession, false);

      // AppManager.exit() fires nativePlayer.stop BEFORE CastingPlayerOverlay mounts -> must NOT wipe session A!
      coordinator.handleNativePlayerStop();
      assert.equal(stopPlayerCalls, 1);
      assert.equal(dlna.getStatus().sessionId, sessA);
      assert.equal(dlna.getStatus().transportState, "PLAYING");
      assert.equal(coordinator.activeSession?.sessionId, sessA);
      assert.equal(awakeEvents.at(-1), true);

      // CastingPlayerOverlay mounts and calls nativePlayer.open(uriA)
      coordinator.handleNativePlayerOpen(uriA);
      playerActive = true;
      assert.equal(coordinator.activeSession?.playerOpenedForSession, true);

      // 2. Mid-cast URI switch to Movie B
      await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        `<InstanceID>0</InstanceID><CurrentURI>${uriB}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
      );
      await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      const sessB = dlna.getStatus().sessionId;
      assert.ok(sessB);
      assert.notEqual(sessB, sessA);
      assert.equal(coordinator.activeSession?.playerOpenedForSession, false);

      // Old <TVPlayerViewController key="dlna_a"> unmounts and calls nativePlayer.stop -> must NOT wipe session B!
      coordinator.handleNativePlayerStop();
      assert.equal(dlna.getStatus().sessionId, sessB);
      assert.equal(dlna.getStatus().transportState, "PLAYING");
      assert.equal(coordinator.activeSession?.sessionId, sessB);
      assert.equal(awakeEvents.at(-1), true);

      // New <TVPlayerViewController key="dlna_b"> opens uriB
      coordinator.handleNativePlayerOpen(uriB);
      playerActive = true;
      assert.equal(coordinator.activeSession?.playerOpenedForSession, true);

      // 3. Re-sending SetAVTransportURI + Play with identical URI (uriB) starts a fresh session from 0 (not resume)
      await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        `<InstanceID>0</InstanceID><CurrentURI>${uriB}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>`
      );
      await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      const sessB2 = dlna.getStatus().sessionId;
      assert.ok(sessB2);
      assert.notEqual(sessB2, sessB);
      assert.equal(rendererCmds.at(-1)?.action, "open");
      assert.equal(rendererCmds.at(-1)?.sessionId, sessB2);

      // Unmount of sessB followed by open of sessB2, then user Back stop
      coordinator.handleNativePlayerStop();
      assert.equal(dlna.getStatus().sessionId, sessB2);
      coordinator.handleNativePlayerOpen(uriB);
      coordinator.handleNativePlayerStop();
      assert.equal(coordinator.activeSession, null);
      assert.equal(dlna.getStatus().sessionId, null);
      assert.equal(dlna.getStatus().transportState, "STOPPED");
      assert.equal(awakeEvents.at(-1), false);
      assert.deepEqual(castStates.at(-1), { type: "cast_state", active: false });
    } finally {
      dlna.stop();
      server.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("initializes a default DlnaRenderer on standalone LocalControlServer and serves /dlna/device.xml", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-default-"));
    const prevSsdp = process.env.CORA_DISABLE_SSDP;
    process.env.CORA_DISABLE_SSDP = "1";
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
    try {
      const port = await server.start(19885);
      const devXml = await rawHttp(`http://127.0.0.1:${port}/dlna/device.xml`);
      assert.equal(devXml.status, 200);
      assert.ok(devXml.text.includes("urn:schemas-upnp-org:device:MediaRenderer:1"));
      assert.ok(devXml.text.includes("urn:schemas-upnp-org:service:AVTransport:1"));
    } finally {
      server.stop();
      if (prevSsdp === undefined) delete process.env.CORA_DISABLE_SSDP;
      else process.env.CORA_DISABLE_SSDP = prevSsdp;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("delegates standalone LocalControlServer DLNA SetAVTransportURI+Play, Pause/Seek/Stop, and SetVolume/SetMute to playerHandlers and systemHandlers", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-fallback-cb-"));
    const prevSsdp = process.env.CORA_DISABLE_SSDP;
    process.env.CORA_DISABLE_SSDP = "1";
    const openCalls = [];
    const cmdCalls = [];
    let vol = 50;
    let isMuted = false;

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
    server.playerHandlers = {
      getStatus: () => ({
        isActive: openCalls.length > 0,
        isPlaying: openCalls.length > 0,
        isBuffering: false,
        currentTime: 0,
        duration: 120,
        playbackRate: 1,
        isBoosting2x: false,
        audioTracks: [],
        selectedAudioTrack: 0
      }),
      open: async (opts) => {
        openCalls.push(opts);
        return { ok: true };
      },
      command: async (spec) => {
        cmdCalls.push(spec);
        return { ok: true };
      }
    };
    server.systemHandlers = {
      getStatus: () => ({ volume: vol, isMuted }),
      setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
      selectAudioDevice: async () => ({ ok: true }),
      scanWifi: async () => ({}),
      connectWifi: async () => ({ ok: false }),
      scanBluetooth: async () => ({}),
      pairBluetooth: async () => ({ ok: false }),
      powerAction: async () => ({ ok: true }),
      setVolume: (spec) => {
        if (typeof spec.volume === "number") vol = spec.volume;
        if (spec.toggleMute) isMuted = !isMuted;
        return { ok: true, volume: vol, isMuted };
      }
    };

    try {
      const port = await server.start(19895);
      const base = `http://127.0.0.1:${port}`;

      const setUriRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID><CurrentURI>http://192.168.1.25/cast.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
      );
      assert.equal(setUriRes.status, 200);

      const playRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>"
      );
      assert.equal(playRes.status, 200);
      assert.equal(openCalls.length, 1);
      assert.equal(openCalls[0].url, "http://192.168.1.25/cast.mp4");

      const pauseRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Pause", "<InstanceID>0</InstanceID>");
      assert.equal(pauseRes.status, 200);
      const resumeRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Play", "<InstanceID>0</InstanceID><Speed>1</Speed>");
      assert.equal(resumeRes.status, 200);
      const seekRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Seek",
        "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>00:00:45</Target>"
      );
      assert.equal(seekRes.status, 200);
      const stopRes = await soapCall(`${base}/dlna/avtransport/control`, "AVTransport", "Stop", "<InstanceID>0</InstanceID>");
      assert.equal(stopRes.status, 200);

      assert.deepEqual(cmdCalls, [
        { action: "pause" },
        { action: "play" },
        { action: "seek", time: 45 },
        { action: "stop" }
      ]);

      const setVolRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>42</DesiredVolume>"
      );
      assert.equal(setVolRes.status, 200);
      assert.equal(vol, 42);

      const muteRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      assert.equal(muteRes.status, 200);
      assert.equal(isMuted, true);

      // Idempotent SetMute=1 should not untoggle mute
      const muteAgainRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      assert.equal(muteAgainRes.status, 200);
      assert.equal(isMuted, true);

      const unmuteRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>0</DesiredMute>"
      );
      assert.equal(unmuteRes.status, 200);
      assert.equal(isMuted, false);
    } finally {
      server.stop();
      if (prevSsdp === undefined) delete process.env.CORA_DISABLE_SSDP;
      else process.env.CORA_DISABLE_SSDP = prevSsdp;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("rejects empty DesiredVolume and negative Seek targets with SOAP Fault 402, wraps throwing handlers in SOAP Fault 501 without dirtying transportState, and handles undefined/async systemHandlers.getStatus", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cora-dlna-edge-"));
    const prevSsdp = process.env.CORA_DISABLE_SSDP;
    process.env.CORA_DISABLE_SSDP = "1";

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

    let toggleMuteCalls = 0;
    let statusMode = "undefined"; // "undefined" | "async" | "throw"
    let asyncVolume = 77;
    let asyncMuted = false;

    server.playerHandlers = {
      getStatus: () => ({
        isActive: false,
        isPlaying: false,
        isBuffering: false,
        currentTime: 0,
        duration: 0,
        playbackRate: 1,
        isBoosting2x: false,
        audioTracks: [],
        selectedAudioTrack: 0
      }),
      open: async () => {
        throw new Error("boom open");
      },
      command: async () => ({ ok: true })
    };

    server.systemHandlers = {
      getStatus: () => {
        if (statusMode === "undefined") return undefined;
        if (statusMode === "throw") throw new Error("boom sys status");
        return Promise.resolve({ volume: asyncVolume, isMuted: asyncMuted });
      },
      setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
      selectAudioDevice: async () => ({ ok: true }),
      scanWifi: async () => ({}),
      connectWifi: async () => ({ ok: false }),
      scanBluetooth: async () => ({}),
      pairBluetooth: async () => ({ ok: false }),
      powerAction: async () => ({ ok: true }),
      setVolume: (spec) => {
        if (spec.toggleMute) {
          toggleMuteCalls++;
          asyncMuted = !asyncMuted;
        }
        return { ok: true, volume: asyncVolume, isMuted: asyncMuted };
      }
    };

    try {
      const port = await server.start(19896);
      const base = `http://127.0.0.1:${port}`;

      // 1. Empty DesiredVolume -> SOAP Fault 402 (must NOT set volume to 0 with 200)
      const emptyVolRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume></DesiredVolume>"
      );
      assert.equal(emptyVolRes.status, 500);
      assert.match(String(emptyVolRes.headers["content-type"]), /text\/xml/i);
      assert.ok(emptyVolRes.text.includes("<errorCode>402</errorCode>"));

      // 2. Negative Seek target -00:01:00 -> SOAP Fault 402 (must NOT seek to +60s)
      const negSeekRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Seek",
        "<InstanceID>0</InstanceID><Unit>REL_TIME</Unit><Target>-00:01:00</Target>"
      );
      assert.equal(negSeekRes.status, 500);
      assert.match(String(negSeekRes.headers["content-type"]), /text\/xml/i);
      assert.ok(negSeekRes.text.includes("<errorCode>402</errorCode>"));

      // 3. Throwing playerHandlers.open -> XML SOAP Fault 501, transportState NOT stuck at PLAYING
      const setUriRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "SetAVTransportURI",
        "<InstanceID>0</InstanceID><CurrentURI>http://192.168.1.25/fail.mp4</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>"
      );
      assert.equal(setUriRes.status, 200);

      const failPlayRes = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "Play",
        "<InstanceID>0</InstanceID><Speed>1</Speed>"
      );
      assert.equal(failPlayRes.status, 500);
      assert.match(String(failPlayRes.headers["content-type"]), /text\/xml/i);
      assert.ok(failPlayRes.text.includes("<errorCode>501</errorCode>"));
      assert.ok(failPlayRes.text.includes("boom open"));

      const tInfo = await soapCall(
        `${base}/dlna/avtransport/control`,
        "AVTransport",
        "GetTransportInfo",
        "<InstanceID>0</InstanceID>"
      );
      assert.equal(tInfo.status, 200);
      assert.ok(!tInfo.text.includes("<CurrentTransportState>PLAYING</CurrentTransportState>"));
      assert.ok(tInfo.text.includes("<CurrentTransportState>STOPPED</CurrentTransportState>"));

      // 4. systemHandlers.getStatus returning undefined: repeated SetMute(1) is idempotent
      statusMode = "undefined";
      const mute1 = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      assert.equal(mute1.status, 200);
      const mute2 = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "SetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredMute>1</DesiredMute>"
      );
      assert.equal(mute2.status, 200);
      assert.equal(toggleMuteCalls, 1);

      // 5. Async systemHandlers.getStatus -> GetVolume & GetMute return live async values
      statusMode = "async";
      asyncVolume = 77;
      asyncMuted = true;
      const getVolRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "GetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
      );
      assert.equal(getVolRes.status, 200);
      assert.ok(getVolRes.text.includes("<CurrentVolume>77</CurrentVolume>"));

      const getMuteRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "GetMute",
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
      );
      assert.equal(getMuteRes.status, 200);
      assert.ok(getMuteRes.text.includes("<CurrentMute>1</CurrentMute>"));

      // 6. Throwing systemHandlers.getStatus -> XML SOAP Fault 501 (not JSON 500)
      statusMode = "throw";
      const errVolRes = await soapCall(
        `${base}/dlna/renderingcontrol/control`,
        "RenderingControl",
        "GetVolume",
        "<InstanceID>0</InstanceID><Channel>Master</Channel>"
      );
      assert.equal(errVolRes.status, 500);
      assert.match(String(errVolRes.headers["content-type"]), /text\/xml/i);
      assert.ok(errVolRes.text.includes("<errorCode>501</errorCode>"));
    } finally {
      server.stop();
      if (prevSsdp === undefined) delete process.env.CORA_DISABLE_SSDP;
      else process.env.CORA_DISABLE_SSDP = prevSsdp;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
