import crypto from "node:crypto";
import dgram from "node:dgram";
import type http from "node:http";
import os from "node:os";
import { sysLog } from "../system/systemLogger";

export type DlnaTransportState = "STOPPED" | "PLAYING" | "PAUSED_PLAYBACK" | "TRANSITIONING" | "NO_MEDIA_PRESENT";

export interface DlnaPlaySpec {
  sessionId: string;
  uri: string;
  title: string;
  artist?: string;
  posterUrl?: string;
  metaXml?: string;
  resume?: boolean;
}

export interface DlnaRendererCallbacks {
  onUriChange?: (spec: { sessionId: string; uri: string }) => void;
  onPlay?: (spec: DlnaPlaySpec) => void | Promise<void>;
  onPause?: (sessionId: string) => void | Promise<void>;
  onStop?: (sessionId: string) => void | Promise<void>;
  onSeek?: (seconds: number, sessionId: string) => void | Promise<void>;
  onSetVolume?: (volume: number) => void | Promise<void>;
  onSetMute?: (muted: boolean) => void | Promise<void>;
  getVolumeState?: () => { volume: number; muted: boolean } | Promise<{ volume: number; muted: boolean }>;
}

export interface DlnaRendererOptions {
  deviceId: string;
  friendlyName?: string;
  getPrimaryIP: () => string;
  getLanIPs?: () => string[];
  getPort: () => number;
  enableSsdp?: boolean;
  ssdpPort?: number;
  ssdpAddress?: string;
  callbacks?: DlnaRendererCallbacks;
}

export interface DlnaStatusSnapshot {
  running: boolean;
  enabled: boolean;
  friendlyName: string;
  udn: string;
  transportState: DlnaTransportState;
  currentUri: string;
  title: string;
  artist: string;
  posterUrl: string;
  positionSec: number;
  durationSec: number;
  sessionId: string | null;
}

function escapeXml(str: string): string {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function decodeXmlEntities(str: string): string {
  return String(str || "").replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, ent: string) => {
    if (ent === "amp") return "&";
    if (ent === "lt") return "<";
    if (ent === "gt") return ">";
    if (ent === "quot") return '"';
    if (ent === "apos") return "'";
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    if (ent.startsWith("#")) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    }
    return "";
  });
}

