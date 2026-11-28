/**
 * Apple tvOS 风格物理建模声效引擎（Modal Acoustic Synthesis）
 *
 * 使用预渲染的 48kHz PCM 缓冲 + 余弦包络平滑起止（消除爆音/底噪），
 * 模拟 Apple TV tvOS 温润的木质/玻璃共振触感反馈与空间声像定位。
 */

export type TVSoundKind =
  | "focus"
  | "select"
  | "back"
  | "boundary"
  | "toggle_on"
  | "toggle_off"
  | "launch"
  | "ai";

export type TVSoundDirection = "left" | "right" | "up" | "down";

export interface PlayTvSoundOptions {
  dir?: TVSoundDirection;
  volume?: number;
  force?: boolean;
}

const DEFAULT_SAMPLE_RATE = 48_000;
const SOUND_COOLDOWN_MS: Record<TVSoundKind, number> = {
  focus: 24,
  select: 40,
  back: 45,
  boundary: 65,
  toggle_on: 40,
  toggle_off: 40,
  launch: 120,
  ai: 120,
};

let soundSeqCounter = 0;
let sharedCtx: AudioContext | null = null;
let cachedBufferSampleRate = 0;
const cachedBuffers = new Map<TVSoundKind, AudioBuffer>();
const lastPlayedAt = new Map<TVSoundKind, number>();
let unlockHooksBound = false;

export function getSoundPlaySeq(): number {
  return soundSeqCounter;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function applyEnvelopeEdges(samples: Float32Array, sampleRate: number, fadeInMs = 0.8, fadeOutMs = 6): void {
  const n = samples.length;
  if (n === 0) return;
  const fadeInSamples = Math.min(Math.floor(n / 3), Math.max(1, Math.round((fadeInMs / 1000) * sampleRate)));
  const fadeOutSamples = Math.min(Math.floor(n / 2), Math.max(2, Math.round((fadeOutMs / 1000) * sampleRate)));

  for (let i = 0; i < fadeInSamples; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
    samples[i] *= w;
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = n - 1 - i;
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeOutSamples));
    samples[idx] *= w;
  }
  samples[0] = 0;
  samples[n - 1] = 0;
}

function addModalTap(
  out: Float32Array,
  sampleRate: number,
  offsetSec: number,
  partials: Array<{
    fStart: number;
    fEnd?: number;
    amp: number;
    decaySec: number;
    pitchTauSec?: number;
    phase?: number;
  }>,
  attackSec = 0.0012
): void {
  const startIdx = Math.max(0, Math.round(offsetSec * sampleRate));
  const phases = partials.map((p) => p.phase ?? 0);

  for (let i = startIdx; i < out.length; i++) {
    const t = (i - startIdx) / sampleRate;
    const attack = attackSec > 0 ? 1 - Math.exp(-t / attackSec) : 1;
    let sum = 0;
    for (let k = 0; k < partials.length; k++) {
      const p = partials[k];
      const fEnd = p.fEnd ?? p.fStart;
      const tau = p.pitchTauSec ?? 0.018;
      const freq = fEnd + (p.fStart - fEnd) * Math.exp(-t / tau);
      phases[k] += (2 * Math.PI * freq) / sampleRate;
      const env = Math.exp(-t / p.decaySec);
      sum += p.amp * env * Math.sin(phases[k]);
    }
    out[i] += attack * sum;
  }
}

/**
 * 合成指定类型的单声道 PCM 样本（[-1, 1] 归一化范围，首尾归零无直流偏置）
 */
