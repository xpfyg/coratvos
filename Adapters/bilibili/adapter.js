/* ==========================================================================
   Bilibili CoraOS Streaming Adapter (Built on CoraAdapterKit)
   ========================================================================== */
(function () {
  if (window.__MACTV_BILI_V2__) return;
  window.__MACTV_BILI_V2__ = true;

  const Core = window.CoraCore || window.MacTVCore;
  const Kit = window.CoraAdapterKit || window.MacTVAdapterKit;
  if (!Core || !Kit) return;

  let danmakuEnabled = true;
  let danmakuHalfScreen = false;
  let cinemaObserver = null;

  function isPlayPath(loc) {
    const p = loc.pathname || "";
    return p.startsWith("/video/") || p.startsWith("/bangumi/play/") || p.startsWith("/festival/");
  }

  // Apply isolation classes immediately
  document.documentElement.classList.add("cora-bili-isolated");
  if (isPlayPath(location)) {
    document.documentElement.classList.add("mactv-bili-cinema");
    document.documentElement.classList.remove("cora-bili-browse", "cora-bili-booting");
  } else {
    document.documentElement.classList.add("cora-bili-browse");
    document.documentElement.classList.remove("mactv-bili-cinema", "cora-bili-booting");
  }

  function normalizeHTTPS(url) {
    if (!url) return "";
    let u = url.trim();
    if (u.startsWith("//")) u = "https:" + u;
    else if (u.startsWith("http://")) u = u.replace("http://", "https://");
    return u;
  }

  function cardCover(url, aspect = "16:9") {
    const clean = normalizeHTTPS(url).replace(/@.*$/, "");
    if (!clean || !clean.includes("hdslb.com")) return clean;
    return aspect === "2:3" ? `${clean}@440w_660h_1c.webp` : `${clean}@672w_378h_1c.webp`;
  }

  function heroBackdrop(url) {
    return normalizeHTTPS(url).replace(/@.*$/, "");
  }

  function formatCount(n) {
    const num = Number(n);
    if (!isFinite(num) || num <= 0) return "";
    if (num >= 100000000) return (num / 100000000).toFixed(1) + "亿";
    if (num >= 10000) return (num / 10000).toFixed(1) + "万";
    return String(num);
  }

  function formatDuration(val) {
    if (!val) return "";
    if (typeof val === "string" && val.includes(":")) {
      const parts = val.split(":").map((p) => p.padStart(2, "0"));
      return parts.join(":");
    }
    return Core.formatTime(Number(val) || 0);
  }

  async function fetchJSON(url) {
    const res = await fetch(url, { credentials: "include" });
    return res.json();
  }

  const sessionSeenBvids = new Set();

  function isValidArchiveItem(it) {
    if (!it || !it.bvid || !it.title) return false;
    if (it.goto && it.goto !== "av") return false;
    if (it.business_info) return false;
    return true;
  }

  function dedupCards(cards, usedSet, excludeSessionSeen = false) {
    const out = [];
    for (const c of cards) {
      if (!c) continue;
      const key = c.id || c.url || c.title;
      if (!key || usedSet.has(key)) continue;
      if (excludeSessionSeen && sessionSeenBvids.has(key)) continue;
      usedSet.add(key);
      out.push(c);
    }
    return out;
  }

  function mapArchiveToCard(it, eyebrowOverride = "") {
    const bvid = it.bvid || "";
    const url = it.uri?.startsWith("http") ? it.uri : `https://www.bilibili.com/video/${bvid}`;
    const views = formatCount(it.stat?.view);
    const dm = formatCount(it.stat?.danmaku);
    const rcmdReason = it.rcmd_reason?.content || eyebrowOverride || "";

    return {
      id: bvid,
      url,
      title: it.title || "",
      subtitle: it.owner?.name || "UP主",
      author: it.owner?.name || "UP主",
      stat: views ? `${views}播放` : "",
      duration: formatDuration(it.duration),
      topBadge: rcmdReason,
      eyebrow: rcmdReason || "哔哩哔哩 · 精选推荐",
      badges: ["高清", dm ? `${dm}弹幕` : ""].filter(Boolean),
      desc: it.desc || (views ? `${views}次观看 · UP主 ${it.owner?.name || ""}` : ""),
      cover: cardCover(it.pic, "16:9"),
      backdrop: heroBackdrop(it.pic)
    };
  }

  function mapPGCToPoster(it) {
    return {
      id: String(it.season_id || it.media_id || ""),
      url: it.url || `https://www.bilibili.com/bangumi/play/ss${it.season_id}`,
      title: it.title || "",
      subtitle: it.new_ep?.index_show || "",
      stat: it.rating ? `★ ${it.rating}` : (formatCount(it.stat?.view) ? `${formatCount(it.stat.view)}追番` : ""),
      topBadge: it.badge || (it.rating ? `${it.rating}分` : ""),
      duration: "",
      cardAspect: "2:3",
      cover: cardCover(it.cover || it.ss_horizontal_cover, "2:3"),
      backdrop: heroBackdrop(it.ss_horizontal_cover || it.cover)
    };
  }

  function scrapeFallbackDOM() {
    const cards = Array.from(document.querySelectorAll(".bili-video-card, .feed-card"));
    return cards
      .map((c) => {
        const a = c.querySelector("a[href*='/video/BV']");
        const img = c.querySelector("img");
        const tit = c.querySelector(".bili-video-card__info--tit, h3");
        const up = c.querySelector(".bili-video-card__info--author");
        if (!a || !tit) return null;
        const rawPic = img?.currentSrc || img?.src || "";
        return {
          url: a.href,
          title: tit.textContent.trim(),
          subtitle: up ? up.textContent.trim() : "哔哩哔哩",
          author: up ? up.textContent.trim() : "哔哩哔哩",
          cover: cardCover(rawPic),
          backdrop: heroBackdrop(rawPic),
          badges: ["推荐"]
        };
      })
      .filter(Boolean)
      .slice(0, 16);
  }

  // =========================================================================
  // Register Bilibili Provider with CoraAdapterKit
  // =========================================================================
  Kit.register({
    id: "bilibili",
    homeURL: "https://www.bilibili.com/",
    browseSceneName: "bilibili.browse",
    playSceneName: "bilibili.play",
    brand: {
      name: "哔哩哔哩",
      badge: "",
      accent: "#FB7299"
    },

    tabs: [
      { id: "home", label: "精选" },
      { id: "popular", label: "热门" },
      { id: "bangumi", label: "番剧影视" },
      { id: "dynamic", label: "关注动态" },
      { id: "history", label: "观看历史" }
    ],

    detectRoute(loc) {
      return isPlayPath(loc) ? "play" : "browse";
    },

    auth: {
      async generateQR() {
        if (window.coraChannelHost?.invoke) {
          return window.coraChannelHost.invoke("bili.qrGenerate");
        }
        const res = await fetch("https://passport.bilibili.com/x/passport-login/web/qrcode/generate", {
          credentials: "include"
        });
        const json = await res.json();
        return json?.code === 0
          ? { ok: true, url: json.data?.url, qrcodeKey: json.data?.qrcode_key }
          : { ok: false, error: json?.message || "获取二维码失败" };
      },

      async pollQR(qrcodeKey) {
        if (window.coraChannelHost?.invoke) {
          return window.coraChannelHost.invoke("bili.qrPoll", { qrcodeKey });
        }
        const res = await fetch(
          `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
          { credentials: "include" }
        );
        const json = await res.json();
        return {
          ok: json?.code === 0,
          code: json?.data?.code ?? -1,
          message: json?.data?.message || ""
        };
      },

      async logout() {
        if (window.coraChannelHost?.invoke) {
          return window.coraChannelHost.invoke("bili.logout");
        }
        return { ok: false };
      }
    },

    async getUserProfile() {
      try {
        if (window.coraChannelHost?.invoke) {
          const prof = await window.coraChannelHost.invoke("bili.userProfile");
          if (prof && typeof prof.loggedIn === "boolean") {
            return prof;
          }
        }
        const json = await fetchJSON("https://api.bilibili.com/x/web-interface/nav");
        if (json.code === 0 && json.data?.isLogin) {
          return {
            loggedIn: true,
            name: json.data.uname,
            avatar: normalizeHTTPS(json.data.face),
            vipLabel: json.data.vipStatus === 1 ? "大会员" : ""
          };
        }
      } catch (_) {}
      return { loggedIn: false };
    },

    // -----------------------------------------------------------------------
    // Multi-Shelf & Bento Tab Data Loaders
    // -----------------------------------------------------------------------
    async loadTab(tabId, { page = 1 } = {}) {
      if (tabId === "home") {
        const idxA = (page - 1) * 2 + 1;
        const idxB = idxA + 1;
        const uniqA = `${Date.now() % 1000000}${Math.floor(Math.random() * 900 + 100)}`;
        const uniqB = `${(Date.now() + 7919) % 1000000}${Math.floor(Math.random() * 900 + 100)}`;

        const [rcmdResA, rcmdResB, popRes, rankRes, pgcRes] = await Promise.allSettled([
          fetchJSON(`https://api.bilibili.com/x/web-interface/index/top/rcmd?fresh_type=4&ps=14&fresh_idx=${idxA}&fresh_idx_1h=${idxA}&uniq_id=${uniqA}&version=1`),
          fetchJSON(`https://api.bilibili.com/x/web-interface/index/top/rcmd?fresh_type=4&ps=14&fresh_idx=${idxB}&fresh_idx_1h=${idxB}&uniq_id=${uniqB}&version=1`),
          fetchJSON(`https://api.bilibili.com/x/web-interface/popular?ps=20&pn=${page}`),
          fetchJSON(`https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all`),
          fetchJSON(`https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=1`)
        ]);

        if (sessionSeenBvids.size > 240) sessionSeenBvids.clear();
        const pageUsed = new Set();

        const rawRcmdA =
          rcmdResA.status === "fulfilled" && rcmdResA.value?.code === 0
            ? (rcmdResA.value.data?.item || []).filter(isValidArchiveItem).map((it) => mapArchiveToCard(it))
            : [];
        const rawRcmdB =
          rcmdResB.status === "fulfilled" && rcmdResB.value?.code === 0
            ? (rcmdResB.value.data?.item || []).filter(isValidArchiveItem).map((it) => mapArchiveToCard(it))
            : [];

        let rcmdItems = dedupCards([...rawRcmdA, ...rawRcmdB], pageUsed, page > 1);
        if (rcmdItems.length < 6) {
          rcmdItems = dedupCards([...rcmdItems, ...rawRcmdA, ...rawRcmdB], new Set());
          rcmdItems.forEach((c) => pageUsed.add(c.id || c.url));
        }
        if (!rcmdItems.length) {
          rcmdItems = dedupCards(scrapeFallbackDOM(), pageUsed, false);
        }
        rcmdItems.forEach((c) => {
          if (c.id) sessionSeenBvids.add(c.id);
        });

        const heroPool = rcmdItems.slice(0, 4);
        const shelfRcmd = rcmdItems.slice(4);

        const rawPop =
          popRes.status === "fulfilled" && popRes.value?.code === 0
            ? (popRes.value.data?.list || []).filter(isValidArchiveItem).map((it) => mapArchiveToCard(it, "热门飙升"))
            : [];
        const popItems = dedupCards(rawPop, pageUsed, false);

        if (heroPool.length < 5 && popItems.length > 0) {
          heroPool.push(popItems.shift());
        }

        const rawRank =
          rankRes.status === "fulfilled" && rankRes.value?.code === 0
            ? (rankRes.value.data?.list || [])
                .filter(isValidArchiveItem)
                .slice(0, 24)
                .map((it, idx) => mapArchiveToCard(it, `TOP ${idx + 1}`))
            : [];
        const rankItems = dedupCards(rawRank, pageUsed, false).slice(0, 16);

        const pgcUsed = new Set();
        const pgcItems =
          pgcRes.status === "fulfilled" && pgcRes.value?.code === 0
            ? dedupCards(
                (pgcRes.value.result?.list || pgcRes.value.data?.list || []).slice(0, 18).map(mapPGCToPoster),
                pgcUsed,
                false
              )
            : [];

        const shelves = [];

        if (shelfRcmd.length) {
          shelves.push({
            id: "rcmd",
            title: "为你推荐",
            subtitle: "个性精选 · 自动去重",
            cardAspect: "16:9",
            items: shelfRcmd
          });
        }

        if (popItems.length) {
          shelves.push({
            id: "popular",
            title: "全站热门飙升",
            subtitle: "当下大家都在看",
            cardAspect: "16:9",
            items: popItems
          });
        }

        if (pgcItems.length) {
          shelves.push({
            id: "bangumi",
            title: "热播番剧精选",
            subtitle: "高分正版番剧海报墙",
            cardAspect: "2:3",
            items: pgcItems
          });
        }

        if (rankItems.length) {
          shelves.push({
            id: "ranking",
            title: "全站必看排行榜",
            subtitle: "高能口碑作品 TOP 榜",
            cardAspect: "16:9",
            items: rankItems
          });
        }

        return { heroItems: heroPool, shelves };
      }

      if (tabId === "popular") {
        const json = await fetchJSON(`https://api.bilibili.com/x/web-interface/popular?ps=24&pn=${page}`);
        const gridItems = json.code === 0 ? (json.data?.list || []).map((it) => mapArchiveToCard(it)) : [];
        return { heading: "全站热门综合", gridItems };
      }

      if (tabId === "bangumi") {
        const [animeRes, guochuangRes, docRes] = await Promise.allSettled([
          fetchJSON("https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=1"),
          fetchJSON("https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=4"),
          fetchJSON("https://api.bilibili.com/pgc/web/rank/list?day=3&season_type=3")
        ]);

        const anime =
          animeRes.status === "fulfilled" && animeRes.value?.code === 0
            ? (animeRes.value.result?.list || animeRes.value.data?.list || []).slice(0, 18).map(mapPGCToPoster)
            : [];
        const guochuang =
          guochuangRes.status === "fulfilled" && guochuangRes.value?.code === 0
            ? (guochuangRes.value.result?.list || guochuangRes.value.data?.list || []).slice(0, 18).map(mapPGCToPoster)
            : [];
        const docs =
          docRes.status === "fulfilled" && docRes.value?.code === 0
            ? (docRes.value.result?.list || docRes.value.data?.list || []).slice(0, 18).map(mapPGCToPoster)
            : [];

        const heroItems = anime.slice(0, 4).map((p) => ({
          ...p,
          eyebrow: "哔哩哔哩番剧 · 热播榜首",
          badges: [p.topBadge || "高分番剧", p.subtitle].filter(Boolean),
          desc: `${p.subtitle} · ${p.stat}`
        }));

        return {
          heroItems,
          shelves: [
            anime.length && { id: "anime", title: "热播番剧 TOP", subtitle: "三日追番热度榜", cardAspect: "2:3", items: anime },
            guochuang.length && { id: "gc", title: "国创动画风云榜", subtitle: "人气国产动画", cardAspect: "2:3", items: guochuang },
            docs.length && { id: "doc", title: "高分纪录片影院", subtitle: "人文自然真实视界", cardAspect: "2:3", items: docs }
          ].filter(Boolean)
        };
      }

      if (tabId === "dynamic") {
        const json = await fetchJSON(`https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video&page=${page}`);
        if (json.code === -101) {
          return {
            heading: "关注动态",
            gridItems: [],
            emptyAction: "login",
            emptyActionLabel: "扫码登录哔哩哔哩",
            emptyMessage: "尚未登录哔哩哔哩账号，扫码后即可同步关注的 UP 主最新视频更新。"
          };
        }
        const gridItems = (json.data?.items || [])
          .map((entry) => {
            const arc = entry.modules?.module_dynamic?.major?.archive;
            const author = entry.modules?.module_author?.name || "关注UP";
            if (!arc) return null;
            return {
              url: `https://www.bilibili.com/video/${arc.bvid}`,
              title: arc.title,
              subtitle: author,
              stat: arc.stat?.play ? `${arc.stat.play}播放` : "",
              duration: arc.duration_text || "",
              cover: cardCover(arc.cover),
              backdrop: heroBackdrop(arc.cover)
            };
          })
          .filter(Boolean);
        return { heading: "关注动态更新", gridItems };
      }

      if (tabId === "history") {
        const json = await fetchJSON(`https://api.bilibili.com/x/web-interface/history/cursor?ps=24&type=archive`);
        if (json.code === -101) {
          return {
            heading: "观看历史",
            gridItems: [],
            emptyAction: "login",
            emptyActionLabel: "扫码登录哔哩哔哩",
            emptyMessage: "扫码登录哔哩哔哩账号后，自动同步多端观看进度与高码率画质。"
          };
        }
        const gridItems = (json.data?.list || []).map((it) => {
          const bvid = it.history?.bvid || "";
          const progressSec = Number(it.progress) > 5 ? Number(it.progress) : 0;
          const resumeQuery = progressSec > 0 ? `?t=${progressSec}` : "";
          return {
            url: `https://www.bilibili.com/video/${bvid}${resumeQuery}`,
            title: it.title,
            subtitle: it.author_name || "UP主",
            stat: it.progress === -1 ? "已看完" : progressSec > 0 ? `看到 ${Core.formatTime(progressSec)}` : "刚刚看过",
            topBadge: progressSec > 0 ? `续播 ${Core.formatTime(progressSec)}` : "",
            duration: formatDuration(it.duration),
            cover: cardCover(it.cover),
            backdrop: heroBackdrop(it.cover)
          };
        });
        return { heading: "继续观看 · 历史记录", gridItems };
      }

      return { gridItems: [] };
    },

    async search(keyword, { page = 1 } = {}) {
      const json = await fetchJSON(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(keyword)}&page=${page}`
      );
      const gridItems =
        json.code === 0 && Array.isArray(json.data?.result)
          ? json.data.result.map((it) => ({
              url: `https://www.bilibili.com/video/${it.bvid}`,
              title: (it.title || "").replace(/<[^>]+>/g, ""),
              subtitle: it.author || "UP主",
              stat: formatCount(it.play) ? `${formatCount(it.play)}播放` : "",
              duration: formatDuration(it.duration),
              cover: cardCover(it.pic),
              backdrop: heroBackdrop(it.pic)
            }))
          : [];
      return {
        gridItems,
        emptyMessage: `未找到与 “${keyword}” 相关的视频`
      };
    },

    // -----------------------------------------------------------------------
    // Pure Cinema Player Hook & Metadata / Episodes / Related Provider
    // -----------------------------------------------------------------------
    player: {
      setupCinemaDOM(hooks = {}) {
        document.documentElement.classList.add("cora-bili-isolated", "mactv-bili-cinema");
        document.documentElement.classList.remove("cora-bili-browse", "cora-bili-booting");

        let readySignaled = false;
        const markReady = () => {
          if (readySignaled) return;
          readySignaled = true;
          hooks.onReady?.();
        };

        const findMedia = () => Core.findPrimaryVideo() || document.querySelector("bwp-video");

        if (cinemaObserver) {
          cinemaObserver.disconnect();
          cinemaObserver = null;
        }

        const dismissUnloggedMask = () => {
          const closeMaskBtn = document.querySelector(".bili-mini-close-icon:not([data-cora-dismissed])");
          if (closeMaskBtn) {
            closeMaskBtn.setAttribute("data-cora-dismissed", "1");
            closeMaskBtn.click();
            const mask = closeMaskBtn.closest(".bili-mini-mask");
            if (mask) mask.remove();
            const v = findMedia();
            if (v && v.paused && typeof v.play === "function") v.play().catch(() => {});
          }
        };

        if (document.body) {
          cinemaObserver = new MutationObserver(dismissUnloggedMask);
          cinemaObserver.observe(document.body, { childList: true, subtree: true });
        }

        let ticks = 0;
        const bootTimer = setInterval(() => {
          ticks++;
          const webFsBtn = document.querySelector(".bpx-player-ctrl-web:not(.bpx-state-entered)");
          if (webFsBtn) webFsBtn.click();

          dismissUnloggedMask();

          const v = findMedia();
          if (v) {
            v.muted = false;
            if (!v.dataset.coraReadyHooked) {
              v.dataset.coraReadyHooked = "1";
              v.addEventListener("loadeddata", markReady, { once: true });
              v.addEventListener("playing", markReady, { once: true });
            }
            if ((v.readyState ?? 0) >= 2) {
              markReady();
            }
            if (v.paused && ticks < 10 && typeof v.play === "function") {
              v.play().catch(() => {});
            }
            if (ticks >= 6) clearInterval(bootTimer);
          }
          if (ticks > 25) clearInterval(bootTimer);
        }, 240);

        // Safety fallback so video layer is never stuck behind curtain
        setTimeout(markReady, 1600);
      },

      async loadExtras(loc) {
        const bvMatch = loc.pathname.match(/(BV[0-9A-Za-z]+)/);
        if (!bvMatch) {
          const epMatch = loc.pathname.match(/\/bangumi\/play\/(ep|ss)(\d+)/);
          if (epMatch) {
            const param = epMatch[1] === "ep" ? `ep_id=${epMatch[2]}` : `season_id=${epMatch[2]}`;
            try {
              const pgc = await fetchJSON(`https://api.bilibili.com/pgc/view/web/season?${param}`);
              if (pgc?.code === 0 && pgc.result) {
                const r = pgc.result;
                const curEpId = epMatch[1] === "ep" ? Number(epMatch[2]) : 0;
                const eps = (r.episodes || []).map((ep, idx) => ({
                  id: `ep${ep.id}`,
                  badge: ep.title ? `第 ${ep.title} 话` : `第 ${idx + 1} 话`,
                  title: ep.long_title || ep.share_copy || `第 ${ep.title || idx + 1} 话`,
                  url: `https://www.bilibili.com/bangumi/play/ep${ep.id}`,
                  active: ep.id === curEpId
                }));
                return {
                  title: r.season_title || r.title || document.title.replace("_哔哩哔哩_bilibili", "").trim(),
                  subtitle: r.new_ep?.desc || "哔哩哔哩番剧",
                  badges: [danmakuEnabled ? "弹幕开启" : "弹幕关闭"],
                  episodes: eps,
                  related: []
                };
              }
            } catch (_) {}
          }
          return {
            title: document.title.replace("_哔哩哔哩_bilibili", "").trim(),
            subtitle: "哔哩哔哩番剧影院",
            badges: ["HD"],
            episodes: [],
            related: []
          };
        }

        const bvid = bvMatch[1];
        const curPageParam = Number(new URLSearchParams(loc.search).get("p") || "1");

        const [viewRes, relRes] = await Promise.allSettled([
          fetchJSON(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`),
          fetchJSON(`https://api.bilibili.com/x/web-interface/archive/related?bvid=${bvid}`)
        ]);

        let title = "";
        let subtitle = "";
        let episodes = [];

        if (viewRes.status === "fulfilled" && viewRes.value?.code === 0) {
          const d = viewRes.value.data;
          title = d.title || "";
          subtitle = d.owner?.name ? `UP · ${d.owner.name}` : "";

          if (Array.isArray(d.pages) && d.pages.length > 1) {
            episodes = d.pages.map((p) => ({
              id: `p${p.page}`,
              badge: `P${p.page} · ${formatDuration(p.duration)}`,
              title: p.part || `第 ${p.page} 集`,
              url: `https://www.bilibili.com/video/${bvid}?p=${p.page}`,
              active: p.page === curPageParam
            }));
          } else if (d.ugc_season?.sections?.[0]?.episodes?.length > 1) {
            episodes = d.ugc_season.sections[0].episodes.map((ep, idx) => ({
              id: ep.bvid,
              badge: `合集 ${idx + 1} · ${formatDuration(ep.arc?.duration)}`,
              title: ep.title,
              url: `https://www.bilibili.com/video/${ep.bvid}`,
              active: ep.bvid === bvid
            }));
          }
        }

        const related =
          relRes.status === "fulfilled" && relRes.value?.code === 0
            ? (relRes.value.data || []).slice(0, 16).map((it) => ({
                id: it.bvid,
                title: it.title,
                subtitle: `${it.owner?.name || "UP主"} · ${formatCount(it.stat?.view)}播放`,
                duration: formatDuration(it.duration),
                cover: cardCover(it.pic, "16:9"),
                url: `https://www.bilibili.com/video/${it.bvid}`
              }))
            : [];

        return {
          title,
          subtitle,
          badges: [danmakuEnabled ? "弹幕开启" : "弹幕关闭"],
          episodes,
          related
        };
      },

      getQualities() {
        return Array.from(document.querySelectorAll(".bpx-player-ctrl-quality-menu-item"))
          .map((el) => el.textContent.trim())
          .filter(Boolean);
      },

      getCurrentQuality() {
        const el = document.querySelector(
          ".bpx-player-ctrl-quality-result, .bpx-player-ctrl-quality-menu-item.bpx-state-active"
        );
        return el ? el.textContent.trim() : "高清";
      },

      setQuality(target) {
        const items = Array.from(document.querySelectorAll(".bpx-player-ctrl-quality-menu-item"));
        const match = items.find((el) => el.textContent.includes(target));
        if (match) {
          match.click();
          Core.showOSD("film", `画质切换：${match.textContent.trim()}`);
          return true;
        }
        return false;
      },

      getControlState() {
        return {
          danmakuEnabled,
          danmakuHalfScreen,
          liked: !!document.querySelector(".video-like.on")
        };
      },

      toggleDanmaku() {
        danmakuEnabled = !danmakuEnabled;
        document.documentElement.classList.toggle("mactv-dm-hidden", !danmakuEnabled);
        Core.showOSD(danmakuEnabled ? "danmaku" : "danmakuOff", danmakuEnabled ? "弹幕已开启" : "弹幕已关闭");
        return danmakuEnabled;
      },

      toggleDanmakuHalf() {
        danmakuHalfScreen = !danmakuHalfScreen;
        document.documentElement.classList.toggle("mactv-dm-half", danmakuHalfScreen);
        Core.showOSD("screenHalf", danmakuHalfScreen ? "已切换为半屏防挡弹幕" : "已恢复全屏弹幕");
        return danmakuHalfScreen;
      },

      like() {
        const btn = document.querySelector(".video-like, .toolbar-left .like");
        if (btn) {
          btn.click();
          Core.showOSD("thumbsUp", "已点赞支持 UP 主");
        }
      },

      tripleLike() {
        const btn = document.querySelector(".video-like, .toolbar-left .like");
        if (!btn) return;
        btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        Core.showOSD("sparkles", "正在触发一键三连…");
        setTimeout(() => {
          btn.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }));
          Core.showOSD("flame", "一键三连成功");
        }, 1250);
      }
    }
  });
})();
