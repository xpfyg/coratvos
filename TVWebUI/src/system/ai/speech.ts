import { NativeBridge } from "../bridge/nativeBridge";
import type { CompanionMood } from "../bridge/types";

type Listener = (speaking: boolean) => void;

/**
 * Cora 语音输出：调用宿主语音大模型（MiMo / 豆包）合成后播放，
 * 同时用 WebAudio 实时测量音量包络，驱动光灵“说话时的呼吸”。
 */
class SpeechImpl {
  private audio: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Uint8Array | null = null;
  private raf = 0;
  private token = 0;
  private listeners = new Set<Listener>();
  /** 0..1 的实时音量 */
  amp = 0;
  speaking = false;

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private setSpeaking(v: boolean) {
    if (this.speaking === v) return;
    this.speaking = v;
    for (const fn of this.listeners) fn(v);
  }

  stop() {
    this.token += 1;
    if (this.audio) {
      this.audio.pause();
      this.audio.src = "";
      this.audio = null;
    }
    cancelAnimationFrame(this.raf);
    this.amp = 0;
    this.setSpeaking(false);
  }

  /** 合成并播放；若语音未开启或失败返回 false（不打扰） */
  async speak(text: string, opts: { mood?: CompanionMood; purpose?: "reply" | "companion" | "test" } = {}): Promise<boolean> {
    if (typeof window === "undefined" || !text.trim()) return false;
    const myToken = ++this.token;
    let res: Awaited<ReturnType<typeof NativeBridge.companion.tts>>;
    try {
      res = await NativeBridge.companion.tts({ text, mood: opts.mood, purpose: opts.purpose });
    } catch {
      return false;
    }
    if (myToken !== this.token || !res.ok || !res.base64) return false;

    this.stop();
    this.token = myToken;
    const audio = new Audio(`data:${res.mimeType || "audio/mpeg"};base64,${res.base64}`);
    this.audio = audio;
    this.attachAnalyser(audio);
    audio.onended = () => {
      if (this.audio === audio) this.stop();
    };
    audio.onerror = () => {
      if (this.audio === audio) this.stop();
    };
    try {
      await audio.play();
      this.setSpeaking(true);
      this.loop();
      return true;
    } catch {
      this.stop();
      return false;
    }
  }

  private attachAnalyser(audio: HTMLAudioElement) {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      if (!this.ctx) this.ctx = new Ctx();
      void this.ctx.resume();
      const src = this.ctx.createMediaElementSource(audio);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(this.ctx.destination);
      this.analyser = analyser;
      this.buf = new Uint8Array(analyser.fftSize);
    } catch {
      this.analyser = null;
    }
  }

  private loop = () => {
    if (!this.speaking) return;
    if (this.analyser && this.buf) {
      this.analyser.getByteTimeDomainData(this.buf as Uint8Array<ArrayBuffer>);
      let sum = 0;
      for (let i = 0; i < this.buf.length; i++) {
        const v = (this.buf[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / this.buf.length);
      this.amp = this.amp * 0.6 + Math.min(1, rms * 4) * 0.4;
    } else {
      this.amp = 0.35 + Math.sin(performance.now() / 90) * 0.25;
    }
    this.raf = requestAnimationFrame(this.loop);
  };
}

export const Speech = new SpeechImpl();
