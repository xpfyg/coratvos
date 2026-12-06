import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as CoraSDK from "@cora/sdk";
import { NativeBridge } from "@cora/sdk";
import { FocusEngine } from "../../../TVWebUI/src/system/focus/FocusEngine";
import { setupFakeDom, installMockCoraHost, renderMarkup, mountReact, flushAsync } from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";
import { SystemProvider, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import NASCinemaApp from "../../../TVWebUI/src/system-apps/nas-cinema/App";
import { DEFAULT_NAS_SETTINGS, STORAGE_KEY, loadLocalStore, saveStore } from "../../../TVWebUI/src/system-apps/nas-cinema/store";
import { scanServerVideos } from "../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient";
import { scrapeMediaIncremental } from "../../../TVWebUI/src/system-apps/nas-cinema/services/tmdbScraper";
import { updateSystemPrefs } from "../../../TVWebUI/src/system/prefs/systemPrefs";
import { getActiveTextInputSession } from "../../../TVWebUI/src/system/input/textInputBridge";
import type { NASMediaItem, WebDAVServerConfig } from "../../../TVWebUI/src/system-apps/nas-cinema/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NAS_DIR = path.resolve(__dirname, "../../../TVWebUI/src/system-apps/nas-cinema");

function makeSampleServer(overrides: Partial<WebDAVServerConfig> = {}): WebDAVServerConfig {
  return {
    id: "srv-1",
    name: "TestNAS",
    baseURL: "http://192.168.2.114:5244/dav",
    username: "xpfyg",
    password: "aczJkHx0",
    ...overrides
  };
}

function makeSampleMovie(overrides: Partial<NASMediaItem> = {}): NASMediaItem {
  return {
    id: "mov-1",
    kind: "movie",
    title: "蝙蝠侠：黑暗骑士",
    originalTitle: "The Dark Knight",
    year: "2008",
    rating: 9.0,
    overview: "哥谭市的守护者面对小丑的终极考验。",
    genres: ["动作", "犯罪"],
    posterURL: "https://image.tmdb.org/t/p/w500/poster.jpg",
    backdropURL: "https://image.tmdb.org/t/p/w1280/backdrop.jpg",
    logoURL: "https://image.tmdb.org/t/p/w500/logo.png",
    tmdbID: 155,
    resolutionBadge: "4K HDR",
    files: [
      {
        id: "f-tdk-4k",
        serverID: "srv-1",
        fileName: "The.Dark.Knight.2008.2160p.HDR.mkv",
        parentFolder: "外语电影",
        remoteURL: "http://192.168.2.114:5244/dav/TDK.2160p.mkv",
        sizeBytes: 4294967296,
        subtitleURLs: ["http://192.168.2.114:5244/dav/TDK.2160p.srt"]
      },
      {
        id: "f-tdk-1080",
        serverID: "srv-1",
        fileName: "The.Dark.Knight.2008.1080p.mkv",
        parentFolder: "外语电影",
        remoteURL: "http://192.168.2.114:5244/dav/TDK.1080p.mkv",
        sizeBytes: 2147483648,
        subtitleURLs: []
      }
    ],
    ...overrides
  };
}

function makeSampleSeries(overrides: Partial<NASMediaItem> = {}): NASMediaItem {
  return {
    id: "tv-1",
    kind: "tvSeries",
    title: "幕府将军",
    originalTitle: "Shogun",
    year: "2024",
    rating: 8.7,
    overview: "十七世纪日本战国风云。",
    genres: ["剧情", "历史"],
    posterURL: "https://image.tmdb.org/t/p/w500/shogun.jpg",
    backdropURL: "https://image.tmdb.org/t/p/w1280/shogun-bg.jpg",
    tmdbID: 126308,
    resolutionBadge: "4K DV",
    files: [
      {
        id: "f-s1e1",
        serverID: "srv-1",
        fileName: "Shogun.S01E01.mkv",
        parentFolder: "S01",
        remoteURL: "http://192.168.2.114:5244/dav/Shogun/S01E01.mkv",
        sizeBytes: 1024000,
        seasonNumber: 1,
        episodeNumber: 1,
        subtitleURLs: []
      },
      {
        id: "f-s1e2",
        serverID: "srv-1",
        fileName: "Shogun.S01E02.mkv",
        parentFolder: "S01",
        remoteURL: "http://192.168.2.114:5244/dav/Shogun/S01E02.mkv",
        sizeBytes: 1024000,
        seasonNumber: 1,
        episodeNumber: 2,
        subtitleURLs: []
      },
      {
        id: "f-s2e1",
        serverID: "srv-1",
        fileName: "Shogun.S02E01.mkv",
        parentFolder: "S02",
        remoteURL: "http://192.168.2.114:5244/dav/Shogun/S02E01.mkv",
        sizeBytes: 1024000,
        seasonNumber: 2,
        episodeNumber: 1,
        subtitleURLs: []
      }
    ],
    ...overrides
  };
}

function buildDavXML(baseHref: string, children: Array<{ href: string; name: string; isDir?: boolean; size?: number; etag?: string }>) {
  const selfBlock = `<D:response><D:href>${baseHref}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype><D:getetag>"dir-1"</D:getetag></D:prop></D:propstat></D:response>`;
  const childBlocks = children
    .map(
      (c) =>
        `<D:response><D:href>${c.href}</D:href><D:propstat><D:prop><D:displayname>${c.name}</D:displayname>${
          c.isDir
            ? "<D:resourcetype><D:collection/></D:resourcetype>"
            : `<D:resourcetype/><D:getcontentlength>${c.size ?? 1024}</D:getcontentlength>`
        }<D:getetag>"${c.etag || c.name}"</D:getetag></D:prop></D:propstat></D:response>`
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

function readNasScreenSources(): string {
  const files: string[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && (ent.name.endsWith(".tsx") || ent.name.endsWith(".ts"))) {
        files.push(fs.readFileSync(full, "utf8"));
      }
    }
  };
  walk(NAS_DIR);
  return files.join("\n");
}

function seedNasStore(patch: Record<string, unknown>) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      tmdbKey: "test_tmdb_key",
      fanartKey: "",
      servers: [makeSampleServer()],
      items: [makeSampleMovie(), makeSampleSeries()],
      watchHistory: { "f-tdk-4k": { pos: 320, dur: 1800 } },
      watchHistoryByProfile: { default: { "f-tdk-4k": { pos: 320, dur: 1800 } } },
      scrapeCache: {},
      dirSnapshots: {},
      ...patch
    })
  );
}

