import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioSession } from "./AudioSession";
import {
  evictOldestKeepAlive,
  recordAppLaunch,
  recordAppSuspend,
  type AppLifecycleEntry
} from "../apps/lifecycle";
import type { AppManifest } from "../apps/types";

function mockReactApp(id: string): AppManifest {
  return {
    id,
    kind: "react",
    name: id,
    tint: "#111",
    icon: { layers: [{ src: "/a.svg", depth: 0 }] },
    entry: async () => ({ default: () => null })
  };
}

describe("System AudioSession & Background Pinning", () => {
  afterEach(() => {
    AudioSession.stop();
    AudioSession.setDucked(false);
    AudioSession.setVolume(1);
    vi.restoreAllMocks();
  });

  it("plays queue, resolves stream/lyrics via provider, handles prev/next/repeat/shuffle, and refills near end", async () => {
    const resolveStream = vi.fn(async (t: { id: string }) => `https://cdn.example.com/${t.id}.mp3`);
    const resolveLyrics = vi.fn(async (t: { id: string }) => [
      { startTime: 0, endTime: 5, text: `line-${t.id}` }
    ]);
    const onQueueNearEnd = vi.fn(async () => [
      { id: "t4", title: "Track 4", artist: "Artist 4", durationSec: 180 }
    ]);

    const unreg = AudioSession.registerProvider("test-music", {
      appName: "测试音乐",
      resolveStream,
      resolveLyrics,
      onQueueNearEnd
    });

    await AudioSession.playQueue({
      appId: "test-music",
      tracks: [
        { id: "t1", title: "Track 1", artist: "Artist 1", durationSec: 200 },
        { id: "t2", title: "Track 2", artist: "Artist 2", durationSec: 210 },
        { id: "t3", title: "Track 3", artist: "Artist 3", durationSec: 220 }
      ],
      startIndex: 1
    });

    // Wait microtask for lyrics promise
    await Promise.resolve();

    let snap = AudioSession.getSnapshot();
    expect(snap.ownerAppId).toBe("test-music");
    expect(snap.currentTrack?.id).toBe("t2");
    expect(snap.isPlaying).toBe(true);
    expect(resolveStream).toHaveBeenCalledTimes(1);
    expect(snap.lyrics[0]?.text).toBe("line-t2");
    // startIndex 1 on queue len 3 triggers onQueueNearEnd and appends t4
    expect(onQueueNearEnd).toHaveBeenCalledTimes(1);
    expect(snap.queue.map((t) => t.id)).toEqual(["t1", "t2", "t3", "t4"]);

    await AudioSession.next();
    expect(AudioSession.getSnapshot().currentTrack?.id).toBe("t3");

    // If currentTime <= 4, prev goes to previous index
    AudioSession.seek(2);
    await AudioSession.prev();
    expect(AudioSession.getSnapshot().currentTrack?.id).toBe("t2");

    // If currentTime > 4, prev restarts current track
    AudioSession.seek(15);
    await AudioSession.prev();
    expect(AudioSession.getSnapshot().currentTrack?.id).toBe("t2");
    expect(AudioSession.getSnapshot().currentTime).toBe(0);

    expect(AudioSession.cycleRepeatMode()).toBe("one");
    expect(AudioSession.cycleRepeatMode()).toBe("shuffle");
    expect(AudioSession.cycleRepeatMode()).toBe("all");

    unreg();
  });

  it("ducks volume during speech and pauses on external video start (Audio Focus)", async () => {
    const unreg = AudioSession.registerProvider("test-music-2", { appName: "音乐" });
    await AudioSession.playQueue({
      appId: "test-music-2",
      tracks: [{ id: "m1", title: "Song", artist: "Singer", streamUrl: "https://cdn.example.com/1.mp3" }]
    });

    AudioSession.setVolume(0.8);
    expect(AudioSession.getEffectiveVolume()).toBeCloseTo(0.8, 5);

    AudioSession.setDucked(true);
    expect(AudioSession.getSnapshot().isDucked).toBe(true);
    expect(AudioSession.getEffectiveVolume()).toBeLessThan(0.3);

    AudioSession.setDucked(false);
    expect(AudioSession.getEffectiveVolume()).toBeCloseTo(0.8, 5);

    AudioSession.notifyExternalVideoStart();
    const afterVideo = AudioSession.getSnapshot();
    expect(afterVideo.isPlaying).toBe(false);
    expect(afterVideo.interruptedByVideo).toBe(true);

    unreg();
  });

  it("exempts pinned audio owner app from LRU keep-alive eviction", () => {
    const music = mockReactApp("music-player");
    const appA = mockReactApp("sample-app");
    const appB = mockReactApp("tv-settings");
    const appC = mockReactApp("cora-board");

    let list: AppLifecycleEntry[] = [];
    list = recordAppLaunch(list, music, {}, 100, "music-player");
    list = recordAppSuspend(list, music.id, 110, "music-player");
    list = recordAppLaunch(list, appA, {}, 200, "music-player");
    list = recordAppSuspend(list, appA.id, 210, "music-player");
    list = recordAppLaunch(list, appB, {}, 300, "music-player");
    list = recordAppSuspend(list, appB.id, 310, "music-player");
    list = recordAppLaunch(list, appC, {}, 400, "music-player");

    const map = Object.fromEntries(list.map((e) => [e.app.id, e]));
    expect(map["music-player"].keepAlive).toBe(true);
    expect(map["tv-settings"].keepAlive).toBe(true);
    expect(map["cora-board"].keepAlive).toBe(true);
    expect(map["sample-app"].keepAlive).toBe(false);

    // Explicit low-memory eviction skips pinned audio owner
    const evicted = evictOldestKeepAlive(list, "cora-board", "music-player");
    expect(evicted.evictedId).toBe("tv-settings");
    expect(evicted.next.find((e) => e.app.id === "music-player")?.keepAlive).toBe(true);
  });
});
