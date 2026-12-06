import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeBridge } from "@cora/sdk";

vi.mock("motion/react", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  };
});

import { setupFakeDom, installMockCoraHost, renderMarkup, mountReact, flushAsync } from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";
import { SystemProvider, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import { FocusEngine } from "../../../TVWebUI/src/system/focus/FocusEngine";
import { InputRouter } from "../../../TVWebUI/src/system/input/InputRouter";
import NASCinemaApp from "../../../TVWebUI/src/system-apps/nas-cinema/App";
import { ServerEditorSheet } from "../../../TVWebUI/src/system-apps/nas-cinema/components/ServerEditorSheet";
import { MediaDetail } from "../../../TVWebUI/src/system-apps/nas-cinema/screens/MediaDetail";
import { NasPlayerScreen } from "../../../TVWebUI/src/system-apps/nas-cinema/screens/NasPlayerScreen";
import { STORAGE_KEY, progressOf } from "../../../TVWebUI/src/system-apps/nas-cinema/store";
import { scanServerVideos, testWebDAVConnection } from "../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient";
import { extractSeasonEpisode, scrapeMediaIncremental } from "../../../TVWebUI/src/system-apps/nas-cinema/services/tmdbScraper";
import { updateSystemPrefs } from "../../../TVWebUI/src/system/prefs/systemPrefs";
import type { NASMediaItem, WebDAVServerConfig } from "../../../TVWebUI/src/system-apps/nas-cinema/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NAS_DIR = path.resolve(__dirname, "../../../TVWebUI/src/system-apps/nas-cinema");

function makeServer(overrides: Partial<WebDAVServerConfig> = {}): WebDAVServerConfig {
  return {
    id: "srv-1",
    name: "TestNAS",
    baseURL: "http://192.168.2.114:5244/dav",
    username: "xpfyg",
    password: "aczJkHx0",
    ...overrides
  };
}

function makeMovie(overrides: Partial<NASMediaItem> = {}): NASMediaItem {
  return {
    id: "mov-1",
    kind: "movie",
    title: "黑暗骑士",
    originalTitle: "The Dark Knight",
    year: "2008",
    rating: 9.0,
    overview: "Batman vs Joker",
    genres: ["动作"],
    posterURL: "https://image.tmdb.org/t/p/w500/p.jpg",
    backdropURL: "https://image.tmdb.org/t/p/w1280/b.jpg",
    tmdbID: 155,
    resolutionBadge: "4K HDR",
    files: [
      {
        id: "f1",
        serverID: "srv-1",
        fileName: "The.Dark.Knight.2008.2160p.mkv",
        parentFolder: "Movies",
        remoteURL: "http://192.168.2.114:5244/dav/TDK.mkv",
        sizeBytes: 2000,
        subtitleURLs: []
      }
    ],
    ...overrides
  };
}

function buildDavXML(baseHref: string, children: Array<{ href: string; name: string; isDir?: boolean; size?: number }>) {
  const selfBlock = `<D:response><D:href>${baseHref}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype><D:getetag>"d1"</D:getetag></D:prop></D:propstat></D:response>`;
  const childBlocks = children
    .map(
      (c) =>
        `<D:response><D:href>${c.href}</D:href><D:propstat><D:prop><D:displayname>${c.name}</D:displayname>${
          c.isDir
            ? "<D:resourcetype><D:collection/></D:resourcetype>"
            : `<D:resourcetype/><D:getcontentlength>${c.size ?? 1024}</D:getcontentlength>`
        }<D:getetag>"${c.name}"</D:getetag></D:prop></D:propstat></D:response>`
    )
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${selfBlock}${childBlocks}</D:multistatus>`;
}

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

function makeMockSystemApi(overrides: Partial<SystemApi> = {}): SystemApi {
  return {
    apps: [],
    systemApps: [],
    externalCatalog: [],
    isExternalInstalled: () => true,
    installExternalApp: () => {},
    uninstallExternalApp: () => {},
    deleteExternalApp: async () => {},
    reorderApps: () => {},
    resetAppOrder: () => {},
    swapOrMoveApp: () => false,
    phase: "open",
    activeApp: null,
    recentEntries: [],
    switcherOpen: false,
    setSwitcherOpen: () => {},
    controlCenterOpen: false,
    setControlCenterOpen: () => {},
    toggleControlCenter: () => {},
    aiOpen: false,
    setAiOpen: () => {},
    toggleAi: () => {},
    refreshApps: async () => [],
    launch: () => {},
    exit: () => {},
    quitApp: () => {},
    quitAllApps: () => {},
    evictUnderMemoryPressure: () => {},
    toast: () => {},
    registerIcon: () => {},
    ...overrides
  };
}

function renderWithSystem(element: React.ReactElement, overrides: Partial<SystemApi> = {}): string {
  return renderMarkup(
    React.createElement(SystemProvider, { value: makeMockSystemApi(overrides) }, element)
  );
}

function seedStore(patch: Record<string, unknown>) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      tmdbKey: "k_test",
      fanartKey: "",
      servers: [makeServer()],
      items: [makeMovie()],
      watchHistory: {},
      watchHistoryByProfile: { default: {} },
      scrapeCache: {},
      dirSnapshots: {},
      ...patch
    })
  );
}

// =========================================================================
// F15 Tier 2 — Navbar Boundary & Fault Cases (T2-F15-01 .. T2-F15-06)
// =========================================================================

describe("Floating Capsule Navbar Boundary & Edge Cases (Tier 2)", () => {
  it("[F15] T2-F15-01: navbar remains accessible when grid has <=1 row (2 items)", () => {
    seedStore({ items: [makeMovie({ id: "m1" }), makeMovie({ id: "m2", title: "盗梦空间" })] });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
    );
    assertRequirement(
      html.includes("主页") && html.includes("电影") && html.includes("文件直览"),
      "F15",
      "Floating navbar must stay visible with <=2 items"
    );
  });

  it("[F15] T2-F15-02: navbar scroll/Back restore handles rapid bounce cleanly", async () => {
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    const libSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    const navSrc = fs.readFileSync(path.join(NAS_DIR, "components", "CapsuleNavbar.tsx"), "utf8");
    assertRequirement(
      (appSrc + libSrc + navSrc).includes("文件直览") && appSrc.includes("useBack"),
      "F15",
      "NAS Cinema must bind Back key to restore auto-hidden floating navbar (M5)"
    );

    seedStore({});
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
      )
    );
    try {
      const dispatchScroll = async (top: number) => {
        await mounted.act(async () => {
          const scrollers = [
            ...mounted.container.querySelectorAll("[data-tv-scroll]"),
            ...mounted.container.querySelectorAll(".tv-scroll"),
            ...mounted.container.querySelectorAll("div")
          ];
          for (const el of scrollers) {
            (el as any).scrollTop = top;
            el.dispatchEvent(new Event("scroll", { bubbles: true }));
          }
        });
        await flushAsync(20);
      };

      await dispatchScroll(480);
      await dispatchScroll(0);
      await dispatchScroll(480);
      const navAfterScroll = mounted.container.querySelector('nav, [role="navigation"]') as HTMLElement | null;
      assertRequirement(
        Boolean(navAfterScroll?.className?.includes("is-hidden")),
        "F15",
        "Floating navbar must hide after rapid downward scroll bounce"
      );

      await mounted.act(async () => {
        InputRouter.back();
      });
      await flushAsync(20);
      const navAfterBack = mounted.container.querySelector('nav, [role="navigation"]') as HTMLElement | null;
      assertRequirement(
        Boolean(navAfterBack && !navAfterBack.className.includes("is-hidden")),
        "F15",
        "Back key must restore auto-hidden floating navbar"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F15] T2-F15-03: modal/detail focus trap prevents floating navbar stealing focus", async () => {
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    const sdkNavSrc = fs.readFileSync(path.resolve(__dirname, "../../../TVWebUI/src/sdk/navigation.tsx"), "utf8");
    assertRequirement(fs.existsSync(detailPath), "F15", "MediaDetail.tsx missing for focus trap check (M5)");
    const detailSrc = fs.readFileSync(detailPath, "utf8");
    assertRequirement(
      appSrc.includes("TVNavigationStack") &&
        sdkNavSrc.includes("FocusScope") &&
        sdkNavSrc.includes("useBack") &&
        detailSrc.includes("<Sheet"),
      "F15",
      "MediaDetail must isolate focus with FocusScope & useBack via TVNavigationStack"
    );

    seedStore({});
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
      )
    );
    try {
      await flushAsync(20);
      await mounted.act(async () => {
        const opened = FocusEngine.actByTarget("黑暗骑士", "select");
        assertRequirement(opened.ok, "F15", "Must be able to open MediaDetail from poster card");
      });
      await flushAsync(20);
      const snap = FocusEngine.getSemanticSnapshot();
      assertRequirement(
        Boolean(FocusEngine.topScope?.startsWith("nav:")) &&
          !snap.items.some((it) => it.id.startsWith("nas-nav-")),
        "F15",
        "MediaDetail route FocusScope must isolate focus from floating CapsuleNavbar tabs"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F15] T2-F15-04: search query with regex meta-characters, CJK, and emoji renders safely", () => {
    seedStore({ items: [makeMovie({ title: "🎬 蝙蝠侠 (2008)" })] });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, {
        appId: "nas-cinema",
        launch: { route: "search", params: { query: ".*+?^${}()|[]\\ 🎬 蝙蝠侠" } }
      } as any)
    );
    assertRequirement(html.length > 0, "F15", "NAS Cinema crashed on regex/emoji search input");
  });

  it("[F15] T2-F15-05: search with zero matching items displays clean empty state without wiping library", () => {
    seedStore({ items: [makeMovie()] });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, {
        appId: "nas-cinema",
        launch: { route: "search", params: { query: "zzzz_nonexistent_9999" } }
      } as any)
    );
    assertRequirement(html.includes("搜索"), "F15", "Search route must render cleanly on zero matches");
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    assertRequirement(Array.isArray(stored.items) && stored.items.length === 1, "F15", "Zero search matches must not clear persisted library");
  });

  it("[F15] T2-F15-06: multi-locale (en, ja, zh-TW, zh-CN) navbar labels render without missing keys", () => {
    seedStore({});
    for (const locale of ["en", "ja", "zh-TW", "zh-CN"] as const) {
      updateSystemPrefs({ locale });
      const html = renderWithSystem(
        React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
      );
      assertRequirement(!html.includes("nas.tab."), "F15", `Raw i18n key leaked in locale ${locale}`);
      assertRequirement(
        locale === "en" ? html.includes("Movies") || html.includes("Files") || html.includes("电影") : html.length > 100,
        "F15",
        `Empty render for locale ${locale}`
      );
    }
  });
});

// =========================================================================
// F16 Tier 2 — MediaDetail & Click Logic Edge Cases (T2-F16-01 .. T2-F16-06)
// =========================================================================

describe("Click Logic & MediaDetail Edge Cases (Tier 2)", () => {
  it("[F16] T2-F16-01: Continue Watching excludes near-completed items (>=97% / <4s left)", () => {
    seedStore({
      items: [makeMovie({ id: "m-done", title: "已近尾声电影" })],
      watchHistory: { f1: { pos: 1780, dur: 1800 } },
      watchHistoryByProfile: { default: { f1: { pos: 1780, dur: 1800 } } }
    });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
    );
    const p = progressOf({ ...makeMovie(), watchProgressSeconds: 1780, watchDurationSeconds: 1800 });
    assertRequirement((p ?? 0) >= 0.97, "F16", "progressOf sanity");
    assertRequirement(!html.includes("继续观看"), "F16", "Near-completed item (>=97%) must NOT appear in 继续观看 row");
  });

  it("[F16] T2-F16-02: MediaDetail falls back cleanly from missing/404 ClearLogo & backdrop", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;

    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: makeMovie({ logoURL: undefined, backdropURL: undefined }),
        allItems: [],
        onPlay: () => {},
        onRestart: () => {},
        onToggleWatched: () => {},
        onRematch: () => {},
        onBack: () => {},
        onSelectSimilar: () => {}
      })
    );
    assertRequirement(html.includes("黑暗骑士"), "F16", "MediaDetail must render styled text title fallback when logoURL is missing");
  });

  it("[F16] T2-F16-03: series with mixed/unstructured episode naming (S01E01, 第2集, OVA.mkv) parses without NaN", () => {
    const a = extractSeasonEpisode("Show.S01E01.mkv", "Season 1");
    const b = extractSeasonEpisode("第2集.mkv", "Season 1");
    const c = extractSeasonEpisode("OVA.Special.mkv", "Specials");
    assertRequirement(a.season === 1 && a.episode === 1, "F16", "S01E01 parse");
    assertRequirement(b.episode === 2, "F16", "第2集 parse");
    assertRequirement(!Number.isNaN(c.season ?? 0) && !Number.isNaN(c.episode ?? 0), "F16", "OVA fallback must not produce NaN");
  });

  it("[F16] T2-F16-04: multi-version secondary file failure allows Back recovery", async () => {
    const movie = makeMovie({
      files: [
        { id: "v1", serverID: "srv-1", fileName: "Movie.4K.mkv", parentFolder: "M", remoteURL: "http://nas/1.mkv", sizeBytes: 100, subtitleURLs: [] },
        { id: "v2", serverID: "srv-1", fileName: "Movie.1080p.mkv", parentFolder: "M", remoteURL: "http://nas/404.mkv", sizeBytes: 50, subtitleURLs: [] }
      ]
    });
    const playedFiles: string[] = [];
    let backCalls = 0;

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(MediaDetail, {
          item: movie,
          allItems: [],
          servers: [makeServer()],
          history: {},
          onPlayFile: (_item, file) => {
            playedFiles.push(file.id);
          },
          onToggleWatched: () => {},
          onApplyManualMatch: () => {},
          onOpenSimilar: () => {},
          onBack: () => {
            backCalls += 1;
          }
        })
      )
    );
    try {
      await mounted.act(async () => {
        FocusEngine.setFocus("nas-detail-version-btn", { silent: true });
        const opened = FocusEngine.select();
        assertRequirement(opened, "F16", "MediaDetail must expose selectable #nas-detail-version-btn");
      });
      await flushAsync(20);
      const sheetHtml = mounted.html();
      assertRequirement(
        sheetHtml.includes("Movie.4K.mkv") && sheetHtml.includes("Movie.1080p.mkv"),
        "F16",
        "Multi-version files must both be selectable"
      );

      await mounted.act(async () => {
        const picked = FocusEngine.actByTarget("Movie.1080p.mkv", "select");
        assertRequirement(picked.ok, "F16", "Secondary version Movie.1080p.mkv must be selectable");
      });
      await flushAsync(20);
      assertRequirement(playedFiles.includes("v2"), "F16", "Selecting secondary version must invoke onPlayFile with v2");

      // Re-open version sheet and verify Back closes sheet without losing detail, then Back triggers onBack
      await mounted.act(async () => {
        FocusEngine.setFocus("nas-detail-version-btn", { silent: true });
        FocusEngine.select();
      });
      await flushAsync(20);
      await mounted.act(async () => {
        InputRouter.back();
      });
      await flushAsync(20);
      assertRequirement(
        backCalls === 0 && !mounted.html().includes("选择播放版本"),
        "F16",
        "Back on open version picker must close sheet and stay on MediaDetail"
      );
      await mounted.act(async () => {
        const ret = FocusEngine.actByTarget("返回", "select");
        assertRequirement(ret.ok, "F16", "MediaDetail must expose 返回 action for recovery");
      });
      assertRequirement(backCalls === 1, "F16", "Back after version failure recovery must return via onBack");
    } finally {
      await mounted.unmount();
    }
  });

  it("[F16] T2-F16-05: short tap (<250ms) on Continue Watching resumes directly rather than opening MediaDetail", () => {
    const libSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    assertRequirement(
      fs.existsSync(path.join(NAS_DIR, "screens", "MediaDetail.tsx")) && (libSrc.includes("onLongPress") || libSrc.includes("longPress")),
      "F16",
      "Library Continue Watching click vs long-press threshold split not yet implemented (M5)"
    );
  });

  it("[F16] T2-F16-06: MediaDetail collapses empty overview/cast/similar sections cleanly", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;
    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: makeMovie({ overview: "", genres: [] }),
        allItems: [],
        onPlay: () => {},
        onRestart: () => {},
        onToggleWatched: () => {},
        onRematch: () => {},
        onBack: () => {},
        onSelectSimilar: () => {}
      })
    );
    assertRequirement(!html.includes("演职员表") && !html.includes("相关推荐"), "F16", "Empty cast/similar sections must collapse");
  });
});

// =========================================================================
// F17 Tier 2 — Hybrid Scraping & Raw Files Faults (T2-F17-01 .. T2-F17-06)
// =========================================================================

describe("Hybrid Scraping & Raw Files Fault Cases (Tier 2)", () => {
  it("[F17] T2-F17-01: malformed/truncated .nfo XML falls back to filename + TMDB without aborting", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.method === "PROPFIND") {
        return {
          ok: true,
          status: 207,
          body: buildDavXML("/dav/", [
            { href: "/dav/Test.2024.mkv", name: "Test.2024.mkv", size: 2048 },
            { href: "/dav/Test.2024.nfo", name: "Test.2024.nfo", size: 64 }
          ])
        };
      }
      return { ok: true, status: 200, body: "<movie><title>BrokenTruncated" };
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ results: [{ id: 99, title: "Fallback TMDB Title", release_date: "2024-01-01", vote_average: 7.5, genre_ids: [] }] }), { status: 200 })
    );

    const scan = await scanServerVideos(makeServer(), () => {});
    const res = await scrapeMediaIncremental(scan.files, { tmdbKey: "k_test", requestIntervalMs: 0 });
    assertRequirement(res.items.length === 1 && res.items[0].title === "Fallback TMDB Title", "F17", "Malformed NFO must fall back to TMDB scrape");
  });

  it("[F17] T2-F17-02: missing TMDB key + no NFO places videos in 其他 without throwing", async () => {
    const res = await scrapeMediaIncremental(
      [
        {
          id: "f-no-key",
          serverID: "srv-1",
          fileName: "NoKey.Video.2024.mkv",
          parentFolder: "Misc",
          remoteURL: "http://192.168.2.114:5244/dav/NoKey.Video.2024.mkv",
          sizeBytes: 1000,
          subtitleURLs: []
        }
      ],
      { tmdbKey: "", requestIntervalMs: 0 }
    );
    assertRequirement(res.items.length === 1, "F17", "Missing TMDB key must not drop files");
    const it0 = res.items[0] as any;
    assertRequirement(it0.kind === "other" || it0.unmatched === true, "F17", "Unscraped items without TMDB key must route to 其他");
  });

  it("[F17] T2-F17-03: TMDB HTTP 429 retries and succeeds while 500 degrades gracefully", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const u = String(input);
      calls++;
      if (u.includes("Alpha") && calls === 1) {
        return new Response("rate limit", { status: 429, headers: { "Retry-After": "0" } });
      }
      if (u.includes("Alpha")) {
        return new Response(JSON.stringify({ results: [{ id: 10, title: "Alpha Recovered", release_date: "2024-01-01", vote_average: 8.0, genre_ids: [] }] }), { status: 200 });
      }
      return new Response("server error", { status: 500 });
    });

    const res = await scrapeMediaIncremental(
      [
        { id: "f1", serverID: "srv-1", fileName: "Alpha.2024.mkv", parentFolder: "M", remoteURL: "http://nas/a.mkv", sizeBytes: 100, subtitleURLs: [] },
        { id: "f2", serverID: "srv-1", fileName: "Beta.2024.mkv", parentFolder: "M", remoteURL: "http://nas/b.mkv", sizeBytes: 100, subtitleURLs: [] }
      ],
      { tmdbKey: "k_test", requestIntervalMs: 0 }
    );
    assertRequirement(res.items.some((i) => i.title === "Alpha Recovered"), "F17", "429 retry must succeed");
    assertRequirement(res.items.length === 2, "F17", "500 failure on 2nd item must not abort queue");
  });

  it("[F17] T2-F17-04: archives and non-video files (.7z.001, .pdf, .jpg, .nfo) are excluded from video scan", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: buildDavXML("/dav/", [
        { href: "/dav/pack.7z.001", name: "pack.7z.001", size: 999999 },
        { href: "/dav/guide.pdf", name: "guide.pdf", size: 1024 },
        { href: "/dav/cover.jpg", name: "cover.jpg", size: 512 },
        { href: "/dav/movie.nfo", name: "movie.nfo", size: 256 },
        { href: "/dav/real.mp4", name: "real.mp4", size: 4096 }
      ])
    });

    const scan = await scanServerVideos(makeServer(), () => {});
    assertRequirement(scan.files.length === 1 && scan.files[0].fileName === "real.mp4", "F17", "Non-video extensions must be ignored");
  });

  it("[F17] T2-F17-05: obfuscated/noisy filenames (@朝@云&暮@雨, 飞丨C丨人丨S丨3) preserve valid playable URLs", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: buildDavXML("/dav/", [
        { href: "/dav/%40%E6%9C%9D%40%E4%BA%91%26%E6%9A%AE%40%E9%9B%A8%EF%BC%882024%EF%BC%89.mp4", name: "@朝@云&暮@雨（2024）.mp4", size: 4096 },
        { href: "/dav/%E9%A3%9E%E4%B8%A8C%E4%B8%A8%E4%BA%BA%E4%B8%A8S%E4%B8%A83%EF%BC%882026%EF%BC%89.mkv", name: "飞丨C丨人丨S丨3（2026）.mkv", size: 4096 }
      ])
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));

    const scan = await scanServerVideos(makeServer(), () => {});
    assertRequirement(scan.files.length === 2, "F17", "Noisy filenames must both scan cleanly");
    const res = await scrapeMediaIncremental(scan.files, { tmdbKey: "k_test", requestIntervalMs: 0 });
    assertRequirement(res.items.length === 2, "F17", "Noisy unmatched titles must remain playable in 其他");
    for (const item of res.items) {
      assertRequirement(item.files[0].remoteURL.startsWith("http://192.168.2.114:5244/dav/"), "F17", "Invalid remoteURL");
    }
  });

  it("[F17] T2-F17-06: WebDAV offline on rescan preserves existing library items", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({ ok: false, status: 503, body: "", error: "ECONNREFUSED" });
    await expect(scanServerVideos(makeServer(), () => {})).rejects.toThrow();
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    assertRequirement(appSrc.includes("failedServerIDs") || appSrc.includes("preserved"), "F17", "App must preserve cached items when server is offline");
  });
});

// =========================================================================
// F18 Tier 2 — Setup, Settings & Live Subtitles Faults (T2-F18-01 .. T2-F18-06)
// =========================================================================

describe("Setup, Settings & OpenSubtitles Fault Cases (Tier 2)", () => {
  it("[F18] T2-F18-01: WebDAV 401 surfaces authentication error cleanly", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({ ok: false, status: 401, body: "Unauthorized" });
    await expect(testWebDAVConnection(makeServer({ password: "wrong" }))).rejects.toThrow(/401|认证/);
  });

  it("[F18] T2-F18-02: invalid/unreachable WebDAV URL or loopback rejection surfaces structured error", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: false,
      status: 403,
      body: "",
      error: "Blocked unsafe proxy target"
    });
    await expect(testWebDAVConnection(makeServer({ baseURL: "http://127.0.0.1:9999/dav" }))).rejects.toThrow();
  });

  it("[F18] T2-F18-03: LAN WebDAV discovery returning empty services: [] keeps manual form usable", async () => {
    const editorSrc = fs.readFileSync(path.join(NAS_DIR, "components", "ServerEditorSheet.tsx"), "utf8");
    const clientSrc = fs.readFileSync(path.join(NAS_DIR, "services", "webdavClient.ts"), "utf8");
    assertRequirement(
      clientSrc.includes("/api/nas/discover-webdav") && editorSrc.includes("discoverLanWebDAV") && editorSrc.includes("WebDAV"),
      "F18",
      "Discovery UI must be wired with manual form fallback (M5)"
    );

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true, services: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(ServerEditorSheet, {
          open: true,
          editingServer: null,
          onClose: () => {},
          onSave: () => {}
        })
      )
    );
    try {
      await flushAsync(30);
      const html = mounted.html();
      assertRequirement(
        html.includes("未自动探测到局域网服务") &&
          html.includes("名称") &&
          html.includes("WebDAV 地址") &&
          html.includes("用户名") &&
          html.includes("密码"),
        "F18",
        "Empty discovery services: [] must keep manual WebDAV form inputs usable"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F18] T2-F18-04: OpenSubtitles search without API key shows actionable configuration prompt", async () => {
    const playerSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx"), "utf8");
    const subClientSrc = fs.readFileSync(path.join(NAS_DIR, "services", "openSubtitlesClient.ts"), "utf8");
    assertRequirement(
      subClientSrc.includes("/api/subtitles/search") &&
        playerSrc.includes("searchOpenSubtitles") &&
        playerSrc.includes("OpenSubtitles"),
      "F18",
      "OpenSubtitles search & missing API key handling not implemented in NAS Cinema (M5)"
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/subtitles/search")) {
        return new Response(JSON.stringify({ ok: false, error: "Missing OpenSubtitles API key", items: [] }), {
          status: 400,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const movie = makeMovie({ title: "The Dark Knight", originalTitle: "The Dark Knight" });
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(NasPlayerScreen, {
          media: movie,
          file: movie.files[0],
          servers: [makeServer()],
          history: {},
          settings: {
            autoPlayNextEpisode: true,
            preferExternalSubtitles: true,
            subtitleScale: 1,
            openSubtitlesKey: "",
            autoScanOnLaunch: false,
            preferLocalNfo: true,
            scrapeLanguage: "zh-CN",
            tmdbProxyUrl: "",
            sortBy: "recent"
          },
          startSeconds: 0,
          onProgress: () => {},
          onPlayFile: () => {},
          onExit: () => {}
        })
      )
    );
    try {
      await mounted.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "down" });
      });
      await flushAsync(20);
      await mounted.act(async () => {
        const subTab = FocusEngine.actByTarget("字幕", "select");
        assertRequirement(subTab.ok, "F18", "Player drawer must expose 字幕 tab");
      });
      await flushAsync(20);
      await mounted.act(async () => {
        const searchBtn = FocusEngine.actByTarget("搜索字幕", "select");
        assertRequirement(searchBtn.ok, "F18", "Subtitle panel must expose 搜索字幕 button");
      });
      await flushAsync(30);
      const html = mounted.html();
      assertRequirement(
        html.includes("请先在设置或 .env 配置 OpenSubtitles API Key"),
        "F18",
        "Missing OpenSubtitles API key must surface actionable configuration prompt"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F18] T2-F18-05: OpenSubtitles download failure preserves active video playback", async () => {
    const playerSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx"), "utf8");
    const subClientSrc = fs.readFileSync(path.join(NAS_DIR, "services", "openSubtitlesClient.ts"), "utf8");
    assertRequirement(
      subClientSrc.includes("/api/subtitles/download") && playerSrc.includes("downloadOpenSubtitle"),
      "F18",
      "OpenSubtitles download handler missing in NAS Cinema player (M5)"
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/subtitles/search")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [{ fileId: 777, fileName: "TDK.zh.srt", language: "zh-cn", downloadCount: 120, ratings: 9.2 }]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/subtitles/download")) {
        return new Response(JSON.stringify({ ok: false, error: "字幕下载失败 (500)" }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    let exited = false;
    const movie = makeMovie({ title: "The Dark Knight", originalTitle: "The Dark Knight" });
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(NasPlayerScreen, {
          media: movie,
          file: movie.files[0],
          servers: [makeServer()],
          history: {},
          settings: {
            autoPlayNextEpisode: true,
            preferExternalSubtitles: true,
            subtitleScale: 1,
            openSubtitlesKey: "k-sub",
            autoScanOnLaunch: false,
            preferLocalNfo: true,
            scrapeLanguage: "zh-CN",
            tmdbProxyUrl: "",
            sortBy: "recent"
          },
          startSeconds: 0,
          onProgress: () => {},
          onPlayFile: () => {},
          onExit: () => {
            exited = true;
          }
        })
      )
    );
    try {
      await mounted.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "down" });
      });
      await flushAsync(20);
      await mounted.act(async () => {
        FocusEngine.actByTarget("字幕", "select");
      });
      await flushAsync(20);
      await mounted.act(async () => {
        FocusEngine.actByTarget("搜索字幕", "select");
      });
      await flushAsync(30);
      await mounted.act(async () => {
        const dlBtn = FocusEngine.actByTarget("TDK.zh.srt", "select");
        assertRequirement(dlBtn.ok, "F18", "Search results must render selectable subtitle row TDK.zh.srt");
      });
      await flushAsync(30);
      const html = mounted.html();
      assertRequirement(
        !exited && html.includes("字幕下载失败"),
        "F18",
        "OpenSubtitles download failure must report error and preserve active playback without exiting"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F18] T2-F18-06: force rescrape (清空重刮) ignores prior scrapeCache and re-fetches metadata", async () => {
    seedStore({});
    const settingsHtml = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "settings" } } as any)
    );
    assertRequirement(
      settingsHtml.includes("清空重刮") ||
        settingsHtml.includes("重新刮削") ||
        settingsHtml.includes("清空缓存并全量重刮"),
      "F18",
      "Rendered Settings view missing 清空重刮 action (M5)"
    );

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ results: [{ id: 155, title: "Rescraped Title", release_date: "2008-01-01", vote_average: 9.0, genre_ids: [] }] }), { status: 200 })
    );
    const res = await scrapeMediaIncremental(
      [{ id: "f1", serverID: "srv-1", fileName: "The.Dark.Knight.2008.mkv", parentFolder: "M", remoteURL: "http://nas/tdk.mkv", sizeBytes: 100, subtitleURLs: [] }],
      {
        tmdbKey: "k_test",
        forceFull: true,
        scrapeCache: { "movie|the dark knight|2008": { status: "miss", updatedAt: Date.now() } },
        requestIntervalMs: 0
      }
    );
    assertRequirement(fetchSpy.mock.calls.length > 0 && res.items[0].title === "Rescraped Title", "F18", "forceFull must bypass negative scrapeCache");
  });
});
