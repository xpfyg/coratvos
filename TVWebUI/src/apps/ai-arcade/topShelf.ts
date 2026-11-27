import { NativeBridge, type GameManifestItem, type TopShelfProvider } from "@cora/sdk";

export const BUILTIN_GAMES_SEED: GameManifestItem[] = [
  {
    id: "neon-breaker",
    title: "霓虹星际弹球",
    subtitle: "1–2P 街机激光弹球 · 手机双人同屏协作破砖",
    genre: "街机动作",
    players: "1-2P",
    url: "/games/neon-breaker/index.html",
    cover: "/games/neon-breaker/cover.svg",
    tint: "#00D4FF",
    builtin: true
  },
  {
    id: "astro-survivors",
    title: "星渊幸存者",
    subtitle: "1–4P 多人同屏科幻肉鸽 · 手机扫码化身 P1–P4 战机",
    genre: "多人肉鸽弹幕",
    players: "1-4P",
    url: "/games/astro-survivors/index.html",
    cover: "/games/astro-survivors/cover.svg",
    tint: "#A855F7",
    builtin: true
  }
];

const CACHE_KEY = "coraos.arcade.games.v1";
const LEGACY_CACHE_KEY = "mactv.arcade.games.v1";

export function readCachedGames(): GameManifestItem[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY) || localStorage.getItem(LEGACY_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as GameManifestItem[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    /* ignore */
  }
  return BUILTIN_GAMES_SEED;
}

export function writeCachedGames(games: GameManifestItem[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(games));
  } catch {
    /* ignore */
  }
}

export const provider: TopShelfProvider = {
  async load() {
    const cached = readCachedGames();
    // 异步静默刷新本地 Games/ 缓存供下次读取
    void NativeBridge.games.list().then((fresh) => {
      if (fresh.length > 0) writeCachedGames(fresh);
    });
    return {
      style: "carousel",
      items: cached.slice(0, 5).map((g) => ({
        id: g.id,
        title: g.title,
        meta: [g.genre || "创意游戏", g.players || "1P", g.author || "AI Arcade"].filter(Boolean),
        overview: g.subtitle || "支持键盘、蓝牙手柄与手机扫码无线联机。",
        image: g.cover || "/games/neon-breaker/cover.svg",
        actionLabel: "立即开玩",
        action: { appId: "ai-arcade", route: "play", params: { gameId: g.id } }
      }))
    };
  }
};
