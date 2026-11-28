import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeBridge } from "@cora/sdk";
import { filterItemsForProfile, getProfileWatchHistory, resolveArtworkURL } from "../store";
import type { NASMediaItem, NASVideoFile, WebDAVServerConfig } from "../types";
import {
  dedupeSelectedPaths,
  joinWebDAVDirURL,
  listWebDAVSubfolders,
  scanServerVideos
} from "./webdavClient";
import { scrapeMediaIncremental } from "./tmdbScraper";

function buildDavXML(
  baseHref: string,
  selfProps: { etag?: string; lastModified?: string } = {},
  children: Array<{
    href: string;
    name: string;
    isDir?: boolean;
    size?: number;
    etag?: string;
    lastModified?: string;
  }> = []
) {
  const selfBlock = `
  <D:response>
    <D:href>${baseHref}</D:href>
    <D:propstat>
      <D:prop>
        <D:resourcetype><D:collection/></D:resourcetype>
        ${selfProps.etag ? `<D:getetag>${selfProps.etag}</D:getetag>` : ""}
        ${selfProps.lastModified ? `<D:getlastmodified>${selfProps.lastModified}</D:getlastmodified>` : ""}
      </D:prop>
    </D:propstat>
  </D:response>`;

  const childBlocks = children
    .map(
      (c) => `
  <D:response>
    <D:href>${c.href}</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>${c.name}</D:displayname>
        ${c.isDir ? "<D:resourcetype><D:collection/></D:resourcetype>" : `<D:resourcetype/><D:getcontentlength>${c.size ?? 1024}</D:getcontentlength>`}
        ${c.etag ? `<D:getetag>${c.etag}</D:getetag>` : ""}
        ${c.lastModified ? `<D:getlastmodified>${c.lastModified}</D:getlastmodified>` : ""}
      </D:prop>
    </D:propstat>
  </D:response>`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${selfBlock}${childBlocks}</D:multistatus>`;
}

describe("WebDAV path helpers & incremental scanning", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("dedupes overlapping selectedPaths and safely joins UTF-8 WebDAV URLs", () => {
    expect(dedupeSelectedPaths(["/电影/", "/电影/4K", "剧集/美剧", "/剧集/美剧/"])).toEqual([
      "/电影",
      "/剧集/美剧"
    ]);
    expect(dedupeSelectedPaths(["/", "/电影"])).toEqual([]);
    expect(joinWebDAVDirURL("http://192.168.1.10:5244/dav", "/电影/科幻")).toBe(
      "http://192.168.1.10:5244/dav/%E7%94%B5%E5%BD%B1/%E7%A7%91%E5%B9%BB/"
    );
  });

  it("lists subfolders and video counts without descending recursively", async () => {
    const spy = vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: buildDavXML("/dav/", {}, [
        { href: "/dav/%E7%94%B5%E5%BD%B1/", name: "电影", isDir: true },
        { href: "/dav/.hidden/", name: ".hidden", isDir: true },
        { href: "/dav/sample.mkv", name: "sample.mkv", size: 5000 }
      ])
    });

    const srv: WebDAVServerConfig = {
      id: "s1",
      name: "AList",
      baseURL: "http://127.0.0.1:5244/dav",
      username: "",
      password: ""
    };
    const res = await listWebDAVSubfolders(srv, "/");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.currentPath).toBe("/");
    expect(res.videoCountInCurrent).toBe(1);
    expect(res.folders.map((f) => f.relativePath)).toEqual(["/电影"]);
  });

  it("scans only selectedPaths and skips unchanged leaf folders via dirSnapshots", async () => {
    const queriedURLs: string[] = [];
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      queriedURLs.push(spec.url);
      if (spec.url.endsWith("/dav/%E7%94%B5%E5%BD%B1/")) {
        return {
          ok: true,
          status: 207,
          body: buildDavXML(
            "/dav/%E7%94%B5%E5%BD%B1/",
            { etag: "dir-movies-v1" },
            [
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/Fight.Club.1999.mkv",
                name: "Fight.Club.1999.mkv",
                size: 4096
              },
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/SubFolder/",
                name: "SubFolder",
                isDir: true,
                etag: "leaf-v1"
              }
            ]
          )
        };
      }
      if (spec.url.endsWith("/dav/%E7%94%B5%E5%BD%B1/SubFolder/")) {
        return {
          ok: true,
          status: 207,
          body: buildDavXML(
            "/dav/%E7%94%B5%E5%BD%B1/SubFolder/",
            { etag: "leaf-v1" },
            [
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/SubFolder/Inception.2010.mp4",
                name: "Inception.2010.mp4",
                size: 8192
              }
            ]
          )
        };
      }
      throw new Error(`Unexpected URL crawled: ${spec.url}`);
    });

    const srv: WebDAVServerConfig = {
      id: "s1",
      name: "NAS",
      baseURL: "http://127.0.0.1:5244/dav",
      username: "",
      password: "",
      selectedPaths: ["/电影"]
    };

    const first = await scanServerVideos(srv);
    expect(first.files).toHaveLength(2);
    // 确保只扫描了选中的 /电影 及其子目录，没有扫描根目录 /dav/
    expect(queriedURLs).toEqual([
      "http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/",
      "http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/SubFolder/"
    ]);

    // 第二次增量扫描：叶子目录 SubFolder etag 未变，应直接命中缓存跳过 PROPFIND
    queriedURLs.length = 0;
    const second = await scanServerVideos(srv, undefined, { prevSnapshots: first.snapshots });
    expect(second.files).toHaveLength(2);
    expect(second.reusedDirs).toBe(1);
    expect(queriedURLs).toEqual(["http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/"]);
  });
});

describe("Incremental TMDB + Fanart.tv scraper & artwork cache URLs", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("maps TMDB & Fanart.tv URLs to /api/img-cache", () => {
    expect(resolveArtworkURL("https://image.tmdb.org/t/p/w500/abc.jpg")).toBe(
      "/api/img-cache?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw500%2Fabc.jpg"
    );
    expect(resolveArtworkURL("https://assets.fanart.tv/fanart/logo.png")).toBe(
      "/api/img-cache?url=https%3A%2F%2Fassets.fanart.tv%2Ffanart%2Flogo.png"
    );
    expect(resolveArtworkURL("/games/demo/cover.svg")).toBe("/games/demo/cover.svg");
  });

  it("scrapes TMDB + Fanart on first run, then makes zero API requests on incremental scans", async () => {
    const requestedURLs: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedURLs.push(url);
      if (url.includes("api.themoviedb.org/3/search/movie")) {
        if (url.includes("Fight")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 550,
                  title: "搏击俱乐部",
                  original_title: "Fight Club",
                  release_date: "1999-10-15",
                  vote_average: 8.4,
                  overview: "失眠症患者的故事",
                  poster_path: "/p1.jpg",
                  backdrop_path: "/b1.jpg",
                  genre_ids: [18]
                }
              ]
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (url.includes("api.themoviedb.org/3/search/tv")) {
        if (url.includes("Severance")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  id: 95396,
                  name: "人生切割术",
                  original_name: "Severance",
                  first_air_date: "2022-02-18",
                  vote_average: 8.4,
                  overview: "记忆切割",
                  poster_path: "/tvp.jpg",
                  backdrop_path: "/tvb.jpg",
                  genre_ids: [18]
                }
              ]
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      if (url.includes("api.themoviedb.org/3/tv/95396/external_ids")) {
        return new Response(JSON.stringify({ tvdb_id: 371980 }), { status: 200 });
      }
      if (url.includes("webservice.fanart.tv/v3/movies/550")) {
        return new Response(
          JSON.stringify({
            hdmovielogo: [
              { lang: "en", likes: "10", url: "https://assets.fanart.tv/fanart/fight-en.png" },
              { lang: "zh", likes: "2", url: "https://assets.fanart.tv/fanart/fight-zh.png" }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes("webservice.fanart.tv/v3/tv/371980")) {
        return new Response(
          JSON.stringify({
            hdtvlogo: [{ lang: "en", likes: "5", url: "https://assets.fanart.tv/fanart/sev-en.png" }]
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const files: NASVideoFile[] = [
      {
        id: "f1",
        serverID: "s1",
        fileName: "Fight.Club.1999.1080p.mkv",
        parentFolder: "Movies",
        remoteURL: "http://nas/Fight.Club.1999.1080p.mkv",
        sizeBytes: 100,
        subtitleURLs: []
      },
      {
        id: "f2",
        serverID: "s1",
        fileName: "Severance.S01E01.1080p.mkv",
        parentFolder: "Severance",
        remoteURL: "http://nas/Severance.S01E01.1080p.mkv",
        sizeBytes: 100,
        seasonNumber: 1,
        episodeNumber: 1,
        subtitleURLs: []
      },
      {
        id: "f3",
        serverID: "s1",
        fileName: "Unknown.Home.Video.2024.mp4",
        parentFolder: "Home",
        remoteURL: "http://nas/Unknown.Home.Video.2024.mp4",
        sizeBytes: 100,
        subtitleURLs: []
      }
    ];

    const first = await scrapeMediaIncremental(files, {
      tmdbKey: "test-tmdb",
      fanartKey: "test-fanart",
      requestIntervalMs: 0
    });

    expect(first.newlyScraped).toBe(3);
    const fightClub = first.items.find((i) => i.tmdbID === 550);
    const severance = first.items.find((i) => i.tmdbID === 95396);
    expect(fightClub?.logoURL).toBe("https://assets.fanart.tv/fanart/fight-zh.png");
    expect(severance?.logoURL).toBe("https://assets.fanart.tv/fanart/sev-en.png");
    expect(first.scrapeCache["movie|unknown home video|2024"]?.status).toBe("miss");

    // 第二次增量刮削（同一批文件 + 剧集新增第 2 集）：应零请求复用正负缓存
    requestedURLs.length = 0;
    const filesRound2: NASVideoFile[] = [
      ...files,
      {
        id: "f4",
        serverID: "s1",
        fileName: "Severance.S01E02.1080p.mkv",
        parentFolder: "Severance",
        remoteURL: "http://nas/Severance.S01E02.1080p.mkv",
        sizeBytes: 100,
        seasonNumber: 1,
        episodeNumber: 2,
        subtitleURLs: []
      }
    ];

    const second = await scrapeMediaIncremental(filesRound2, {
      tmdbKey: "test-tmdb",
      fanartKey: "test-fanart",
      existingItems: first.items,
      scrapeCache: first.scrapeCache,
      requestIntervalMs: 0
    });

    expect(requestedURLs).toHaveLength(0);
    expect(second.newlyScraped).toBe(0);
    expect(second.reusedCount).toBe(3);
    expect(second.items.find((i) => i.tmdbID === 95396)?.files).toHaveLength(2);
  });

  it("backfills Fanart.tv logo once for existing TMDB item without calling TMDB search", async () => {
    const requestedURLs: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedURLs.push(url);
      if (url.includes("webservice.fanart.tv/v3/movies/550")) {
        return new Response(
          JSON.stringify({
            hdmovielogo: [{ lang: "en", likes: "9", url: "https://assets.fanart.tv/fanart/fight-en.png" }]
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const files: NASVideoFile[] = [
      {
        id: "f1",
        serverID: "s1",
        fileName: "Fight.Club.1999.1080p.mkv",
        parentFolder: "Movies",
        remoteURL: "http://nas/Fight.Club.1999.1080p.mkv",
        sizeBytes: 100,
        subtitleURLs: []
      }
    ];

    const res = await scrapeMediaIncremental(files, {
      tmdbKey: "test-tmdb",
      fanartKey: "test-fanart",
      existingItems: [
        {
          id: "movie|f1",
          kind: "movie",
          title: "搏击俱乐部",
          originalTitle: "Fight Club",
          year: "1999",
          rating: 8.4,
          overview: "",
          genres: ["剧情"],
          tmdbID: 550,
          resolutionBadge: "1080P",
          files
        }
      ],
      requestIntervalMs: 0
    });

    expect(res.fanartBackfilled).toBe(1);
    expect(res.items[0].logoURL).toBe("https://assets.fanart.tv/fanart/fight-en.png");
    expect(requestedURLs).toHaveLength(1);
    expect(requestedURLs[0]).toContain("webservice.fanart.tv");
  });
});

describe("Multi-user watch history & Kids Mode filtering", () => {
  it("isolates watch history per profile and filters Kids Mode genres", () => {
    const storeLike = {
      watchHistory: { f1: { pos: 120, dur: 600 } },
      watchHistoryByProfile: {
        default: { f1: { pos: 120, dur: 600 } },
        kids: { f2: { pos: 45, dur: 300 } }
      }
    };
    expect(getProfileWatchHistory(storeLike, "default")).toEqual({ f1: { pos: 120, dur: 600 } });
    expect(getProfileWatchHistory(storeLike, "kids")).toEqual({ f2: { pos: 45, dur: 300 } });
    expect(getProfileWatchHistory(storeLike, "guest")).toEqual({});

    const items: NASMediaItem[] = [
      {
        id: "1",
        kind: "movie",
        title: "千与千寻",
        originalTitle: "",
        year: "2001",
        rating: 9.4,
        overview: "",
        genres: ["动画", "奇幻"],
        resolutionBadge: "1080P",
        files: []
      },
      {
        id: "2",
        kind: "movie",
        title: "死侍",
        originalTitle: "",
        year: "2016",
        rating: 8.0,
        overview: "",
        genres: ["动作", "喜剧"],
        resolutionBadge: "4K",
        files: []
      }
    ];

    expect(filterItemsForProfile(items, false)).toHaveLength(2);
    expect(filterItemsForProfile(items, true).map((i) => i.title)).toEqual(["千与千寻"]);
  });
});