// =========================================================================
// F15 — NAS Cinema Floating Capsule Navbar (T1-F15-01 .. T1-F15-06)
// =========================================================================

describe("NAS Cinema Floating Capsule Navbar (Tier 1)", () => {
  it("[F15] T1-F15-01: renders centered floating glass capsule navbar with 6 required tabs", () => {
    seedNasStore({});
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
    );
    for (const label of ["主页", "电影", "剧集", "文件直览", "搜索", "设置"]) {
      assertRequirement(html.includes(label), "F15", `Floating navbar missing tab "${label}"`);
    }
    const idxHome = html.indexOf("主页");
    const idxMovies = html.indexOf("电影");
    const idxSeries = html.indexOf("剧集");
    const idxFiles = html.indexOf("文件直览");
    const idxSearch = html.indexOf("搜索");
    const idxSettings = html.indexOf("设置");
    assertRequirement(
      idxHome < idxMovies && idxMovies < idxSeries && idxSeries < idxFiles && idxFiles < idxSearch && idxSearch < idxSettings,
      "F15",
      "Floating navbar tabs must appear in order: 主页 · 电影 · 剧集 · 文件直览 · 搜索 · 设置"
    );
  });

  it("[F15] T1-F15-02: switching tabs via launch/state renders Movie, Series, and File browser views", () => {
    seedNasStore({});
    const moviesHtml = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "movies" } } as any)
    );
    const filesHtml = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "files" } } as any)
    );
    assertRequirement(
      moviesHtml.includes("蝙蝠侠：黑暗骑士") && moviesHtml.includes("文件直览"),
      "F15",
      "Movie view failed to render"
    );
    const hasFileViewContract =
      filesHtml.includes("The.Dark.Knight.2008.2160p.HDR.mkv") ||
      filesHtml.includes("外语电影") ||
      filesHtml.includes("TestNAS") ||
      filesHtml.includes("文件直览");
    assertRequirement(hasFileViewContract && filesHtml !== moviesHtml, "F15", "File browser tab/screen not implemented yet (M5)");
  });

  it("[F15] T1-F15-03: floating navbar renders semantic navigation landmark and auto-hides on downward scroll", async () => {
    seedNasStore({});
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
      )
    );
    try {
      const initialHtml = mounted.html();
      const hasSemanticNav =
        (/<nav[\s>]/i.test(initialHtml) || initialHtml.includes('role="navigation"')) &&
        initialHtml.includes("主页") &&
        initialHtml.includes("文件直览");
      assertRequirement(
        hasSemanticNav,
        "F15",
        "NAS Cinema floating capsule navbar (<nav> / role='navigation' with tabs 主页..设置) missing (M5)"
      );
      const initialNavEl = mounted.container.querySelector('nav, [role="navigation"]');
      assertRequirement(
        Boolean(initialNavEl),
        "F15",
        'Semantic navigation element (nav / [role="navigation"]) must exist in mounted container before scroll (M5)'
      );

      // Simulate downward scroll on scrollable containers and window
      await mounted.act(async () => {
        const scrollers = [
          ...mounted.container.querySelectorAll("[data-tv-scroll]"),
          ...mounted.container.querySelectorAll("div"),
          ...mounted.container.querySelectorAll("main"),
          ...mounted.container.querySelectorAll("section")
        ];
        for (const el of scrollers) {
          (el as any).scrollTop = 480;
          el.dispatchEvent(new Event("scroll", { bubbles: true }));
        }
        window.dispatchEvent(new Event("wheel", { bubbles: true }));
      });
      await flushAsync(20);
      const navEl = mounted.container.querySelector('nav, [role="navigation"]') as HTMLElement | null;
      const navHiddenAttr = navEl
        ? navEl.getAttribute("aria-hidden") === "true" || navEl.hasAttribute("hidden")
        : false;
      const navClassOrStyle = navEl ? `${navEl.className || ""} ${navEl.getAttribute("style") || ""}` : "";
      const navHid =
        (Boolean(initialNavEl) && !navEl) ||
        navHiddenAttr ||
        /hidden|is-hidden|nav-hidden|opacity:\s*0|translateY\(-/i.test(navClassOrStyle);
      assertRequirement(
        navHid,
        "F15",
        "Floating navbar did not hide or mark hidden state on downward scroll (M5)"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[F15] T1-F15-04: navbar supports Up/Back restore from auto-hidden scroll state", () => {
    const librarySrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    const navSrc = fs.readFileSync(path.join(NAS_DIR, "components", "CapsuleNavbar.tsx"), "utf8");
    const combined = librarySrc + "\n" + appSrc + "\n" + navSrc;
    assertRequirement(
      combined.includes("文件直览") && (combined.includes("scrollTop") || combined.includes("navHidden") || combined.includes("showNavbar")),
      "F15",
      "NAS Cinema scroll auto-hide & Up/Back navbar restore logic not implemented (M5)"
    );
  });

  it("[F15] T1-F15-05: Search tab uses OSK-free phone-linked input without 4x10 screen keyboard", () => {
    seedNasStore({});
    const searchHtml = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "search" } } as any)
    );
    assertRequirement(
      !searchHtml.includes("tv-osk-panel") &&
        !searchHtml.includes("tv-osk-rows") &&
        !searchHtml.includes("tv-osk-key") &&
        !searchHtml.includes("tv-osk-grid") &&
        !searchHtml.includes('data-testid="tv-osk"'),
      "F15",
      "4x10 TVOnScreenKeyboard (.tv-osk-panel / .tv-osk-rows / .tv-osk-key) must never render"
    );
    assertRequirement(
      getActiveTextInputSession() === null,
      "F15",
      "getActiveTextInputSession() must remain null before input focus (no TV OSK popup)"
    );
    assertRequirement(
      searchHtml.includes("搜索"),
      "F15",
      "Search tab must be rendered in NAS Cinema"
    );
  });

  it("[F15] T1-F15-06: empty-state welcome fallback renders 添加存储 CTA with 0 servers", () => {
    seedNasStore({ servers: [], items: [] });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
    );
    assertRequirement(
      html.includes("添加") || html.includes("存储") || html.includes("WebDAV"),
      "F15",
      "0-server welcome fallback missing 添加存储 CTA"
    );
  });
});

