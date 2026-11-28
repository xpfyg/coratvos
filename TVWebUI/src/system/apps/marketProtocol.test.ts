import { describe, expect, it } from "vitest";
import type { MarketAppEntry, StoredMarketSource } from "../../sdk";
import {
  compareVersions,
  localizeMarketApp,
  localizeMarketSource,
  OFFICIAL_MARKET_SOURCE_URL
} from "./marketProtocol";

describe("CoraOS Market Source Protocol helpers", () => {
  it("points official community source URL to coratvos-market", () => {
    expect(OFFICIAL_MARKET_SOURCE_URL).toBe(
      "https://raw.githubusercontent.com/xpfyg/coratvos-market/main/registry.json"
    );
  });

  it("compares SemVer versions accurately", () => {
    expect(compareVersions("1.0.1", "1.0.0")).toBeGreaterThan(0);
    expect(compareVersions("v2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0", "1.1.0")).toBeLessThan(0);
  });

  it("localizes market source and app metadata across locales", () => {
    const src: StoredMarketSource = {
      id: "community",
      url: OFFICIAL_MARKET_SOURCE_URL,
      name: "Default Source",
      description: "Default Desc",
      fetchedAt: 1000,
      apps: [],
      i18n: {
        en: { name: "CoraOS Community Source", description: "Open apps" },
        ja: { name: "CoraOS コミュニティソース", description: "オープンアプリ" }
      }
    };
    const app: MarketAppEntry = {
      id: "sample-video",
      name: "示例视频 TV",
      description: "大屏重绘",
      category: "外部视频",
      version: "1.1.0",
      runtime: "web-channel",
      gitUrl: "https://github.com/example/coratvos-sample-video.git",
      i18n: {
        en: { name: "Sample Video TV", description: "10-foot UI", category: "Streaming" },
        ja: { name: "Sample Video TV", description: "大画面 UI", category: "動画配信" }
      }
    };

    expect(localizeMarketSource(src, "en").name).toBe("CoraOS Community Source");
    expect(localizeMarketSource(src, "zh-CN").name).toBe("Default Source");
    expect(localizeMarketApp(app, "en").category).toBe("Streaming");
    expect(localizeMarketApp(app, "ja").description).toBe("大画面 UI");
  });
});
