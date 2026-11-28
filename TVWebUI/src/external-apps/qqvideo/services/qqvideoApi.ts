import { NativeBridge, resolveCachedImageUrl, resolveProxiedMediaUrl } from "@cora/sdk";
import type {
  QQChannelDef,
  QQChannelFeed,
  QQChannelKey,
  QQCoverDetail,
  QQEpisodeItem,
  QQEpisodeTab,
  QQMediaCard,
  QQQualityOption,
  QQResolvedStream,
  QQShelfRow
} from "../types";

const QQ_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  Origin: "https://v.qq.com",
  Referer: "https://v.qq.com/",
  "Content-Type": "application/json"
};

const API_CACHE_KEY = "coraos.qqvideo.api.v1";
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 50;

export const QQ_CHANNELS: QQChannelDef[] = [
  { key: "choice", label: "精选", channelId: "100101", subtitle: "极光热播与今日重磅推荐" },
  { key: "tv", label: "电视剧", channelId: "100113", subtitle: "同步热播大剧与高分口碑剧" },
  { key: "movie", label: "电影", channelId: "100173", subtitle: "院线大片与高分佳作" },
  { key: "variety", label: "综艺", channelId: "100109", subtitle: "王牌真人秀与爆笑下饭综" },
  { key: "anime", label: "动漫", channelId: "100119", subtitle: "国漫巅峰与热血新番连载" },
  { key: "doco", label: "纪录片", channelId: "100105", subtitle: "人间百味与探索宇宙自然" },
  { key: "child", label: "少儿", channelId: "100150", subtitle: "精选动画与益智成长陪伴" },
  { key: "mine", label: "我的片单", channelId: "mine", subtitle: "在追剧集、观看历史与会员管理" }
];

export const QQ_CHANNEL_TAGS: Record<QQChannelKey, readonly string[]> = {
  choice: ["全部"],
  tv: ["全部", "古装", "悬疑", "都市", "爱情", "喜剧", "科幻", "年代", "家庭"],
  movie: ["全部", "动作", "喜剧", "科幻", "悬疑", "犯罪", "爱情", "动画", "独播"],
  variety: ["全部", "真人秀", "喜剧", "音乐", "推理", "美食", "旅行"],
  anime: ["全部", "玄幻", "热血", "搞笑", "古风", "科幻", "3D"],
  doco: ["全部", "美食", "自然", "历史", "人文", "科技"],
  child: ["全部", "益智", "冒险", "儿歌", "早教", "动画电影"],
  mine: ["全部"]
};

export const QQ_HOT_SEARCHES = [
  "九重紫",
  "庆余年",
  "繁花",
  "三体",
  "斗罗大陆",
  "与凤行",
  "永夜星河",
  "喜人奇妙夜"
];

interface MemCacheEntry {
  ts: number;
  data: unknown;
}

const memCache = new Map<string, MemCacheEntry>();