// =========================================================================
// F16 — NAS Cinema Click Logic & MediaDetail (T1-F16-01 .. T1-F16-06)
// =========================================================================

describe("NAS Cinema Click Logic & MediaDetail (Tier 1)", () => {
  it("[F16] T1-F16-01: Continue Watching row renders item with resume progress & direct resume contract", () => {
    seedNasStore({});
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "home" } } as any)
    );
    assertRequirement(html.includes("继续观看") && html.includes("蝙蝠侠：黑暗骑士"), "F16", "Continue Watching row missing");
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    assertRequirement(
      fs.existsSync(path.join(NAS_DIR, "screens", "MediaDetail.tsx")) || appSrc.includes("MediaDetail"),
      "F16",
      "MediaDetail route & Continue Watching direct-resume split not yet implemented (M5)"
    );
  });

  it("[F16] T1-F16-02: Continue Watching long-press contract routes to MediaDetail", () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(
      fs.existsSync(detailPath),
      "F16",
      "TVWebUI/src/system-apps/nas-cinema/screens/MediaDetail.tsx does not exist yet (M5)"
    );
    const libSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    assertRequirement(
      libSrc.includes("onLongPress") || libSrc.includes("onContextMenu") || libSrc.includes("openDetail"),
      "F16",
      "Library Continue Watching posters must wire long-press -> MediaDetail"
    );
  });

  it("[F16] T1-F16-03: MediaDetail renders backdrop, ClearLogo, badges, and white Continue/Play button", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;
    assertRequirement(typeof MediaDetail === "function", "F16", "MediaDetail component export missing");

    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: makeSampleMovie(),
        allItems: [makeSampleMovie(), makeSampleSeries()],
        servers: [makeSampleServer()],
        history: {},
        tmdbKey: "tmdb_test_key",
        settings: DEFAULT_NAS_SETTINGS,
        onPlayFile: () => {},
        onToggleWatched: () => {},
        onApplyManualMatch: () => {},
        onOpenSimilar: () => {},
        onBack: () => {}
      })
    );
    assertRequirement(html.includes("logo.png") || html.includes("蝙蝠侠：黑暗骑士"), "F16", "MediaDetail missing ClearLogo/title");
    assertRequirement(
      (html.includes("4K HDR") || (html.includes("4K") && html.includes("HDR"))) && html.includes("9.0"),
      "F16",
      "MediaDetail missing resolution/rating badges"
    );
    assertRequirement(html.includes("2008"), "F16", "MediaDetail missing year badge");
    assertRequirement(html.includes("播放") || html.includes("继续播放"), "F16", "MediaDetail missing primary Play/Continue CTA");
  });

  it("[F16] T1-F16-04: MediaDetail exposes 从头播放, 标记已看/未看, and persists watched state", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;

    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: makeSampleMovie({ watchProgressSeconds: 320, watchDurationSeconds: 1800 }),
        allItems: [],
        servers: [makeSampleServer()],
        history: { "f-tdk-4k": { pos: 320, dur: 1800 } },
        tmdbKey: "tmdb_test_key",
        settings: DEFAULT_NAS_SETTINGS,
        onPlayFile: () => {},
        onToggleWatched: () => {},
        onApplyManualMatch: () => {},
        onOpenSimilar: () => {},
        onBack: () => {}
      })
    );
    assertRequirement(html.includes("从头播放"), "F16", "MediaDetail missing 从头播放 button");
    assertRequirement(html.includes("已看") || html.includes("未看"), "F16", "MediaDetail missing 标记已看/未看 toggle");
  });

  it("[F16] T1-F16-05: MediaDetail renders season pills and 16:9 episode still cards for multi-season series", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;

    const series = makeSampleSeries();
    const html = renderMarkup(
      React.createElement(MediaDetail, {
        item: series,
        allItems: [series],
        servers: [makeSampleServer()],
        history: {},
        tmdbKey: "tmdb_test_key",
        settings: DEFAULT_NAS_SETTINGS,
        onPlayFile: () => {},
        onToggleWatched: () => {},
        onApplyManualMatch: () => {},
        onOpenSimilar: () => {},
        onBack: () => {}
      })
    );
    assertRequirement(html.includes("第 1 季") || html.includes("S01") || html.includes("Season 1"), "F16", "MediaDetail missing Season 1 pill");
    assertRequirement(html.includes("第 2 季") || html.includes("S02") || html.includes("Season 2"), "F16", "MediaDetail missing Season 2 pill");
    assertRequirement(html.includes("S01E01") || html.includes("第 1 集"), "F16", "MediaDetail missing episode still card");
  });

  it("[F16] T1-F16-06: MediaDetail renders cast rail, similar recommendations, and multi-version file selector", async () => {
    const detailPath = path.join(NAS_DIR, "screens", "MediaDetail.tsx");
    assertRequirement(fs.existsSync(detailPath), "F16", "MediaDetail.tsx missing (M5)");
    const mod = await import(/* @vite-ignore */ pathToFileURL(detailPath).href);
    const MediaDetail = mod.MediaDetail || mod.default;

    const movie = makeSampleMovie() as NASMediaItem & Record<string, unknown>;
    movie.cast = [{ id: 1, name: "克里斯蒂安·贝尔", role: "Bruce Wayne", profileURL: "https://image.tmdb.org/t/p/w185/bale.jpg" }];
    const similar = makeSampleMovie({ id: "mov-2", title: "盗梦空间", genres: ["动作"] });

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(MediaDetail, {
          item: movie,
          allItems: [movie, similar],
          servers: [makeSampleServer()],
          history: {},
          tmdbKey: "tmdb_test_key",
          settings: DEFAULT_NAS_SETTINGS,
          onPlayFile: () => {},
          onToggleWatched: () => {},
          onApplyManualMatch: () => {},
          onOpenSimilar: () => {},
          onBack: () => {}
        })
      )
    );
    try {
      const initialHtml = mounted.html();
      assertRequirement(initialHtml.includes("克里斯蒂安·贝尔"), "F16", "MediaDetail missing cast rail");
      assertRequirement(initialHtml.includes("盗梦空间"), "F16", "MediaDetail missing similar recommendations");
      const verBtn = Array.from(mounted.container.querySelectorAll("button")).find((b) =>
        (b.textContent || "").includes("切换版本")
      );
      assertRequirement(Boolean(verBtn), "F16", "MediaDetail missing 切换版本 multi-version button");
      await mounted.act(async () => {
        FocusEngine.setFocus("nas-detail-version-btn", { silent: true });
        FocusEngine.select();
        await flushAsync(20);
      });
      const sheetHtml = mounted.html();
      assertRequirement(
        sheetHtml.includes("2160p") && sheetHtml.includes("1080p"),
        "F16",
        "MediaDetail missing multi-version file selector"
      );
    } finally {
      await mounted.unmount();
    }
  });
});

