import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeBridge } from "@cora/sdk";
import {
  DEFAULT_NAS_SETTINGS,
  computeResumeSeconds,
  filterItemsForProfile,
  getProfileWatchHistory,
  isFileWatched,
  loadLocalStore,
  resolveArtworkURL,
  saveStore,
  sortMediaItems
} from "../store";
import type { NASMediaItem, NASVideoFile, WebDAVServerConfig } from "../types";
import { parseNfoXML } from "./nfoParser";
import { downloadOpenSubtitle, searchOpenSubtitles } from "./openSubtitlesClient";
import {
  createManualMatchOverride,
  extractMediaBadges,
  extractSeasonEpisode,
  parseMediaFilename,
  scrapeMediaIncremental,
  searchTMDBCandidates
} from "./tmdbScraper";
import {
  buildSubtitleMatches,
  dedupeSelectedPaths,
  discoverLanWebDAV,
  joinWebDAVDirURL,
  listWebDAVDirectoryEntries,
  listWebDAVSubfolders,
  parsePropfindXML,
  scanServerVideos,
  testWebDAVConnection
} from "./webdavClient";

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

describe("WebDAV path helpers, local artwork discovery & raw directory browsing", () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = origFetch;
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

  it("scans only selectedPaths, collects .nfo & local artwork in 1 PROPFIND pass, and skips unchanged leaf folders", async () => {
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
                href: "/dav/%E7%94%B5%E5%BD%B1/Fight.Club.1999.nfo",
                name: "Fight.Club.1999.nfo",
                size: 512
              },
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/Fight.Club.1999-poster.jpg",
                name: "Fight.Club.1999-poster.jpg",
                size: 1024
              },
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/Fight.Club.1999-fanart.jpg",
                name: "Fight.Club.1999-fanart.jpg",
                size: 2048
              },
              {
                href: "/dav/%E7%94%B5%E5%BD%B1/Fight.Club.1999-clearlogo.png",
                name: "Fight.Club.1999-clearlogo.png",
                size: 512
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
    expect(queriedURLs).toEqual([
      "http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/",
      "http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/SubFolder/"
    ]);
    const fc = first.files.find((f) => f.fileName.includes("Fight.Club"));
    expect(fc?.nfoURL).toContain("Fight.Club.1999.nfo");
    expect(fc?.localPosterURL).toContain("Fight.Club.1999-poster.jpg");
    expect(fc?.localBackdropURL).toContain("Fight.Club.1999-fanart.jpg");
    expect(fc?.localLogoURL).toContain("Fight.Club.1999-clearlogo.png");

    // scanSubdirs === false 仅扫描当前层级
    queriedURLs.length = 0;
    const shallow = await scanServerVideos({ ...srv, scanSubdirs: false });
    expect(shallow.files).toHaveLength(1);
    expect(queriedURLs).toEqual(["http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/"]);

    // 增量跳过未变叶子目录
    queriedURLs.length = 0;
    const second = await scanServerVideos(srv, undefined, { prevSnapshots: first.snapshots });
    expect(second.files).toHaveLength(2);
    expect(second.reusedDirs).toBe(1);
    expect(queriedURLs).toEqual(["http://127.0.0.1:5244/dav/%E7%94%B5%E5%BD%B1/"]);
  });

  it("lists raw directory entries with adjacent subtitle badges & calls /api/nas/discover-webdav", async () => {
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: buildDavXML("/dav/", {}, [
        { href: "/dav/Movies/", name: "Movies", isDir: true },
        {
          href: "/dav/Constellation.S01E01.2160p.DV.HDR.Atmos.mkv",
          name: "Constellation.S01E01.2160p.DV.HDR.Atmos.mkv",
          size: 5_000_000_000
        },
        {
          href: "/dav/Constellation.S01E01.2160p.DV.HDR.Atmos.ass",
          name: "Constellation.S01E01.2160p.DV.HDR.Atmos.ass",
          size: 64000
        }
      ])
    });

    const srv: WebDAVServerConfig = {
      id: "s1",
      name: "OpenList",
      baseURL: "http://192.168.2.114:5244/dav",
      username: "",
      password: ""
    };
    const raw = await listWebDAVDirectoryEntries(srv, "/");
    expect(raw.folders.map((f) => f.name)).toEqual(["Movies"]);
    expect(raw.files).toHaveLength(1);
    expect(raw.files[0].subtitleURLs).toHaveLength(1);
    expect(raw.files[0].badges).toEqual(expect.arrayContaining(["4K", "DV", "HDR", "Atmos"]));

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/nas/discover-webdav") {
        return new Response(
          JSON.stringify({
            ok: true,
            services: [
              {
                name: "OpenList (192.168.2.114)",
                host: "192.168.2.114",
                port: 5244,
                path: "/dav",
                url: "http://192.168.2.114:5244/dav",
                protocol: "http",
                vendorHint: "OpenList",
                source: "probe"
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const services = await discoverLanWebDAV();
    expect(services).toHaveLength(1);
    expect(services[0].url).toBe("http://192.168.2.114:5244/dav");
  });

  it("matches SxxExx subtitles across codec/HDR/REPACK diffs (群星 2024), isolates flat multi-movie dirs, and attaches multi-sub in single-video dirs", async () => {
    const constellationChildren = [
      {
        href: "/dav/Constellation/Constellation.S01E01.The.Wounded.Angel.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv",
        name: "Constellation.S01E01.The.Wounded.Angel.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv",
        size: 5_000_000_000
      },
      {
        href: "/dav/Constellation/Constellation.S01E01.The.Wounded.Angel.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass",
        name: "Constellation.S01E01.The.Wounded.Angel.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass",
        size: 80_000
      },
      {
        href: "/dav/Constellation/Constellation.S01E03.Somewhere.in.Space.My.Heart.Will.Go.On.REPACK.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv",
        name: "Constellation.S01E03.Somewhere.in.Space.My.Heart.Will.Go.On.REPACK.2160p.ATVP.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265-FLUX.mkv",
        size: 5_200_000_000
      },
      {
        href: "/dav/Constellation/Constellation.S01E03.Somewhere.in.Space.My.Heart.Will.Go.On.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass",
        name: "Constellation.S01E03.Somewhere.in.Space.My.Heart.Will.Go.On.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass",
        size: 82_000
      }
    ];

    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: buildDavXML("/dav/Constellation/", {}, constellationChildren)
    });

    const srv: WebDAVServerConfig = {
      id: "s1",
      name: "OpenList",
      baseURL: "http://192.168.2.114:5244/dav",
      username: "",
      password: "",
      selectedPaths: ["/Constellation"]
    };

    const raw = await listWebDAVDirectoryEntries(srv, "/Constellation");
    expect(raw.files).toHaveLength(2);
    expect(raw.files[0].subtitleURLs).toEqual([
      "http://192.168.2.114:5244/dav/Constellation/Constellation.S01E01.The.Wounded.Angel.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass"
    ]);
    expect(raw.files[1].subtitleURLs).toEqual([
      "http://192.168.2.114:5244/dav/Constellation/Constellation.S01E03.Somewhere.in.Space.My.Heart.Will.Go.On.2160p.ATVP.WEB-DL.DDP.5.1.Atmos.H.265.CHSENG.ass"
    ]);

    const scan = await scanServerVideos(srv);
    expect(scan.files).toHaveLength(2);
    expect(scan.files[0].subtitleURLs).toEqual(raw.files[0].subtitleURLs);
    expect(scan.files[1].subtitleURLs).toEqual(raw.files[1].subtitleURLs);

    // Flat multi-movie isolation + year disambiguation + prefix guard + mixed shows
    const flatMatches = buildSubtitleMatches(
      [
        { name: "功夫.2004.2160p.mkv", fullURL: "http://nas/kf.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "少林足球.2001.1080p.mkv", fullURL: "http://nas/slzq.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.1984.mkv", fullURL: "http://nas/dune1984.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.2021.mkv", fullURL: "http://nas/dune2021.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.mkv", fullURL: "http://nas/dune.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.Part.Two.mkv", fullURL: "http://nas/dune2.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "ShowA.S01E01.mkv", fullURL: "http://nas/showa.mkv", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "ShowB.S01E01.mkv", fullURL: "http://nas/showb.mkv", isDirectory: false, sizeBytes: 1, marker: "" }
      ],
      [
        { name: "功夫.chs.ass", fullURL: "http://nas/kf.ass", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.2021.chs.srt", fullURL: "http://nas/dune2021.srt", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "Dune.Part.Two.chs.srt", fullURL: "http://nas/dune2.srt", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "ShowA.S01E01.chs.ass", fullURL: "http://nas/showa.ass", isDirectory: false, sizeBytes: 1, marker: "" }
      ]
    );
    expect(flatMatches.get("http://nas/kf.mkv")).toEqual(["http://nas/kf.ass"]);
    expect(flatMatches.get("http://nas/slzq.mkv")).toEqual([]);
    expect(flatMatches.get("http://nas/dune1984.mkv")).toEqual([]);
    expect(flatMatches.get("http://nas/dune2021.mkv")).toEqual(["http://nas/dune2021.srt"]);
    expect(flatMatches.get("http://nas/dune.mkv")).toEqual([]);
    expect(flatMatches.get("http://nas/dune2.mkv")).toEqual(["http://nas/dune2.srt"]);
    expect(flatMatches.get("http://nas/showa.mkv")).toEqual(["http://nas/showa.ass"]);
    expect(flatMatches.get("http://nas/showb.mkv")).toEqual([]);

    // Dedicated single-video directory attaches multiple subtitle languages
    const singleMatches = buildSubtitleMatches(
      [{ name: "Totoro.mkv", fullURL: "http://nas/totoro.mkv", isDirectory: false, sizeBytes: 1, marker: "" }],
      [
        { name: "totoro.chs.ass", fullURL: "http://nas/totoro.chs.ass", isDirectory: false, sizeBytes: 1, marker: "" },
        { name: "totoro.eng.srt", fullURL: "http://nas/totoro.eng.srt", isDirectory: false, sizeBytes: 1, marker: "" }
      ]
    );
    expect(singleMatches.get("http://nas/totoro.mkv")).toEqual([
      "http://nas/totoro.chs.ass",
      "http://nas/totoro.eng.srt"
    ]);
  });
});

describe("NFO parser & Infuse hybrid single-request TMDB scraper", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("parses Kodi/Jellyfin movie.nfo, tvshow.nfo and episodedetails XML with DOMParser & regex fallback", () => {
    const movieNfo = `<?xml version="1.0" encoding="utf-8"?>
    <movie>
      <title>龙猫</title>
      <originaltitle>となりのトトロ</originaltitle>
      <year>1988</year>
      <rating>8.2</rating>
      <runtime>86</runtime>
      <plot>小月与小梅在乡下森林遇见龙猫。</plot>
      <genre>动画</genre>
      <genre>家庭</genre>
      <tmdbid>8392</tmdbid>
      <imdbid>tt0096283</imdbid>
      <director>宫崎骏</director>
      <actor><name>日高法子</name><role>草壁皋月</role><thumb>https://image.tmdb.org/t/p/w185/a.jpg</thumb></actor>
    </movie>`;

    const parsed = parseNfoXML(movieNfo);
    expect(parsed).not.toBeNull();
    expect(parsed?.type).toBe("movie");
    expect(parsed?.title).toBe("龙猫");
    expect(parsed?.originalTitle).toBe("となりのトトロ");
    expect(parsed?.year).toBe("1988");
    expect(parsed?.rating).toBe(8.2);
    expect(parsed?.runtimeMin).toBe(86);
    expect(parsed?.tmdbID).toBe(8392);
    expect(parsed?.imdbID).toBe("tt0096283");
    expect(parsed?.genres).toEqual(["动画", "家庭"]);
    expect(parsed?.cast[0]).toMatchObject({ name: "宫崎骏", kind: "director" });
    expect(parsed?.cast[1]).toMatchObject({ name: "日高法子", role: "草壁皋月", kind: "cast" });

    const tvNfo = `<tvshow><title>群星</title><uniqueid type="tmdb">221851</uniqueid><premiered>2024-02-21</premiered><ratings><rating name="tmdb"><value>7.8</value></rating></ratings></tvshow>`;
    const parsedTV = parseNfoXML(tvNfo);
    expect(parsedTV?.type).toBe("tvshow");
    expect(parsedTV?.tmdbID).toBe(221851);
    expect(parsedTV?.year).toBe("2024");
    expect(parsedTV?.rating).toBe(7.8);
  });

  it("maps TMDB URLs to /api/img-cache and extracts 4K/DV/HDR/Atmos badges", () => {
    expect(resolveArtworkURL("https://image.tmdb.org/t/p/w500/abc.jpg")).toBe(
      "/api/img-cache?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw500%2Fabc.jpg"
    );
    expect(resolveArtworkURL("http://192.168.2.114:5244/dav/poster.jpg")).toBe(
      "http://192.168.2.114:5244/dav/poster.jpg"
    );
    expect(
      extractMediaBadges("Constellation.S01E01.2160p.WEB-DL.DDP5.1.Atmos.DV.HDR.H.265.mkv")
    ).toEqual(["4K", "DV", "HDR", "Atmos"]);
  });

  it("prioritizes local .nfo + local artwork, uses single TMDB append_to_response request (zero fanart.tv), merges multi-version movies, and routes unrecognized videos to other", async () => {
    const requestedURLs: string[] = [];

    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.url.endsWith("totoro.nfo")) {
        return {
          ok: true,
          status: 200,
          body: `<movie><title>龙猫</title><originaltitle>となりのトトロ</originaltitle><year>1988</year><rating>8.5</rating><tmdbid>8392</tmdbid><genre>动画</genre></movie>`
        };
      }
      return { ok: false, status: 404, body: "" };
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedURLs.push(url);
      if (url.includes("/movie/8392?")) {
        return new Response(
          JSON.stringify({
            id: 8392,
            title: "龙猫 TMDB",
            original_title: "となりのトトロ",
            release_date: "1988-04-16",
            vote_average: 8.1,
            overview: "TMDB 简介",
            runtime: 86,
            imdb_id: "tt0096283",
            poster_path: "/totoro_p.jpg",
            backdrop_path: "/totoro_b.jpg",
            genres: [{ name: "动画" }],
            images: {
              logos: [{ file_path: "/totoro_logo.png", iso_639_1: "zh", vote_average: 5 }]
            },
            credits: {
              crew: [{ id: 1, name: "宫崎骏", job: "Director" }],
              cast: [{ id: 2, name: "日高法子", character: "Satsuki", profile_path: "/p.jpg" }]
            },
            recommendations: { results: [{ id: 129 }] }
          }),
          { status: 200 }
        );
      }
      if (url.includes("/search/movie") && url.includes("Dune")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 438631, title: "沙丘", original_title: "Dune", release_date: "2021-10-22", vote_average: 7.8 }]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/movie/438631?")) {
        return new Response(
          JSON.stringify({
            id: 438631,
            title: "沙丘",
            original_title: "Dune",
            release_date: "2021-10-22",
            vote_average: 7.8,
            overview: "厄拉科斯星球",
            runtime: 155,
            poster_path: "/dune_p.jpg",
            backdrop_path: "/dune_b.jpg",
            genres: [{ name: "科幻" }],
            images: { logos: [{ file_path: "/dune_logo.png", iso_639_1: "en" }] },
            credits: { cast: [{ id: 10, name: "Timothée Chalamet", character: "Paul" }] },
            recommendations: { results: [] }
          }),
          { status: 200 }
        );
      }
      if (url.includes("/search/tv") && url.includes("Constellation")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 221851, name: "群星", original_name: "Constellation", first_air_date: "2024-02-21", vote_average: 7.6 }]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/tv/221851?")) {
        return new Response(
          JSON.stringify({
            id: 221851,
            name: "群星",
            original_name: "Constellation",
            first_air_date: "2024-02-21",
            vote_average: 7.6,
            overview: "太空悬疑",
            poster_path: "/const_p.jpg",
            backdrop_path: "/const_b.jpg",
            genres: [{ name: "科幻" }],
            images: { logos: [{ file_path: "/const_logo.png", iso_639_1: "en" }] },
            credits: { cast: [{ id: 20, name: "Noomi Rapace", character: "Jo" }] },
            recommendations: { results: [] }
          }),
          { status: 200 }
        );
      }
      if (url.includes("/tv/221851/season/1?")) {
        return new Response(
          JSON.stringify({
            episodes: [
              {
                season_number: 1,
                episode_number: 1,
                name: "The Wounded Angel",
                overview: "国际空间站事故发生。",
                still_path: "/ep1_still.jpg"
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    const files: NASVideoFile[] = [
      {
        id: "f-totoro",
        serverID: "s1",
        fileName: "Totoro.1988.mkv",
        parentFolder: "Totoro",
        remoteURL: "http://nas/totoro.mkv",
        sizeBytes: 2000,
        subtitleURLs: [],
        nfoURL: "http://nas/totoro.nfo",
        localPosterURL: "http://nas/totoro-poster.jpg",
        localBackdropURL: "http://nas/totoro-fanart.jpg"
      },
      {
        id: "f-dune-4k",
        serverID: "s1",
        fileName: "Dune.2021.2160p.DV.Atmos.mkv",
        parentFolder: "Movies",
        remoteURL: "http://nas/dune-4k.mkv",
        sizeBytes: 50_000_000_000,
        subtitleURLs: []
      },
      {
        id: "f-dune-1080",
        serverID: "s1",
        fileName: "Dune.2021.1080p.mkv",
        parentFolder: "Movies",
        remoteURL: "http://nas/dune-1080.mkv",
        sizeBytes: 10_000_000_000,
        subtitleURLs: []
      },
      {
        id: "f-const-ep1",
        serverID: "s1",
        fileName: "Constellation.S01E01.2160p.mkv",
        parentFolder: "Constellation",
        remoteURL: "http://nas/const-ep1.mkv",
        sizeBytes: 4_000_000_000,
        seasonNumber: 1,
        episodeNumber: 1,
        subtitleURLs: []
      },
      {
        id: "f-unknown",
        serverID: "s1",
        fileName: "Random.Camera.Clip.2024.mov",
        parentFolder: "Clips",
        remoteURL: "http://nas/clip.mov",
        sizeBytes: 500,
        subtitleURLs: []
      }
    ];

    const res = await scrapeMediaIncremental(files, {
      tmdbKey: "test-tmdb",
      tmdbBaseURL: "https://tmdb-mirror.example/3",
      preferLocalNfo: true,
      requestIntervalMs: 0
    });

    // Zero Fanart.tv calls
    expect(requestedURLs.some((u) => u.includes("fanart.tv"))).toBe(false);
    // Uses custom TMDB mirror & append_to_response=credits,images,recommendations
    expect(requestedURLs.some((u) => u.startsWith("https://tmdb-mirror.example/3/"))).toBe(true);
    expect(
      requestedURLs.some((u) => u.includes("append_to_response=credits%2Cimages%2Crecommendations"))
    ).toBe(true);

    // Local NFO + local artwork prioritized over TMDB
    const totoro = res.items.find((i) => i.tmdbID === 8392);
    expect(totoro?.title).toBe("龙猫");
    expect(totoro?.rating).toBe(8.5);
    expect(totoro?.posterURL).toBe("http://nas/totoro-poster.jpg");
    expect(totoro?.fallbackPosterURL).toBe("https://image.tmdb.org/t/p/w500/totoro_p.jpg");
    expect(totoro?.logoURL).toBe("https://image.tmdb.org/t/p/w500/totoro_logo.png");
    expect(totoro?.metadataSource).toBe("hybrid");

    // Multi-version movies merged into one kind:"movie" item (4K first)
    const dune = res.items.find((i) => i.tmdbID === 438631);
    expect(dune?.kind).toBe("movie");
    expect(dune?.files.map((f) => f.id)).toEqual(["f-dune-4k", "f-dune-1080"]);
    expect(dune?.badges).toEqual(expect.arrayContaining(["4K", "DV", "Atmos", "1080P"]));

    // TV Series gets episode stills & metadata
    const constellation = res.items.find((i) => i.tmdbID === 221851);
    expect(constellation?.kind).toBe("tvSeries");
    expect(constellation?.episodesMeta?.S01E01?.title).toBe("The Wounded Angel");
    expect(constellation?.episodesMeta?.S01E01?.stillURL).toBe(
      "https://image.tmdb.org/t/p/w780/ep1_still.jpg"
    );

    // Unrecognized video classified as kind:"other"
    const other = res.items.find((i) => i.files[0]?.id === "f-unknown");
    expect(other?.kind).toBe("other");

    // Incremental second run makes 0 network calls
    requestedURLs.length = 0;
    const second = await scrapeMediaIncremental(files, {
      tmdbKey: "test-tmdb",
      tmdbBaseURL: "https://tmdb-mirror.example/3",
      preferLocalNfo: true,
      existingItems: res.items,
      scrapeCache: res.scrapeCache,
      requestIntervalMs: 0
    });
    expect(requestedURLs).toHaveLength(0);
    expect(second.items).toHaveLength(res.items.length);
  });

  it("supports manual TMDB candidate search and match override", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/search/movie")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 129, title: "千与千寻", original_title: "千と千尋の神隠し", release_date: "2001-07-20", vote_average: 8.5 }]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/movie/129?")) {
        return new Response(
          JSON.stringify({
            id: 129,
            title: "千与千寻",
            original_title: "千と千尋の神隠し",
            release_date: "2001-07-20",
            vote_average: 8.5,
            overview: "神隐世界的故事",
            runtime: 125,
            poster_path: "/sp_p.jpg",
            backdrop_path: "/sp_b.jpg",
            genres: [{ name: "动画" }],
            images: { logos: [{ file_path: "/sp_logo.png", iso_639_1: "zh" }] },
            credits: { cast: [] },
            recommendations: { results: [] }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    const cands = await searchTMDBCandidates("千与千寻", { tmdbKey: "k", kind: "movie" });
    expect(cands[0].tmdbID).toBe(129);

    const baseItem: NASMediaItem = {
      id: "other-1",
      kind: "other",
      title: "unknown",
      originalTitle: "",
      year: "",
      rating: 0,
      overview: "",
      genres: [],
      resolutionBadge: "HD",
      files: [
        {
          id: "fx",
          serverID: "s1",
          fileName: "unknown.mkv",
          parentFolder: "Movies",
          remoteURL: "http://nas/unknown.mkv",
          sizeBytes: 100,
          subtitleURLs: []
        }
      ]
    };
    const overridden = await createManualMatchOverride(cands[0], baseItem, { tmdbKey: "k" });
    expect(overridden.manualMatch).toBe(true);
    expect(overridden.kind).toBe("movie");
    expect(overridden.title).toBe("千与千寻");
    expect(overridden.logoURL).toBe("https://image.tmdb.org/t/p/w500/sp_logo.png");
  });

  it("strips 4K120FPS noise, matches underscore-delimited SxxExx, and aborts hung TMDB fetches on 12s timeout", async () => {
    const parsed = parseMediaFilename("蕾米埃尔开屏动画【4K120FPS】.mov");
    expect(parsed.cleanTitle).toBe("蕾米埃尔开屏动画");
    expect(parsed.badges).toEqual(["4K"]);
    expect(extractSeasonEpisode("Show_S01E01_CHS.ass")).toEqual({ season: 1, episode: 1 });

    vi.useFakeTimers();
    try {
      globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          const sig = init?.signal;
          if (sig?.aborted) {
            reject(new Error("Aborted"));
            return;
          }
          sig?.addEventListener("abort", () => reject(new Error("Aborted")));
        });
      }) as typeof fetch;

      let settled = false;
      const scrapePromise = scrapeMediaIncremental(
        [
          {
            id: "f-hang",
            serverID: "s1",
            fileName: "Hung.Movie.2024.mkv",
            parentFolder: "Movies",
            remoteURL: "http://nas/hung.mkv",
            sizeBytes: 1000,
            subtitleURLs: []
          }
        ],
        { tmdbKey: "k", requestIntervalMs: 0 }
      ).finally(() => {
        settled = true;
      });

      for (let i = 0; i < 6 && !settled; i++) {
        await vi.advanceTimersByTimeAsync(13000);
      }
      const res = await scrapePromise;
      expect(res.items).toHaveLength(1);
      expect(res.items[0].kind).toBe("other");
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to parentFolder for SxxExx-only filenames and groups them into a single tvSeries", async () => {
    const p1 = parseMediaFilename("S01E01.mkv", "Breaking Bad");
    expect(p1.cleanTitle).toBe("Breaking Bad");
    expect(p1.isLikelyTV).toBe(true);

    const p2 = parseMediaFilename("S01E02.Pilot.1080p.mkv", "Breaking Bad");
    expect(p2.cleanTitle).toBe("Breaking Bad");
    expect(p2.isLikelyTV).toBe(true);

    // Movie titled with a year before 1950 should remain intact
    const pMovie = parseMediaFilename("1917.2019.2160p.mkv", "Movies");
    expect(pMovie.cleanTitle).toBe("1917");
    expect(pMovie.year).toBe("2019");
    expect(pMovie.isLikelyTV).toBe(false);

    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({ ok: false, status: 404, body: "" });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/search/tv")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 1396, name: "绝命毒师", original_name: "Breaking Bad", first_air_date: "2008-01-20", vote_average: 8.9 }]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/tv/1396?")) {
        return new Response(
          JSON.stringify({
            id: 1396,
            name: "绝命毒师",
            original_name: "Breaking Bad",
            first_air_date: "2008-01-20",
            vote_average: 8.9,
            overview: "化学老师制毒。",
            genres: [{ name: "剧情" }]
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    const epFiles: NASVideoFile[] = [1, 2, 3].map((ep) => ({
      id: `bb-${ep}`,
      serverID: "s1",
      fileName: `S01E0${ep}.mkv`,
      parentFolder: "Breaking Bad",
      remoteURL: `http://nas/Breaking%20Bad/S01E0${ep}.mkv`,
      sizeBytes: 1_000_000,
      seasonNumber: 1,
      episodeNumber: ep,
      subtitleURLs: []
    }));

    const scraped = await scrapeMediaIncremental(epFiles, {
      tmdbKey: "test-tmdb",
      preferLocalNfo: false,
      requestIntervalMs: 0
    });
    expect(scraped.items).toHaveLength(1);
    expect(scraped.items[0].kind).toBe("tvSeries");
    expect(scraped.items[0].title).toBe("绝命毒师");
    expect(scraped.items[0].files).toHaveLength(3);
  });

  it("extracts rightmost/parenthesized release year when title contains year-like numbers", () => {
    const p2001 = parseMediaFilename("2001.A.Space.Odyssey.1968.mkv", "Movies");
    expect(p2001.cleanTitle).toBe("2001 A Space Odyssey");
    expect(p2001.year).toBe("1968");

    const pWW = parseMediaFilename("Wonder.Woman.1984.2020.mkv", "Movies");
    expect(pWW.cleanTitle).toBe("Wonder Woman 1984");
    expect(pWW.year).toBe("2020");

    const pSameYear = parseMediaFilename("1984.1984.1080p.mkv", "Movies");
    expect(pSameYear.cleanTitle).toBe("1984");
    expect(pSameYear.year).toBe("1984");

    const pParen = parseMediaFilename("2001.A.Space.Odyssey.(1968).2160p.mkv", "Movies");
    expect(pParen.cleanTitle).toBe("2001 A Space Odyssey");
    expect(pParen.year).toBe("1968");

    const p1917 = parseMediaFilename("1917.2019.2160p.mkv", "Movies");
    expect(p1917.cleanTitle).toBe("1917");
    expect(p1917.year).toBe("2019");
  });

  it("preserves single-year-only movie titles (2012.mkv, 1984.mkv) without falling back to parentFolder and scrapes 2012 on TMDB", async () => {
    const p2012 = parseMediaFilename("2012.mkv", "Movies");
    expect(p2012.cleanTitle).toBe("2012");
    expect(p2012.year).toBe("");
    expect(p2012.isLikelyTV).toBe(false);

    const p2012HD = parseMediaFilename("2012.1080p.mkv", "Movies");
    expect(p2012HD.cleanTitle).toBe("2012");
    expect(p2012HD.year).toBe("");
    expect(p2012HD.resolutionBadge).toBe("1080P");

    const p2012Root = parseMediaFilename("2012.1080p.mkv", "");
    expect(p2012Root.cleanTitle).toBe("2012");
    expect(p2012Root.year).toBe("");

    const p1984 = parseMediaFilename("1984.mkv", "Movies");
    expect(p1984.cleanTitle).toBe("1984");
    expect(p1984.year).toBe("");

    const p2012WithYear = parseMediaFilename("2012.(2009).mkv", "Movies");
    expect(p2012WithYear.cleanTitle).toBe("2012");
    expect(p2012WithYear.year).toBe("2009");

    const queriedURLs: string[] = [];
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({ ok: false, status: 404, body: "" });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      queriedURLs.push(url);
      if (url.includes("/search/movie") && url.includes("query=2012")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 14161,
                title: "2012",
                original_title: "2012",
                release_date: "2009-10-10",
                vote_average: 5.9
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.includes("/movie/14161?")) {
        return new Response(
          JSON.stringify({
            id: 14161,
            title: "2012",
            original_title: "2012",
            release_date: "2009-10-10",
            vote_average: 5.9,
            overview: "世界末日。",
            poster_path: "/2012_p.jpg",
            backdrop_path: "/2012_b.jpg",
            genres: [{ name: "科幻" }],
            images: { logos: [] },
            credits: { cast: [] },
            recommendations: { results: [] }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    const res = await scrapeMediaIncremental(
      [
        {
          id: "f-2012",
          serverID: "s1",
          fileName: "2012.mkv",
          parentFolder: "Movies",
          remoteURL: "http://nas/Movies/2012.mkv",
          sizeBytes: 2_000_000_000,
          subtitleURLs: []
        }
      ],
      { tmdbKey: "test-tmdb", preferLocalNfo: false, requestIntervalMs: 0 }
    );

    expect(queriedURLs.some((u) => u.includes("query=2012"))).toBe(true);
    expect(queriedURLs.some((u) => u.includes("query=Movies"))).toBe(false);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].kind).toBe("movie");
    expect(res.items[0].tmdbID).toBe(14161);
    expect(res.items[0].title).toBe("2012");
    expect(res.items[0].year).toBe("2009");
  });
});

describe("OpenSubtitles client, 4-group settings store & profile compatibility", () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
  });

  it("queries /api/subtitles/search and downloads via /api/subtitles/download with API Key header", async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: (init?.headers || {}) as Record<string, string> });
      if (url.startsWith("/api/subtitles/search")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [
              {
                fileId: 4982777,
                fileName: "Inception.2010.srt",
                language: "zh-cn",
                downloadCount: 500,
                ratings: 4.9
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url === "/api/subtitles/download") {
        return new Response(
          JSON.stringify({
            ok: true,
            localPath: "/tmp/subtitle_cache/4982777_Inception.2010.srt",
            fileName: "4982777_Inception.2010.srt",
            format: "srt",
            content: "1\n00:00:01,000 --> 00:00:03,000\n你好世界\n"
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const sr = await searchOpenSubtitles({
      query: "Inception",
      tmdbId: 27205,
      apiKey: "os-key-123"
    });
    expect(sr.ok).toBe(true);
    expect(sr.items[0].fileId).toBe(4982777);
    expect(calls[0].headers?.["X-OpenSubtitles-Api-Key"]).toBe("os-key-123");

    const dl = await downloadOpenSubtitle({
      fileId: 4982777,
      fileName: "Inception.2010.srt",
      apiKey: "os-key-123"
    });
    expect(dl.ok).toBe(true);
    expect(dl.localPath).toContain("4982777_Inception.2010.srt");
  });

  it("omits <3-char query when IDs exist, rejects short query without IDs, and handles non-JSON 502 responses", async () => {
    const calledURLs: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calledURLs.push(url);
      if (url.includes("nonjson")) {
        return new Response("<html>502 Bad Gateway</html>", { status: 502 });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          items: [
            {
              fileId: 839201,
              fileName: "My.Neighbor.Totoro.1988.zh.srt",
              language: "zh-cn",
              downloadCount: 1200,
              ratings: 5
            }
          ]
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const shortWithId = await searchOpenSubtitles({
      query: "龙猫",
      imdbId: "tt0096283",
      tmdbId: 8392
    });
    expect(shortWithId.ok).toBe(true);
    expect(shortWithId.items).toHaveLength(1);
    expect(calledURLs[0]).not.toContain("query=");
    expect(calledURLs[0]).toContain("imdbId=tt0096283");
    expect(calledURLs[0]).toContain("tmdbId=8392");

    const countBefore = calledURLs.length;
    const shortNoId = await searchOpenSubtitles({ query: "Up" });
    expect(shortNoId.ok).toBe(false);
    expect(calledURLs.length).toBe(countBefore);

    const badSearch = await searchOpenSubtitles({ query: "nonjson" });
    expect(badSearch.ok).toBe(false);
    expect(badSearch.error).toBe("HTTP 502");

    globalThis.fetch = vi.fn(async () => new Response("<html>502 Bad Gateway</html>", { status: 502 })) as typeof fetch;
    const badDl = await downloadOpenSubtitle({ fileId: 1 });
    expect(badDl.ok).toBe(false);
    expect(badDl.error).toBe("HTTP 502");
  });

  it("persists 4-group settings, sorts items, computes watched/resume, and preserves profileId default compatibility", () => {
    const storeMap = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => storeMap.set(k, String(v))
      },
      configurable: true
    });

    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);

    saveStore({
      tmdbKey: "k1",
      servers: [],
      items: [],
      watchHistory: { f1: { pos: 120, dur: 600 } },
      watchHistoryByProfile: { default: { f1: { pos: 120, dur: 600 } } },
      scrapeCache: {},
      dirSnapshots: {},
      settings: {
        ...DEFAULT_NAS_SETTINGS,
        preferLocalNfo: false,
        sortBy: "rating",
        sortOrder: "asc",
        openSubtitlesKey: "key-abc"
      }
    });

    const loaded = loadLocalStore();
    expect(loaded.settings.preferLocalNfo).toBe(false);
    expect(loaded.settings.sortBy).toBe("rating");
    expect(loaded.settings.sortOrder).toBe("asc");
    expect(loaded.settings.openSubtitlesKey).toBe("key-abc");

    expect(getProfileWatchHistory(loaded, "default")).toEqual({ f1: { pos: 120, dur: 600 } });
    expect(getProfileWatchHistory(loaded, "guest")).toEqual({});

    expect(isFileWatched("f1", { f1: { pos: 120, dur: 600 } })).toBe(false);
    expect(isFileWatched("f1", { f1: { pos: 590, dur: 600 } })).toBe(true);
    expect(computeResumeSeconds("f1", { f1: { pos: 120, dur: 600 } })).toBe(120);
    expect(isFileWatched("f1", undefined as unknown as Record<string, { pos: number; dur: number }>)).toBe(false);
    expect(computeResumeSeconds("f1", undefined as unknown as Record<string, { pos: number; dur: number }>)).toBe(0);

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
        addedAt: 100,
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
        addedAt: 200,
        resolutionBadge: "4K",
        files: []
      }
    ];

    expect(filterItemsForProfile(items, false)).toHaveLength(2);
    expect(filterItemsForProfile(items, true).map((i) => i.title)).toEqual(["千与千寻"]);
    expect(sortMediaItems(items, "rating", "desc").map((i) => i.id)).toEqual(["1", "2"]);
    expect(sortMediaItems(items, "year", "desc").map((i) => i.id)).toEqual(["2", "1"]);
    expect(sortMediaItems(items, "recent", "desc").map((i) => i.id)).toEqual(["2", "1"]);
  });

  it("Tier 5 Finding 1: parsePropfindXML handles raw % safely and rejects HTML/truncated/<parsererror> WebDAV responses", async () => {
    const rawPctXml = buildDavXML("/dav/100%Pure/", {}, [
      { href: "/dav/100%Pure/Movie%20100%25%20&%20200%Real.mkv", name: "Movie 100% & 200%Real.mkv", size: 2048 }
    ]);
    const parsedPct = parsePropfindXML(rawPctXml, "http://127.0.0.1:5244/dav/100%Pure/");
    expect(parsedPct.entries).toHaveLength(1);
    expect(parsedPct.entries[0].name).toBe("Movie 100% & 200%Real.mkv");

    // Non-WebDAV HTML error page & truncated XML must throw in Node fallback
    expect(() => parsePropfindXML("<html><body><h1>502 Bad Gateway</h1></body></html>", "http://127.0.0.1:5244/dav/")).toThrow(
      /multistatus|WebDAV/i
    );
    expect(() =>
      parsePropfindXML('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/dav/</D:href>', "http://127.0.0.1:5244/dav/")
    ).toThrow(/解析失败|截断/);

    // Simulated DOMParser branch with <parsererror> and HTML root element
    const origDOMParser = (globalThis as { DOMParser?: unknown }).DOMParser;
    try {
      (globalThis as { DOMParser?: unknown }).DOMParser = class FakeDOMParser {
        parseFromString(text: string) {
          if (text.includes("<html")) {
            const docEl = { localName: "html", tagName: "html" };
            return {
              documentElement: docEl,
              getElementsByTagName: (tag: string) => (tag === "*" ? [docEl] : [])
            };
          }
          const errEl = { localName: "parsererror", textContent: "EntityRef: expecting ';'" };
          return {
            documentElement: { localName: "multistatus", tagName: "D:multistatus" },
            getElementsByTagName: (tag: string) => (tag === "parsererror" ? [errEl] : [errEl])
          };
        }
      };

      expect(() => parsePropfindXML("<html><body>502 Bad Gateway</body></html>", "http://127.0.0.1:5244/dav/")).toThrow(
        /multistatus|html/i
      );
      expect(() =>
        parsePropfindXML("<D:multistatus><D:response><D:href>/dav/Tom & Jerry.mkv</D:href></D:response></D:multistatus>", "http://127.0.0.1:5244/dav/")
      ).toThrow(/XML 解析失败/);
    } finally {
      if (origDOMParser === undefined) delete (globalThis as { DOMParser?: unknown }).DOMParser;
      else (globalThis as { DOMParser?: unknown }).DOMParser = origDOMParser;
    }

    // Upstream testWebDAVConnection & scanServerVideos surface errors instead of returning 0 / wiping library
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: "<html><body>502 Bad Gateway</body></html>"
    });
    const srv: WebDAVServerConfig = {
      id: "s-bad",
      name: "BadProxy",
      baseURL: "http://127.0.0.1:5244/dav",
      username: "",
      password: ""
    };
    await expect(testWebDAVConnection(srv)).rejects.toThrow(/multistatus|WebDAV/i);
    await expect(scanServerVideos(srv)).rejects.toThrow(/multistatus|WebDAV/i);
  });

  it("Tier 5 Finding 4 (Iter3): local folder browse preserves literal %20 and # in directory/file names across root & subfolder navigation", async () => {
    const scanSpy = vi.spyOn(NativeBridge, "scanLocalFolder").mockImplementation(async (targetPath: string) => {
      const all = [
        {
          fileName: "ep1.mkv",
          parentFolder: "100%20Real",
          fullURL: "file:///tmp/media/100%2520Real/ep1.mkv",
          sizeBytes: 1024,
          subtitleURLs: []
        },
        {
          fileName: "ep2.mkv",
          parentFolder: "Movie #1",
          fullURL: "file:///tmp/media/Movie%20%231/ep2.mkv",
          sizeBytes: 2048,
          subtitleURLs: []
        }
      ];
      if (targetPath === "/tmp/media/100%20Real") return [all[0]];
      if (targetPath === "/tmp/media/Movie #1") return [all[1]];
      if (targetPath === "/tmp/media" || targetPath === "file:///tmp/media") return all;
      return [];
    });

    for (const baseURL of ["/tmp/media", "file:///tmp/media"]) {
      const srv: WebDAVServerConfig = { id: "loc", name: "Local", baseURL, username: "", password: "" };
      const rootBrowse = await listWebDAVDirectoryEntries(srv, "/");
      expect(rootBrowse.folders.map((f) => f.name)).toEqual(["100%20Real", "Movie #1"]);

      const sub1 = await listWebDAVDirectoryEntries(srv, "/100%20Real");
      expect(sub1.files.map((f) => f.name)).toEqual(["ep1.mkv"]);

      const sub2 = await listWebDAVDirectoryEntries(srv, "/Movie #1");
      expect(sub2.files.map((f) => f.name)).toEqual(["ep2.mkv"]);

      const subList = await listWebDAVSubfolders(srv, "/Movie #1");
      expect(subList.videoCountInCurrent).toBe(1);
    }
    scanSpy.mockRestore();
  });

  it("Tier 5 Finding 3 (Iter4): unencoded file:// root # fragment and encoded %23 both avoid prefix collision across testWebDAVConnection, listWebDAVDirectoryEntries, and scanServerVideos", async () => {
    const seenTargets: string[] = [];
    const scanSpy = vi.spyOn(NativeBridge, "scanLocalFolder").mockImplementation(async (targetPath: string) => {
      seenTargets.push(targetPath);
      if (targetPath === "file:///tmp/media2/Movie%231") {
        return [
          {
            fileName: "right_folder.mp4",
            parentFolder: "Movie#1",
            fullURL: "file:///tmp/media2/Movie%231/right_folder.mp4",
            sizeBytes: 2048,
            subtitleURLs: []
          }
        ];
      }
      if (targetPath === "file:///tmp/media2/Movie") {
        return [
          {
            fileName: "wrong_folder.mp4",
            parentFolder: "Movie",
            fullURL: "file:///tmp/media2/Movie/wrong_folder.mp4",
            sizeBytes: 2048,
            subtitleURLs: []
          }
        ];
      }
      return [];
    });

    try {
      for (const baseURL of ["file:///tmp/media2/Movie#1", "file:///tmp/media2/Movie%231"]) {
        const srv: WebDAVServerConfig = { id: "loc-hash", name: "HashLocal", baseURL, username: "", password: "" };
        expect(await testWebDAVConnection(srv)).toBe(1);

        const dirRes = await listWebDAVDirectoryEntries(srv, "/");
        expect(dirRes.files.map((f) => f.name)).toEqual(["right_folder.mp4"]);

        const scanRes = await scanServerVideos(srv);
        expect(scanRes.files.map((f) => f.fileName)).toEqual(["right_folder.mp4"]);
        expect(scanRes.files[0].remoteURL).toBe("file:///tmp/media2/Movie%231/right_folder.mp4");
      }
      expect(seenTargets.every((t) => t === "file:///tmp/media2/Movie%231")).toBe(true);
    } finally {
      scanSpy.mockRestore();
    }
  });
});
