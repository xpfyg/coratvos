import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppAIRegistry } from "../../../system/ai/AppAIRegistry";
import { manifest } from "../manifest";
import { parseKrcLyrics, parseLrcLyrics, parseQishuiLyrics } from "./lyricsParser";
import { extractQishuiImage, normalizeQishuiCollection, normalizeQishuiTrack } from "./qishuiApi";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe("Qishui Music Native TVOS App", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
  });

  afterEach(() => {
    AppAIRegistry.setApps([]);
    AppAIRegistry.clearAppRuntime("qishui-music");
  });

  it("normalizes Qishui track, collection, and image template URLs via artwork cache", () => {
    const imgUrl = extractQishuiImage({
      uri: "tos-cn-i-0000/abc123",
      template_prefix: "tplv-obj",
      urls: ["https://p3.douyinpic.com/"]
    });
    expect(imgUrl).toBe(
      `/api/img-cache?url=${encodeURIComponent("https://p3.douyinpic.com/tos-cn-i-0000/abc123~tplv-obj-image.image")}`
    );

    const track = normalizeQishuiTrack({
      base_info: { id: "7312345678901234", name: "晴天", duration_ms: 269000 },
      related_info: {
        artist_links: [{ id: "1001", name: "周杰伦" }],
        album_link: { id: "2001", name: "叶惠美" }
      },
      display_info: {
        cover_url: { urls: ["https://p3.douyinpic.com/cover.jpg"] }
      }
    });
    expect(track).toEqual({
      id: "7312345678901234",
      title: "晴天",
      artist: "周杰伦",
      artistId: "1001",
      album: "叶惠美",
      albumName: "叶惠美",
      coverUrl: `/api/img-cache?url=${encodeURIComponent("https://p3.douyinpic.com/cover.jpg")}`,
      durationSec: 269
    });

    const playlist = normalizeQishuiCollection({
      base_info: { id: "888", title: "深夜驾驶漫游", type: 1 },
      resource_cnt: { track_cnt: 42 },
      isOwned: true
    });
    expect(playlist?.id).toBe("888");
    expect(playlist?.name).toBe("深夜驾驶漫游");
    expect(playlist?.trackCount).toBe(42);
    expect(playlist?.isLiked).toBe(true);
  });

  it("parses KRC word-synced lyrics with embedded translation and fallback LRC", () => {
    const jsonStr = JSON.stringify({
      content: [{ type: 1, lyricContent: [["故事的小黄花"]] }]
    });
    const utf8Bytes = new TextEncoder().encode(jsonStr);
    let bin = "";
    for (const b of utf8Bytes) bin += String.fromCharCode(b);
    const langPayload = btoa(bin);

    const krcRaw = `[language:${langPayload}]\n[1000,3500]<0,500,0>Story <500,700,0>of <1200,800,0>Flower`;
    const parsedKrc = parseQishuiLyrics({
      lyric_entity: { type: "krc", content: krcRaw }
    });

    expect(parsedKrc).toHaveLength(1);
    expect(parsedKrc[0].startTime).toBe(1);
    expect(parsedKrc[0].text).toBe("Story of Flower");
    expect(parsedKrc[0].translation).toBe("故事的小黄花");
    expect(parsedKrc[0].words).toHaveLength(3);
    expect(parsedKrc[0].words?.[1]).toEqual({ text: "of ", startTime: 1.5, endTime: 2.2 });

    const lrc = parseLrcLyrics("[00:12.50]Hello world\n[00:18.00]Second line", "[00:12.60]你好世界");
    expect(lrc).toHaveLength(2);
    expect(lrc[0].translation).toBe("你好世界");
    expect(parseKrcLyrics("[500,1000]<0,500>Only")[0].text).toBe("Only");
  });

  it("exposes AI play_recommend / search_and_play / open_now_playing tools", async () => {
    const launched: Array<{ route?: string; params?: Record<string, unknown> }> = [];
    AppAIRegistry.setApps([manifest]);
    AppAIRegistry.setController({
      getPhase: () => "home",
      getActiveApp: () => null,
      launch: (_id, params) => launched.push(params || {}),
      exit: () => {},
      toast: () => {}
    });

    const res = await AppAIRegistry.executeAppTool("qishui-music", "play_recommend", {
      mode: "fresh",
      sceneQuery: "运动"
    });
    expect(res).toEqual({ ok: true, launched: "ai-radio", mode: "fresh", sceneQuery: "运动" });
    expect(launched[0]?.route).toBe("ai-radio");
  });
});
