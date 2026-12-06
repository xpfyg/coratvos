import http from "node:http";
import os from "node:os";

/**
 * Returns the first non-loopback IPv4 address on the host, or null if offline/loopback-only.
 */
export function getLanIpv4() {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!Array.isArray(entries)) continue;
    for (const info of entries) {
      if (info && info.family === "IPv4" && !info.internal && info.address && !info.address.startsWith("127.")) {
        return info.address;
      }
    }
  }
  return null;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildDefaultTree() {
  return {
    "/dav": {
      isDir: true,
      children: ["Movies", "TV"]
    },
    "/dav/Movies": {
      isDir: true,
      children: ["Dune.2021.2160p.mkv", "Dune.2021.2160p.nfo", "poster.jpg", "Dune.2021.zh.srt"]
    },
    "/dav/Movies/Dune.2021.2160p.mkv": {
      isDir: false,
      contentType: "video/x-matroska",
      body: Buffer.from("DUMMY_MKV_DATA_FOR_RANGE_TEST_0123456789ABCDEF")
    },
    "/dav/Movies/Dune.2021.2160p.nfo": {
      isDir: false,
      contentType: "application/xml; charset=utf-8",
      body: Buffer.from("<movie><title>沙丘</title><year>2021</year></movie>")
    },
    "/dav/Movies/poster.jpg": {
      isDir: false,
      contentType: "image/jpeg",
      body: Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    },
    "/dav/Movies/Dune.2021.zh.srt": {
      isDir: false,
      contentType: "text/plain; charset=utf-8",
      body: Buffer.from("1\n00:00:01,000 --> 00:00:03,000\n你好\n")
    },
    "/dav/TV": {
      isDir: true,
      children: []
    }
  };
}

/**
 * Starts a mock WebDAV server supporting PROPFIND (Depth 0/1), GET/HEAD (with Range), and optional Basic Auth.
 */
export async function startMockWebDav(opts = {}) {
  const {
    bindHost = "0.0.0.0",
    port = 0,
    username,
    password,
    tree = buildDefaultTree(),
    realm = "MockWebDAV",
    rootPath = "/dav"
  } = opts;

  const requests = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const rawPath = decodeURIComponent(reqUrl.pathname);
    const normPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;

    requests.push({
      method: req.method,
      path: rawPath,
      headers: { ...req.headers }
    });

    if (username !== undefined || password !== undefined) {
      const auth = String(req.headers.authorization || "");
      const expected = "Basic " + Buffer.from(`${username || ""}:${password || ""}`).toString("base64");
      if (auth !== expected) {
        res.writeHead(401, {
          "WWW-Authenticate": `Basic realm="${realm}"`,
          DAV: "1, 2",
          "Content-Type": "text/plain"
        });
        res.end("Unauthorized");
        return;
      }
    }

    const entry = tree[normPath] || tree[rawPath];

    if (req.method === "OPTIONS") {
      res.writeHead(200, {
        DAV: "1, 2",
        Allow: "OPTIONS, GET, HEAD, PROPFIND",
        "MS-Author-Via": "DAV"
      });
      res.end();
      return;
    }

    if (req.method === "PROPFIND") {
      if (!entry) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found");
        return;
      }
      const depth = String(req.headers.depth ?? "1");
      const entries = [{ href: entry.isDir && !normPath.endsWith("/") ? `${normPath}/` : normPath, entry }];
      if (entry.isDir && depth !== "0" && Array.isArray(entry.children)) {
        for (const childName of entry.children) {
          const childPath = `${normPath === "/" ? "" : normPath}/${childName}`;
          const child = tree[childPath];
          if (child) {
            entries.push({
              href: child.isDir ? `${childPath}/` : childPath,
              entry: child
            });
          }
        }
      }

      const responsesXml = entries
        .map(({ href, entry: item }) => {
          const len = item.body ? Buffer.byteLength(item.body) : 0;
          const resType = item.isDir ? "<D:collection/>" : "";
          const contentLen = item.isDir ? "" : `<D:getcontentlength>${len}</D:getcontentlength>`;
          return `<D:response><D:href>${escapeXml(href)}</D:href><D:propstat><D:prop><D:resourcetype>${resType}</D:resourcetype>${contentLen}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
        })
        .join("");

      const xml = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responsesXml}</D:multistatus>`;
      res.writeHead(207, {
        "Content-Type": "application/xml; charset=utf-8",
        DAV: "1, 2"
      });
      res.end(xml);
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (!entry || entry.isDir) {
        res.writeHead(entry?.isDir ? 200 : 404, { "Content-Type": "text/plain" });
        res.end(entry?.isDir ? "Directory" : "Not Found");
        return;
      }
      const buf = Buffer.isBuffer(entry.body) ? entry.body : Buffer.from(String(entry.body || ""));
      const total = buf.length;
      const ctype = entry.contentType || "application/octet-stream";
      const rangeHeader = req.headers.range;

      if (rangeHeader && typeof rangeHeader === "string") {
        const m = rangeHeader.match(/bytes=(\d+)-(\d*)/);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
          if (start >= total || start > end) {
            res.writeHead(416, { "Content-Range": `bytes */${total}` });
            res.end();
            return;
          }
          const slice = buf.subarray(start, end + 1);
          res.writeHead(206, {
            "Content-Type": ctype,
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": String(slice.length),
            "Accept-Ranges": "bytes"
          });
          res.end(req.method === "HEAD" ? undefined : slice);
          return;
        }
      }

      res.writeHead(200, {
        "Content-Type": ctype,
        "Content-Length": String(total),
        "Accept-Ranges": "bytes"
      });
      res.end(req.method === "HEAD" ? undefined : buf);
      return;
    }

    res.writeHead(405);
    res.end("Method Not Allowed");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bindHost, () => resolve());
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : port;
  const lanIp = getLanIpv4();
  const cleanRoot = rootPath.startsWith("/") ? rootPath : `/${rootPath}`;

  return {
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}${cleanRoot}`,
    lanUrl: lanIp ? `http://${lanIp}:${actualPort}${cleanRoot}` : null,
    requests,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

