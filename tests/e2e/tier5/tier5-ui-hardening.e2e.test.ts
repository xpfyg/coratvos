import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAsync, installMockCoraHost, mountReact, setupFakeDom } from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";

vi.mock("motion/react", () => {
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const MotionPass = (tag: string) => {
    let comp = cache.get(tag);
    if (!comp) {
      comp = React.forwardRef<HTMLElement, Record<string, unknown>>(
        ({ children, initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, layoutId: _li, whileHover: _wh, whileTap: _wt, ...rest }, ref) =>
          React.createElement(tag, { ...rest, ref }, children as React.ReactNode)
      );
      cache.set(tag, comp);
    }
    return comp;
  };
  return {
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    MotionConfig: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    MotionGlobalConfig: { skipAnimations: true },
    motion: new Proxy({}, { get: (_target, prop) => MotionPass(String(prop)) })
  };
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Tier 5 Adversarial UI & State Hardening (Findings 2, 3, 4, 5, 8, 9)", () => {
  let fakeDom: ReturnType<typeof setupFakeDom> | null = null;
  let mockHost: ReturnType<typeof installMockCoraHost> | null = null;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
    fakeDom = setupFakeDom();
    mockHost = installMockCoraHost();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = origFetch;
    mockHost?.cleanup?.();
    mockHost = null;
    fakeDom?.restore?.();
    fakeDom = null;
  });

  async function wrapSystem(el: React.ReactElement) {
    const { SystemProvider } = await import("../../../TVWebUI/src/system/apps/AppManager");
    return React.createElement(
      SystemProvider,
      {
        value: {
          launch: () => {},
          exit: () => {},
          toast: () => {}
        }
      },
      el
    );
  }

  it("[T5-ADV-03] [F21] Finding 2: Bilibili home <-> bangumi async tab race clears stale shelves while loading and discards stale responses", async () => {
    const { BilibiliApp } = await import("../../../../coratvos-apps/coratvos-bilibili/src/App");
    const home1 = deferred<Record<string, unknown>>();
    const bangumi1 = deferred<Record<string, unknown>>();
    const home2 = deferred<Record<string, unknown>>();
    let homeCall = 0;

    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string };
      let data: unknown = { ok: true };
      if (body.operation === "userProfile") data = { ok: true, loggedIn: false };
      else if (body.operation === "homeFeed") {
        homeCall++;
        data = homeCall === 1 ? await home1.promise : await home2.promise;
      } else if (body.operation === "bangumiFeed") {
        data = await bangumi1.promise;
      }
      return new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    const mounted = await mountReact(await wrapSystem(React.createElement(BilibiliApp, { launch: {} })));
    try {
      await mounted.act(async () => {
        home1.resolve({
          ok: true,
          heroItems: [],
          shelves: [
            {
              id: "h1",
              title: "STALE_HOME_SHELF",
              items: [{ id: "v1", url: "https://www.bilibili.com/video/BV1x", title: "HomeVid", cover: "", backdrop: "" }]
            }
          ]
        });
        await flushAsync(20);
      });
      assertRequirement(mounted.container.textContent.includes("STALE_HOME_SHELF"), "F21", "initial home shelf missing");

      const findTabBtn = (label: string) =>
        mounted.container.querySelectorAll("button").find((b: { textContent: string }) => b.textContent.includes(label));

      const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
        if (!el) return;
        const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
        let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
        while (node) {
          node.dispatchEvent?.(ev);
          node = (node.parentNode as typeof node) || null;
        }
      };

      // Switch to bangumi while pending: stale home shelf must be cleared immediately
      await mounted.act(async () => {
        clickEl(findTabBtn("番剧影视"));
        await flushAsync(10);
      });
      assertRequirement(
        !mounted.container.textContent.includes("STALE_HOME_SHELF"),
        "F21",
        "stale home shelf leaked while bangumi was loading"
      );

      // Rapid home -> bangumi switch, resolving fast bangumi then slow home2
      await mounted.act(async () => {
        clickEl(findTabBtn("精选推荐"));
        await flushAsync(5);
        clickEl(findTabBtn("番剧影视"));
        await flushAsync(5);
      });

      await mounted.act(async () => {
        bangumi1.resolve({
          ok: true,
          heroItems: [],
          shelves: [
            {
              id: "b1",
              title: "CORRECT_BANGUMI_SHELF",
              items: [{ id: "ep1", url: "https://www.bilibili.com/bangumi/play/ep1", title: "Anime1", cover: "", backdrop: "" }]
            }
          ]
        });
        await flushAsync(20);
      });
      assertRequirement(mounted.container.textContent.includes("CORRECT_BANGUMI_SHELF"), "F21", "bangumi shelf missing");

      await mounted.act(async () => {
        home2.resolve({
          ok: true,
          heroItems: [],
          shelves: [
            {
              id: "h2",
              title: "HIJACKED_BY_LATE_HOME",
              items: [{ id: "v2", url: "https://www.bilibili.com/video/BV2x", title: "LateVid", cover: "", backdrop: "" }]
            }
          ]
        });
        await flushAsync(20);
      });
      assertRequirement(
        mounted.container.textContent.includes("CORRECT_BANGUMI_SHELF") &&
          !mounted.container.textContent.includes("HIJACKED_BY_LATE_HOME"),
        "F21",
        "stale homeFeed overwrote active bangumi tab"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-04] [F21] Findings 3, 4, 5: PlayerStage renders video.parts, upgrades deferred title without restarting mpv, and flushes EP1 progress safely", async () => {
    const reportCalls: Array<Record<string, unknown>> = [];
    const openCalls: unknown[] = [];
    const syncStateCalls: Array<Record<string, unknown>> = [];

    mockHost!.cleanup();
    mockHost = installMockCoraHost({
      onPostMessage(msg: Record<string, unknown>) {
        if (msg.type === "nativePlayer.open") openCalls.push(msg);
        if (msg.type === "syncState") syncStateCalls.push(msg);
      }
    });

    const { InputRouter } = await import("../../../TVWebUI/src/system/input/InputRouter");
    const { PlayerStage } = await import("../../../../coratvos-apps/coratvos-bilibili/src/screens/PlayerStage");

    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string; params?: Record<string, unknown> };
      if (body.operation === "playUrl") {
        const cid = Number(body.params?.cid || 222);
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "mp4",
            videoUrl: `https://upos.bilivideo.com/${cid}.mp4`,
            cid,
            aid: 111,
            bvid: String(body.params?.bvid || "BV1NOINIT"),
            qualities: [{ qn: 80, label: "1080P" }],
            currentQn: 80,
            duration: 300
          }),
          { status: 200 }
        );
      }
      if (body.operation === "danmaku") {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      if (body.operation === "reportProgress") {
        reportCalls.push(body.params || {});
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const multiPartDetail = {
      ok: true,
      kind: "ugc" as const,
      video: {
        bvid: "BV1NOINIT",
        aid: 111,
        cid: 222,
        url: "https://www.bilibili.com/video/BV1NOINIT",
        title: "真正的视频标题",
        desc: "简介",
        cover: "",
        backdrop: "",
        pubdate: 0,
        duration: "10:00",
        tname: "科技",
        tags: [],
        parts: [
          { cid: 222, page: 1, title: "第1讲 导论", duration: "05:00" },
          { cid: 333, page: 2, title: "第2讲 进阶", duration: "05:00" }
        ],
        stat: { view: 1, danmaku: 1, reply: 1, favorite: 1, coin: 1, share: 1, like: 1 }
      }
    };

    const mounted = await mountReact(
      await wrapSystem(
        React.createElement(PlayerStage, {
          detail: null,
          target: { bvid: "BV1NOINIT", cid: 222, aid: 111, page: 1 },
          onBack: () => {},
          onSwitchEpisodeOrVideo: () => {},
          onOpenUpSpace: () => {},
          onRequireLogin: () => {},
          onPatchDetail: () => {}
        })
      )
    );

    try {
      await mounted.act(async () => {
        await flushAsync(25);
      });
      const openCountBeforeDetail = openCalls.length;
      expect(mounted.container.textContent).toContain("BV1NOINIT");

      // Detail resolves later with title + video.parts (Findings 3 & 5)
      await mounted.update(
        await wrapSystem(
          React.createElement(PlayerStage, {
            detail: multiPartDetail,
            target: { bvid: "BV1NOINIT", cid: 222, aid: 111, page: 1 },
            onBack: () => {},
            onSwitchEpisodeOrVideo: () => {},
            onOpenUpSpace: () => {},
            onRequireLogin: () => {},
            onPatchDetail: () => {}
          })
        )
      );
      await mounted.act(async () => {
        await flushAsync(20);
      });

      assertRequirement(
        mounted.container.textContent.includes("真正的视频标题") && !mounted.container.textContent.includes("BV1NOINIT"),
        "F21",
        `PlayerStage title remained latched to BV1NOINIT: ${mounted.container.textContent}`
      );
      expect(openCalls.length).toBe(openCountBeforeDetail);
      expect(syncStateCalls[syncStateCalls.length - 1]?.activeAppName).toContain("真正的视频标题");

      // Open drawer via ArrowDown and verify 选集 tab is rendered from video.parts (Finding 3)
      await mounted.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(15);
      });
      assertRequirement(mounted.container.textContent.includes("选集"), "F21", "missing 选集 tab for video.parts");

      // Finding 4: emit native player tick to 42s on EP1 (cid: 222), then switch target prop to EP2 (cid: 333)
      reportCalls.length = 0;
      await mounted.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 42,
          position: 42,
          duration: 300,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(15);
      });

      await mounted.update(
        await wrapSystem(
          React.createElement(PlayerStage, {
            detail: multiPartDetail,
            target: { bvid: "BV1NOINIT", cid: 333, aid: 111, page: 2 },
            onBack: () => {},
            onSwitchEpisodeOrVideo: () => {},
            onOpenUpSpace: () => {},
            onRequireLogin: () => {},
            onPatchDetail: () => {}
          })
        )
      );
      await mounted.act(async () => {
        await flushAsync(25);
      });

      assertRequirement(
        reportCalls.some((c) => c.cid === 222 && c.progressSec === 42),
        "F21",
        "EP1 (cid 222) progress 42s was not flushed on switch"
      );
      assertRequirement(
        !reportCalls.some((c) => c.cid === 333 && c.progressSec === 42),
        "F21",
        `EP2 (cid 333) corrupted with EP1 progress 42s: ${JSON.stringify(reportCalls)}`
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-05] [F17] [F18] Findings 8 & 9: NAS Cinema runScan cancels stale scans and removeServer prunes multi-server files cleanly", async () => {
    const { NativeBridge } = await import("@cora/sdk");
    const { default: NASCinemaApp } = await import("../../../TVWebUI/src/system-apps/nas-cinema/App");
    const { DEFAULT_NAS_SETTINGS, STORAGE_KEY } = await import("../../../TVWebUI/src/system-apps/nas-cinema/store");

    let scanNum = 0;
    let resolveScan1!: (v: { ok: boolean; status: number; body: string }) => void;
    let resolveScan2!: (v: { ok: boolean; status: number; body: string }) => void;

    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (req) => {
      if (req.method === "PROPFIND") {
        scanNum++;
        if (scanNum === 1) return await new Promise((r) => (resolveScan1 = r));
        return await new Promise((r) => (resolveScan2 = r));
      }
      return { ok: false, status: 404, body: "" };
    });

    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "",
        servers: [
          { id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" },
          { id: "srv-2", name: "NAS2", baseURL: "http://127.0.0.1:5244/dav2", username: "", password: "" }
        ],
        items: [
          {
            id: "mov-multi",
            kind: "movie",
            title: "Dual Server Movie",
            originalTitle: "Dual Server Movie",
            year: "2022",
            rating: 8.1,
            overview: "",
            genres: [],
            resolutionBadge: "4K",
            lastPlayedFileID: "f-s2",
            files: [
              {
                id: "f-s1",
                serverID: "srv-1",
                fileName: "Dual.Server.Movie.2022.mkv",
                parentFolder: "Movies",
                remoteURL: "http://127.0.0.1:5244/dav1/Dual.Server.Movie.2022.mkv",
                sizeBytes: 1000
              },
              {
                id: "f-s2",
                serverID: "srv-2",
                fileName: "Dual.Server.Movie.2022.mkv",
                parentFolder: "Movies",
                remoteURL: "http://127.0.0.1:5244/dav2/Dual.Server.Movie.2022.mkv",
                sizeBytes: 2000
              }
            ]
          }
        ],
        watchHistory: {},
        watchHistoryByProfile: { default: {} },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const mounted = await mountReact(await wrapSystem(React.createElement(NASCinemaApp, { launch: { route: "settings" } })));
    try {
      await mounted.act(async () => {
        await flushAsync(20);
      });

      const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
        if (!el) return;
        const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
        let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
        while (node) {
          node.dispatchEvent?.(ev);
          node = (node.parentNode as typeof node) || null;
        }
      };

      const removeBtns = mounted.container
        .querySelectorAll("button")
        .filter((b: { textContent: string }) => b.textContent.includes("移除") || b.textContent.includes("删除"));
      expect(removeBtns.length).toBeGreaterThanOrEqual(2);

      await mounted.act(async () => {
        clickEl(removeBtns[1]);
        await flushAsync(20);
      });
      const afterRemove = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
      assertRequirement(
        afterRemove.items?.length === 1 &&
          afterRemove.items[0].files.length === 1 &&
          afterRemove.items[0].files[0].serverID === "srv-1",
        "F18",
        `removeServer failed to prune srv-2 cleanly: ${JSON.stringify(afterRemove.items)}`
      );

      // Start scan 1, then start clear & rescan (scan 2), resolve scan 2 first, then stale scan 1
      const scanAllBtn = mounted.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("立即增量扫描全部片源"));
      const clearBtn = mounted.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("清空缓存并全量重刮"));
      expect(scanAllBtn).toBeDefined();
      expect(clearBtn).toBeDefined();

      await mounted.act(async () => {
        clickEl(scanAllBtn);
        await flushAsync(10);
        clickEl(clearBtn);
        await flushAsync(10);
      });

      const mkDav = (file: string) =>
        `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
          <D:response><D:href>/dav1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
          <D:response><D:href>/dav1/${file}</D:href><D:propstat><D:prop><D:displayname>${file}</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
        </D:multistatus>`;

      await mounted.act(async () => {
        resolveScan2({ ok: true, status: 207, body: mkDav("NEW_MOVIE.2024.mkv") });
        for (let i = 0; i < 60; i++) {
          await flushAsync(25);
          const cur = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
          const curTitles = (cur.items || []).map((it: { title: string }) => it.title);
          if (curTitles.some((t: string) => t.includes("NEW"))) break;
        }
      });
      await mounted.act(async () => {
        resolveScan1({ ok: true, status: 207, body: mkDav("STALE_OLD_MOVIE.2020.mkv") });
        await flushAsync(150);
      });

      const afterRace = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
      const titles = (afterRace.items || []).map((i: { title: string }) => i.title);
      assertRequirement(
        titles.some((t: string) => t.includes("NEW")) && !titles.some((t: string) => t.includes("STALE")),
        "F17",
        `stale scan overwrote newer scan: ${JSON.stringify(titles)}`
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-08] [F12] Iter2 Finding 1: TVPlayerViewController advances only one episode on end-of-stream (EP1 -> EP2 -> EP3)", async () => {
    const { TVPlayerViewController } = await import("@cora/sdk");
    const playedEps: string[] = [];
    const eps = [
      { id: "ep1", title: "EP1", src: "http://nas.local/ep1.mkv" },
      { id: "ep2", title: "EP2", src: "http://nas.local/ep2.mkv" },
      { id: "ep3", title: "EP3", src: "http://nas.local/ep3.mkv" }
    ];

    const Harness: React.FC = () => {
      const [idx, setIdx] = React.useState(0);
      const cur = eps[idx];
      const next = eps[idx + 1];
      return React.createElement(TVPlayerViewController, {
        src: cur.src,
        preferNativeMpv: true,
        title: cur.title,
        nextEpisode: next
          ? {
              title: next.title,
              onPlayNext: () => {
                playedEps.push(next.title);
                setIdx((i) => Math.min(eps.length - 1, i + 1));
              }
            }
          : undefined,
        onBack: () => {}
      });
    };

    const mounted = await mountReact(await wrapSystem(React.createElement(Harness)));
    try {
      await mounted.act(async () => {
        await flushAsync(20);
      });
      await mounted.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 99.8,
          position: 99.8,
          duration: 100,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(20);
      });
      assertRequirement(
        playedEps.length === 1 && playedEps[0] === "EP2",
        "F12",
        `EP1 end-of-stream skipped EP2 or double-advanced: ${JSON.stringify(playedEps)}`
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-09] [F21] Iter2 Finding 2: Bilibili SearchSheet manual search is not hijacked back to initialKeyword", async () => {
    const { SearchSheet } = await import("../../../../coratvos-apps/coratvos-bilibili/src/screens/SearchSheet");
    const searched: string[] = [];
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string; params?: Record<string, unknown> };
      if (body.operation === "searchVideos") {
        searched.push(String(body.params?.keyword || ""));
        return new Response(JSON.stringify({ ok: true, numPages: 1, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const mounted = await mountReact(
      await wrapSystem(
        React.createElement(SearchSheet, {
          open: true,
          initialKeyword: "原神",
          onClose: () => {},
          onSelectVideo: () => {}
        })
      )
    );
    try {
      await mounted.act(async () => {
        await flushAsync(25);
      });
      assertRequirement(searched.length === 1 && searched[0] === "原神", "F21", `expected initial search 原神, got ${JSON.stringify(searched)}`);

      // Simulate user typing "鬼畜" in TVTextField and clicking Search button
      const bubbleEvent = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined, ev: Record<string, unknown>) => {
        if (!el) return;
        let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
        while (node) {
          node.dispatchEvent?.(ev);
          node = (node.parentNode as typeof node) || null;
        }
      };

      const inputEl = mounted.container.querySelectorAll("input")[0] as
        | (Record<string, unknown> & { value?: string; dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown })
        | undefined;
      assertRequirement(Boolean(inputEl), "F21", "SearchSheet input missing");
      await mounted.act(async () => {
        inputEl!.value = "鬼畜";
        const propsKey = Object.keys(inputEl!).find((k) => k.startsWith("__reactProps$"));
        const reactProps = propsKey ? (inputEl![propsKey] as { onChange?: (e: { target: { value: string } }) => void } | undefined) : undefined;
        reactProps?.onChange?.({ target: { value: "鬼畜" } });
        await flushAsync(10);
      });
      const searchBtn = mounted.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.trim() === "搜索") as
        | { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown }
        | undefined;
      assertRequirement(Boolean(searchBtn), "F21", "Search button missing");
      await mounted.act(async () => {
        bubbleEvent(searchBtn, { type: "click", target: searchBtn, bubbles: true, cancelable: true });
        await flushAsync(25);
      });
      assertRequirement(
        searched.length === 2 && searched[0] === "原神" && searched[1] === "鬼畜",
        "F21",
        `manual search hijacked: ${JSON.stringify(searched)}`
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-10] [F17] [F18] [F12] Iter2 Findings 3, 4 & 6: file:// subdir browse, per-server scan dedupe, and NasPlayerScreen subtitleDelayDefaultSec UI sync", async () => {
    const { NativeBridge } = await import("@cora/sdk");
    const { listWebDAVDirectoryEntries } = await import("../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient");
    const { default: NASCinemaApp } = await import("../../../TVWebUI/src/system-apps/nas-cinema/App");
    const { NasPlayerScreen } = await import("../../../TVWebUI/src/system-apps/nas-cinema/screens/NasPlayerScreen");
    const { DEFAULT_NAS_SETTINGS, STORAGE_KEY } = await import("../../../TVWebUI/src/system-apps/nas-cinema/store");

    // Finding 3
    const scanSpy = vi.spyOn(NativeBridge, "scanLocalFolder").mockResolvedValue([
      {
        fileName: "Matrix.1999.mkv",
        parentFolder: "Movies",
        fullURL: "file:///Volumes/NAS/Movies/Matrix.1999.mkv",
        sizeBytes: 2048,
        subtitleURLs: []
      },
      {
        fileName: "Alien.1979.mkv",
        parentFolder: "Classics",
        fullURL: "file:///Volumes/NAS/Movies/Classics/Alien.1979.mkv",
        sizeBytes: 2048,
        subtitleURLs: []
      }
    ]);
    const dirRes = await listWebDAVDirectoryEntries(
      { id: "loc", name: "Local", baseURL: "file:///Volumes/NAS", username: "", password: "" },
      "/Movies"
    );
    assertRequirement(
      dirRes.files.map((f) => f.name).join(",") === "Matrix.1999.mkv" && dirRes.folders.map((d) => d.name).join(",") === "Classics",
      "F17",
      `file:// subdir browse failed: ${JSON.stringify(dirRes)}`
    );
    scanSpy.mockRestore();

    // Finding 4
    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/dav1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/dav1/Shared.Show.S01E01.mkv</D:href><D:propstat><D:prop><D:displayname>Shared.Show.S01E01.mkv</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
      </D:multistatus>`
    });

    const sharedId = "tv|shared show|";
    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "",
        servers: [
          { id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" },
          { id: "srv-2", name: "NAS2", baseURL: "http://127.0.0.1:5244/dav2", username: "", password: "" }
        ],
        items: [
          {
            id: sharedId,
            kind: "tvSeries",
            title: "Shared Show",
            originalTitle: "Shared Show",
            year: "",
            rating: 0,
            overview: "",
            genres: [],
            resolutionBadge: "4K",
            files: [
              { id: "f1-old", serverID: "srv-1", fileName: "Shared.Show.S01E01.mkv", parentFolder: "", remoteURL: "http://127.0.0.1:5244/dav1/Shared.Show.S01E01.mkv", sizeBytes: 4096, seasonNumber: 1, episodeNumber: 1, subtitleURLs: [] },
              { id: "f2", serverID: "srv-2", fileName: "Shared.Show.S01E02.mkv", parentFolder: "", remoteURL: "http://127.0.0.1:5244/dav2/Shared.Show.S01E02.mkv", sizeBytes: 4096, seasonNumber: 1, episodeNumber: 2, subtitleURLs: [] }
            ]
          }
        ],
        watchHistory: {},
        watchHistoryByProfile: { default: {} },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
      if (!el) return;
      const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
      let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
      while (node) {
        node.dispatchEvent?.(ev);
        node = (node.parentNode as typeof node) || null;
      }
    };

    const mounted = await mountReact(await wrapSystem(React.createElement(NASCinemaApp, { launch: { route: "settings" } })));
    try {
      await mounted.act(async () => {
        await flushAsync(20);
      });
      const scanBtns = mounted.container
        .querySelectorAll("button")
        .filter((b: { textContent: string }) => b.textContent.trim() === "扫描");
      assertRequirement(scanBtns.length >= 1, "F18", "missing per-server scan button");
      await mounted.act(async () => {
        clickEl(scanBtns[0]);
        for (let i = 0; i < 40; i++) {
          await flushAsync(20);
          const cur = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
          if (cur.items?.[0]?.files?.some((f: { id: string }) => f.id !== "f1-old" && f.serverID === "srv-1")) break;
        }
      });
      const after = JSON.parse(globalThis.localStorage.getItem(STORAGE_KEY) || "{}");
      assertRequirement(
        after.items?.length === 1 && after.items[0].id === sharedId && after.items[0].files?.length === 2,
        "F18",
        `per-server rescan duplicated or dropped items: ${JSON.stringify(after.items)}`
      );
    } finally {
      await mounted.unmount();
    }

    // Finding 6
    const playerMount = await mountReact(
      await wrapSystem(
        React.createElement(NasPlayerScreen, {
          media: {
            id: "m-delay",
            kind: "movie",
            title: "Delay Test",
            originalTitle: "Delay Test",
            year: "2024",
            rating: 8,
            overview: "",
            genres: [],
            resolutionBadge: "4K",
            files: [
              {
                id: "fd-1",
                serverID: "srv-1",
                fileName: "Delay.Test.2024.mkv",
                parentFolder: "Movies",
                remoteURL: "http://127.0.0.1:5244/dav1/Delay.Test.2024.mkv",
                sizeBytes: 1024,
                subtitleURLs: []
              }
            ]
          },
          file: {
            id: "fd-1",
            serverID: "srv-1",
            fileName: "Delay.Test.2024.mkv",
            parentFolder: "Movies",
            remoteURL: "http://127.0.0.1:5244/dav1/Delay.Test.2024.mkv",
            sizeBytes: 1024,
            subtitleURLs: []
          },
          servers: [{ id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" }],
          history: {},
          settings: { ...DEFAULT_NAS_SETTINGS, subtitleDelayDefaultSec: 2.5 },
          startSeconds: 0,
          onProgress: () => {},
          onPlayFile: () => {},
          onExit: () => {}
        })
      )
    );
    try {
      const { InputRouter } = await import("../../../TVWebUI/src/system/input/InputRouter");
      await playerMount.act(async () => {
        await flushAsync(20);
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(20);
      });
      const subTab = playerMount.container
        .querySelectorAll(".tv-btn")
        .find((b: { textContent: string }) => b.textContent.trim() === "字幕");
      await playerMount.act(async () => {
        clickEl(subTab);
        await flushAsync(20);
      });
      assertRequirement(
        playerMount.container.textContent.includes("+2.5s"),
        "F12",
        `NasPlayerScreen subDelay UI did not display +2.5s: ${playerMount.container.textContent}`
      );
    } finally {
      await playerMount.unmount();
    }
  });

  it("[T5-ADV-13] [F12] Iter3 Finding 1 (PROBE-4): trailing EP1 tick after EP2 commits cannot skip EP2 -> EP3", async () => {
    const { TVPlayerViewController } = await import("@cora/sdk");
    const playedEps: string[] = [];
    const eps = [
      { id: "ep1", title: "EP1", src: "http://nas.local/ep1.mkv" },
      { id: "ep2", title: "EP2", src: "http://nas.local/ep2.mkv" },
      { id: "ep3", title: "EP3", src: "http://nas.local/ep3.mkv" }
    ];

    const Harness: React.FC = () => {
      const [idx, setIdx] = React.useState(0);
      const cur = eps[idx];
      const next = eps[idx + 1];
      return React.createElement(TVPlayerViewController, {
        src: cur.src,
        preferNativeMpv: true,
        title: cur.title,
        nextEpisode: next
          ? {
              title: next.title,
              onPlayNext: () => {
                playedEps.push(next.title);
                setIdx((i) => Math.min(eps.length - 1, i + 1));
              }
            }
          : undefined,
        onBack: () => {}
      });
    };

    const mounted = await mountReact(await wrapSystem(React.createElement(Harness)));
    try {
      await mounted.act(async () => {
        await flushAsync(20);
      });
      // EP1 EOF -> EP2 commits
      await mounted.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 99.8,
          position: 99.8,
          duration: 100,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(20);
      });
      // Trailing EP1 tick (no url AND stale url) must NOT advance EP2 -> EP3
      await mounted.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 99.9,
          position: 99.9,
          duration: 100,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        mockHost!.emit("playerTick", {
          isActive: true,
          url: "http://nas.local/ep1.mkv",
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 99.95,
          position: 99.95,
          duration: 100,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(20);
      });
      assertRequirement(
        playedEps.length === 1 && playedEps[0] === "EP2",
        "F12",
        `trailing EP1 tick skipped EP2: ${JSON.stringify(playedEps)}`
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("[T5-ADV-14] [F17] Iter3 Finding 4 (PROBE-3): live CrossHost local-scan + webdavClient browse handle %20 and # dirs", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { startIsolatedCrossHost } = await import("../harness/crosshostHarness.mjs");
    const { listWebDAVDirectoryEntries, listWebDAVSubfolders } = await import("../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient");
    const host = await startIsolatedCrossHost();
    try {
      const mediaRoot = path.join(host.userDataDir, "media");
      const pctDir = path.join(mediaRoot, "100%20Real");
      const hashDir = path.join(mediaRoot, "Movie #1");
      fs.mkdirSync(pctDir, { recursive: true });
      fs.mkdirSync(hashDir, { recursive: true });
      fs.writeFileSync(path.join(pctDir, "ep1.mkv"), "v1");
      fs.writeFileSync(path.join(hashDir, "ep2.mkv"), "v2");

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith("/")) {
          return origFetch(`${host.baseUrl}${u}`, init);
        }
        return origFetch(input, init);
      }) as typeof fetch;

      for (const baseURL of [mediaRoot, `file://${mediaRoot}`]) {
        const srv = { id: "loc", name: "Local", baseURL, username: "", password: "" };
        const rootBrowse = await listWebDAVDirectoryEntries(srv, "/");
        assertRequirement(
          rootBrowse.folders.map((f) => f.name).join(",") === "100%20Real,Movie #1",
          "F17",
          `root browse corrupted folder names: ${JSON.stringify(rootBrowse.folders)}`
        );
        const sub1 = await listWebDAVDirectoryEntries(srv, "/100%20Real");
        assertRequirement(sub1.files.length === 1 && sub1.files[0].name === "ep1.mkv", "F17", `sub1 files: ${JSON.stringify(sub1.files)}`);
        const sub2 = await listWebDAVSubfolders(srv, "/Movie #1");
        assertRequirement(sub2.videoCountInCurrent === 1, "F17", `sub2 count: ${sub2.videoCountInCurrent}`);
      }
    } finally {
      await host.stop();
    }
  });

  it("[T5-ADV-15] [F21] Iter3 Findings 2, 3 & 6 (PROBE-1, PROBE-2, PROBE-5): Bilibili Cancel Next Episode EOF, multi-part cid watchHistory isolation, and SearchSheet async race", async () => {
    const { PlayerStage } = await import("../../../../coratvos-apps/coratvos-bilibili/src/screens/PlayerStage");
    const { SearchSheet } = await import("../../../../coratvos-apps/coratvos-bilibili/src/screens/SearchSheet");
    const { biliStore } = await import("../../../../coratvos-apps/coratvos-bilibili/src/services/biliRpc");

    // PROBE-5: SearchSheet out-of-order response guard
    const dFirst = deferred<Response>();
    const dSecond = deferred<Response>();
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string; params?: Record<string, unknown> };
      if (body.operation === "searchVideos") {
        if (body.params?.keyword === "first") return dFirst.promise;
        if (body.params?.keyword === "second") return dSecond.promise;
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const searchMount = await mountReact(
      await wrapSystem(
        React.createElement(SearchSheet, {
          open: true,
          initialKeyword: "first",
          onClose: () => {},
          onSelectVideo: () => {}
        })
      )
    );
    try {
      await searchMount.act(async () => {
        await flushAsync(20);
      });
      const inputEl = searchMount.container.querySelectorAll("input")[0] as Record<string, unknown> & { value?: string };
      await searchMount.act(async () => {
        inputEl.value = "second";
        const propsKey = Object.keys(inputEl).find((k) => k.startsWith("__reactProps$"));
        const reactProps = propsKey ? (inputEl[propsKey] as { onChange?: (e: { target: { value: string } }) => void }) : undefined;
        reactProps?.onChange?.({ target: { value: "second" } });
        await flushAsync(10);
      });
      const searchBtn = searchMount.container.querySelectorAll("button").find((b: { textContent: string }) => b.textContent.trim() === "搜索") as
        | { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown }
        | undefined;
      await searchMount.act(async () => {
        let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = searchBtn || null;
        while (node) {
          node.dispatchEvent?.({ type: "click", target: searchBtn, bubbles: true, cancelable: true });
          node = (node.parentNode as typeof node) || null;
        }
        await flushAsync(10);
      });
      await searchMount.act(async () => {
        dSecond.resolve(new Response(JSON.stringify({ ok: true, numPages: 1, items: [{ id: "2", bvid: "BV2", url: "", title: "SECOND_RESULT", cover: "", backdrop: "" }] }), { status: 200 }));
        await flushAsync(20);
      });
      await searchMount.act(async () => {
        dFirst.resolve(new Response(JSON.stringify({ ok: true, numPages: 1, items: [{ id: "1", bvid: "BV1", url: "", title: "STALE_FIRST_RESULT", cover: "", backdrop: "" }] }), { status: 200 }));
        await flushAsync(20);
      });
      assertRequirement(
        searchMount.container.textContent.includes("SECOND_RESULT") && !searchMount.container.textContent.includes("STALE_FIRST_RESULT"),
        "F21",
        `stale search result overwrote newer result: ${searchMount.container.textContent}`
      );
    } finally {
      await searchMount.unmount();
    }

    // PROBE-1 & PROBE-2: Cancel Next Episode on EOF + multi-part cid resume isolation
    biliStore.set({ danmakuEnabled: true, danmakuHalfScreen: false, preferredQn: 80, watchHistory: [] });
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string; params?: Record<string, unknown> };
      if (body.operation === "playUrl") {
        const cid = Number(body.params?.cid || 101);
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "mp4",
            videoUrl: `https://cdn.example.com/${cid}.mp4`,
            cid,
            aid: 100,
            bvid: "BV1MULTI",
            duration: 120,
            qualities: [{ qn: 80, label: "1080P" }],
            currentQn: 80
          }),
          { status: 200 }
        );
      }
      if (body.operation === "danmaku") {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const switched: Array<Record<string, unknown>> = [];
    const detail = {
      ok: true,
      kind: "ugc" as const,
      video: {
        bvid: "BV1MULTI",
        aid: 100,
        cid: 101,
        url: "https://www.bilibili.com/video/BV1MULTI",
        title: "Multi Part Lecture",
        desc: "",
        cover: "",
        backdrop: "",
        pubdate: 1700000000,
        duration: "02:00",
        tname: "科技",
        tags: [],
        parts: [
          { cid: 101, page: 1, title: "EP1", durationSec: 120 },
          { cid: 102, page: 2, title: "EP2", durationSec: 120 }
        ],
        stat: { view: 1, danmaku: 1, reply: 1, favorite: 1, coin: 1, share: 1, like: 1 }
      }
    };

    const Harness: React.FC<{ target: { bvid: string; aid: number; cid: number; page: number } }> = ({ target }) =>
      React.createElement(PlayerStage, {
        detail,
        target,
        onBack: () => {},
        onSwitchEpisodeOrVideo: (n) => switched.push(n),
        onOpenUpSpace: () => {},
        onRequireLogin: () => {},
        onPatchDetail: () => {}
      });

    const pMount = await mountReact(await wrapSystem(React.createElement(Harness, { target: { bvid: "BV1MULTI", aid: 100, cid: 101, page: 1 } })));
    try {
      await pMount.act(async () => {
        await flushAsync(30);
      });
      await pMount.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          url: "https://cdn.example.com/101.mp4",
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 110,
          position: 110,
          duration: 120,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(20);
      });
      const cancelBtn = pMount.container.querySelectorAll("button").find((b: { textContent: string }) => b.textContent.includes("取消"));
      assertRequirement(Boolean(cancelBtn), "F21", "missing Next Episode cancel button");
      await pMount.act(async () => {
        const propsKey = Object.keys(cancelBtn!).find((k) => k.startsWith("__reactProps$"));
        const onClick = propsKey ? (cancelBtn![propsKey] as { onClick?: () => void })?.onClick : undefined;
        onClick?.();
        let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = cancelBtn || null;
        while (node) {
          node.dispatchEvent?.({ type: "click", target: cancelBtn, bubbles: true, cancelable: true });
          node = (node.parentNode as typeof node) || null;
        }
        await flushAsync(20);
      });
      await pMount.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          url: "https://cdn.example.com/101.mp4",
          isPlaying: false,
          paused: true,
          isBuffering: false,
          buffering: false,
          currentTime: 119.9,
          position: 119.9,
          duration: 120,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(20);
      });
      assertRequirement(switched.length === 0, "F21", `EOF forced next episode despite cancel: ${JSON.stringify(switched)}`);

      // Switch to P2 (cid: 102) without startSeconds -> must open at 0, not P1's 119
      mockHost!.calls.length = 0;
      await pMount.update(await wrapSystem(React.createElement(Harness, { target: { bvid: "BV1MULTI", aid: 100, cid: 102, page: 2 } })));
      await pMount.act(async () => {
        await flushAsync(30);
      });
      const openCall = mockHost!.calls.find((e) => e.type === "nativePlayer.open");
      assertRequirement(openCall && openCall.startSeconds === 0, "F21", `P2 resumed at P1 timestamp: ${JSON.stringify(openCall)}`);
    } finally {
      await pMount.unmount();
    }
  });

  it("[T5-ADV-18] [F17] Iter4 Finding 3: webdavClient + live CrossHost avoid unencoded file:// # fragment sibling collision", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { pathToFileURL } = await import("node:url");
    const { startIsolatedCrossHost } = await import("../harness/crosshostHarness.mjs");
    const {
      listWebDAVDirectoryEntries,
      listWebDAVSubfolders,
      scanServerVideos,
      testWebDAVConnection
    } = await import("../../../TVWebUI/src/system-apps/nas-cinema/services/webdavClient");
    const host = await startIsolatedCrossHost();
    try {
      const mediaRoot = path.join(host.userDataDir, "media2");
      const wrongDir = path.join(mediaRoot, "Movie");
      const rightDir = path.join(mediaRoot, "Movie#1");
      fs.mkdirSync(wrongDir, { recursive: true });
      fs.mkdirSync(rightDir, { recursive: true });
      fs.writeFileSync(path.join(wrongDir, "wrong_folder.mp4"), "wrong");
      fs.writeFileSync(path.join(rightDir, "right_folder.mp4"), "right");

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        if (u.startsWith("/")) {
          return origFetch(`${host.baseUrl}${u}`, init);
        }
        return origFetch(input, init);
      }) as typeof fetch;

      for (const baseURL of [`file://${rightDir}`, pathToFileURL(rightDir).href]) {
        const srv = { id: "loc-hash", name: "HashRoot", baseURL, username: "", password: "" };
        const count = await testWebDAVConnection(srv);
        assertRequirement(count === 1, "F17", `expected 1 video for ${baseURL}, got ${count}`);

        const dirRes = await listWebDAVDirectoryEntries(srv, "/");
        assertRequirement(
          dirRes.files.length === 1 && dirRes.files[0].name === "right_folder.mp4",
          "F17",
          `listWebDAVDirectoryEntries collided for ${baseURL}: ${JSON.stringify(dirRes.files)}`
        );

        const subRes = await listWebDAVSubfolders(srv, "/");
        assertRequirement(subRes.videoCountInCurrent === 1, "F17", `unexpected subfolder count for ${baseURL}`);

        const scanRes = await scanServerVideos(srv);
        assertRequirement(
          scanRes.files.length === 1 && scanRes.files[0].fileName === "right_folder.mp4",
          "F17",
          `scanServerVideos collided for ${baseURL}: ${JSON.stringify(scanRes.files)}`
        );
      }
    } finally {
      await host.stop();
    }
  });

  it("[T5-ADV-24] [F6] [F5] Iter9: AppSwitcher, ControlCenter, and Sheet register Back handlers synchronously in useLayoutEffect on DOM commit", async () => {
    const { InputRouter, installKeyboard } = await import("../../../TVWebUI/src/system/input/InputRouter");
    const { SystemProvider } = await import("../../../TVWebUI/src/system/apps/AppManager");
    const { AppSwitcher } = await import("../../../TVWebUI/src/system/apps/AppSwitcher");
    const { ControlCenter } = await import("../../../TVWebUI/src/system/control-center/ControlCenter");
    const { Sheet } = await import("../../../TVWebUI/src/sdk/components");
    const { NativeBridge } = await import("../../../TVWebUI/src/system/bridge/nativeBridge");
    const { systemApps } = await import("../../../TVWebUI/src/appCatalog");

    vi.spyOn(NativeBridge.lifecycle, "getSnapshot").mockResolvedValue({
      hostMemoryMB: 256,
      systemFreeMB: 2048,
      lowMemory: false,
      channels: []
    });
    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "CoraBox",
      serverURL: "http://127.0.0.1:8765",
      lanIPs: [],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      audioDevices: [{ id: "auto", name: "Auto", active: true }],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    });

    const systemBack = vi.fn();
    InputRouter.setSystemHandlers({ home: vi.fn(), back: systemBack, command: () => false });

    const CommitProbe: React.FC<{ selector: string; onCommit: (hasNode: boolean) => void }> = ({ selector, onCommit }) => {
      React.useLayoutEffect(() => {
        onCommit(fakeDom!.document.querySelector(selector) !== null);
        InputRouter.back();
      }, [selector, onCommit]);
      return null;
    };

    const makeSys = (overrides: Record<string, unknown> = {}) => ({
      apps: systemApps,
      systemApps,
      externalCatalog: [],
      isExternalInstalled: () => false,
      installExternalApp: vi.fn(),
      uninstallExternalApp: vi.fn(),
      deleteExternalApp: vi.fn(async () => {}),
      reorderApps: vi.fn(),
      resetAppOrder: vi.fn(),
      swapOrMoveApp: () => false,
      phase: "home",
      activeApp: null,
      recentEntries: [],
      switcherOpen: false,
      setSwitcherOpen: vi.fn(),
      controlCenterOpen: false,
      setControlCenterOpen: vi.fn(),
      toggleControlCenter: vi.fn(),
      aiOpen: false,
      setAiOpen: vi.fn(),
      toggleAi: vi.fn(),
      refreshApps: async () => systemApps,
      launch: vi.fn(),
      exit: vi.fn(),
      quitApp: vi.fn(),
      quitAllApps: vi.fn(),
      evictUnderMemoryPressure: vi.fn(),
      toast: vi.fn(),
      registerIcon: vi.fn(),
      ...overrides
    });

    // 1) AppSwitcher synchronous commit-phase Back handling + Escape key dismissal
    const setSwitcherOpen = vi.fn();
    const switcherCommitted: boolean[] = [];
    const m1 = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeSys({ switcherOpen: true, setSwitcherOpen }) as never },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(AppSwitcher),
          React.createElement(CommitProbe, {
            selector: ".app-switcher-backdrop",
            onCommit: (ok) => switcherCommitted.push(ok)
          })
        )
      )
    );
    try {
      assertRequirement(switcherCommitted[0] === true, "F6", "AppSwitcher backdrop was not in DOM at commit");
      assertRequirement(
        setSwitcherOpen.mock.calls.some((args) => args[0] === false),
        "F6",
        "AppSwitcher did not register Back handler synchronously in useLayoutEffect"
      );
      assertRequirement(systemBack.mock.calls.length === 0, "F6", "System back fired instead of AppSwitcher");

      setSwitcherOpen.mockClear();
      const uninstallKb = installKeyboard();
      try {
        await m1.act(async () => {
          fakeDom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          fakeDom!.window.dispatchEvent(new KeyboardEvent("keyup", { key: "Escape" }));
        });
        assertRequirement(
          setSwitcherOpen.mock.calls.some((args) => args[0] === false),
          "F6",
          "Escape key did not dismiss AppSwitcher"
        );
      } finally {
        uninstallKb();
      }
    } finally {
      await m1.unmount();
    }

    // 2) ControlCenter synchronous commit-phase Back handling
    const setControlCenterOpen = vi.fn();
    const ccCommitted: boolean[] = [];
    const m2 = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeSys({ controlCenterOpen: true, setControlCenterOpen }) as never },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ControlCenter),
          React.createElement(CommitProbe, {
            selector: ".cc-backdrop",
            onCommit: (ok) => ccCommitted.push(ok)
          })
        )
      )
    );
    try {
      assertRequirement(ccCommitted[0] === true, "F5", "ControlCenter backdrop was not in DOM at commit");
      assertRequirement(
        setControlCenterOpen.mock.calls.some((args) => args[0] === false),
        "F5",
        "ControlCenter did not register Back handler synchronously in useLayoutEffect"
      );
      assertRequirement(systemBack.mock.calls.length === 0, "F5", "System back fired instead of ControlCenter");
    } finally {
      await m2.unmount();
    }

    // 3) SDK Sheet (useBack) synchronous commit-phase Back handling
    const onSheetClose = vi.fn();
    const sheetCommitted: boolean[] = [];
    const m3 = await mountReact(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(
          Sheet,
          { id: "t5-sync-sheet", open: true, onClose: onSheetClose, title: "Sync Sheet" },
          React.createElement("div", null, "Body")
        ),
        React.createElement(CommitProbe, {
          selector: ".tv-sheet-backdrop",
          onCommit: (ok) => sheetCommitted.push(ok)
        })
      )
    );
    try {
      assertRequirement(sheetCommitted[0] === true, "F6", "Sheet backdrop was not in DOM at commit");
      assertRequirement(onSheetClose.mock.calls.length === 1, "F6", "useBack did not register synchronously in useLayoutEffect");
      assertRequirement(systemBack.mock.calls.length === 0, "F6", "System back fired instead of Sheet");
    } finally {
      await m3.unmount();
    }
  });

  it("[T5-ADV-25] [F5] [F6] [F9] [F10] [F12] Iter10 Finding 1: system overlays isolate nav, Back, and GameStage passthroughMode over TVPlayerViewController and InstalledAppStage", async () => {
    const { InputRouter, installKeyboard } = await import("../../../TVWebUI/src/system/input/InputRouter");
    const { SystemProvider } = await import("../../../TVWebUI/src/system/apps/AppManager");
    const { ControlCenter } = await import("../../../TVWebUI/src/system/control-center/ControlCenter");
    const { CoraAgentHUD } = await import("../../../TVWebUI/src/system/ai/CoraAgentHUD");
    const { OobeSetupOverlay } = await import("../../../TVWebUI/src/system/oobe/OobeSetupOverlay");
    const { InstalledAppStage } = await import("../../../TVWebUI/src/system/apps/InstalledAppStage");
    const { NativeBridge } = await import("../../../TVWebUI/src/system/bridge/nativeBridge");
    const { TVPlayerViewController } = await import("@cora/sdk");
    const { GameStage } = await import("../../../TVWebUI/src/system-apps/ai-arcade/screens/GameStage");
    const { systemApps } = await import("../../../TVWebUI/src/appCatalog");

    const sampleEl = fakeDom!.document.createElement("div");
    const elProto = Object.getPrototypeOf(sampleEl) as { animate?: () => Record<string, unknown> };
    if (!elProto.animate) {
      elProto.animate = () => ({});
    }

    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "CoraBox",
      serverURL: "http://127.0.0.1:8765",
      lanIPs: [],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      audioDevices: [{ id: "auto", name: "Auto", active: true }],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    });
    vi.spyOn(NativeBridge.ai, "getConfig").mockResolvedValue({
      provider: "openai",
      baseURL: "",
      model: "gpt-4o-mini",
      systemPromptExtra: "",
      hasApiKey: false,
      maskedApiKey: "",
      visionMode: "auto",
      enableHostCli: true
    });

    const makeSys = (overrides: Record<string, unknown> = {}) => ({
      apps: systemApps,
      systemApps,
      externalCatalog: [],
      isExternalInstalled: () => false,
      installExternalApp: vi.fn(),
      uninstallExternalApp: vi.fn(),
      deleteExternalApp: vi.fn(async () => {}),
      reorderApps: vi.fn(),
      resetAppOrder: vi.fn(),
      swapOrMoveApp: () => false,
      phase: "open",
      activeApp: null,
      recentEntries: [],
      switcherOpen: false,
      setSwitcherOpen: vi.fn(),
      controlCenterOpen: false,
      setControlCenterOpen: vi.fn(),
      toggleControlCenter: vi.fn(),
      aiOpen: false,
      setAiOpen: vi.fn(),
      toggleAi: vi.fn(),
      refreshApps: async () => systemApps,
      launch: vi.fn(),
      exit: vi.fn(),
      quitApp: vi.fn(),
      quitAllApps: vi.fn(),
      evictUnderMemoryPressure: vi.fn(),
      toast: vi.fn(),
      registerIcon: vi.fn(),
      ...overrides
    });

    // 1) ControlCenter & CoraAgentHUD & OobeSetupOverlay over TVPlayerViewController
    const playerBack = vi.fn();
    const setAiOpen = vi.fn();
    const setControlCenterOpen = vi.fn();
    mockHost!.calls.length = 0;

    const mPvc = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeSys({ controlCenterOpen: true, setControlCenterOpen, setAiOpen }) as never },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(TVPlayerViewController, {
            src: "http://127.0.0.1:5244/dav/cast.mp4",
            preferNativeMpv: true,
            title: "Cast Video",
            onBack: playerBack
          }),
          React.createElement(ControlCenter, { castingActive: true })
        )
      )
    );
    try {
      await mPvc.act(async () => {
        await flushAsync(20);
        InputRouter.dispatch({ type: "nav", key: "right" });
        InputRouter.dispatch({ type: "nav", key: "down" });
        InputRouter.dispatch({ type: "nav", key: "select" });
        await flushAsync(10);
      });
      const leakedPlayerCalls = mockHost!.calls.filter(
        (m) => m.type === "nativePlayer.seekDelta" || m.type === "nativePlayer.togglePlay"
      );
      assertRequirement(leakedPlayerCalls.length === 0, "F12", `ControlCenter leaked player calls: ${JSON.stringify(leakedPlayerCalls)}`);
      assertRequirement(mPvc.container.querySelector(".tv-pvc-drawer") === null, "F12", "TVPlayerViewController drawer opened behind ControlCenter");
      assertRequirement(playerBack.mock.calls.length === 0, "F12", "TVPlayerViewController exited behind ControlCenter");

      // Switch to CoraAgentHUD over TVPlayerViewController
      await mPvc.update(
        React.createElement(
          SystemProvider,
          { value: makeSys({ aiOpen: true, setAiOpen }) as never },
          React.createElement(
            React.Fragment,
            null,
            React.createElement(TVPlayerViewController, {
              src: "http://127.0.0.1:5244/dav/cast.mp4",
              preferNativeMpv: true,
              title: "Cast Video",
              onBack: playerBack
            }),
            React.createElement(CoraAgentHUD, { open: true, onClose: () => setAiOpen(false) })
          )
        )
      );
      await mPvc.act(async () => {
        await flushAsync(15);
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(10);
      });
      assertRequirement(mPvc.container.querySelector(".tv-pvc-drawer") === null, "F12", "TVPlayerViewController drawer opened behind CoraAgentHUD");

      // Switch to OobeSetupOverlay over TVPlayerViewController
      await mPvc.update(
        React.createElement(
          SystemProvider,
          { value: makeSys() as never },
          React.createElement(
            React.Fragment,
            null,
            React.createElement(TVPlayerViewController, {
              src: "http://127.0.0.1:5244/dav/cast.mp4",
              preferNativeMpv: true,
              title: "Cast Video",
              onBack: playerBack
            }),
            React.createElement(OobeSetupOverlay, { forceOpen: true })
          )
        )
      );
      await mPvc.act(async () => {
        await flushAsync(15);
        InputRouter.dispatch({ type: "nav", key: "down" });
        InputRouter.dispatch({ type: "nav", key: "back" });
        await flushAsync(10);
      });
      assertRequirement(mPvc.container.querySelector(".tv-pvc-drawer") === null, "F9", "TVPlayerViewController drawer opened behind OobeSetupOverlay");
      assertRequirement(playerBack.mock.calls.length === 0, "F9", "TVPlayerViewController handled back behind OobeSetupOverlay");
    } finally {
      await mPvc.unmount();
    }

    // 2) ControlCenter suspends GameStage passthroughMode and restores it cleanly when closed
    const rawKeys: string[] = [];
    const offRaw = InputRouter.onRawKey((ev) => rawKeys.push(ev.key));
    const uninstallKb = installKeyboard();
    const demoGame = {
      id: "g-t5",
      title: "Demo Game",
      category: "Arcade",
      url: "about:blank",
      controlsHint: ""
    };
    const mGame = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeSys({ controlCenterOpen: true }) as never },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(GameStage, { game: demoGame, onExit: () => {} }),
          React.createElement(ControlCenter)
        )
      )
    );
    try {
      await mGame.act(async () => {
        await flushAsync(15);
      });
      assertRequirement(InputRouter.isPassthroughMode() === false, "F6", "passthroughMode remained active while ControlCenter open");
      fakeDom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
      assertRequirement(rawKeys.length === 0, "F6", `GameStage rawKey received keys while ControlCenter open: ${JSON.stringify(rawKeys)}`);

      await mGame.update(
        React.createElement(
          SystemProvider,
          { value: makeSys({ controlCenterOpen: false }) as never },
          React.createElement(
            React.Fragment,
            null,
            React.createElement(GameStage, { game: demoGame, onExit: () => {} }),
            React.createElement(ControlCenter)
          )
        )
      );
      await mGame.act(async () => {
        await flushAsync(15);
      });
      assertRequirement(InputRouter.isPassthroughMode() === true, "F6", "passthroughMode did not restore after ControlCenter closed");
    } finally {
      uninstallKb();
      offRaw();
      await mGame.unmount();
    }

    // 3) ControlCenter over InstalledAppStage: remote nav:back closes ControlCenter without exiting app
    let instCcOpen = true;
    const instExit = vi.fn();
    const instManifest = {
      id: "ext-t5",
      tier: "external" as const,
      category: "Tools",
      kind: "installed" as const,
      name: "Installed Test",
      description: "Test",
      tint: "#0A84FF",
      entryUrl: "about:blank",
      icon: { layers: [] }
    };
    const mInst = await mountReact(
      React.createElement(
        SystemProvider,
        {
          value: makeSys({
            controlCenterOpen: instCcOpen,
            setControlCenterOpen: (v: boolean) => {
              instCcOpen = v;
            }
          }) as never
        },
        React.createElement(
          React.Fragment,
          null,
          React.createElement(InstalledAppStage, { app: instManifest, launch: {}, active: true, onExit: instExit }),
          React.createElement(ControlCenter)
        )
      )
    );
    try {
      await mInst.act(async () => {
        await flushAsync(15);
        InputRouter.dispatch({ type: "nav", key: "back" });
      });
      assertRequirement(instCcOpen === false, "F6", "ControlCenter did not close on remote nav:back");
      assertRequirement(instExit.mock.calls.length === 0, "F6", "InstalledAppStage exited instead of closing ControlCenter");
    } finally {
      await mInst.unmount();
    }
  });

  it("[T5-ADV-30] [F17] [F18] Bug 3: FilesBrowser & FolderPickerSheet discard stale slow WebDAV PROPFIND responses across server/directory switches", async () => {
    const { NativeBridge } = await import("@cora/sdk");
    const { FilesBrowser } = await import("../../../TVWebUI/src/system-apps/nas-cinema/screens/FilesBrowser");
    const { FolderPickerSheet } = await import("../../../TVWebUI/src/system-apps/nas-cinema/screens/FolderPickerSheet");

    const slowDirDeferred = deferred<{ ok: boolean; status: number; body: string }>();
    const propfindCalls: string[] = [];

    const mkDavXml = (basePath: string, folders: string[]) =>
      `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
        <D:response><D:href>${basePath}</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        ${folders
          .map(
            (f) =>
              `<D:response><D:href>${basePath}${f}/</D:href><D:propstat><D:prop><D:displayname>${f}</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`
          )
          .join("")}
      </D:multistatus>`;

    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (req) => {
      propfindCalls.push(req.url);
      if (req.url === "http://127.0.0.1:5244/dav1/") {
        return { ok: true, status: 207, body: mkDavXml("/dav1/", ["SlowDir"]) };
      }
      if (req.url === "http://127.0.0.1:5244/dav1/SlowDir/") {
        return await slowDirDeferred.promise;
      }
      if (req.url === "http://127.0.0.1:5244/dav2/") {
        return { ok: true, status: 207, body: mkDavXml("/dav2/", ["FastSrv2Dir"]) };
      }
      return { ok: true, status: 207, body: mkDavXml("/dav/", []) };
    });

    const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
      if (!el) return;
      const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
      let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
      while (node) {
        node.dispatchEvent?.(ev);
        node = (node.parentNode as typeof node) || null;
      }
    };

    const servers = [
      { id: "srv1", name: "NAS-A", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" },
      { id: "srv2", name: "NAS-B", baseURL: "http://127.0.0.1:5244/dav2", username: "", password: "" }
    ];

    // 1) FilesBrowser race: NAS-A /SlowDir (slow) -> switch to NAS-B / (fast) -> resolve NAS-A /SlowDir
    const mFiles = await mountReact(
      await wrapSystem(
        React.createElement(FilesBrowser, {
          servers,
          scrollTopSignal: 0,
          onScrollTopChange: () => {},
          onPlayRawFile: () => {},
          onOpenSettings: () => {}
        })
      )
    );
    try {
      await mFiles.act(async () => {
        await flushAsync(20);
      });
      expect(mFiles.container.textContent).toContain("SlowDir");

      const slowBtn = mFiles.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("SlowDir"));
      const srv2Btn = mFiles.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.trim() === "NAS-B");
      expect(slowBtn).toBeDefined();
      expect(srv2Btn).toBeDefined();

      // Click SlowDir on NAS-A (deferred), then switch to NAS-B (resolves immediately)
      await mFiles.act(async () => {
        clickEl(slowBtn);
        await flushAsync(5);
        clickEl(srv2Btn);
        await flushAsync(20);
      });

      const midCrumb = mFiles.container.querySelector(".nas-files-crumb")?.textContent?.trim() || "";
      assertRequirement(
        midCrumb === "NAS-B · /" && mFiles.container.textContent.includes("FastSrv2Dir"),
        "F17",
        `FilesBrowser did not settle on NAS-B /: crumb=${midCrumb}`
      );

      // Now resolve stale NAS-A /SlowDir PROPFIND
      await mFiles.act(async () => {
        slowDirDeferred.resolve({ ok: true, status: 207, body: mkDavXml("/dav1/SlowDir/", ["StaleNestedDir"]) });
        await flushAsync(25);
      });

      const crumbAfter = mFiles.container.querySelector(".nas-files-crumb")?.textContent?.trim() || "";
      assertRequirement(
        crumbAfter === "NAS-B · /" &&
          mFiles.container.textContent.includes("FastSrv2Dir") &&
          !mFiles.container.textContent.includes("StaleNestedDir"),
        "F17",
        `Stale NAS-A /SlowDir PROPFIND overwrote NAS-B /: crumb=${crumbAfter}, text=${mFiles.container.textContent}`
      );
    } finally {
      await mFiles.unmount();
    }

    // 2) FolderPickerSheet race: open /SlowSub (slow) -> goUp / (fast) -> resolve /SlowSub
    const slowPickerDeferred = deferred<{ ok: boolean; status: number; body: string }>();
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (req) => {
      if (req.url === "http://127.0.0.1:5244/dav1/") {
        return { ok: true, status: 207, body: mkDavXml("/dav1/", ["SlowSub", "RootKeepDir"]) };
      }
      if (req.url === "http://127.0.0.1:5244/dav1/SlowSub/") {
        return await slowPickerDeferred.promise;
      }
      return { ok: true, status: 207, body: mkDavXml("/dav1/", []) };
    });

    const mPicker = await mountReact(
      await wrapSystem(
        React.createElement(FolderPickerSheet, {
          open: true,
          server: servers[0],
          initialSelectedPaths: [],
          onClose: () => {},
          onConfirm: () => {}
        })
      )
    );
    try {
      await mPicker.act(async () => {
        await flushAsync(20);
      });
      expect(mPicker.container.textContent).toContain("SlowSub");

      const enterSlowBtn = mPicker.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("SlowSub"));
      expect(enterSlowBtn).toBeDefined();

      // Click SlowSub (slow), then click 选中 or retry? Note goUp uses currentPath === "/" until slow resolves,
      // so test unmount/close OR re-render with updated server / retry while slow request is in flight:
      // Update server to a fast server while SlowSub is still pending on srv1
      await mPicker.act(async () => {
        clickEl(enterSlowBtn);
        await flushAsync(5);
      });

      vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
        ok: true,
        status: 207,
        body: mkDavXml("/dav2/", ["FastPickerRootDir"])
      });

      await mPicker.update(
        await wrapSystem(
          React.createElement(FolderPickerSheet, {
            open: true,
            server: servers[1],
            initialSelectedPaths: [],
            onClose: () => {},
            onConfirm: () => {}
          })
        )
      );
      await mPicker.act(async () => {
        await flushAsync(20);
      });
      expect(mPicker.container.textContent).toContain("FastPickerRootDir");

      await mPicker.act(async () => {
        slowPickerDeferred.resolve({ ok: true, status: 207, body: mkDavXml("/dav1/SlowSub/", ["StalePickerChild"]) });
        await flushAsync(25);
      });

      const pickerCrumb = mPicker.container.querySelector(".nas-folder-crumb")?.textContent?.trim() || "";
      assertRequirement(
        pickerCrumb === "/" &&
          mPicker.container.textContent.includes("FastPickerRootDir") &&
          !mPicker.container.textContent.includes("StalePickerChild"),
        "F18",
        `FolderPickerSheet stale PROPFIND overwrote newer server root: crumb=${pickerCrumb}`
      );
    } finally {
      await mPicker.unmount();
    }
  });

  it("[T5-ADV-37] [F12] Iter13 Finding 4: NasPlayerScreen discards pending OpenSubtitles search & download started on EP1 after switching to EP2", async () => {
    const addSubtitleCalls: Array<Record<string, unknown>> = [];
    mockHost!.cleanup();
    mockHost = installMockCoraHost({
      onPostMessage(msg: Record<string, unknown>) {
        if (msg.type === "nativePlayer.addSubtitle") addSubtitleCalls.push(msg);
      }
    });

    const { InputRouter } = await import("../../../TVWebUI/src/system/input/InputRouter");
    const { NasPlayerScreen } = await import("../../../TVWebUI/src/system-apps/nas-cinema/screens/NasPlayerScreen");
    const { DEFAULT_NAS_SETTINGS } = await import("../../../TVWebUI/src/system-apps/nas-cinema/store");

    const ep1File = {
      id: "ep1-file",
      serverID: "srv-1",
      fileName: "Show.S01E01.mkv",
      parentFolder: "TV",
      remoteURL: "http://127.0.0.1:5244/dav/Show.S01E01.mkv",
      sizeBytes: 1024,
      seasonNumber: 1,
      episodeNumber: 1,
      subtitleURLs: []
    };
    const ep2File = {
      id: "ep2-file",
      serverID: "srv-1",
      fileName: "Show.S01E02.mkv",
      parentFolder: "TV",
      remoteURL: "http://127.0.0.1:5244/dav/Show.S01E02.mkv",
      sizeBytes: 1024,
      seasonNumber: 1,
      episodeNumber: 2,
      subtitleURLs: []
    };
    const media = {
      id: "show-1",
      kind: "tvSeries" as const,
      title: "Show",
      originalTitle: "Show",
      year: "2024",
      rating: 8.5,
      overview: "",
      genres: [],
      resolutionBadge: "4K",
      files: [ep1File, ep2File]
    };
    const servers = [{ id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav", username: "", password: "" }];

    const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
      if (!el) return;
      const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
      let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
      while (node) {
        node.dispatchEvent?.(ev);
        node = (node.parentNode as typeof node) || null;
      }
    };

    // Case A: EP1 search resolves after switching to EP2 -> must be discarded
    const deferredSearch1 = deferred<Response>();
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/subtitles/search")) {
        return deferredSearch1.promise;
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const mountedSearch = await mountReact(
      await wrapSystem(
        React.createElement(NasPlayerScreen, {
          media,
          file: ep1File,
          servers,
          history: {},
          settings: { ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "k-test" },
          startSeconds: 0,
          onProgress: () => {},
          onPlayFile: () => {},
          onExit: () => {}
        })
      )
    );
    try {
      await mountedSearch.act(async () => {
        await flushAsync(15);
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(15);
      });
      const subTab = mountedSearch.container
        .querySelectorAll(".tv-btn")
        .find((b: { textContent: string }) => b.textContent.trim() === "字幕");
      await mountedSearch.act(async () => {
        clickEl(subTab);
        await flushAsync(15);
      });
      const searchBtn = mountedSearch.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("搜索字幕"));
      expect(searchBtn).toBeDefined();

      await mountedSearch.act(async () => {
        clickEl(searchBtn);
        await flushAsync(10);
      });

      // Switch to EP2 while EP1 search is still pending
      await mountedSearch.update(
        await wrapSystem(
          React.createElement(NasPlayerScreen, {
            media,
            file: ep2File,
            servers,
            history: {},
            settings: { ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "k-test" },
            startSeconds: 0,
            onProgress: () => {},
            onPlayFile: () => {},
            onExit: () => {}
          })
        )
      );
      await mountedSearch.act(async () => {
        deferredSearch1.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              items: [{ fileId: 101, fileName: "STALE_EP1_SEARCH.srt", language: "zh-cn", downloadCount: 50, ratings: 8.5 }]
            }),
            { status: 200 }
          )
        );
        await flushAsync(20);
      });

      assertRequirement(
        !mountedSearch.container.textContent.includes("STALE_EP1_SEARCH.srt"),
        "F12",
        `Stale EP1 OpenSubtitles search result leaked into EP2: ${mountedSearch.container.textContent}`
      );
    } finally {
      await mountedSearch.unmount();
    }

    // Case B: EP1 download started -> switch to EP2 -> EP1 download resolves -> zero addSubtitle, empty mountedSubs, reset onlineSubs
    addSubtitleCalls.length = 0;
    const deferredDl1 = deferred<Response>();
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes("/api/subtitles/search")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [{ fileId: 202, fileName: "EP1_SUB_ITEM.srt", language: "zh-cn", downloadCount: 99, ratings: 9.2 }]
          }),
          { status: 200 }
        );
      }
      if (String(url).includes("/api/subtitles/download")) {
        return deferredDl1.promise;
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    }) as typeof fetch;

    const mountedDl = await mountReact(
      await wrapSystem(
        React.createElement(NasPlayerScreen, {
          media,
          file: ep1File,
          servers,
          history: {},
          settings: { ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "k-test" },
          startSeconds: 0,
          onProgress: () => {},
          onPlayFile: () => {},
          onExit: () => {}
        })
      )
    );
    try {
      await mountedDl.act(async () => {
        await flushAsync(15);
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(15);
      });
      const subTab = mountedDl.container
        .querySelectorAll(".tv-btn")
        .find((b: { textContent: string }) => b.textContent.trim() === "字幕");
      await mountedDl.act(async () => {
        clickEl(subTab);
        await flushAsync(15);
      });
      const searchBtn = mountedDl.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("搜索字幕"));
      await mountedDl.act(async () => {
        clickEl(searchBtn);
        await flushAsync(20);
      });

      const resultsBox = mountedDl.container.querySelector(".nas-sub-results");
      expect(resultsBox).toBeDefined();
      const subRow = resultsBox!
        .querySelectorAll(".tv-row")
        .find((r: { textContent: string }) => r.textContent.includes("EP1_SUB_ITEM.srt"));
      expect(subRow).toBeDefined();

      // Start EP1 subtitle download, then switch to EP2 before download resolves
      await mountedDl.act(async () => {
        clickEl(subRow);
        await flushAsync(10);
      });

      await mountedDl.update(
        await wrapSystem(
          React.createElement(NasPlayerScreen, {
            media,
            file: ep2File,
            servers,
            history: {},
            settings: { ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "k-test" },
            startSeconds: 0,
            onProgress: () => {},
            onPlayFile: () => {},
            onExit: () => {}
          })
        )
      );
      await mountedDl.act(async () => {
        deferredDl1.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              localPath: "/tmp/ep1_downloaded.srt",
              fileName: "ep1_downloaded.srt",
              format: "srt"
            }),
            { status: 200 }
          )
        );
        await flushAsync(25);
      });

      assertRequirement(
        addSubtitleCalls.length === 0,
        "F12",
        `EP1 subtitle download leaked NativeBridge.player.addSubtitle into EP2: ${JSON.stringify(addSubtitleCalls)}`
      );
      assertRequirement(
        !mountedDl.container.textContent.includes("ep1_downloaded.srt") &&
          !mountedDl.container.textContent.includes("EP1_SUB_ITEM.srt") &&
          !mountedDl.container.textContent.includes("已挂载字幕") &&
          !mountedDl.container.textContent.includes("下载中"),
        "F12",
        `EP1 subtitle state leaked into EP2: ${mountedDl.container.textContent}`
      );
    } finally {
      await mountedDl.unmount();
    }
  });

  it("[T5-ADV-39] [F12] [F21] Iter16 Bug 1: TVNavigationStack isolates AppActiveCtx for covered PlayerStage -> UpSpace -> Back and HTML5 TVPlayerViewController/TVVideoPlayer", async () => {
    const { InputRouter } = await import("../../../TVWebUI/src/system/input/InputRouter");
    const { FocusEngine } = await import("../../../TVWebUI/src/system/focus/FocusEngine");
    const { TVNavigationStack, useNavigationStack, TVPlayerViewController, TVVideoPlayer, TVButton } = await import("@cora/sdk");
    const { BilibiliApp } = await import("../../../../coratvos-apps/coratvos-bilibili/src/App");

    const sampleEl = fakeDom!.document.createElement("div");
    const elProto = Object.getPrototypeOf(sampleEl) as { animate?: () => Record<string, unknown> };
    if (!elProto.animate) {
      elProto.animate = () => ({});
    }

    const clickEl = (el: { dispatchEvent?: (ev: Record<string, unknown>) => void; parentNode?: unknown } | undefined) => {
      if (!el) return;
      const ev: Record<string, unknown> = { type: "click", target: el, bubbles: true, cancelable: true };
      let node: { dispatchEvent?: (e: Record<string, unknown>) => void; parentNode?: unknown } | null = el;
      while (node) {
        node.dispatchEvent?.(ev);
        node = (node.parentNode as typeof node) || null;
      }
    };

    // Part 1: Real BilibiliApp PlayerStage -> UpSpace -> Back (native mpv)
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { operation?: string; params?: Record<string, unknown> };
      const op = body.operation;
      if (op === "userProfile") {
        return new Response(JSON.stringify({ ok: true, loggedIn: true, mid: 1, name: "Tester" }), { status: 200 });
      }
      if (op === "homeFeed") {
        return new Response(
          JSON.stringify({
            ok: true,
            heroItems: [
              {
                id: "hero-1",
                bvid: "BV1STACK",
                aid: 901,
                cid: 902,
                url: "https://www.bilibili.com/video/BV1STACK",
                title: "Stack Isolation Hero",
                author: "TechUP",
                cover: "",
                backdrop: ""
              }
            ],
            shelves: [
              {
                id: "s-home",
                title: "推荐视频",
                items: [
                  {
                    id: "card-1",
                    bvid: "BV1STACK",
                    aid: 901,
                    cid: 902,
                    url: "https://www.bilibili.com/video/BV1STACK",
                    title: "Stack Isolation Video",
                    author: "TechUP",
                    cover: "",
                    backdrop: ""
                  }
                ]
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (op === "videoDetail") {
        return new Response(
          JSON.stringify({
            ok: true,
            kind: "ugc",
            loggedIn: true,
            video: {
              bvid: "BV1STACK",
              aid: 901,
              cid: 902,
              url: "https://www.bilibili.com/video/BV1STACK",
              title: "Stack Isolation Video",
              desc: "Desc",
              cover: "",
              backdrop: "",
              pubdate: 1700000000,
              duration: "05:00",
              tname: "科技",
              tags: [],
              parts: [{ cid: 902, page: 1, title: "P1", durationSec: 300 }],
              stat: { view: 100, danmaku: 5, reply: 1, favorite: 2, coin: 1, share: 0, like: 3 }
            },
            owner: { mid: 888, name: "TechUP", avatar: "", sign: "UP bio", fans: 5000, following: false },
            relation: { liked: false, coinCount: 0, favorited: false, following: false },
            related: [],
            comments: []
          }),
          { status: 200 }
        );
      }
      if (op === "playUrl") {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: "mp4",
            videoUrl: "https://upos.bilivideo.com/stack-test.mp4",
            cid: 902,
            aid: 901,
            bvid: "BV1STACK",
            duration: 300,
            qualities: [{ qn: 80, label: "1080P" }],
            currentQn: 80
          }),
          { status: 200 }
        );
      }
      if (op === "danmaku") {
        return new Response(JSON.stringify({ ok: true, items: [] }), { status: 200 });
      }
      if (op === "upSpace") {
        return new Response(
          JSON.stringify({
            ok: true,
            profile: { mid: 888, name: "TechUP", avatar: "", sign: "UP bio", fans: 5000, following: false },
            videos: [
              {
                id: "up-v1",
                bvid: "BV1UPV1",
                aid: 991,
                cid: 992,
                url: "https://www.bilibili.com/video/BV1UPV1",
                title: "UP Second Video",
                cover: "",
                backdrop: ""
              }
            ],
            hasMore: false
          }),
          { status: 200 }
        );
      }
      if (op === "followUser") {
        return new Response(JSON.stringify({ ok: true, following: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const biliMount = await mountReact(await wrapSystem(React.createElement(BilibiliApp, { launch: {} })));
    try {
      await biliMount.act(async () => {
        await flushAsync(30);
      });

      // Open VideoDetail -> PlayerStage
      const heroPlayBtn = biliMount.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("立即观看") || b.textContent.includes("立即播放"));
      if (heroPlayBtn) {
        await biliMount.act(async () => {
          clickEl(heroPlayBtn);
          await flushAsync(40);
        });
      } else {
        const poster = biliMount.container.querySelector(".tv-poster");
        expect(poster).toBeDefined();
        await biliMount.act(async () => {
          clickEl(poster!);
          await flushAsync(30);
        });
        const playBtn = biliMount.container
          .querySelectorAll("button")
          .find((b: { textContent: string }) => b.textContent.includes("播放"));
        expect(playBtn).toBeDefined();
        await biliMount.act(async () => {
          clickEl(playBtn);
          await flushAsync(40);
        });
      }

      const openCallsBefore = mockHost!.calls.filter((c) => c.type === "nativePlayer.open");
      assertRequirement(openCallsBefore.length === 1, "F21", `Expected 1 nativePlayer.open on PlayerStage, got ${openCallsBefore.length}`);

      // Simulate native playback progress to 47.5s and verify underlay is acquired
      await biliMount.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          url: "https://upos.bilivideo.com/stack-test.mp4",
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 47.5,
          position: 47.5,
          duration: 300,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(15);
      });
      assertRequirement(
        fakeDom!.document.documentElement.classList.contains("native-video-playing") === true,
        "F12",
        "Expected native-video-playing underlay active on PlayerStage"
      );

      // Open drawer -> 互动三连 -> 进入 TechUP 的个人空间
      await biliMount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "down" });
        await flushAsync(15);
      });
      const socialTab = biliMount.container
        .querySelectorAll("button")
        .find((b: { textContent: string }) => b.textContent.includes("互动三连"));
      expect(socialTab).toBeDefined();
      await biliMount.act(async () => {
        clickEl(socialTab);
        await flushAsync(15);
      });

      mockHost!.calls.length = 0;
      const enterUpRow = biliMount.container
        .querySelectorAll(".tv-row")
        .find((r: { textContent: string }) => r.textContent.includes("进入 TechUP 的个人空间"));
      expect(enterUpRow).toBeDefined();
      await biliMount.act(async () => {
        clickEl(enterUpRow);
        await flushAsync(40);
      });

      const layersOnSpace = biliMount.container.querySelectorAll(".tv-nav-layer");
      assertRequirement(
        layersOnSpace.length >= 2 &&
          layersOnSpace[layersOnSpace.length - 1].classList.contains("is-top") &&
          layersOnSpace[layersOnSpace.length - 2].classList.contains("is-under") &&
          layersOnSpace[layersOnSpace.length - 1].textContent.includes("TechUP"),
        "F21",
        "UpSpace was not pushed cleanly on top of PlayerStage"
      );

      const stopOnPush = mockHost!.calls.filter((c) => c.type === "nativePlayer.stop");
      assertRequirement(
        stopOnPush.length === 1,
        "F12",
        `Expected exactly 1 nativePlayer.stop when UpSpace pushed over PlayerStage, got ${stopOnPush.length}`
      );
      assertRequirement(
        fakeDom!.document.documentElement.classList.contains("native-video-playing") === false,
        "F12",
        "native-video-playing underlay remained active while covered by UpSpace"
      );

      // Give UpSpace focusables distinct horizontal coordinates so FocusEngine.move('right'/'left') actually traverses
      const topLayer = layersOnSpace[layersOnSpace.length - 1];
      const topFocusables = topLayer.querySelectorAll(".focusable");
      topFocusables.forEach((el: { getBoundingClientRect?: () => unknown }, idx: number) => {
        el.getBoundingClientRect = () => ({
          left: idx * 220,
          top: 100,
          width: 180,
          height: 50,
          right: idx * 220 + 180,
          bottom: 150,
          x: idx * 220,
          y: 100,
          toJSON() {
            return this;
          }
        });
      });
      await biliMount.act(async () => {
        FocusEngine.ensureFocus();
        await flushAsync(10);
      });

      const moveSpy = vi.spyOn(FocusEngine, "move");
      const selectSpy = vi.spyOn(FocusEngine, "select");
      mockHost!.calls.length = 0;

      await biliMount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "right" });
        InputRouter.dispatch({ type: "nav", key: "left" });
        InputRouter.dispatch({ type: "nav", key: "select" });
        await flushAsync(20);
      });

      assertRequirement(
        moveSpy.mock.calls.length >= 2 && selectSpy.mock.calls.length >= 1,
        "F21",
        `D-pad input on UpSpace did not route to FocusEngine: move=${moveSpy.mock.calls.length}, select=${selectSpy.mock.calls.length}`
      );
      const leakedNavCalls = mockHost!.calls.filter(
        (c) => c.type === "nativePlayer.seekDelta" || c.type === "nativePlayer.togglePlay"
      );
      assertRequirement(
        leakedNavCalls.length === 0,
        "F12",
        `Covered PlayerStage hijacked D-pad commands on UpSpace: ${JSON.stringify(leakedNavCalls)}`
      );
      moveSpy.mockRestore();
      selectSpy.mockRestore();

      // Press Back on UpSpace -> must pop back to PlayerStage without extra nativePlayer.stop hijack, and resume at ~47.5s
      mockHost!.calls.length = 0;
      await biliMount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "back" });
        await flushAsync(30);
      });

      const layersAfterBack = biliMount.container.querySelectorAll(".tv-nav-layer");
      assertRequirement(
        layersAfterBack.length === layersOnSpace.length - 1,
        "F21",
        `Back did not pop UpSpace: before=${layersOnSpace.length}, after=${layersAfterBack.length}`
      );
      const stopAfterBack = mockHost!.calls.filter((c) => c.type === "nativePlayer.stop");
      assertRequirement(
        stopAfterBack.length === 0,
        "F12",
        `Covered PlayerStage fired unexpected nativePlayer.stop on UpSpace Back: ${JSON.stringify(stopAfterBack)}`
      );
      const openOnResume = mockHost!.calls.filter((c) => c.type === "nativePlayer.open");
      assertRequirement(
        openOnResume.length === 1 && Number(openOnResume[0].startSeconds) >= 47,
        "F12",
        `PlayerStage did not resume at saved currentTime (> 1s): ${JSON.stringify(openOnResume)}`
      );
      await biliMount.act(async () => {
        mockHost!.emit("playerTick", {
          isActive: true,
          url: "https://upos.bilivideo.com/stack-test.mp4",
          isPlaying: true,
          paused: false,
          isBuffering: false,
          buffering: false,
          currentTime: 48.0,
          position: 48.0,
          duration: 300,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no"
        });
        await flushAsync(15);
      });
      assertRequirement(
        fakeDom!.document.documentElement.classList.contains("native-video-playing") === true,
        "F12",
        "Expected native-video-playing underlay restored after popping UpSpace back to PlayerStage"
      );
    } finally {
      await biliMount.unmount();
    }

    // Part 2: TVNavigationStack + HTML5 <video> (!useNativeMpv) suspend/resume for TVPlayerViewController & TVVideoPlayer
    mockHost!.cleanup();
    (fakeDom!.window as { coraHost?: unknown }).coraHost = undefined;

    const attachVideoSpy = (v: Record<string, unknown> | null) => {
      expect(v).toBeDefined();
      const stats = { playCalls: 0, pauseCalls: 0 };
      v!.paused = false;
      v!.ended = false;
      v!.play = () => {
        stats.playCalls++;
        v!.paused = false;
        return Promise.resolve();
      };
      v!.pause = () => {
        stats.pauseCalls++;
        v!.paused = true;
      };
      return stats;
    };

    const pvcBack = vi.fn();
    let pushOverlayFn: (() => void) | null = null;
    const Html5PvcHarness: React.FC = () => {
      const nav = useNavigationStack<{ key: string; kind: "player" | "top" }>({ key: "pvc", kind: "player" });
      pushOverlayFn = () => nav.push({ key: "top", kind: "top" });
      return React.createElement(TVNavigationStack, {
        stack: nav.stack,
        onPop: nav.pop,
        renderScreen: (route) =>
          route.kind === "player"
            ? React.createElement(TVPlayerViewController, {
                src: "https://cdn.example.com/html5.mp4",
                preferNativeMpv: false,
                title: "HTML5 PVC",
                onBack: pvcBack
              })
            : React.createElement(TVButton, { autoFocus: true, onSelect: () => {} }, "TopLayerBtn")
      });
    };

    const html5Mount = await mountReact(await wrapSystem(React.createElement(Html5PvcHarness)));
    try {
      await html5Mount.act(async () => {
        await flushAsync(15);
      });
      const vEl = html5Mount.container.querySelector("video") as unknown as Record<string, unknown> | null;
      const stats = attachVideoSpy(vEl);

      // Push top layer while playing -> pauses HTML5 video
      await html5Mount.act(async () => {
        pushOverlayFn?.();
        await flushAsync(15);
      });
      assertRequirement(stats.pauseCalls === 1 && vEl!.paused === true, "F12", `HTML5 TVPlayerViewController did not pause on stack push: ${JSON.stringify(stats)}`);

      // D-pad select/back on top layer must not toggle video or fire pvcBack
      await html5Mount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "select" });
        await flushAsync(10);
      });
      assertRequirement(stats.playCalls === 0, "F12", "Select on covered top layer played hidden HTML5 video");

      await html5Mount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "back" });
        await flushAsync(15);
      });
      assertRequirement(pvcBack.mock.calls.length === 0, "F12", "Covered TVPlayerViewController fired onBack on top layer Back");
      assertRequirement(stats.playCalls === 1 && vEl!.paused === false, "F12", `HTML5 TVPlayerViewController did not resume on stack pop: ${JSON.stringify(stats)}`);

      // User pauses manually -> push top -> pop top -> must stay paused!
      await html5Mount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "select" });
        await flushAsync(10);
      });
      assertRequirement(stats.pauseCalls === 2 && vEl!.paused === true, "F12", "User select did not pause HTML5 video");
      const playsBeforeUserPausedStack = stats.playCalls;
      await html5Mount.act(async () => {
        pushOverlayFn?.();
        await flushAsync(10);
        InputRouter.dispatch({ type: "nav", key: "back" });
        await flushAsync(15);
      });
      assertRequirement(
        stats.playCalls === playsBeforeUserPausedStack && vEl!.paused === true,
        "F12",
        "User-paused HTML5 TVPlayerViewController auto-resumed after stack pop"
      );
    } finally {
      await html5Mount.unmount();
    }

    // TVVideoPlayer HTML5 suspend/resume inside TVNavigationStack
    const tvpExit = vi.fn();
    let pushTvpOverlayFn: (() => void) | null = null;
    const TvpHarness: React.FC = () => {
      const nav = useNavigationStack<{ key: string; kind: "player" | "top" }>({ key: "tvp", kind: "player" });
      pushTvpOverlayFn = () => nav.push({ key: "top", kind: "top" });
      return React.createElement(TVNavigationStack, {
        stack: nav.stack,
        onPop: nav.pop,
        renderScreen: (route) =>
          route.kind === "player"
            ? React.createElement(TVVideoPlayer, {
                mediaKey: "tvp-html5",
                src: "https://cdn.example.com/tvp.mp4",
                title: "HTML5 TVVideoPlayer",
                onExit: tvpExit
              })
            : React.createElement(TVButton, { autoFocus: true, onSelect: () => {} }, "TopTvpBtn")
      });
    };
    const tvpMount = await mountReact(await wrapSystem(React.createElement(TvpHarness)));
    try {
      await tvpMount.act(async () => {
        await flushAsync(15);
      });
      const vEl = tvpMount.container.querySelector("video") as unknown as Record<string, unknown> | null;
      const stats = attachVideoSpy(vEl);
      await tvpMount.act(async () => {
        pushTvpOverlayFn?.();
        await flushAsync(15);
      });
      assertRequirement(stats.pauseCalls === 1 && vEl!.paused === true, "F12", "TVVideoPlayer did not pause HTML5 video when covered in TVNavigationStack");
      await tvpMount.act(async () => {
        InputRouter.dispatch({ type: "nav", key: "back" });
        await flushAsync(15);
      });
      assertRequirement(tvpExit.mock.calls.length === 0, "F12", "Covered TVVideoPlayer fired onExit on top layer Back");
      assertRequirement(stats.playCalls === 1 && vEl!.paused === false, "F12", "TVVideoPlayer did not resume HTML5 video when popped back to top");
    } finally {
      await tvpMount.unmount();
    }
  });
});