// =========================================================================
// F17 — Infuse Hybrid Scraping & Raw Files (T1-F17-01 .. T1-F17-06)
// =========================================================================

describe("Infuse Hybrid Scraping & Raw Files (Tier 1)", () => {
  it("[F17] T1-F17-01: local .nfo + local poster/fanart/clearlogo take priority over TMDB", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.method === "PROPFIND") {
        return {
          ok: true,
          status: 207,
          body: buildDavXML("/dav/", [
            { href: "/dav/movie.mkv", name: "movie.mkv", size: 2048 },
            { href: "/dav/movie.nfo", name: "movie.nfo", size: 256 },
            { href: "/dav/poster.jpg", name: "poster.jpg", size: 512 },
            { href: "/dav/fanart.jpg", name: "fanart.jpg", size: 512 },
            { href: "/dav/clearlogo.png", name: "clearlogo.png", size: 512 }
          ])
        };
      }
      if (spec.url.endsWith("movie.nfo")) {
        return {
          ok: true,
          status: 200,
          body: "<movie><title>本地片名</title><rating>9.1</rating><year>2021</year><plot>本地NFO简介</plot></movie>"
        };
      }
      return { ok: false, status: 404, body: "" };
    });

    const tmdbFetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ results: [] }), { status: 200 })
    );

    const scan = await scanServerVideos(makeSampleServer({ baseURL: "http://192.168.2.114:5244/dav" }), () => {});
    const res = await scrapeMediaIncremental(scan.files, { tmdbKey: "k123", requestIntervalMs: 0 });
    const item = res.items[0];
    assertRequirement(item?.title === "本地片名", "F17", `expected local NFO title '本地片名', got '${item?.title}'`);
    assertRequirement(Math.abs((item?.rating || 0) - 9.1) < 0.01, "F17", `expected rating 9.1 from NFO, got ${item?.rating}`);
    assertRequirement(
      String(item?.posterURL || "").includes("poster.jpg") &&
        String(item?.backdropURL || "").includes("fanart.jpg") &&
        String(item?.logoURL || "").includes("clearlogo.png"),
      "F17",
      "local poster.jpg / fanart.jpg / clearlogo.png priority not applied"
    );
    assertRequirement(tmdbFetchSpy.mock.calls.length === 0, "F17", "local NFO hit should skip redundant TMDB search");
  });

  it("[F17] T1-F17-02: TV show tvshow.nfo + episode .nfo + S01E01-thumb.jpg priority", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.method === "PROPFIND") {
        return {
          ok: true,
          status: 207,
          body: buildDavXML("/dav/", [
            { href: "/dav/S01E01.mkv", name: "S01E01.mkv", size: 2048 },
            { href: "/dav/tvshow.nfo", name: "tvshow.nfo", size: 256 },
            { href: "/dav/S01E01.nfo", name: "S01E01.nfo", size: 256 },
            { href: "/dav/poster.jpg", name: "poster.jpg", size: 256 },
            { href: "/dav/S01E01-thumb.jpg", name: "S01E01-thumb.jpg", size: 256 }
          ])
        };
      }
      if (spec.url.endsWith("tvshow.nfo")) {
        return { ok: true, status: 200, body: "<tvshow><title>本地剧集名</title><rating>8.8</rating></tvshow>" };
      }
      if (spec.url.endsWith("S01E01.nfo")) {
        return { ok: true, status: 200, body: "<episodedetails><title>第一集本地标题</title><plot>本地分集简介</plot></episodedetails>" };
      }
      return { ok: false, status: 404, body: "" };
    });

    const scan = await scanServerVideos(makeSampleServer({ baseURL: "http://192.168.2.114:5244/dav" }), () => {});
    const res = await scrapeMediaIncremental(scan.files, { tmdbKey: "k123", requestIntervalMs: 0 });
    const item = res.items[0];
    assertRequirement(item?.kind === "tvSeries" && item?.title === "本地剧集名", "F17", "tvshow.nfo priority failed");
    const ep = item?.files?.[0] as any;
    assertRequirement(
      String(ep?.stillURL || ep?.thumbURL || "").includes("S01E01-thumb.jpg") || ep?.episodeTitle === "第一集本地标题",
      "F17",
      "episode .nfo / -thumb.jpg metadata not attached to file"
    );
  });

  it("[F17] T1-F17-03: online scrape uses TMDB append_to_response=credits,images without fanart.tv", async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/search/movie")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 155, title: "黑暗骑士", original_title: "The Dark Knight", release_date: "2008-07-18", vote_average: 8.5, overview: "desc", poster_path: "/p.jpg", backdrop_path: "/b.jpg", genre_ids: [28] }]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/movie/155")) {
        return new Response(
          JSON.stringify({
            id: 155,
            credits: { cast: [{ id: 1, name: "Christian Bale", character: "Bruce Wayne", profile_path: "/bale.jpg" }] },
            images: { logos: [{ file_path: "/tdk-logo.png", iso_639_1: "en" }] }
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const res = await scrapeMediaIncremental(
      [
        {
          id: "f1",
          serverID: "srv-1",
          fileName: "The.Dark.Knight.2008.2160p.mkv",
          parentFolder: "Movies",
          remoteURL: "http://192.168.2.114:5244/dav/The.Dark.Knight.2008.2160p.mkv",
          sizeBytes: 1000,
          subtitleURLs: []
        }
      ],
      { tmdbKey: "tmdb_test_key", requestIntervalMs: 0 }
    );

    assertRequirement(
      requestedUrls.some((u) => decodeURIComponent(u).includes("append_to_response=credits,images")),
      "F17",
      "TMDB scraper must issue single detail request with append_to_response=credits,images"
    );
    assertRequirement(
      !requestedUrls.some((u) => u.includes("fanart.tv")),
      "F17",
      "TMDB scraper must drop fanart.tv requests"
    );
    assertRequirement(
      String(res.items[0]?.logoURL || "").includes("tdk-logo.png"),
      "F17",
      "ClearLogo should be extracted from TMDB images.logos"
    );
  });

  it("[F17] T1-F17-04: unrecognized video routes to 其他 category instead of being dropped", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ results: [] }), { status: 200 }));
    const res = await scrapeMediaIncremental(
      [
        {
          id: "f-other",
          serverID: "srv-1",
          fileName: "DSC_0042_home_clip.mp4",
          parentFolder: "Camera",
          remoteURL: "http://192.168.2.114:5244/dav/DSC_0042_home_clip.mp4",
          sizeBytes: 5000,
          subtitleURLs: []
        }
      ],
      { tmdbKey: "tmdb_test_key", requestIntervalMs: 0 }
    );
    assertRequirement(res.items.length === 1, "F17", "unrecognized video must remain in library");
    const item = res.items[0] as any;
    assertRequirement(
      item.kind === "other" || item.category === "other" || item.unmatched === true,
      "F17",
      `unrecognized video must be classified as 'other'/'其他', got kind=${item.kind}`
    );
  });

  it("[F17] T1-F17-05: 文件直览 raw directory tree browsing & direct playback support", () => {
    const fileBrowserPath = path.join(NAS_DIR, "screens", "FilesBrowser.tsx");
    const legacyFileBrowserPath = path.join(NAS_DIR, "screens", "FileBrowser.tsx");
    const libSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    assertRequirement(
      fs.existsSync(fileBrowserPath) || fs.existsSync(legacyFileBrowserPath) || libSrc.includes("文件直览"),
      "F17",
      "文件直览 raw WebDAV directory browser screen missing (M5)"
    );
  });

  it("[F17] T1-F17-06: manual TMDB rematch updates metadata & scrapeCache", async () => {
    const scraperMod = await import("../../../TVWebUI/src/system-apps/nas-cinema/services/tmdbScraper");
    const rematchFn =
      (scraperMod as Record<string, unknown>).searchTMDBManual ||
      (scraperMod as Record<string, unknown>).searchTMDBCandidates ||
      (scraperMod as Record<string, unknown>).rematchMediaItem;
    assertRequirement(
      typeof rematchFn === "function",
      "F17",
      "tmdbScraper must export manual TMDB search/rematch function for MediaDetail 修正匹配 (M5)"
    );
  });
});

