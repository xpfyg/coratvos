import type { ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";
import { addBoardCard, clearBoardCards, loadBoardCards, removeBoardCard } from "./store";

export const manifest: ReactAppManifest = {
  id: "cora-board",
  tier: "system",
  category: "系统效率",
  kind: "react",
  name: "Cora 看板",
  description: "AI 原生电视备忘与追剧清单看板，说一句话即可由 Cora 自动增删卡片。",
  tint: "#0EA5E9",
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
    summary: "Cora 看板（系统应用）：客厅大屏备忘、追剧片单与家庭留言板，支持按句话自动添加、搜索或移除卡片。",
    getState() {
      const cards = loadBoardCards();
      return {
        cardCount: cards.length,
        cards
      };
    },
    tools: [
      {
        name: "list_cards",
        description: "读取 Cora 看板上的所有备忘卡片",
        handler() {
          const cards = loadBoardCards();
          return { ok: true, count: cards.length, cards };
        }
      },
      {
        name: "add_card",
        description: "向 Cora 看板添加一张新卡片",
        parameters: {
          title: { type: "string", description: "卡片标题", required: true },
          tag: { type: "string", description: "分类标签（如 追剧、提醒、待办）" },
          note: { type: "string", description: "详细说明" }
        },
        handler(args, ctx) {
          const title = String(args.title || "").trim();
          if (!title) return { ok: false, error: "title 不能为空" };
          const card = addBoardCard({
            title,
            tag: typeof args.tag === "string" ? args.tag : undefined,
            note: typeof args.note === "string" ? args.note : undefined
          });
          ctx.toast(`看板已新增：${card.title}`);
          return { ok: true, card, total: loadBoardCards().length };
        }
      },
      {
        name: "remove_card",
        description: "按标题关键词或卡片 ID 删除 Cora 看板上的卡片",
        parameters: {
          query: { type: "string", description: "卡片 ID 或标题关键词", required: true }
        },
        handler(args, ctx) {
          const query = String(args.query || "").trim();
          if (!query) return { ok: false, error: "请提供标题关键词或卡片 ID" };
          const res = removeBoardCard(query);
          if (res.removed > 0) ctx.toast(`已从看板移除 ${res.removed} 张卡片`);
          return { ok: true, ...res };
        }
      },
      {
        name: "clear_cards",
        description: "清空 Cora 看板所有卡片",
        handler(_args, ctx) {
          clearBoardCards();
          ctx.toast("已清空 Cora 看板");
          return { ok: true, remaining: 0 };
        }
      }
    ]
  }
};
