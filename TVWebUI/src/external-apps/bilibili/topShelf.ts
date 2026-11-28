import { NativeBridge, type ShelfHeroItem, type TopShelfProvider } from "@cora/sdk";

interface BiliPopularItem {
  bvid?: string;
  title?: string;
  desc?: string;
  pic?: string;
  owner?: { name?: string };
  stat?: { view?: number };
  rcmd_reason?: { content?: string };
}

const CACHE_KEY = "coraos.bili.topshelf.v1";

function toHTTPS(url: string | undefined): string {
  if (!url) return "";
  const trimmed = url.trim();
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("http://")) return trimmed.replace("http://", "https://");
  return trimmed;
}

function formatViews(v: number | undefined): string {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿播放`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万播放`;
  return `${n}播放`;
}

function readCachedHeroes(): ShelfHeroItem[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { ts?: number; items?: ShelfHeroItem[] };
    if (Array.isArray(parsed.items) && parsed.items.length > 0 && Date.now() - (parsed.ts || 0) < 15 * 60 * 1000) {
      return parsed.items;
    }
  } catch {
    /* ignore */
  }
  return [];
}

function writeCachedHeroes(items: ShelfHeroItem[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), items }));
  } catch {
    /* ignore */
  }
}

export const provider: TopShelfProvider = {
  async load() {
    const cached = readCachedHeroes();
    if (cached.length > 0) {
      return { style: "carousel", items: cached };
    }

    try {
      const res = await NativeBridge.proxyFetch({
        url: "https://api.bilibili.com/x/web-interface/popular?ps=8&pn=1",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
          Referer: "https://www.bilibili.com/"
        }
      });
      if (!res.ok || !res.body) return null;
      const json = JSON.parse(res.body) as { code?: number; data?: { list?: BiliPopularItem[] } };
      if (json.code !== 0 || !Array.isArray(json.data?.list)) return null;

      const heroes: ShelfHeroItem[] = json.data.list
        .filter((it) => it.bvid && it.title && it.pic)
        .slice(0, 5)
        .map((it) => {
          const img = toHTTPS(it.pic).replace(/@.*$/, "");
          const videoUrl = `https://www.bilibili.com/video/${it.bvid}`;
          return {
            id: it.bvid!,
            title: it.title!,
            meta: [it.owner?.name ? `UP · ${it.owner.name}` : "", formatViews(it.stat?.view), it.rcmd_reason?.content || ""]
              .filter(Boolean),
            overview: it.desc || "哔哩哔哩全站热门精选",
            image: img,
            actionLabel: "立即观看",
            action: { appId: "bilibili", route: "play", params: { url: videoUrl } }
          };
        });

      if (heroes.length === 0) return null;
      writeCachedHeroes(heroes);
      return { style: "carousel", items: heroes };
    } catch {
      return null;
    }
  }
};
