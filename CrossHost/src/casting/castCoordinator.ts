import type { DlnaPlaySpec, DlnaRenderer, DlnaTransportState } from "./dlnaRenderer";

export interface ActiveCastSession {
  sessionId: string;
  uri: string;
  title: string;
  subtitle?: string;
  posterUrl?: string;
  playerOpenedForSession: boolean;
}

export interface CastCoordinatorDeps {
  getDlnaRenderer: () => Pick<DlnaRenderer, "reportStateFromClient" | "syncPlayerTick"> | null | undefined;
  isPlayerActive: () => boolean;
  pausePlayer: (paused: boolean) => void;
  seekPlayer: (seconds: number) => void;
  stopPlayer: () => void;
  stopDrmPlayer: () => void;
  suspendChannel?: () => Promise<void> | void;
  pauseAerialCache?: (reason: string) => void;
  keepDisplayAwake: (awake: boolean) => void;
  sendToRenderer: (cmd: Record<string, unknown>) => void;
  broadcastCastState: (payload: Record<string, unknown>) => void;
}

/**
 * Coordinates CrossHost DLNA cast session lifecycle across DlnaRenderer SOAP commands,
 * TVWebUI <CastingPlayerOverlay />, and mpv/PlayerCoordinator nativePlayer.{open,stop}.
 *
 * Key race invariant:
 * When a new DLNA cast starts (over an open app or replacing an existing cast URI),
 * activeCastSession is created with `playerOpenedForSession = false`. Any in-flight
 * `nativePlayer.stop()` emitted by the exiting app or unmounting previous player
 * stops the old mpv process WITHOUT wiping the new activeCastSession or reporting
 * STOPPED to DlnaRenderer. Only once `nativePlayer.open()` arrives for the current
 * cast session (`playerOpenedForSession = true`) does a subsequent `nativePlayer.stop()`
 * tear down the active cast session.
 */
export class CastSessionCoordinator {
  private readonly deps: CastCoordinatorDeps;
  private activeCastSession: ActiveCastSession | null = null;
  private castSeq = 0;

  constructor(deps: CastCoordinatorDeps) {
    this.deps = deps;
  }

  public get activeSession(): ActiveCastSession | null {
    return this.activeCastSession;
  }

  public handleDlnaUriChange(_spec?: { sessionId?: string; uri?: string }): void {
    this.castSeq++;
  }

  public async handleDlnaPlay(spec: DlnaPlaySpec): Promise<void> {
    if (
      this.activeCastSession &&
      this.activeCastSession.sessionId === spec.sessionId &&
      this.activeCastSession.uri === spec.uri &&
      (spec.resume || this.deps.isPlayerActive())
    ) {
      this.deps.pausePlayer(false);
      this.deps.sendToRenderer({
        type: "cast",
        action: "play",
        sessionId: spec.sessionId
      });
      return;
    }

    const seq = ++this.castSeq;
    this.deps.pauseAerialCache?.("dlna_cast");
    try {
      await this.deps.suspendChannel?.();
    } catch (err) {
      if (this.castSeq !== seq) {
        return;
      }
      throw err;
    }
    if (this.castSeq !== seq) {
      return;
    }
    this.deps.stopDrmPlayer();
    this.deps.keepDisplayAwake(true);

    this.activeCastSession = {
      sessionId: spec.sessionId,
      uri: spec.uri,
      title: spec.title,
      subtitle: spec.artist,
      posterUrl: spec.posterUrl,
      playerOpenedForSession: false
    };

    this.deps.sendToRenderer({
      type: "cast",
      action: "open",
      sessionId: spec.sessionId,
      url: spec.uri,
      title: spec.title,
      stringValue: spec.artist || "",
      posterUrl: spec.posterUrl
    });
    this.deps.broadcastCastState({
      type: "cast_state",
      active: true,
      ...this.activeCastSession
    });
  }

  public handleDlnaPause(): void {
    this.deps.pausePlayer(true);
    if (this.activeCastSession) {
      this.deps.sendToRenderer({
        type: "cast",
        action: "pause",
        sessionId: this.activeCastSession.sessionId
      });
    }
  }

  public handleDlnaSeek(seconds: number): void {
    this.deps.seekPlayer(seconds);
    if (this.activeCastSession) {
      this.deps.sendToRenderer({
        type: "cast",
        action: "seek",
        position: seconds,
        sessionId: this.activeCastSession.sessionId
      });
    }
  }

  public handleDlnaStop(): void {
    this.castSeq++;
    const sid = this.activeCastSession?.sessionId;
    this.activeCastSession = null;
    this.deps.stopPlayer();
    this.deps.keepDisplayAwake(false);
    this.deps.sendToRenderer({
      type: "cast",
      action: "stop",
      sessionId: sid
    });
    this.deps.broadcastCastState({ type: "cast_state", active: false });
  }

  public handleNativePlayerOpen(url: string): void {
    if (this.activeCastSession && url === this.activeCastSession.uri) {
      this.activeCastSession.playerOpenedForSession = true;
    }
  }

  public handleNativePlayerStop(): void {
    this.deps.stopPlayer();
    if (!this.activeCastSession) {
      this.deps.keepDisplayAwake(false);
      return;
    }
    if (!this.activeCastSession.playerOpenedForSession) {
      return;
    }
    const prevSessionId = this.activeCastSession.sessionId;
    this.activeCastSession = null;
    this.deps.keepDisplayAwake(false);
    this.deps.getDlnaRenderer()?.reportStateFromClient({
      sessionId: prevSessionId,
      state: "STOPPED"
    });
    this.deps.sendToRenderer({
      type: "cast",
      action: "stop",
      sessionId: prevSessionId
    });
    this.deps.broadcastCastState({ type: "cast_state", active: false });
  }

  public stopFromHost(): void {
    this.castSeq++;
    const sid = this.activeCastSession?.sessionId;
    this.activeCastSession = null;
    this.deps.getDlnaRenderer()?.reportStateFromClient({ sessionId: sid, state: "STOPPED" });
    this.deps.stopPlayer();
    this.deps.keepDisplayAwake(false);
    this.deps.sendToRenderer({
      type: "cast",
      action: "stop",
      sessionId: sid
    });
    this.deps.broadcastCastState({ type: "cast_state", active: false });
  }

  public reportStateFromClient(spec: {
    sessionId?: string;
    state: DlnaTransportState;
    position?: number;
    duration?: number;
  }): { ok: boolean } {
    if (spec.state === "STOPPED") {
      if (spec.sessionId && this.activeCastSession && spec.sessionId !== this.activeCastSession.sessionId) {
        return this.deps.getDlnaRenderer()?.reportStateFromClient(spec) ?? { ok: true };
      }
      this.activeCastSession = null;
      this.deps.keepDisplayAwake(false);
      this.deps.broadcastCastState({ type: "cast_state", active: false });
    }
    return (
      this.deps.getDlnaRenderer()?.reportStateFromClient({
        sessionId: spec.sessionId,
        state: spec.state,
        position: spec.position,
        duration: spec.duration
      }) ?? { ok: true }
    );
  }

  public syncPlayerTick(tick: {
    isActive: boolean;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
  }): void {
    if (!this.activeCastSession || !this.activeCastSession.playerOpenedForSession) {
      return;
    }
    this.deps.getDlnaRenderer()?.syncPlayerTick(tick);
  }
}