function extractXmlTag(xml: string, tagName: string): string | null {
  const esc = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${esc}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${esc}>`, "i");
  const m = re.exec(xml);
  if (!m) return null;
  const raw = m[1].trim();
  const cdataMatch = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
  if (cdataMatch) {
    return cdataMatch[1].trim();
  }
  return decodeXmlEntities(raw);
}

export function parseDidlLiteMetadata(didlRaw: string): { title: string; artist: string; posterUrl: string } {
  const trimmed = String(didlRaw || "").trim();
  const xml = trimmed.startsWith("<") ? trimmed : decodeXmlEntities(trimmed);
  const title = extractXmlTag(xml, "title") || "";
  const artist = extractXmlTag(xml, "artist") || extractXmlTag(xml, "creator") || "";
  const posterUrl = extractXmlTag(xml, "albumArtURI") || "";
  return { title, artist, posterUrl };
}

export function formatHms(seconds: number): string {
  const clean = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(clean / 3600);
  const m = Math.floor((clean % 3600) / 60);
  const s = clean % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function parseHmsSeconds(raw: string): number | null {
  const clean = String(raw || "").trim();
  if (!clean || clean.startsWith("-")) return null;
  if (/^\d+(?:\.\d+)?$/.test(clean)) {
    const n = Number(clean);
    return Number.isFinite(n) && n >= 0 && !Object.is(n, -0) ? n : null;
  }
  const rawParts = clean.split(":");
  if (rawParts.length < 2 || rawParts.length > 3) return null;
  const parts: number[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const seg = rawParts[i];
    if (!seg || seg.startsWith("-")) return null;
    const isLast = i === rawParts.length - 1;
    const pattern = isLast ? /^\d+(?:\.\d+)?$/ : /^\d+$/;
    if (!pattern.test(seg)) return null;
    const n = Number(seg);
    if (!Number.isFinite(n) || n < 0 || Object.is(n, -0)) return null;
    parts.push(n);
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

export function deriveDeterministicUdn(deviceId: string): string {
  const hex = crypto
    .createHash("sha256")
    .update(`coraos-dlna-udn:${deviceId || "default"}`)
    .digest("hex")
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const AVTRANSPORT_SCPD = `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>SetAVTransportURI</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>CurrentURI</name><direction>in</direction><relatedStateVariable>AVTransportURI</relatedStateVariable></argument>
      <argument><name>CurrentURIMetaData</name><direction>in</direction><relatedStateVariable>AVTransportURIMetaData</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>Play</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Speed</name><direction>in</direction><relatedStateVariable>TransportPlaySpeed</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>Pause</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>Stop</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>Seek</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Unit</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_SeekMode</relatedStateVariable></argument>
      <argument><name>Target</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_SeekTarget</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>Next</name><argumentList><argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument></argumentList></action>
    <action><name>Previous</name><argumentList><argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument></argumentList></action>
    <action><name>GetTransportInfo</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>CurrentTransportState</name><direction>out</direction><relatedStateVariable>TransportState</relatedStateVariable></argument>
      <argument><name>CurrentTransportStatus</name><direction>out</direction><relatedStateVariable>TransportStatus</relatedStateVariable></argument>
      <argument><name>CurrentSpeed</name><direction>out</direction><relatedStateVariable>TransportPlaySpeed</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetPositionInfo</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Track</name><direction>out</direction><relatedStateVariable>CurrentTrack</relatedStateVariable></argument>
      <argument><name>TrackDuration</name><direction>out</direction><relatedStateVariable>CurrentTrackDuration</relatedStateVariable></argument>
      <argument><name>TrackMetaData</name><direction>out</direction><relatedStateVariable>CurrentTrackMetaData</relatedStateVariable></argument>
      <argument><name>TrackURI</name><direction>out</direction><relatedStateVariable>CurrentTrackURI</relatedStateVariable></argument>
      <argument><name>RelTime</name><direction>out</direction><relatedStateVariable>RelativeTimePosition</relatedStateVariable></argument>
      <argument><name>AbsTime</name><direction>out</direction><relatedStateVariable>AbsoluteTimePosition</relatedStateVariable></argument>
      <argument><name>RelCount</name><direction>out</direction><relatedStateVariable>RelativeCounterPosition</relatedStateVariable></argument>
      <argument><name>AbsCount</name><direction>out</direction><relatedStateVariable>AbsoluteCounterPosition</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetMediaInfo</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>NrTracks</name><direction>out</direction><relatedStateVariable>NumberOfTracks</relatedStateVariable></argument>
      <argument><name>MediaDuration</name><direction>out</direction><relatedStateVariable>CurrentMediaDuration</relatedStateVariable></argument>
      <argument><name>CurrentURI</name><direction>out</direction><relatedStateVariable>AVTransportURI</relatedStateVariable></argument>
      <argument><name>CurrentURIMetaData</name><direction>out</direction><relatedStateVariable>AVTransportURIMetaData</relatedStateVariable></argument>
      <argument><name>PlayMedium</name><direction>out</direction><relatedStateVariable>PlaybackStorageMedium</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetTransportSettings</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>PlayMode</name><direction>out</direction><relatedStateVariable>CurrentPlayMode</relatedStateVariable></argument>
      <argument><name>RecQualityMode</name><direction>out</direction><relatedStateVariable>CurrentRecordQualityMode</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetDeviceCapabilities</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>PlayMedia</name><direction>out</direction><relatedStateVariable>PossiblePlaybackStorageMedia</relatedStateVariable></argument>
      <argument><name>RecMedia</name><direction>out</direction><relatedStateVariable>PossibleRecordStorageMedia</relatedStateVariable></argument>
      <argument><name>RecQualityModes</name><direction>out</direction><relatedStateVariable>PossibleRecordQualityModes</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetCurrentTransportActions</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Actions</name><direction>out</direction><relatedStateVariable>CurrentTransportActions</relatedStateVariable></argument>
    </argumentList></action>
  </actionList>
  <serviceStateTable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_InstanceID</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_SeekMode</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_SeekTarget</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="yes"><name>TransportState</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>TransportStatus</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>TransportPlaySpeed</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentTrack</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentTrackDuration</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentTrackMetaData</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentTrackURI</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>RelativeTimePosition</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>AbsoluteTimePosition</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>RelativeCounterPosition</name><dataType>i4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>AbsoluteCounterPosition</name><dataType>i4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>NumberOfTracks</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentMediaDuration</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>AVTransportURI</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>AVTransportURIMetaData</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>PlaybackStorageMedium</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentPlayMode</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentRecordQualityMode</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>PossiblePlaybackStorageMedia</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>PossibleRecordStorageMedia</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>PossibleRecordQualityModes</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentTransportActions</name><dataType>string</dataType></stateVariable>
  </serviceStateTable>
</scpd>`;

const RENDERING_CONTROL_SCPD = `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>GetVolume</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Channel</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Channel</relatedStateVariable></argument>
      <argument><name>CurrentVolume</name><direction>out</direction><relatedStateVariable>Volume</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>SetVolume</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Channel</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Channel</relatedStateVariable></argument>
      <argument><name>DesiredVolume</name><direction>in</direction><relatedStateVariable>Volume</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetMute</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Channel</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Channel</relatedStateVariable></argument>
      <argument><name>CurrentMute</name><direction>out</direction><relatedStateVariable>Mute</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>SetMute</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>Channel</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_Channel</relatedStateVariable></argument>
      <argument><name>DesiredMute</name><direction>in</direction><relatedStateVariable>Mute</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>ListPresets</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>CurrentPresetNameList</name><direction>out</direction><relatedStateVariable>PresetNameList</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>SelectPreset</name><argumentList>
      <argument><name>InstanceID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_InstanceID</relatedStateVariable></argument>
      <argument><name>PresetName</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_PresetName</relatedStateVariable></argument>
    </argumentList></action>
  </actionList>
  <serviceStateTable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_InstanceID</name><dataType>ui4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Channel</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_PresetName</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="yes"><name>Volume</name><dataType>ui2</dataType><allowedValueRange><minimum>0</minimum><maximum>100</maximum><step>1</step></allowedValueRange></stateVariable>
    <stateVariable sendEvents="yes"><name>Mute</name><dataType>boolean</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>PresetNameList</name><dataType>string</dataType></stateVariable>
  </serviceStateTable>
</scpd>`;

const CONNECTION_MANAGER_SCPD = `<?xml version="1.0" encoding="utf-8"?>
<scpd xmlns="urn:schemas-upnp-org:service-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <actionList>
    <action><name>GetProtocolInfo</name><argumentList>
      <argument><name>Source</name><direction>out</direction><relatedStateVariable>SourceProtocolInfo</relatedStateVariable></argument>
      <argument><name>Sink</name><direction>out</direction><relatedStateVariable>SinkProtocolInfo</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetCurrentConnectionIDs</name><argumentList>
      <argument><name>ConnectionIDs</name><direction>out</direction><relatedStateVariable>CurrentConnectionIDs</relatedStateVariable></argument>
    </argumentList></action>
    <action><name>GetCurrentConnectionInfo</name><argumentList>
      <argument><name>ConnectionID</name><direction>in</direction><relatedStateVariable>A_ARG_TYPE_ConnectionID</relatedStateVariable></argument>
      <argument><name>RcsID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_RcsID</relatedStateVariable></argument>
      <argument><name>AVTransportID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_AVTransportID</relatedStateVariable></argument>
      <argument><name>ProtocolInfo</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ProtocolInfo</relatedStateVariable></argument>
      <argument><name>PeerConnectionManager</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionManager</relatedStateVariable></argument>
      <argument><name>PeerConnectionID</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionID</relatedStateVariable></argument>
      <argument><name>Direction</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_Direction</relatedStateVariable></argument>
      <argument><name>Status</name><direction>out</direction><relatedStateVariable>A_ARG_TYPE_ConnectionStatus</relatedStateVariable></argument>
    </argumentList></action>
  </actionList>
  <serviceStateTable>
    <stateVariable sendEvents="no"><name>SourceProtocolInfo</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>SinkProtocolInfo</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>CurrentConnectionIDs</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionID</name><dataType>i4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_RcsID</name><dataType>i4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_AVTransportID</name><dataType>i4</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_ProtocolInfo</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionManager</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_Direction</name><dataType>string</dataType></stateVariable>
    <stateVariable sendEvents="no"><name>A_ARG_TYPE_ConnectionStatus</name><dataType>string</dataType></stateVariable>
  </serviceStateTable>
</scpd>`;

const SINK_PROTOCOL_INFO = [
  "http-get:*:video/mp4:*",
  "http-get:*:video/x-matroska:*",
  "http-get:*:video/webm:*",
  "http-get:*:video/quicktime:*",
  "http-get:*:video/mp2t:*",
  "http-get:*:application/x-mpegURL:*",
  "http-get:*:application/vnd.apple.mpegurl:*",
  "http-get:*:audio/mpeg:*",
  "http-get:*:audio/flac:*",
  "http-get:*:audio/aac:*",
  "http-get:*:*:*"
].join(",");

export class DlnaRenderer {
  public readonly udn: string;
  private friendlyName: string;
  private readonly getPrimaryIP: () => string;
  private readonly getLanIPs: () => string[];
  private readonly getPort: () => number;
  private readonly enableSsdp: boolean;
  private readonly ssdpPort: number;
  private readonly ssdpAddress: string;
  private callbacks: DlnaRendererCallbacks;

  private sock: dgram.Socket | null = null;
  private aliveTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private enabled = true;
  private bootId = Math.floor(Date.now() / 1000);

  private transportState: DlnaTransportState = "STOPPED";
  private currentUri = "";
  private currentMeta = "";
  private title = "";
  private artist = "";
  private posterUrl = "";
  private positionSec = 0;
  private durationSec = 0;
  private volume = 50;
  private muted = false;
  private sessionId: string | null = null;
  private playbackDispatchedForUri = false;
  private transportSeq = 0;

  constructor(opts: DlnaRendererOptions) {
    this.udn = deriveDeterministicUdn(opts.deviceId);
    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    this.friendlyName = (opts.friendlyName || `CoraOS (${cleanHost})`).slice(0, 64);
    this.getPrimaryIP = opts.getPrimaryIP;
    this.getLanIPs = opts.getLanIPs ?? (() => []);
    this.getPort = opts.getPort;
    this.enableSsdp = opts.enableSsdp !== false;
    this.ssdpPort = opts.ssdpPort ?? 1900;
    this.ssdpAddress = opts.ssdpAddress ?? "239.255.255.250";
    this.callbacks = opts.callbacks ?? {};
  }

  public setCallbacks(callbacks: DlnaRendererCallbacks): void {
    this.callbacks = callbacks;
  }

  public setFriendlyName(name: string): void {
    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    const clean = String(name || "").trim().slice(0, 64);
    const next = clean || `CoraOS (${cleanHost})`;
    if (next !== this.friendlyName) {
      this.friendlyName = next;
      if (this.running) this.sendAliveBurst();
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled && !this.running) {
      this.start();
    } else if (!enabled && this.running) {
      this.stop();
    }
  }

  public getStatus(): DlnaStatusSnapshot {
    return {
      running: this.running,
      enabled: this.enabled,
      friendlyName: this.friendlyName,
      udn: this.udn,
      transportState: this.transportState,
      currentUri: this.currentUri,
      title: this.title,
      artist: this.artist,
      posterUrl: this.posterUrl,
      positionSec: this.positionSec,
      durationSec: this.durationSec,
      sessionId: this.sessionId
    };
  }

  public start(): void {
    if (!this.enabled || this.running) return;
    this.running = true;

    if (!this.enableSsdp) {
      return;
    }

    try {
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      this.sock = sock;

      sock.on("error", (err) => {
        sysLog.warn("DLNA", `SSDP socket error: ${err.message}`);
      });

      sock.on("message", (msg, rinfo) => {
        this.handleSsdpMessage(msg, rinfo);
      });

      sock.bind(this.ssdpPort, () => {
        try {
          sock.setMulticastTTL(4);
          sock.setMulticastLoopback(true);
          sock.addMembership(this.ssdpAddress);
          for (const ip of this.getLanIPs()) {
            try {
              sock.addMembership(this.ssdpAddress, ip);
            } catch {
              /* ignore per-interface membership error */
            }
          }
        } catch {
          /* ignore multicast join failures in restricted/offline envs */
        }
        this.sendAliveBurst();
      });

      if (this.aliveTimer) clearInterval(this.aliveTimer);
      this.aliveTimer = setInterval(() => {
        if (this.running) this.sendAliveBurst();
      }, 600_000);
      this.aliveTimer.unref?.();
    } catch (err) {
      sysLog.warn("DLNA", `SSDP startup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  public stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.aliveTimer) {
      clearInterval(this.aliveTimer);
      this.aliveTimer = null;
    }
    if (this.sock) {
      try {
        this.sendByebyeBurst();
      } catch {
        /* ignore */
      }
      try {
        this.sock.close();
      } catch {
        /* ignore */
      }
      this.sock = null;
    }
  }

  public refreshNetwork(): void {
    if (!this.running) return;
    this.bootId = Math.floor(Date.now() / 1000);
    if (this.sock) {
      for (const ip of this.getLanIPs()) {
        try {
          this.sock.addMembership(this.ssdpAddress, ip);
        } catch {
          /* ignore */
        }
      }
    }
    this.sendAliveBurst();
  }

  private get locationUrl(): string {
    return `http://${this.getPrimaryIP()}:${this.getPort()}/dlna/device.xml`;
  }

  private getSsdpTargets(): Array<{ nt: string; usn: string }> {
    return [
      { nt: "upnp:rootdevice", usn: `uuid:${this.udn}::upnp:rootdevice` },
      { nt: `uuid:${this.udn}`, usn: `uuid:${this.udn}` },
      {
        nt: "urn:schemas-upnp-org:device:MediaRenderer:1",
        usn: `uuid:${this.udn}::urn:schemas-upnp-org:device:MediaRenderer:1`
      },
      {
        nt: "urn:schemas-upnp-org:service:AVTransport:1",
        usn: `uuid:${this.udn}::urn:schemas-upnp-org:service:AVTransport:1`
      },
      {
        nt: "urn:schemas-upnp-org:service:RenderingControl:1",
        usn: `uuid:${this.udn}::urn:schemas-upnp-org:service:RenderingControl:1`
      },
      {
        nt: "urn:schemas-upnp-org:service:ConnectionManager:1",
        usn: `uuid:${this.udn}::urn:schemas-upnp-org:service:ConnectionManager:1`
      }
    ];
  }

  private sendNotify(nts: "ssdp:alive" | "ssdp:byebye"): void {
    if (!this.sock) return;
    const loc = this.locationUrl;
    for (const t of this.getSsdpTargets()) {
      const lines =
        nts === "ssdp:alive"
          ? [
              "NOTIFY * HTTP/1.1",
              `HOST: ${this.ssdpAddress}:${this.ssdpPort}`,
              "CACHE-CONTROL: max-age=1800",
              `LOCATION: ${loc}`,
              `NT: ${t.nt}`,
              "NTS: ssdp:alive",
              "SERVER: Linux/6.12 UPnP/1.0 CoraOS/3.1.6",
              `USN: ${t.usn}`,
              `BOOTID.UPNP.ORG: ${this.bootId}`,
              "CONFIGID.UPNP.ORG: 1",
              "",
              ""
            ]
          : [
              "NOTIFY * HTTP/1.1",
              `HOST: ${this.ssdpAddress}:${this.ssdpPort}`,
              `NT: ${t.nt}`,
              "NTS: ssdp:byebye",
              `USN: ${t.usn}`,
              `BOOTID.UPNP.ORG: ${this.bootId}`,
              "CONFIGID.UPNP.ORG: 1",
              "",
              ""
            ];
      const buf = Buffer.from(lines.join("\r\n"), "utf8");
      try {
        this.sock.send(buf, 0, buf.length, this.ssdpPort, this.ssdpAddress);
      } catch {
        /* ignore send errors */
      }
    }
  }

  public sendAliveBurst(): void {
    this.sendNotify("ssdp:alive");
  }

  private sendByebyeBurst(): void {
    this.sendNotify("ssdp:byebye");
  }

  public handleSsdpMessage(
    raw: Buffer | string,
    rinfo: { address: string; port: number },
    sendFn?: (msg: Buffer, port: number, address: string) => void
  ): number {
    if (!this.enabled) return 0;
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    const lines = text.split(/\r?\n/);
    const requestLine = (lines[0] || "").trim().toUpperCase();
    if (!requestLine.startsWith("M-SEARCH")) return 0;

    const headers = new Map<string, string>();
    for (let i = 1; i < lines.length; i++) {
      const colon = lines[i].indexOf(":");
      if (colon <= 0) continue;
      const k = lines[i].slice(0, colon).trim().toLowerCase();
      const v = lines[i].slice(colon + 1).trim();
      headers.set(k, v);
    }

    const man = (headers.get("man") || "").toLowerCase();
    if (!man.includes("ssdp:discover")) return 0;

    const st = headers.get("st") || "";
    if (!st) return 0;

    const targets = this.getSsdpTargets();
    const matched =
      st.toLowerCase() === "ssdp:all"
        ? targets
        : targets.filter((t) => t.nt.toLowerCase() === st.toLowerCase());

    if (matched.length === 0) return 0;

    const loc = this.locationUrl;
    const sender =
      sendFn ??
      ((buf: Buffer, port: number, addr: string) => {
        try {
          this.sock?.send(buf, 0, buf.length, port, addr);
        } catch {
          /* ignore */
        }
      });

    for (const t of matched) {
      const response = [
        "HTTP/1.1 200 OK",
        "CACHE-CONTROL: max-age=1800",
        `DATE: ${new Date().toUTCString()}`,
        "EXT:",
        `LOCATION: ${loc}`,
        "SERVER: Linux/6.12 UPnP/1.0 CoraOS/3.1.6",
        `ST: ${t.nt}`,
        `USN: ${t.usn}`,
        `BOOTID.UPNP.ORG: ${this.bootId}`,
        "CONFIGID.UPNP.ORG: 1",
        "",
        ""
      ].join("\r\n");
      sender(Buffer.from(response, "utf8"), rinfo.port, rinfo.address);
    }
    return matched.length;
  }

  public syncPlayerTick(tick: {
    isActive: boolean;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
  }): void {
    if (!this.sessionId) return;
    if (Number.isFinite(tick.currentTime) && tick.currentTime >= 0) {
      this.positionSec = tick.currentTime;
    }
    if (Number.isFinite(tick.duration) && tick.duration > 0) {
      this.durationSec = tick.duration;
    }
    if (tick.isActive) {
      this.transportState = tick.isPlaying ? "PLAYING" : "PAUSED_PLAYBACK";
    }
  }

  public reportStateFromClient(spec: {
    sessionId?: string;
    state: DlnaTransportState;
    position?: number;
    duration?: number;
  }): { ok: boolean } {
    if (spec.sessionId && this.sessionId && spec.sessionId !== this.sessionId) {
      return { ok: true };
    }
    if (typeof spec.position === "number" && Number.isFinite(spec.position) && spec.position >= 0) {
      this.positionSec = spec.position;
    }
    if (typeof spec.duration === "number" && Number.isFinite(spec.duration) && spec.duration >= 0) {
      this.durationSec = spec.duration;
    }
    if (spec.state === "STOPPED") {
      this.transportSeq++;
      this.transportState = "STOPPED";
      this.positionSec = 0;
      this.sessionId = null;
      this.playbackDispatchedForUri = false;
    } else if (
      spec.state === "PLAYING" ||
      spec.state === "PAUSED_PLAYBACK" ||
      spec.state === "TRANSITIONING"
    ) {
      this.transportSeq++;
      this.transportState = spec.state;
    }
    return { ok: true };
  }

  public forceStopFromHost(): void {
    const prevSession = this.sessionId;
    this.transportSeq++;
    this.transportState = "STOPPED";
    this.positionSec = 0;
    this.sessionId = null;
    this.playbackDispatchedForUri = false;
    if (prevSession) {
      void this.callbacks.onStop?.(prevSession);
    }
  }

  public getDeviceXml(): string {
    return `<?xml version="1.0" encoding="utf-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>${escapeXml(this.friendlyName)}</friendlyName>
    <manufacturer>CoraOS</manufacturer>
    <manufacturerURL>https://coratvos.netlify.app</manufacturerURL>
    <modelDescription>CoraOS Native DLNA MediaRenderer</modelDescription>
    <modelName>CoraOS MediaRenderer</modelName>
    <modelNumber>3.1.6</modelNumber>
    <serialNumber>${escapeXml(this.udn)}</serialNumber>
    <UDN>uuid:${escapeXml(this.udn)}</UDN>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:AVTransport</serviceId>
        <SCPDURL>/dlna/avtransport.xml</SCPDURL>
        <controlURL>/dlna/avtransport/control</controlURL>
        <eventSubURL>/dlna/avtransport/event</eventSubURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId>
        <SCPDURL>/dlna/renderingcontrol.xml</SCPDURL>
        <controlURL>/dlna/renderingcontrol/control</controlURL>
        <eventSubURL>/dlna/renderingcontrol/event</eventSubURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
        <SCPDURL>/dlna/connectionmanager.xml</SCPDURL>
        <controlURL>/dlna/connectionmanager/control</controlURL>
        <eventSubURL>/dlna/connectionmanager/event</eventSubURL>
      </service>
    </serviceList>
  </device>
</root>`;
  }

  public async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    rawBody: string
  ): Promise<boolean> {
    if (!pathname.startsWith("/dlna/")) return false;

    if (!this.enabled) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("DLNA MediaRenderer disabled");
      return true;
    }

    if (req.method === "GET") {
      if (pathname === "/dlna/device.xml") {
        this.sendXml(res, 200, this.getDeviceXml());
        return true;
      }
      if (pathname === "/dlna/avtransport.xml") {
        this.sendXml(res, 200, AVTRANSPORT_SCPD);
        return true;
      }
      if (pathname === "/dlna/renderingcontrol.xml") {
        this.sendXml(res, 200, RENDERING_CONTROL_SCPD);
        return true;
      }
      if (pathname === "/dlna/connectionmanager.xml") {
        this.sendXml(res, 200, CONNECTION_MANAGER_SCPD);
        return true;
      }
    }

    if (
      (req.method === "SUBSCRIBE" || req.method === "UNSUBSCRIBE") &&
      (pathname === "/dlna/avtransport/event" ||
        pathname === "/dlna/renderingcontrol/event" ||
        pathname === "/dlna/connectionmanager/event")
    ) {
      res.writeHead(200, {
        SID: `uuid:${crypto.randomUUID()}`,
        TIMEOUT: "Second-1800",
        "Content-Length": "0"
      });
      res.end();
      return true;
    }

    if (req.method === "POST") {
      if (pathname === "/dlna/avtransport/control") {
        await this.handleAvTransportSoap(req, res, rawBody);
        return true;
      }
      if (pathname === "/dlna/renderingcontrol/control") {
        await this.handleRenderingControlSoap(req, res, rawBody);
        return true;
      }
      if (pathname === "/dlna/connectionmanager/control") {
        this.handleConnectionManagerSoap(req, res, rawBody);
        return true;
      }
    }

    res.writeHead(404);
    res.end("Not Found");
    return true;
  }

  private sendXml(res: http.ServerResponse, status: number, xml: string): void {
    res.writeHead(status, {
      "Content-Type": "text/xml; charset=utf-8",
      "Content-Length": Buffer.byteLength(xml, "utf8")
    });
    res.end(xml);
  }

  private sendSoapOk(res: http.ServerResponse, serviceType: string, action: string, innerXml = ""): void {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${action}Response xmlns:u="${serviceType}">${innerXml}</u:${action}Response>
  </s:Body>
</s:Envelope>`;
    this.sendXml(res, 200, body);
  }

  private sendSoapFault(res: http.ServerResponse, code: number, description: string): void {
    const body = `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <s:Fault>
      <faultcode>s:Client</faultcode>
      <faultstring>UPnPError</faultstring>
      <detail>
        <UPnPError xmlns="urn:schemas-upnp-org:control-1-0">
          <errorCode>${code}</errorCode>
          <errorDescription>${escapeXml(description)}</errorDescription>
        </UPnPError>
      </detail>
    </s:Fault>
  </s:Body>
</s:Envelope>`;
    this.sendXml(res, 500, body);
  }

  private resolveSoapAction(req: http.IncomingMessage, rawBody: string): string {
    const hdr = req.headers.soapaction;
    const rawHeader = Array.isArray(hdr) ? hdr[0] : hdr || "";
    const hashIdx = rawHeader.lastIndexOf("#");
    if (hashIdx >= 0) {
      const fromHdr = rawHeader.slice(hashIdx + 1).replace(/["'\s]/g, "");
      if (fromHdr) return fromHdr;
    }
    const bodyMatch = /<(?:[a-zA-Z0-9_-]+:)?Body[^>]*>\s*<(?:[a-zA-Z0-9_-]+:)?([A-Za-z0-9_]+)/i.exec(rawBody);
    return bodyMatch?.[1] || "";
  }

  private async handleAvTransportSoap(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawBody: string
  ): Promise<void> {
    const serviceType = "urn:schemas-upnp-org:service:AVTransport:1";
    const action = this.resolveSoapAction(req, rawBody);

    switch (action) {
      case "SetAVTransportURI": {
        const uri = (extractXmlTag(rawBody, "CurrentURI") || "").trim();
        if (!/^https?:\/\//i.test(uri)) {
          this.sendSoapFault(res, 714, "Illegal MIME-Type or Invalid URI");
          return;
        }
        const metaRaw = extractXmlTag(rawBody, "CurrentURIMetaData") || "";
        const parsedMeta = parseDidlLiteMetadata(metaRaw);
        this.transportSeq++;
        this.currentUri = uri;
        this.currentMeta = metaRaw;
        this.title = parsedMeta.title || this.extractFallbackTitle(uri);
        this.artist = parsedMeta.artist;
        this.posterUrl = parsedMeta.posterUrl;
        this.positionSec = 0;
        this.durationSec = 0;
        this.sessionId = `dlna_${crypto.randomUUID().slice(0, 8)}`;
        this.playbackDispatchedForUri = false;
        if (this.transportState === "PLAYING") {
          this.transportState = "TRANSITIONING";
        } else {
          this.transportState = "STOPPED";
        }
        this.callbacks.onUriChange?.({ sessionId: this.sessionId, uri });
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "Play": {
        if (!this.currentUri) {
          this.sendSoapFault(res, 701, "Transition not available");
          return;
        }
        const seq = ++this.transportSeq;
        const playUri = this.currentUri;
        const sid = this.sessionId || `dlna_${crypto.randomUUID().slice(0, 8)}`;
        const resume = this.playbackDispatchedForUri && this.transportState === "PAUSED_PLAYBACK";
        try {
          await this.callbacks.onPlay?.({
            sessionId: sid,
            uri: playUri,
            title: this.title || "DLNA 无线投屏",
            artist: this.artist || undefined,
            posterUrl: this.posterUrl || undefined,
            metaXml: this.currentMeta || undefined,
            resume
          });
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        if (this.transportSeq !== seq || this.currentUri !== playUri) {
          this.sendSoapOk(res, serviceType, action);
          return;
        }
        this.sessionId = sid;
        this.transportState = "PLAYING";
        this.playbackDispatchedForUri = true;
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "Pause": {
        const seq = ++this.transportSeq;
        const sid = this.sessionId;
        try {
          if (sid) {
            await this.callbacks.onPause?.(sid);
          }
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        if (this.transportSeq !== seq) {
          this.sendSoapOk(res, serviceType, action);
          return;
        }
        this.transportState = "PAUSED_PLAYBACK";
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "Stop": {
        const seq = ++this.transportSeq;
        const sid = this.sessionId || "";
        try {
          await this.callbacks.onStop?.(sid);
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        if (this.transportSeq !== seq) {
          this.sendSoapOk(res, serviceType, action);
          return;
        }
        this.transportState = "STOPPED";
        this.positionSec = 0;
        this.sessionId = null;
        this.playbackDispatchedForUri = false;
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "Seek": {
        const unit = (extractXmlTag(rawBody, "Unit") || "REL_TIME").trim().toUpperCase();
        const targetRaw = (extractXmlTag(rawBody, "Target") || "").trim();
        if (unit !== "REL_TIME" && unit !== "ABS_TIME") {
          this.sendSoapFault(res, 710, "Seek mode not supported");
          return;
        }
        const sec = parseHmsSeconds(targetRaw);
        if (sec === null) {
          this.sendSoapFault(res, 402, "Invalid Args");
          return;
        }
        const seq = this.transportSeq;
        try {
          if (this.sessionId) {
            await this.callbacks.onSeek?.(sec, this.sessionId);
          }
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        if (this.transportSeq === seq) {
          this.positionSec = sec;
        }
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "Next":
      case "Previous": {
        this.sendSoapOk(res, serviceType, action);
        return;
      }

      case "GetTransportInfo": {
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<CurrentTransportState>${this.transportState}</CurrentTransportState><CurrentTransportStatus>OK</CurrentTransportStatus><CurrentSpeed>1</CurrentSpeed>`
        );
        return;
      }

      case "GetPositionInfo": {
        const dur = formatHms(this.durationSec);
        const pos = formatHms(this.positionSec);
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<Track>${this.currentUri ? 1 : 0}</Track><TrackDuration>${dur}</TrackDuration><TrackMetaData>${escapeXml(this.currentMeta)}</TrackMetaData><TrackURI>${escapeXml(this.currentUri)}</TrackURI><RelTime>${pos}</RelTime><AbsTime>${pos}</AbsTime><RelCount>2147483647</RelCount><AbsCount>2147483647</AbsCount>`
        );
        return;
      }

      case "GetMediaInfo": {
        const dur = formatHms(this.durationSec);
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<NrTracks>${this.currentUri ? 1 : 0}</NrTracks><MediaDuration>${dur}</MediaDuration><CurrentURI>${escapeXml(this.currentUri)}</CurrentURI><CurrentURIMetaData>${escapeXml(this.currentMeta)}</CurrentURIMetaData><NextURI></NextURI><NextURIMetaData></NextURIMetaData><PlayMedium>NETWORK</PlayMedium><RecordMedium>NOT_IMPLEMENTED</RecordMedium><WriteStatus>NOT_IMPLEMENTED</WriteStatus>`
        );
        return;
      }

      case "GetTransportSettings": {
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<PlayMode>NORMAL</PlayMode><RecQualityMode>NOT_IMPLEMENTED</RecQualityMode>`
        );
        return;
      }

      case "GetDeviceCapabilities": {
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<PlayMedia>NETWORK</PlayMedia><RecMedia>NOT_IMPLEMENTED</RecMedia><RecQualityModes>NOT_IMPLEMENTED</RecQualityModes>`
        );
        return;
      }

      case "GetCurrentTransportActions": {
        this.sendSoapOk(res, serviceType, action, `<Actions>Play,Pause,Stop,Seek</Actions>`);
        return;
      }

      default:
        this.sendSoapFault(res, 401, "Invalid Action");
    }
  }

  private async handleRenderingControlSoap(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawBody: string
  ): Promise<void> {
    const serviceType = "urn:schemas-upnp-org:service:RenderingControl:1";
    const action = this.resolveSoapAction(req, rawBody);

    switch (action) {
      case "GetVolume": {
        try {
          const volState = await Promise.resolve(this.callbacks.getVolumeState?.());
          if (volState && typeof volState.volume === "number" && Number.isFinite(volState.volume)) {
            this.volume = volState.volume;
            this.muted = Boolean(volState.muted);
          }
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        this.sendSoapOk(res, serviceType, action, `<CurrentVolume>${Math.round(this.volume)}</CurrentVolume>`);
        return;
      }
      case "SetVolume": {
        const raw = (extractXmlTag(rawBody, "DesiredVolume") || "").trim();
        if (!raw) {
          this.sendSoapFault(res, 402, "Invalid Args");
          return;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) {
          this.sendSoapFault(res, 402, "Invalid Args");
          return;
        }
        const clamped = Math.max(0, Math.min(100, Math.round(parsed)));
        try {
          await this.callbacks.onSetVolume?.(clamped);
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        this.volume = clamped;
        this.sendSoapOk(res, serviceType, action);
        return;
      }
      case "GetMute": {
        try {
          const volState = await Promise.resolve(this.callbacks.getVolumeState?.());
          if (volState && typeof volState.muted === "boolean") {
            this.muted = volState.muted;
          }
          if (volState && typeof volState.volume === "number" && Number.isFinite(volState.volume)) {
            this.volume = volState.volume;
          }
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        this.sendSoapOk(res, serviceType, action, `<CurrentMute>${this.muted ? 1 : 0}</CurrentMute>`);
        return;
      }
      case "SetMute": {
        const raw = (extractXmlTag(rawBody, "DesiredMute") || "").trim().toLowerCase();
        if (raw !== "1" && raw !== "0" && raw !== "true" && raw !== "false") {
          this.sendSoapFault(res, 402, "Invalid Args");
          return;
        }
        const muted = raw === "1" || raw === "true";
        try {
          await this.callbacks.onSetMute?.(muted);
        } catch (err) {
          this.sendSoapFault(res, 501, err instanceof Error ? err.message : "Action Failed");
          return;
        }
        this.muted = muted;
        this.sendSoapOk(res, serviceType, action);
        return;
      }
      case "ListPresets": {
        this.sendSoapOk(res, serviceType, action, `<CurrentPresetNameList>FactoryDefaults</CurrentPresetNameList>`);
        return;
      }
      case "SelectPreset": {
        this.sendSoapOk(res, serviceType, action);
        return;
      }
      default:
        this.sendSoapFault(res, 401, "Invalid Action");
    }
  }

  private handleConnectionManagerSoap(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawBody: string
  ): void {
    const serviceType = "urn:schemas-upnp-org:service:ConnectionManager:1";
    const action = this.resolveSoapAction(req, rawBody);

    switch (action) {
      case "GetProtocolInfo":
        this.sendSoapOk(res, serviceType, action, `<Source></Source><Sink>${escapeXml(SINK_PROTOCOL_INFO)}</Sink>`);
        return;
      case "GetCurrentConnectionIDs":
        this.sendSoapOk(res, serviceType, action, `<ConnectionIDs>0</ConnectionIDs>`);
        return;
      case "GetCurrentConnectionInfo":
        this.sendSoapOk(
          res,
          serviceType,
          action,
          `<RcsID>0</RcsID><AVTransportID>0</AVTransportID><ProtocolInfo></ProtocolInfo><PeerConnectionManager></PeerConnectionManager><PeerConnectionID>-1</PeerConnectionID><Direction>Input</Direction><Status>OK</Status>`
        );
        return;
      default:
        this.sendSoapFault(res, 401, "Invalid Action");
    }
  }

  private extractFallbackTitle(uri: string): string {
    try {
      const u = new URL(uri);
      const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "");
      return last ? last.replace(/\.[^.]+$/, "") : "DLNA 无线投屏";
    } catch {
      return "DLNA 无线投屏";
    }
  }
}
