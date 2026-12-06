import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import * as CoraSDK from "@cora/sdk";
import { AudioSession, NativeBridge } from "@cora/sdk";
import { setupFakeDom, installMockCoraHost, renderMarkup } from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";
import { scrapeMediaIncremental } from "../../../TVWebUI/src/system-apps/nas-cinema/services/tmdbScraper";
import { scanServerVideos } from "../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient";
import { updateSystemPrefs } from "../../../TVWebUI/src/system/prefs/systemPrefs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TVWEBUI_SRC = path.resolve(__dirname, "../../../TVWebUI/src");
const NAS_DIR = path.join(TVWEBUI_SRC, "system-apps/nas-cinema");
const BILI_DIR = path.resolve(__dirname, "../../../../coratvos-apps/coratvos-bilibili");

let fakeDom: ReturnType<typeof setupFakeDom> | null = null;
let mockHost: ReturnType<typeof installMockCoraHost> | null = null;

beforeEach(() => {
  fakeDom = setupFakeDom();
  mockHost = installMockCoraHost();
  updateSystemPrefs({ locale: "zh-CN", oobeCompleted: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  mockHost?.cleanup?.();
  mockHost = null;
  fakeDom?.restore?.();
  fakeDom = null;
});

function getTVPlayerViewController(): React.FC<any> | null {
  const fn = (CoraSDK as Record<string, unknown>).TVPlayerViewController;
  return typeof fn === "function" ? (fn as React.FC<any>) : null;
}

// =========================================================================
// T3-PW-06: F5 (Control Center Audio Switcher) × F11 (mpvEngine Audio Filter)
// =========================================================================
describe("Tier 3 Pairwise — UI & SDK Interactions", () => {
  it("[T3-PW-06] F5 x F11: ControlCenter audio device selector coexists with NativeBridge.player.setAudioFilter", async () => {
    const ccSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "system/control-center/ControlCenter.tsx"), "utf8");
    assertRequirement(
      ccSrc.includes("listAudioDevices") || ccSrc.includes("selectAudioDevice") || ccSrc.includes("音频输出"),
      "T3-PW-06",
      "ControlCenter.tsx missing F5 audio output switcher (M3)"
    );

    const playerBridge = NativeBridge.player as unknown as Record<string, unknown>;
    assertRequirement(
      typeof playerBridge.setAudioFilter === "function",
      "T3-PW-06",
      "NativeBridge.player.setAudioFilter missing (M2)"
    );

    const sysBridge = NativeBridge.system as unknown as Record<string, unknown>;
    assertRequirement(
      typeof sysBridge.selectAudioDevice === "function",
      "T3-PW-06",
      "NativeBridge.system.selectAudioDevice missing"
    );

    (playerBridge.setAudioFilter as (f: { nightMode?: boolean; dialogueEnhance?: boolean }) => void)({
      dialogueEnhance: true
    });
    const sent = mockHost?.calls?.find((m: any) => m.type === "nativePlayer.setAudioFilter");
    assertRequirement(
      Boolean(sent) && sent.dialogueEnhance === true,
      "T3-PW-06",
      "setAudioFilter did not post nativePlayer.setAudioFilter message"
    );
  });

  // =========================================================================
  // T3-PW-11: F12 (overlaySlot/quickActions/extraTabs) × F21 (Bilibili Danmaku & Quality)
  // =========================================================================
  it("[T3-PW-11] F12 x F21: TVPlayerViewController renders overlaySlot, quickActions, and extraTabs cleanly", () => {
    const TVPlayerViewController = getTVPlayerViewController();
    assertRequirement(Boolean(TVPlayerViewController), "T3-PW-11", "@cora/sdk TVPlayerViewController missing (M2)");

    const html = renderMarkup(
      React.createElement(TVPlayerViewController!, {
        src: "https://upos.bilivideo.com/v.m4s",
        audioSrc: "https://upos.bilivideo.com/a.m4s",
        headers: { Referer: "https://www.bilibili.com/" },
        title: "B站 4K 测试片",
        onBack: () => {},
        overlaySlot: React.createElement("div", { "data-testid": "bili-danmaku-layer" }, "测试弹幕Cue"),
        quickActions: [
          { id: "dm", label: "弹幕", active: true, onSelect: () => {} },
          { id: "half", label: "半屏", active: false, onSelect: () => {} },
          { id: "triple", label: "三连", active: false, onSelect: () => {} },
          { id: "qn", label: "4K 超清", active: true, onSelect: () => {} }
        ],
        extraTabs: [
          { id: "parts", label: "分P", render: () => React.createElement("div", null, "P1 / P2") },
          { id: "related", label: "相关推荐", render: () => React.createElement("div", null, "相关视频") }
        ]
      })
    );

    assertRequirement(html.includes("测试弹幕Cue"), "T3-PW-11", "overlaySlot danmaku content did not render");
    assertRequirement(
      html.includes("弹幕") && html.includes("4K 超清"),
      "T3-PW-11",
      "quickActions capsules did not render"
    );
    assertRequirement(
      fs.existsSync(path.join(BILI_DIR, "dist/bundle.js")),
      "T3-PW-11",
      "coratvos-bilibili/dist/bundle.js missing for Bilibili player integration (M6)"
    );
  });

  // =========================================================================
  // T3-PW-12: F12 (Rewind Auto-Subtitles 15s) × F18 (NAS External Subtitle)
  // =========================================================================
  it("[T3-PW-12] F12 x F18: TVPlayerViewController supports rewind auto-subtitles 15s timer contract", () => {
    const TVPlayerViewController = getTVPlayerViewController();
    assertRequirement(Boolean(TVPlayerViewController), "T3-PW-12", "@cora/sdk TVPlayerViewController missing (M2)");
    const videoSdkSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "sdk/video.tsx"), "utf8");
    assertRequirement(
      videoSdkSrc.includes("15000") || videoSdkSrc.includes("autoSub") || videoSdkSrc.includes("tempSub"),
      "T3-PW-12",
      "TVPlayerViewController missing 15s temporary rewind auto-subtitle logic (M2)"
    );
  });

  // =========================================================================
  // T3-PW-13: F12 (15s Next Episode Capsule) × F16/F18 (NAS Auto-Play Next)
  // =========================================================================
  it("[T3-PW-13] F12 x F16/F18: TVPlayerViewController nextEpisode prop wires 15s countdown capsule", () => {
    const TVPlayerViewController = getTVPlayerViewController();
    assertRequirement(Boolean(TVPlayerViewController), "T3-PW-13", "@cora/sdk TVPlayerViewController missing (M2)");
    const videoSdkSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "sdk/video.tsx"), "utf8");
    assertRequirement(
      videoSdkSrc.includes("nextEpisode") && (videoSdkSrc.includes("15") || videoSdkSrc.includes("下一集")),
      "T3-PW-13",
      "TVPlayerViewController missing 15s nextEpisode countdown capsule (M2)"
    );
  });

  // =========================================================================
  // T3-PW-14: F12 (Pause Scrubbing Cursor) × F21 (Bilibili reportProgress)
  // =========================================================================
  it("[T3-PW-14] F12 x F21: TVPlayerViewController implements pause preview scrubbing cursor (Back cancels, OK seeks)", () => {
    const TVPlayerViewController = getTVPlayerViewController();
    assertRequirement(Boolean(TVPlayerViewController), "T3-PW-14", "@cora/sdk TVPlayerViewController missing (M2)");
    const videoSdkSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "sdk/video.tsx"), "utf8");
    assertRequirement(
      videoSdkSrc.includes("scrub") || videoSdkSrc.includes("previewTime") || videoSdkSrc.includes("游标"),
      "T3-PW-14",
      "TVPlayerViewController missing pause preview scrubbing cursor state (M2)"
    );
  });

  // =========================================================================
  // T3-PW-15: F17 (Hybrid NFO + TMDB Scrape) × F16 (MediaDetail Season Stills)
  // =========================================================================
  it("[T3-PW-15] F17 x F16: tvshow.nfo combines with TMDB credits/images & season stills in MediaDetail", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "T3-PW-15", "MediaDetail.tsx missing (M5)");

    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.method === "PROPFIND") {
        return {
          ok: true,
          status: 207,
          body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
            <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
            <D:response><D:href>/dav/tvshow.nfo</D:href><D:propstat><D:prop><D:displayname>tvshow.nfo</D:displayname><D:resourcetype/><D:getcontentlength>100</D:getcontentlength></D:prop></D:propstat></D:response>
            <D:response><D:href>/dav/Shogun.S01E01.mkv</D:href><D:propstat><D:prop><D:displayname>Shogun.S01E01.mkv</D:displayname><D:resourcetype/><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
          </D:multistatus>`
        };
      }
      if (spec.url.endsWith("tvshow.nfo")) {
        return { ok: true, status: 200, body: "<tvshow><title>NFO幕府将军</title><tmdbid>126308</tmdbid></tvshow>" };
      }
      return { ok: false, status: 404, body: "" };
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = String(input);
      if (u.includes("/tv/126308/season/1")) {
        return new Response(
          JSON.stringify({
            episodes: [{ episode_number: 1, name: "Anjin", overview: "Shipwrecked", still_path: "/ep1-still.jpg" }]
          }),
          { status: 200 }
        );
      }
      if (u.includes("/tv/126308")) {
        return new Response(
          JSON.stringify({
            id: 126308,
            credits: { cast: [{ id: 1, name: "真田广之", character: "Toranaga", profile_path: "/sanada.jpg" }] },
            images: { logos: [{ file_path: "/shogun-logo.png" }] }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    });

    const scan = await scanServerVideos(
      { id: "s1", name: "NAS", baseURL: "http://192.168.2.114:5244/dav", username: "", password: "" },
      () => {}
    );
    const scraped = await scrapeMediaIncremental(scan.files, { tmdbKey: "k_test", requestIntervalMs: 0 });
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;

    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: scraped.items[0],
        allItems: scraped.items,
        onPlay: () => {},
        onRestart: () => {},
        onToggleWatched: () => {},
        onRematch: () => {},
        onBack: () => {},
        onSelectSimilar: () => {}
      })
    );
    assertRequirement(html.includes("NFO幕府将军"), "T3-PW-15", "MediaDetail missing NFO title");
    assertRequirement(html.includes("真田广之") || html.includes("Anjin"), "T3-PW-15", "MediaDetail missing hybrid TMDB cast/season stills");
  });

  // =========================================================================
  // T3-PW-19: F4 (Red Line: No Video PiP) × F12/F21 (Music Session Continuity)
  // =========================================================================
  it("[T3-PW-19] F4 x F12/F21: TVPlayerViewController pauses AudioSession and has zero video PiP", () => {
    const TVPlayerViewController = getTVPlayerViewController();
    assertRequirement(Boolean(TVPlayerViewController), "T3-PW-19", "@cora/sdk TVPlayerViewController missing (M2)");

    const appHostSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "system/apps/AppHost.tsx"), "utf8");
    const homeSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "system/home/HomeScreen.tsx"), "utf8");
    const videoSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "sdk/video.tsx"), "utf8");

    assertRequirement(!videoSrc.includes("requestPictureInPicture"), "T3-PW-19", "Red Line Violation: video PiP found in sdk/video.tsx");
    assertRequirement(!homeSrc.includes("video-pip") && !appHostSrc.includes("videoPip"), "T3-PW-19", "Red Line Violation: global video PiP found");
    assertRequirement(
      videoSrc.includes("AudioSession.pause") && typeof AudioSession.pause === "function",
      "T3-PW-19",
      "AudioSession continuity check"
    );
  });

  // =========================================================================
  // T3-PW-20: F4 (Red Line: No Global Up Next) × F15/F19 (Per-App TopShelf)
  // =========================================================================
  it("[T3-PW-20] F4 x F15/F19: HomeScreen renders per-app TopShelf only; zero cross-app Up Next aggregation", () => {
    const homeSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "system/home/HomeScreen.tsx"), "utf8");
    const topShelfSrc = fs.readFileSync(path.join(TVWEBUI_SRC, "system/home/TopShelf.tsx"), "utf8");
    assertRequirement(
      homeSrc.includes("<TopShelf") && homeSrc.includes("app={shelfApp}"),
      "T3-PW-20",
      "HomeScreen must render TopShelf scoped to single focused app"
    );
    assertRequirement(
      !topShelfSrc.includes("Promise.all") && !homeSrc.includes("globalUpNext") && !homeSrc.includes("aggregatedUpNext"),
      "T3-PW-20",
      "Red Line Violation: cross-app Up Next aggregation detected"
    );
  });

  // =========================================================================
  // T3-PW-26: F17 (NAS Raw Files) × F18 (Settings 4-Group Rescrape)
  // =========================================================================
  it("[T3-PW-26] F17 x F18: unmatched raw file moves from 其他 to 电影 after adding TMDB key & force rescrape", async () => {
    const file = {
      id: "f-pw26",
      serverID: "srv-1",
      fileName: "Inception.2010.2160p.mkv",
      parentFolder: "Raw",
      remoteURL: "http://192.168.2.114:5244/dav/Raw/Inception.2010.2160p.mkv",
      sizeBytes: 4096,
      subtitleURLs: []
    };

    const step1 = await scrapeMediaIncremental([file], { tmdbKey: "", requestIntervalMs: 0 });
    assertRequirement((step1.items[0] as any)?.kind === "other", "T3-PW-26", "Without TMDB key, file must land in 其他");

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              id: 27205,
              title: "盗梦空间",
              original_title: "Inception",
              release_date: "2010-07-16",
              vote_average: 8.4,
              genre_ids: [28, 878]
            }
          ]
        }),
        { status: 200 }
      )
    );

    const step2 = await scrapeMediaIncremental([file], {
      tmdbKey: "valid_tmdb_key",
      scrapeCache: step1.scrapeCache,
      forceFull: true,
      requestIntervalMs: 0
    });
    assertRequirement(
      step2.items[0]?.kind === "movie" && step2.items[0]?.title === "盗梦空间",
      "T3-PW-26",
      `Force rescrape with TMDB key should move item from 其他 to 电影, got ${JSON.stringify(step2.items[0])}`
    );
  });
});
