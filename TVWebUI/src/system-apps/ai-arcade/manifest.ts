import type { ReactAppManifest } from "@cora/sdk";
import { NativeBridge } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";

export const manifest: ReactAppManifest = {
  id: "ai-arcade",
  tier: "system",
  category: "系统游戏引擎",
  kind: "react",
  name: "游戏工坊",
  description: "客厅多人同屏游戏主机 · 手机扫码秒变 P1–P4 无线手柄。",
  tint: "#5E5CE6",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: mid, depth: 0.45 },
      { src: front, depth: 1 }
    ]
  },
  topShelf: () => import("./topShelf").then((m) => m.provider),
  entry: () => import("./App"),
  ai: {
    summary: "CoraOS 创意游戏主机：管理 Games/ 下的 HTML5 / JS 游戏，支持列出游戏、启动游戏与退出游戏。",
    async getState() {
      const games = await NativeBridge.games.list();
      return {
        gameCount: games.length,
        games: games.map((g) => ({ id: g.id, title: g.title, players: g.players, genre: g.genre }))
      };
    },
    tools: [
      {
        name: "list_games",
        description: "获取游戏工坊中所有已安装的游戏列表",
        async handler() {
          const games = await NativeBridge.games.list();
          return {
            ok: true,
            games: games.map((g) => ({ id: g.id, title: g.title, genre: g.genre, players: g.players }))
          };
        }
      },
      {
        name: "play_game",
        description: "启动指定 ID 或名称的游戏",
        parameters: {
          query: { type: "string", description: "游戏 ID 或名称", required: true }
        },
        async handler(args, ctx) {
          const q = String(args.query || "").trim().toLowerCase();
          if (!q) return { ok: false, error: "请提供游戏 ID 或名称" };
          const games = await NativeBridge.games.list();
          const hit = games.find((g) => g.id.toLowerCase() === q || g.title.toLowerCase().includes(q));
          if (!hit) return { ok: false, error: `未找到游戏：${q}` };
          ctx.launch({ route: "play", params: { gameId: hit.id } });
          return { ok: true, launched: hit.title, gameId: hit.id };
        }
      },
      {
        name: "exit_game",
        description: "退出当前正在游玩的游戏并返回游戏大厅"
      }
    ]
  }
};