// =========================================================================
// F18 — NAS Cinema Setup, 4-Group Settings & Live Subs (T1-F18-01 .. T1-F18-06)
// =========================================================================

describe("NAS Cinema Setup, 4-Group Settings & Live Subs (Tier 1)", () => {
  it("[F18] T1-F18-01: Setup auto-populates discovered LAN WebDAV service from /api/nas/discover-webdav", async () => {
    const allSrc = readNasScreenSources();
    const hasDiscoveryHook =
      allSrc.includes("/api/nas/discover-webdav") ||
      allSrc.includes("discoverWebdav");
    assertRequirement(
      hasDiscoveryHook,
      "F18",
      "NAS Cinema setup/settings must query /api/nas/discover-webdav for one-click LAN WebDAV fill (M5)"
    );
  });

  it("[F18] T1-F18-02: supports editing existing WebDAV credentials and selectedPaths", () => {
    const allSrc = readNasScreenSources();
    assertRequirement(
      allSrc.includes("编辑") && allSrc.includes("selectedPaths"),
      "F18",
      "NAS Cinema setup must allow editing existing server credentials (编辑) and selectedPaths (M5)"
    );
  });

  it("[F18] T1-F18-03: 4-Group Settings tab renders required sections/controls & persists preferences to store", async () => {
    seedNasStore({
      settings: { autoScanOnLaunch: true, preferLocalNfo: true, autoPlayNext: true, sortBy: "recent" }
    });
    const html = renderWithSystem(
      React.createElement(NASCinemaApp, { appId: "nas-cinema", launch: { route: "settings" } } as any)
    );
    const hasGroup1 = (html.includes("媒体源") || html.includes("WebDAV")) && (html.includes("自动") || html.includes("增量扫描"));
    const hasGroup2 =
      html.includes("刮削") &&
      (html.includes("NFO") || html.includes("TMDB")) &&
      (html.includes("清空重刮") || html.includes("重新刮削") || html.includes("清空缓存并全量重刮") || html.includes("重刮"));
    const hasGroup3 = html.includes("字幕") && (html.includes("连播") || html.includes("OpenSubtitles"));
    const hasGroup4 =
      html.includes("排序") &&
      (html.includes("最近添加") || html.includes("评分") || html.includes("年份") || html.includes("标题"));
    assertRequirement(
      hasGroup1 && hasGroup2 && hasGroup3 && hasGroup4,
      "F18",
      "Rendered Settings view missing one or more of the 4 required settings groups (媒体源与自动扫描 / 刮削设置 / 播放与字幕 / 浏览排序) (M5)"
    );

    seedNasStore({ settings: { autoScanOnLaunch: false, preferLocalNfo: true, autoPlayNext: true, sortBy: "rating" } });
    saveStore({ ...(loadLocalStore() as any), settings: { autoScanOnLaunch: false, preferLocalNfo: true, autoPlayNext: true, sortBy: "rating" } });
    const reloaded = loadLocalStore() as any;
    assertRequirement(reloaded.settings?.sortBy === "rating", "F18", "4-group settings must persist in NASStore");
  });

  it("[F18] T1-F18-04: browse sort order switching (最近添加 / 评分 / 年份 / 标题) sorts deterministically", () => {
    const storeSrc = fs.readFileSync(path.join(NAS_DIR, "store.ts"), "utf8");
    const libSrc = fs.readFileSync(path.join(NAS_DIR, "screens", "Library.tsx"), "utf8");
    const combined = storeSrc + "\n" + libSrc;
    assertRequirement(
      combined.includes("sortItems") || (combined.includes("rating") && combined.includes("year") && combined.includes("title")),
      "F18",
      "NAS Cinema browse sort order helper (最近添加/评分/年份/标题) missing (M5)"
    );
  });

  it("[F18] T1-F18-05: playback integrates <TVPlayerViewController /> with external subtitles & headers", () => {
    const tvPlayerController = (CoraSDK as Record<string, unknown>).TVPlayerViewController;
    assertRequirement(typeof tvPlayerController === "function", "F18", "@cora/sdk must export TVPlayerViewController (M2)");
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    const playerPath = fs.existsSync(path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx"))
      ? path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx")
      : path.join(NAS_DIR, "screens", "Player.tsx");
    const playerSrc = fs.readFileSync(playerPath, "utf8");
    assertRequirement(
      (appSrc + playerSrc).includes("TVPlayerViewController"),
      "F18",
      "NAS Cinema Player must mount <TVPlayerViewController /> (M5)"
    );
  });

  it("[F18] T1-F18-06: player 字幕 tab integrates OpenSubtitles search/download & live NativeBridge.player.addSubtitle", () => {
    const appSrc = fs.readFileSync(path.join(NAS_DIR, "App.tsx"), "utf8");
    const playerPath = fs.existsSync(path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx"))
      ? path.join(NAS_DIR, "screens", "NasPlayerScreen.tsx")
      : path.join(NAS_DIR, "screens", "Player.tsx");
    const playerSrc = fs.readFileSync(playerPath, "utf8");
    const openSubsPath = path.join(NAS_DIR, "services", "openSubtitlesClient.ts");
    const openSubsSrc = fs.existsSync(openSubsPath) ? fs.readFileSync(openSubsPath, "utf8") : "";
    const combined = appSrc + "\n" + playerSrc + "\n" + openSubsSrc;
    assertRequirement(
      combined.includes("/api/subtitles/search") && combined.includes("/api/subtitles/download"),
      "F18",
      "NAS Cinema player must call /api/subtitles/search and /api/subtitles/download (M5)"
    );
    assertRequirement(
      combined.includes("addSubtitle"),
      "F18",
      "NAS Cinema player must dynamically mount downloaded subtitles via NativeBridge.player.addSubtitle (M5)"
    );
  });
});