/**
 * Starts a mock OpenSubtitles REST API v1 server with configurable fault injection.
 */
export async function startMockOpenSubtitles(opts = {}) {
  let faultStatus = opts.statusCode ?? null;
  const subtitleText =
    opts.subtitleText ??
    "1\n00:00:01,000 --> 00:00:03,000\n你好世界\n\n2\n00:00:04,000 --> 00:00:06,000\nOpenSubtitles 测试字幕\n";
  const requests = [];

  let actualPort = 0;

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsedBody = null;
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsedBody = rawBody;
    }

    requests.push({
      method: req.method,
      path: reqUrl.pathname,
      query: Object.fromEntries(reqUrl.searchParams.entries()),
      headers: { ...req.headers },
      body: parsedBody
    });

    if (faultStatus && reqUrl.pathname.startsWith("/api/v1/")) {
      res.writeHead(faultStatus, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: `Injected OpenSubtitles error ${faultStatus}`, status: faultStatus }));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/v1/subtitles") {
      const q = reqUrl.searchParams.get("query") || reqUrl.searchParams.get("tmdb_id") || "Dune";
      const lang = reqUrl.searchParams.get("languages") || "zh-cn";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          total_pages: 1,
          total_count: 1,
          page: 1,
          data: [
            {
              id: "98765",
              type: "subtitle",
              attributes: {
                subtitle_id: "98765",
                language: lang.split(",")[0] || "zh-cn",
                download_count: 4210,
                hearing_impaired: false,
                ratings: 9.2,
                fps: 23.976,
                release: `${q}.2160p.BluRay`,
                files: [
                  {
                    file_id: 98765,
                    file_name: `${String(q).replace(/\s+/g, ".")}.zh.srt`,
                    cd_number: 1
                  }
                ]
              }
            }
          ]
        })
      );
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/v1/download") {
      const fileId = parsedBody?.file_id || 98765;
      const fileName = parsedBody?.file_name || `sub-${fileId}.srt`;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          link: `http://127.0.0.1:${actualPort}/files/${encodeURIComponent(fileName)}`,
          file_name: fileName,
          requests: 1,
          remaining: 99,
          message: "OK"
        })
      );
      return;
    }

    if (req.method === "GET" && reqUrl.pathname.startsWith("/files/")) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(subtitleText);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not Found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  actualPort = addr && typeof addr === "object" ? addr.port : 0;

  return {
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    requests,
    setFault(code) {
      faultStatus = code;
    },
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

/**
 * Starts a mock TMDB v3 server for search/movie/tv/season requests.
 */
export async function startMockTmdb(opts = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    requests.push({
      method: req.method,
      path: reqUrl.pathname,
      query: Object.fromEntries(reqUrl.searchParams.entries())
    });

    const p = reqUrl.pathname;
    res.writeHead(200, { "Content-Type": "application/json" });

    if (p === "/3/search/movie") {
      res.end(
        JSON.stringify({
          results: [
            {
              id: 438631,
              title: "沙丘",
              original_title: "Dune",
              release_date: "2021-10-22",
              vote_average: 8.0,
              poster_path: "/dune_poster.jpg",
              backdrop_path: "/dune_backdrop.jpg",
              overview: "保罗·厄崔迪前往沙丘星球。"
            }
          ]
        })
      );
      return;
    }

    if (p === "/3/search/tv") {
      res.end(
        JSON.stringify({
          results: [
            {
              id: 1399,
              name: "权力的游戏",
              original_name: "Game of Thrones",
              first_air_date: "2011-04-17",
              vote_average: 8.4,
              poster_path: "/got_poster.jpg",
              backdrop_path: "/got_backdrop.jpg"
            }
          ]
        })
      );
      return;
    }

    if (/^\/3\/movie\/\d+$/.test(p)) {
      const id = Number(p.split("/").pop());
      res.end(
        JSON.stringify({
          id,
          title: "沙丘",
          original_title: "Dune",
          release_date: "2021-10-22",
          vote_average: 8.0,
          overview: "保罗·厄崔迪前往沙丘星球。",
          poster_path: "/dune_poster.jpg",
          backdrop_path: "/dune_backdrop.jpg",
          genres: [{ id: 878, name: "科幻" }],
          credits: {
            cast: [{ id: 1190668, name: "Timothée Chalamet", character: "Paul Atreides", profile_path: "/tc.jpg" }],
            crew: [{ id: 137427, name: "Denis Villeneuve", job: "Director" }]
          },
          images: {
            logos: [{ file_path: "/dune_logo.png", iso_639_1: "zh" }],
            backdrops: [{ file_path: "/dune_backdrop.jpg" }]
          }
        })
      );
      return;
    }

    if (/^\/3\/tv\/\d+\/season\/\d+$/.test(p)) {
      const parts = p.split("/");
      const seasonNum = Number(parts[parts.length - 1]);
      res.end(
        JSON.stringify({
          season_number: seasonNum,
          episodes: [
            {
              episode_number: 1,
              name: "凛冬将至",
              overview: "第一集简介",
              still_path: "/ep1_still.jpg",
              runtime: 62
            },
            {
              episode_number: 2,
              name: "国王大道",
              overview: "第二集简介",
              still_path: "/ep2_still.jpg",
              runtime: 56
            }
          ]
        })
      );
      return;
    }

    if (/^\/3\/tv\/\d+$/.test(p)) {
      const id = Number(p.split("/").pop());
      res.end(
        JSON.stringify({
          id,
          name: "权力的游戏",
          first_air_date: "2011-04-17",
          vote_average: 8.4,
          poster_path: "/got_poster.jpg",
          backdrop_path: "/got_backdrop.jpg",
          seasons: [{ season_number: 1, name: "第 1 季", episode_count: 2 }],
          credits: {
            cast: [{ id: 1, name: "Emilia Clarke", character: "Daenerys", profile_path: "/ec.jpg" }]
          },
          images: {
            logos: [{ file_path: "/got_logo.png", iso_639_1: "zh" }]
          }
        })
      );
      return;
    }

    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === "object" ? addr.port : 0;

  return {
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    requests,
    async stop() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}