function readCache<T>(key: string): T | null {
  const mem = memCache.get(key);
  if (mem && Date.now() - mem.ts < CACHE_TTL_MS) {
    return mem.data as T;
  }
  try {
    const raw = localStorage.getItem(API_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, MemCacheEntry>;
    const hit = map[key];
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      memCache.set(key, hit);
      return hit.data as T;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function writeCache(key: string, data: unknown) {
  const entry: MemCacheEntry = { ts: Date.now(), data };
  memCache.set(key, entry);
  try {
    const raw = localStorage.getItem(API_CACHE_KEY);
    const map: Record<string, MemCacheEntry> = raw ? (JSON.parse(raw) as Record<string, MemCacheEntry>) : {};
    map[key] = entry;
    const entries = Object.entries(map).sort((a, b) => b[1].ts - a[1].ts).slice(0, MAX_CACHE_ENTRIES);
    localStorage.setItem(API_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore */
  }
}

function stripHtmlTags(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
}

function safeHttps(raw: string | undefined): string {
  if (!raw) return "";
  let s = raw.trim();
  if (!s) return "";
  if (s.startsWith("//")) s = `https:${s}`;
  else if (s.startsWith("http://")) s = s.replace(/^http:\/\//, "https://");
  return s;
}

function wrapImg(raw: string | undefined): string {
  const s = safeHttps(raw);
  return s ? resolveCachedImageUrl(s) : "";
}

function flattenStrings(input: unknown): string[] {
  const out: string[] = [];
  if (typeof input === "string") {
    const t = input.trim();
    if (t) out.push(t);
  } else if (Array.isArray(input)) {
    for (const item of input) {
      out.push(...flattenStrings(item));
    }
  }
  return out;
}

function parseUniImgTag(raw: unknown): { badge?: string; episodeText?: string } {
  if (typeof raw !== "string" || !raw.trim().startsWith("{")) return {};
  try {
    const obj = JSON.parse(raw) as Record<string, { text?: string } | undefined>;
    const badge = obj.tag_2?.text?.trim() || undefined;
    const episodeText = obj.tag_4?.text?.trim() || undefined;
    return { badge, episodeText };
  } catch {
    return {};
  }
}

function isValidCid(cid: unknown): cid is string {
  return typeof cid === "string" && /^[a-z0-9]{10,20}$/i.test(cid.trim());
}

function cardFromParams(p: Record<string, unknown>): QQMediaCard | null {
  const rawCid = typeof p.cid === "string" ? p.cid.trim() : "";
  if (!isValidCid(rawCid)) return null;

  const title = stripHtmlTags(
    String(p.mz_title || p.title_pc || p.title || p.cover_title || p.second_title || "")
  );
  if (!title) return null;

  const subtitle = stripHtmlTags(
    String(p.stitle_pc || p.rec_subtitle || p.second_title || p.material_video_subtitle || p.sub_title || "")
  );
  const rawPoster = String(
    p.new_pic_vt || p.pic_276x386 || p.vertical_pic || p.pic_vt || p.poster_url || ""
  );
  const rawBackdrop = String(
    p.pic_1920x800 ||
      p.pic_1280x720 ||
      p.pic_1080x607 ||
      p.pic_750x422 ||
      p.new_pic_hz ||
      p.cut_pic_latest_hz ||
      p.vid_pic_latest_hz ||
      p.cut_image_url ||
      p.vid_image_url ||
      ""
  );

  const posterUrl = wrapImg(rawPoster || rawBackdrop);
  const backdropUrl = wrapImg(rawBackdrop || rawPoster);
  if (!posterUrl && !backdropUrl) return null;

  const tagInfo = parseUniImgTag(p.uni_imgtag);
  const topicTags = typeof p.topic_label === "string"
    ? p.topic_label.split("|").map((s) => s.trim()).filter(Boolean)
    : [];

  return {
    cid: rawCid,
    vid: typeof p.vid === "string" && p.vid.trim() ? p.vid.trim() : typeof p.window_vid === "string" ? p.window_vid.trim() : undefined,
    title,
    subtitle: subtitle || topicTags.slice(0, 3).join(" · "),
    posterUrl,
    backdropUrl,
    badge: tagInfo.badge,
    episodeText: tagInfo.episodeText || (typeof p.episode_updated === "string" ? p.episode_updated.trim() : undefined),
    year: typeof p.year === "string" ? p.year.trim() : undefined,
    area: typeof p.area_name === "string" ? p.area_name.trim() : typeof p.gen_area_name === "string" ? p.gen_area_name.trim() : undefined,
    typeName: typeof p.vid_type_name === "string" ? p.vid_type_name.trim() : undefined,
    tags: topicTags
  };
}

/**
 * 将 `PageService/getPage` 返回的 `CardList` 数组解析为标准化封面轮播图与专题货架。
 */
export function parseChannelCards(cardLists: unknown[]): QQChannelFeed {
  const heroes: QQMediaCard[] = [];
  const shelves: QQShelfRow[] = [];
  const seenHeroCids = new Set<string>();
  const pickedVideoCards: QQMediaCard[] = [];
  const seenVideoCids = new Set<string>();

  for (let i = 0; i < cardLists.length; i += 1) {
    const mod = cardLists[i] as Record<string, unknown> | undefined;
    if (!mod || typeof mod !== "object") continue;
    const type = String(mod.type || "");
    if (type === "pc_card_ad" || type === "pc_hot_filter") continue;

    const childrenList = (mod.children_list as Record<string, unknown> | undefined) || {};
    const listGroup = (childrenList.list as Record<string, unknown> | undefined) || {};
    const cards = Array.isArray(listGroup.cards) ? listGroup.cards : [];

    if (type === "pc_carousel") {
      for (const rawCard of cards) {
        const params = (rawCard as Record<string, unknown>)?.params as Record<string, unknown> | undefined;
        if (!params) continue;
        const card = cardFromParams(params);
        if (card && !seenHeroCids.has(card.cid)) {
          seenHeroCids.add(card.cid);
          heroes.push(card);
        }
      }
      continue;
    }

    if (type === "pc_shelves") {
      const mParams = (mod.params as Record<string, unknown> | undefined) || {};
      const shelfTitle = stripHtmlTags(
        String(mParams.columnTitle || mParams.module_title || mParams.title || mParams.defaultTabName || "重磅热播")
      );
      const items: QQMediaCard[] = [];
      const seenShelfCids = new Set<string>();
      let verticalCount = 0;

      for (const rawCard of cards) {
        const params = (rawCard as Record<string, unknown>)?.params as Record<string, unknown> | undefined;
        if (!params) continue;
        const card = cardFromParams(params);
        if (!card || seenShelfCids.has(card.cid)) continue;
        seenShelfCids.add(card.cid);
        if (params.new_pic_vt || params.pic_276x386 || params.vertical_pic) verticalCount += 1;
        items.push(card);
      }

      if (items.length > 0) {
        shelves.push({
          id: String(mod.id || `shelf-${i}`),
          title: shelfTitle || "热门精选",
          aspect: verticalCount >= Math.ceil(items.length / 2) ? "poster" : "landscape",
          items
        });
      }
      continue;
    }

    if (type === "pc_video") {
      for (const rawCard of cards) {
        const params = (rawCard as Record<string, unknown>)?.params as Record<string, unknown> | undefined;
        if (!params) continue;
        const card = cardFromParams(params);
        if (card && !seenVideoCids.has(card.cid)) {
          seenVideoCids.add(card.cid);
          pickedVideoCards.push(card);
        }
      }
    }
  }

  if (pickedVideoCards.length > 0) {
    shelves.push({
      id: "picked-feed",
      title: "猜你在追 · 精彩看点",
      aspect: "landscape",
      items: pickedVideoCards
    });
  }

  return { heroes: heroes.slice(0, 6), shelves };
}

function mergeChannelFeeds(a: QQChannelFeed, b: QQChannelFeed): QQChannelFeed {
  const seenHeroes = new Set(a.heroes.map((h) => h.cid));
  const heroes = [...a.heroes, ...b.heroes.filter((h) => !seenHeroes.has(h.cid))].slice(0, 6);

  const shelves = [...a.shelves];
  const byId = new Map(shelves.map((s) => [s.title, s]));
  for (const s of b.shelves) {
    const existing = byId.get(s.title);
    if (existing) {
      const seen = new Set(existing.items.map((x) => x.cid));
      existing.items.push(...s.items.filter((x) => !seen.has(x.cid)));
    } else {
      const copy = { ...s, items: [...s.items] };
      shelves.push(copy);
      byId.set(copy.title, copy);
    }
  }
  return { heroes, shelves };
}

export async function fetchChannelFeed(channelKey: QQChannelKey, forceRefresh = false): Promise<QQChannelFeed> {
  const ch = QQ_CHANNELS.find((c) => c.key === channelKey) || QQ_CHANNELS[0];
  if (ch.channelId === "mine") {
    return { heroes: [], shelves: [] };
  }

  const cacheKey = `feed:${ch.channelId}`;
  if (!forceRefresh) {
    const cached = readCache<QQChannelFeed>(cacheKey);
    if (cached) return cached;
  }

  const fetchOne = async (pageContext: Record<string, unknown> | null) => {
    const res = await NativeBridge.proxyFetch({
      url: "https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?video_appid=3000010",
      method: "POST",
      headers: QQ_HEADERS,
      body: JSON.stringify({
        page_context: pageContext,
        page_params: {
          channel_id: ch.channelId,
          page_type: "channel",
          page_id: ch.channelId
        },
        page_bypass_params: {
          params: {
            caller_id: "3000010",
            channel_id: ch.channelId,
            data_mode: "default",
            page_id: ch.channelId,
            page_type: "channel",
            platform_id: "2",
            user_mode: "default"
          },
          scene: "channel",
          abtest_bypass_id: "0000000000000000"
        }
      })
    });
    if (!res.ok || !res.body) return null;
    const json = JSON.parse(res.body) as {
      data?: {
        CardList?: unknown[];
        has_next_page?: boolean;
        page_context?: Record<string, unknown> | null;
      };
    };
    return json.data || null;
  };

  try {
    const first = await fetchOne(null);
    let feed = parseChannelCards(Array.isArray(first?.CardList) ? first!.CardList! : []);
    if (first?.has_next_page && first.page_context && feed.shelves.length < 4) {
      const second = await fetchOne(first.page_context);
      if (second?.CardList) {
        feed = mergeChannelFeeds(feed, parseChannelCards(second.CardList));
      }
    }
    if (feed.heroes.length > 0 || feed.shelves.length > 0) {
      writeCache(cacheKey, feed);
    }
    return feed;
  } catch {
    return { heroes: [], shelves: [] };
  }
}

/**
 * 解析 `MultiTerminalSearch/MbSearch` 搜索返回条目的结构。
 */
export function parseSearchItems(rawItems: unknown[]): QQMediaCard[] {
  const out: QQMediaCard[] = [];
  const seen = new Set<string>();

  for (const item of rawItems) {
    const rec = item as Record<string, unknown> | undefined;
    if (!rec) continue;
    const doc = (rec.doc as Record<string, unknown> | undefined) || {};
    const vi = (rec.videoInfo as Record<string, unknown> | undefined) || {};
    if (!vi.title) continue;

    let cid = typeof doc.id === "string" ? doc.id.trim() : "";
    if (!isValidCid(cid)) {
      const longUrl = typeof vi.playLongUrl === "string" ? vi.playLongUrl : "";
      const m = longUrl.match(/\/cover\/([a-z0-9]{10,20})/i);
      if (m) cid = m[1];
    }
    if (!isValidCid(cid) || seen.has(cid)) continue;

    const title = stripHtmlTags(String(vi.title || ""));
    if (!title) continue;

    const imgUrl = wrapImg(typeof vi.imgUrl === "string" ? vi.imgUrl : "");
    const backdrop = wrapImg(typeof vi.playCover === "string" && vi.playCover ? vi.playCover : typeof vi.imgUrl === "string" ? vi.imgUrl : "");
    if (!imgUrl && !backdrop) continue;

    seen.add(cid);

    let firstVid: string | undefined;
    const sites = Array.isArray(vi.episodeSites) ? vi.episodeSites : [];
    const firstSite = sites[0] as Record<string, unknown> | undefined;
    const epList = Array.isArray(firstSite?.episodeInfoList) ? firstSite!.episodeInfoList : [];
    const ep0 = epList[0] as Record<string, unknown> | undefined;
    if (typeof ep0?.id === "string" && ep0.id.trim()) firstVid = ep0.id.trim();

    let badge: string | undefined;
    if (typeof vi.imgTag === "string" && vi.imgTag.trim().startsWith("{")) {
      badge = parseUniImgTag(vi.imgTag).badge;
    }

    const actors = flattenStrings(vi.actors).slice(0, 4);
    const subtitle =
      stripHtmlTags(typeof vi.subTitle === "string" ? vi.subTitle : "") ||
      [vi.typeName, vi.year, actors.slice(0, 2).join(" / ")].filter(Boolean).join(" · ");

    out.push({
      cid,
      vid: firstVid,
      title,
      subtitle,
      posterUrl: imgUrl || backdrop,
      backdropUrl: backdrop || imgUrl,
      badge,
      episodeText: stripHtmlTags(typeof vi.episodeUpdated === "string" ? vi.episodeUpdated : "") || undefined,
      year: vi.year ? String(vi.year).trim() : undefined,
      area: typeof vi.area === "string" ? vi.area.trim() : undefined,
      typeName: typeof vi.typeName === "string" ? vi.typeName.trim() : undefined,
      tags: [typeof vi.typeName === "string" ? vi.typeName.trim() : "", ...actors].filter(Boolean),
      synopsis: stripHtmlTags(typeof vi.descrip === "string" ? vi.descrip : "")
    });
  }
  return out;
}

export async function searchQQVideos(query: string, pageNum = 0): Promise<QQMediaCard[]> {
  const clean = query.trim();
  if (!clean) return [];
  const cacheKey = `search:${clean}:${pageNum}`;
  const cached = readCache<QQMediaCard[]>(cacheKey);
  if (cached) return cached;

  try {
    const res = await NativeBridge.proxyFetch({
      url: "https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2",
      method: "POST",
      headers: QQ_HEADERS,
      body: JSON.stringify({
        version: "24072901",
        clientType: 1,
        filterValue: "",
        uuid: "00000000-0000-0000-0000-000000000000",
        retry: 0,
        query: clean,
        pagenum: pageNum,
        pagesize: 24,
        queryFrom: 0,
        searchDatakey: "",
        transInfo: "",
        isneedQc: true,
        preQid: "",
        adClientInfo: "",
        extraInfo: { isNewMarkLabel: "1", multi_terminal_pc: "1" }
      })
    });
    if (!res.ok || !res.body) return [];
    const json = JSON.parse(res.body) as {
      data?: { normalList?: { itemList?: unknown[] } };
    };
    const items = parseSearchItems(json.data?.normalList?.itemList || []);
    if (items.length > 0) writeCache(cacheKey, items);
    return items;
  } catch {
    return [];
  }
}

export async function fetchTaggedCatalog(channelKey: QQChannelKey, tag: string, feed?: QQChannelFeed): Promise<QQMediaCard[]> {
  const ch = QQ_CHANNELS.find((c) => c.key === channelKey);
  const localMatches: QQMediaCard[] = [];
  const seen = new Set<string>();

  const pushUnique = (list: QQMediaCard[]) => {
    for (const item of list) {
      if (seen.has(item.cid)) continue;
      seen.add(item.cid);
      localMatches.push(item);
    }
  };

  if (feed) {
    const allFeedCards = [...feed.heroes, ...feed.shelves.flatMap((s) => s.items)];
    pushUnique(
      allFeedCards.filter(
        (c) =>
          c.tags.some((t) => t.includes(tag)) ||
          c.subtitle.includes(tag) ||
          (c.badge && c.badge.includes(tag))
      )
    );
  }

  const query = tag === "独播" ? `${ch?.label || ""} 热播` : `${tag} ${ch && ch.key !== "choice" ? ch.label : ""}`.trim();
  const searched = await searchQQVideos(query, 0);
  pushUnique(searched);
  return localMatches;
}

function parseEpisodeModule(data: Record<string, unknown> | undefined): {
  episodes: QQEpisodeItem[];
  trailers: QQEpisodeItem[];
  tabs: QQEpisodeTab[];
  freeCount: number;
  updateText: string;
} {
  const episodes: QQEpisodeItem[] = [];
  const trailers: QQEpisodeItem[] = [];
  const tabs: QQEpisodeTab[] = [];
  let freeCount = 0;
  let updateText = "";

  const mld = Array.isArray(data?.module_list_datas) ? data!.module_list_datas : [];
  for (const block of mld) {
    const mDatas = Array.isArray((block as Record<string, unknown>)?.module_datas)
      ? ((block as Record<string, unknown>).module_datas as Array<Record<string, unknown>>)
      : [];
    for (const md of mDatas) {
      const mParams = (md.module_params as Record<string, unknown> | undefined) || {};
      if (mParams.free_vid_count) freeCount = Number(mParams.free_vid_count) || 0;
      if (typeof mParams.sub_title === "string" && mParams.sub_title.trim()) {
        updateText = mParams.sub_title.trim();
      }
      if (typeof mParams.tabs === "string" && mParams.tabs.trim().startsWith("[")) {
        try {
          const parsedTabs = JSON.parse(mParams.tabs) as Array<Record<string, unknown>>;
          for (const t of parsedTabs) {
            tabs.push({
              label: `${t.begin_text || t.begin || 1}-${t.end_text || t.end || 30}`,
              begin: Number(t.begin || 1),
              end: Number(t.end || 30),
              pageContext: String(t.page_context || ""),
              selected: Boolean(t.selected)
            });
          }
        } catch {
          /* ignore */
        }
      }

      const items = ((md.item_data_lists as Record<string, unknown> | undefined)?.item_datas as Array<Record<string, unknown>> | undefined) || [];
      for (const raw of items) {
        const p = (raw.item_params as Record<string, unknown> | undefined) || {};
        const vid = String(p.vid || raw.item_id || "").trim();
        if (!vid) continue;
        const isTrailer = String(p.is_trailer || "0") === "1";
        const tag = parseUniImgTag(p.uni_imgtag);
        const ep: QQEpisodeItem = {
          vid,
          cid: String(p.cid || "").trim(),
          title: stripHtmlTags(String(p.c_title_output || p.title || vid)),
          playTitle: stripHtmlTags(String(p.play_title || p.union_title || p.title || vid)),
          subtitle: stripHtmlTags(String(p.video_subtitle || p.seo_desc || "")),
          durationSec: Number(p.duration || 0) || 0,
          imageUrl: wrapImg(String(p.image_url || "")),
          isTrailer,
          badge: tag.badge
        };
        if (isTrailer) trailers.push(ep);
        else episodes.push(ep);
      }
    }
  }
  return { episodes, trailers, tabs, freeCount, updateText };
}

export async function fetchEpisodePage(
  cid: string,
  pageContext = ""
): Promise<{ episodes: QQEpisodeItem[]; trailers: QQEpisodeItem[]; tabs: QQEpisodeTab[]; freeCount: number; updateText: string }> {
  try {
    const res = await NativeBridge.proxyFetch({
      url: "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2&vversion_name=8.2.96",
      method: "POST",
      headers: QQ_HEADERS,
      body: JSON.stringify({
        page_params: {
          req_from: "web_vsite",
          page_id: "vsite_episode_list",
          page_type: "detail_operation",
          id_type: "1",
          page_size: "30",
          cid,
          vid: "",
          lid: "",
          page_num: "",
          page_context: pageContext,
          detail_page_type: "1"
        },
        has_cache: 1
      })
    });
    if (!res.ok || !res.body) {
      return { episodes: [], trailers: [], tabs: [], freeCount: 0, updateText: "" };
    }
    const json = JSON.parse(res.body) as { data?: Record<string, unknown> };
    return parseEpisodeModule(json.data);
  } catch {
    return { episodes: [], trailers: [], tabs: [], freeCount: 0, updateText: "" };
  }
}

function mapCoverTypeName(typeNum: number): string {
  switch (typeNum) {
    case 1:
      return "电影";
    case 2:
      return "电视剧";
    case 3:
      return "动漫";
    case 4:
      return "体育";
    case 9:
      return "纪录片";
    case 10:
      return "综艺";
    case 106:
      return "少儿";
    default:
      return "影视";
  }
}

export async function fetchCoverDetail(
  cid: string,
  seed?: Partial<QQMediaCard>
): Promise<QQCoverDetail | null> {
  const cleanCid = cid.trim();
  if (!isValidCid(cleanCid)) return null;

  const cacheKey = `detail:${cleanCid}`;
  const cached = readCache<QQCoverDetail>(cacheKey);
  if (cached) {
    return {
      ...cached,
      posterUrl: cached.posterUrl || seed?.posterUrl || cached.backdropUrl,
      backdropUrl: cached.backdropUrl || seed?.backdropUrl || cached.posterUrl
    };
  }

  const [vinfoRes, epData] = await Promise.all([
    NativeBridge.proxyFetch({
      url: `https://node.video.qq.com/x/api/float_vinfo2?cid=${encodeURIComponent(cleanCid)}`,
      method: "GET",
      headers: {
        "User-Agent": QQ_HEADERS["User-Agent"],
        Referer: "https://v.qq.com/"
      }
    }).catch(() => ({ ok: false, status: 0, body: "" })),
    fetchEpisodePage(cleanCid, "")
  ]);

  let floatJson: Record<string, unknown> = {};
  if (vinfoRes.ok && vinfoRes.body) {
    try {
      floatJson = JSON.parse(vinfoRes.body) as Record<string, unknown>;
    } catch {
      /* ignore */
    }
  }

  const c = (floatJson.c as Record<string, unknown> | undefined) || {};
  const title = stripHtmlTags(String(c.title || seed?.title || "")) || cleanCid;
  const synopsis = stripHtmlTags(String(c.description || seed?.synopsis || ""));
  const year = c.year ? String(c.year) : seed?.year || "";
  const typeName =
    seed?.typeName || (typeof c.type === "number" ? mapCoverTypeName(c.type) : "影视");
  const genres = Array.from(new Set(flattenStrings(floatJson.typ)));
  const actors = Array.from(new Set(flattenStrings(floatJson.nam))).slice(0, 12);
  const subtitle = stripHtmlTags(String(floatJson.rec || seed?.subtitle || ""));
  const backdropUrl = wrapImg(String(c.pic || seed?.backdropUrl || seed?.posterUrl || ""));
  const posterUrl =
    seed?.posterUrl ||
    wrapImg(`https://vcover-vt-pic.puui.qpic.cn/vcover_vt_pic/0/${cleanCid}/0`) ||
    backdropUrl;

  const videoIds = Array.isArray(c.video_ids) ? c.video_ids.map(String) : [];
  const clipVids = Array.isArray(c.clips_ids) ? c.clips_ids.map(String) : [];

  let episodes = epData.episodes;
  if (episodes.length === 0 && videoIds.length > 0) {
    episodes = videoIds.slice(0, 30).map((vid, idx) => ({
      vid,
      cid: cleanCid,
      title: String(idx + 1),
      playTitle: videoIds.length === 1 ? title : `${title} 第${idx + 1}集`,
      subtitle: "",
      durationSec: 0,
      imageUrl: backdropUrl,
      isTrailer: false
    }));
  } else if (episodes.length === 0 && typeof c.vid === "string" && c.vid.trim()) {
    episodes = [
      {
        vid: c.vid.trim(),
        cid: cleanCid,
        title: "正片",
        playTitle: title,
        subtitle,
        durationSec: 0,
        imageUrl: backdropUrl,
        isTrailer: false
      }
    ];
  }

  let trailers = epData.trailers;
  if (trailers.length === 0 && clipVids.length > 0) {
    trailers = clipVids.slice(0, 8).map((vid, idx) => ({
      vid,
      cid: cleanCid,
      title: `花絮 ${idx + 1}`,
      playTitle: `${title} 精彩预告与花絮 ${idx + 1}`,
      subtitle: "官方预览与片花",
      durationSec: 0,
      imageUrl: backdropUrl,
      isTrailer: true,
      badge: "片花"
    }));
  }

  const relQuery = [genres[0], actors[0]].filter(Boolean).join(" ") || title;
  const relatedRaw = relQuery ? await searchQQVideos(relQuery, 0) : [];
  const related = relatedRaw.filter((r) => r.cid !== cleanCid).slice(0, 10);

  const detail: QQCoverDetail = {
    cid: cleanCid,
    title,
    subtitle,
    year,
    typeName,
    updateText: epData.updateText || seed?.episodeText || (episodes.length > 1 ? `更新至 ${episodes.length} 集` : "正片"),
    freeCount: epData.freeCount,
    synopsis: synopsis || "暂无详细介绍。",
    posterUrl,
    backdropUrl,
    genres,
    actors,
    episodes,
    trailers,
    episodeTabs: epData.tabs,
    clipVids,
    related
  };

  writeCache(cacheKey, detail);
  return detail;
}

const DEFN_LABEL_MAP: Record<string, string> = {
  sd: "流畅",
  hd: "高清",
  shd: "超清",
  fhd: "蓝光 1080P"
};

/**
 * 解析 `vv.video.qq.com/getinfo` 响应文本为可执行播放状态（完整正片 / 试看 / VIP 受限）。
 */
export function parseGetInfoPayload(rawText: string, requestedDefn = "shd"): QQResolvedStream {
  let clean = rawText.trim();
  if (clean.startsWith("QZOutputJson=")) clean = clean.slice("QZOutputJson=".length);
  if (clean.endsWith(";")) clean = clean.slice(0, -1);

  try {
    const json = JSON.parse(clean) as {
      em?: number;
      msg?: string;
      fl?: { fi?: Array<{ id?: number; name?: string; resolution?: string; sname?: string }> };
      vl?: {
        vi?: Array<{
          fn?: string;
          fvkey?: string;
          st?: number;
          drm?: number;
          td?: string | number;
          ti?: string;
          ul?: { ui?: Array<{ url?: string }> };
        }>;
      };
    };

    const qualities: QQQualityOption[] = (json.fl?.fi || [])
      .filter((f) => f.name === "sd" || f.name === "hd" || f.name === "shd" || f.name === "fhd")
      .map((f) => ({
        id: String(f.id || f.name || ""),
        name: f.name as QQQualityOption["name"],
        label: DEFN_LABEL_MAP[f.name!] || f.sname || f.name!,
        resolution: f.resolution || ""
      }));

    const vi = json.vl?.vi?.[0];
    const durationSec = Number(vi?.td || 0) || 0;
    const title = String(vi?.ti || "");
    const drm = Number(vi?.drm || 0);
    const st = Number(vi?.st || 0);
    const fn = String(vi?.fn || "");
    const fvkey = String(vi?.fvkey || "");
    const baseUrl = String(vi?.ul?.ui?.[0]?.url || "");

    if (json.em && json.em !== 0) {
      return {
        ok: true,
        state: "vip_only",
        url: "",
        durationSec,
        title,
        qualities,
        currentDefn: requestedDefn,
        message: json.msg || "该内容需通过腾讯视频 VIP 院线鉴权播放"
      };
    }

    if (drm !== 0 || !baseUrl || !fn || !fvkey) {
      return {
        ok: true,
        state: "vip_only",
        url: "",
        durationSec,
        title,
        qualities,
        currentDefn: requestedDefn,
        message: drm !== 0 ? "该画质或剧集受 DRM 版权保护，请一键切换腾讯 VIP 院线观看" : "当前剧集需 VIP 会员院线播放"
      };
    }

    const directUrl = `${baseUrl}${fn}?vkey=${fvkey}`;
    return {
      ok: true,
      state: st === 8 ? "preview" : "full",
      url: resolveProxiedMediaUrl(directUrl),
      durationSec,
      title,
      qualities,
      currentDefn: requestedDefn,
      message: st === 8 ? "当前为免费试看片段，完整正片请切至 VIP 院线" : undefined
    };
  } catch {
    return {
      ok: false,
      state: "vip_only",
      url: "",
      durationSec: 0,
      title: "",
      qualities: [],
      currentDefn: requestedDefn,
      message: "视频流信息解析失败，可切换 VIP 院线播放"
    };
  }
}

export async function resolveQQVideoStream(vid: string, defn = "shd"): Promise<QQResolvedStream> {
  const cleanVid = vid.trim();
  if (!cleanVid) {
    return {
      ok: false,
      state: "vip_only",
      url: "",
      durationSec: 0,
      title: "",
      qualities: [],
      currentDefn: defn,
      message: "缺少剧集 VID"
    };
  }

  try {
    const res = await NativeBridge.proxyFetch({
      url: `https://vv.video.qq.com/getinfo?vids=${encodeURIComponent(cleanVid)}&platform=101001&charge=0&otype=json&defn=${encodeURIComponent(defn)}`,
      method: "GET",
      headers: {
        "User-Agent": QQ_HEADERS["User-Agent"],
        Referer: "https://v.qq.com/"
      }
    });
    if (!res.ok || !res.body) {
      return {
        ok: false,
        state: "vip_only",
        url: "",
        durationSec: 0,
        title: "",
        qualities: [],
        currentDefn: defn,
        message: "无法连接腾讯视频流媒体节点"
      };
    }
    return parseGetInfoPayload(res.body, defn);
  } catch {
    return {
      ok: false,
      state: "vip_only",
      url: "",
      durationSec: 0,
      title: "",
      qualities: [],
      currentDefn: defn,
      message: "流媒体解析请求超时"
    };
  }
}