export function synthesizeSoundSamples(
  kind: TVSoundKind,
  sampleRate: number = DEFAULT_SAMPLE_RATE
): Float32Array {
  const durationMap: Record<TVSoundKind, number> = {
    focus: 0.042,
    select: 0.095,
    back: 0.082,
    boundary: 0.056,
    toggle_on: 0.105,
    toggle_off: 0.096,
    launch: 0.24,
    ai: 0.26,
  };

  const length = Math.max(64, Math.round(durationMap[kind] * sampleRate));
  const out = new Float32Array(length);

  switch (kind) {
    case "focus":
      // 温润微木质轻触（类似 Apple TV 焦点移动，不刺耳、低频质感）
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 310, fEnd: 245, amp: 0.14, decaySec: 0.011, pitchTauSec: 0.008 },
          { fStart: 620, fEnd: 560, amp: 0.055, decaySec: 0.0065, pitchTauSec: 0.006 },
          { fStart: 1240, fEnd: 1120, amp: 0.014, decaySec: 0.0032, pitchTauSec: 0.004 },
        ],
        0.0008
      );
      break;

    case "select":
      // 清脆但不尖锐的双泛音确认点击
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 360, fEnd: 330, amp: 0.16, decaySec: 0.022, pitchTauSec: 0.01 },
          { fStart: 660, fEnd: 660, amp: 0.10, decaySec: 0.018 },
          { fStart: 990, fEnd: 990, amp: 0.036, decaySec: 0.012 },
        ],
        0.0009
      );
      break;

    case "back":
      // 柔和下沉的木质回退感
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 420, fEnd: 255, amp: 0.15, decaySec: 0.02, pitchTauSec: 0.018 },
          { fStart: 210, fEnd: 185, amp: 0.09, decaySec: 0.024, pitchTauSec: 0.016 },
          { fStart: 780, fEnd: 520, amp: 0.02, decaySec: 0.008, pitchTauSec: 0.01 },
        ],
        0.001
      );
      break;

    case "boundary":
      // 低沉柔和的软橡胶碰壁回弹（提示已到达列表边缘）
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 155, fEnd: 102, amp: 0.17, decaySec: 0.016, pitchTauSec: 0.012 },
          { fStart: 245, fEnd: 185, amp: 0.065, decaySec: 0.01, pitchTauSec: 0.009 },
        ],
        0.0007
      );
      break;

    case "toggle_on":
      // 开关打开：二段式轻盈上扬（基音 + 清亮五度）
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 392, fEnd: 392, amp: 0.11, decaySec: 0.016 },
          { fStart: 784, fEnd: 784, amp: 0.035, decaySec: 0.01 },
        ],
        0.0009
      );
      addModalTap(
        out,
        sampleRate,
        0.024,
        [
          { fStart: 587.33, fEnd: 587.33, amp: 0.13, decaySec: 0.024 },
          { fStart: 880, fEnd: 880, amp: 0.045, decaySec: 0.015 },
        ],
        0.001
      );
      break;

    case "toggle_off":
      // 开关关闭：二段式轻柔回落
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 523.25, fEnd: 500, amp: 0.105, decaySec: 0.015, pitchTauSec: 0.012 },
        ],
        0.0009
      );
      addModalTap(
        out,
        sampleRate,
        0.022,
        [
          { fStart: 329.63, fEnd: 315, amp: 0.12, decaySec: 0.022, pitchTauSec: 0.014 },
          { fStart: 659.25, fEnd: 620, amp: 0.024, decaySec: 0.01 },
        ],
        0.001
      );
      break;

    case "launch":
      // 应用打开：温润饱满的柔和和弦涟漪
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 261.63, fEnd: 261.63, amp: 0.12, decaySec: 0.068 },
          { fStart: 523.25, fEnd: 523.25, amp: 0.045, decaySec: 0.045 },
        ],
        0.0022
      );
      addModalTap(
        out,
        sampleRate,
        0.016,
        [
          { fStart: 392.0, fEnd: 392.0, amp: 0.105, decaySec: 0.064 },
          { fStart: 783.99, fEnd: 783.99, amp: 0.032, decaySec: 0.038 },
        ],
        0.0025
      );
      addModalTap(
        out,
        sampleRate,
        0.032,
        [
          { fStart: 587.33, fEnd: 587.33, amp: 0.075, decaySec: 0.056 },
        ],
        0.003
      );
      break;

    case "ai":
      // Cora AI 唤醒：纯净空灵的双晶泛音呼吸感
      addModalTap(
        out,
        sampleRate,
        0,
        [
          { fStart: 440, fEnd: 440, amp: 0.1, decaySec: 0.078 },
          { fStart: 659.25, fEnd: 659.25, amp: 0.085, decaySec: 0.072 },
        ],
        0.0045
      );
      addModalTap(
        out,
        sampleRate,
        0.02,
        [
          { fStart: 880, fEnd: 880, amp: 0.06, decaySec: 0.068 },
          { fStart: 1318.51, fEnd: 1318.51, amp: 0.026, decaySec: 0.048 },
        ],
        0.0055
      );
      break;
  }

  applyEnvelopeEdges(out, sampleRate, kind === "ai" || kind === "launch" ? 1.8 : 0.8, 7);

  // 峰值限幅保护
  let peak = 0;
  for (let i = 0; i < out.length; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.85) {
    const scale = 0.85 / peak;
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }

  return out;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (sharedCtx && sharedCtx.state !== "closed") {
    ensureUnlockHooks();
    return sharedCtx;
  }
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    sharedCtx = new Ctx({ latencyHint: "interactive" });
    cachedBuffers.clear();
    cachedBufferSampleRate = sharedCtx.sampleRate;
    ensureUnlockHooks();
    return sharedCtx;
  } catch {
    return null;
  }
}

function ensureUnlockHooks() {
  if (unlockHooksBound || typeof window === "undefined") return;
  unlockHooksBound = true;
  const unlock = () => {
    if (sharedCtx && sharedCtx.state === "suspended") {
      void sharedCtx.resume().catch(() => {});
    }
  };
  window.addEventListener("keydown", unlock, { passive: true, capture: true });
  window.addEventListener("pointerdown", unlock, { passive: true, capture: true });
}

function getOrCreateBuffer(ctx: AudioContext, kind: TVSoundKind): AudioBuffer {
  if (cachedBufferSampleRate !== ctx.sampleRate) {
    cachedBuffers.clear();
    cachedBufferSampleRate = ctx.sampleRate;
  }
  const hit = cachedBuffers.get(kind);
  if (hit) return hit;

  const mono = synthesizeSoundSamples(kind, ctx.sampleRate);
  const buffer = ctx.createBuffer(1, mono.length, ctx.sampleRate);
  buffer.getChannelData(0).set(mono);
  cachedBuffers.set(kind, buffer);
  return buffer;
}

/**
 * 播放 Apple tvOS 风格系统音效。每次成功触发都会递增 getSoundPlaySeq()。
 */
export function playTvSound(kind: TVSoundKind, opts: PlayTvSoundOptions = {}): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;

  const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (!opts.force) {
    const prev = lastPlayedAt.get(kind) ?? -Infinity;
    if (nowMs - prev < SOUND_COOLDOWN_MS[kind]) {
      return false;
    }
  }
  lastPlayedAt.set(kind, nowMs);
  soundSeqCounter += 1;

  try {
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    const buffer = getOrCreateBuffer(ctx, kind);
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gain = ctx.createGain();
    const vol = clamp(opts.volume ?? 1, 0, 1.5);
    gain.gain.setValueAtTime(vol, ctx.currentTime);

    const panValue = opts.dir === "left" ? -0.14 : opts.dir === "right" ? 0.14 : 0;
    if (panValue !== 0 && typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panValue, ctx.currentTime);
      source.connect(panner);
      panner.connect(gain);
    } else {
      source.connect(gain);
    }

    gain.connect(ctx.destination);
    source.start(ctx.currentTime);
    return true;
  } catch {
    return false;
  }
}
