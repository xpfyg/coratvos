import { useEffect, useState, useSyncExternalStore } from "react";
import { AudioSession, type AudioSessionSnapshot } from "../system/audio/AudioSession";

export type {
  AudioLyricWord,
  AudioLyricLine,
  AudioRepeatMode,
  AudioTrackItem,
  AudioStreamResolved,
  AudioProviderAdapter,
  AudioSessionSnapshot
} from "../system/audio/AudioSession";
export { AudioSession } from "../system/audio/AudioSession";

/**
 * 订阅系统级后台音频会话快照：
 * 即使所属音乐应用退回桌面、进入屏保或切换至其他应用，音频队列与播控状态依然保持实时同步。
 */
export function useAudioSession(): AudioSessionSnapshot {
  return useSyncExternalStore(AudioSession.subscribe, AudioSession.getSnapshot, AudioSession.getSnapshot);
}

/**
 * 高精度音频进度读取（供全屏歌词卡拉 OK 高亮与逐行平滑滚动使用）。
 * 仅在音乐播放中激活高频采样，暂停时零额外定时器开销。
 */
export function useAudioTime(active = true): number {
  const snap = useAudioSession();
  const [time, setTime] = useState<number>(() => AudioSession.getLiveTime());

  useEffect(() => {
    setTime(AudioSession.getLiveTime());
  }, [snap.currentTrack?.id, snap.currentTime, snap.isPlaying]);

  useEffect(() => {
    if (!active || !snap.isPlaying) return;
    const id = window.setInterval(() => {
      setTime(AudioSession.getLiveTime());
    }, 80);
    return () => window.clearInterval(id);
  }, [active, snap.isPlaying]);

  return time;
}
