import React, { useEffect, useState } from "react";
import { Check, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  FocusGroup,
  Sheet,
  TVButton,
  TVCard,
  TVScrollView,
  TVTextField,
  useAIAction,
  useAIContext,
  useAppStore,
  useI18n,
  useRemoteProfile,
  useSystem,
  type AppProps
} from "@cora/sdk";
import {
  addBoardCard,
  boardStore,
  clearBoardCards,
  loadBoardCards,
  removeBoardCard
} from "./store";
import "./board.css";

export const CoraBoardApp: React.FC<AppProps> = () => {
  const { toast } = useSystem();
  const { t } = useI18n();
  const [cards] = useAppStore(boardStore, (s) => s.cards);
  const [composeOpen, setComposeOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [tagDraft, setTagDraft] = useState("客厅备忘");
  const [noteDraft, setNoteDraft] = useState("");

  useRemoteProfile({ scene: "app.installed", activeAppName: "Cora 看板" });

  useAIContext({ cardCount: cards.length, cards });

  useAIAction("list_cards", () => ({ ok: true, count: cards.length, cards }));
  useAIAction("add_card", (args) => {
    const title = String(args.title || "").trim();
    if (!title) return { ok: false, error: "title 不能为空" };
    const card = addBoardCard({
      title,
      tag: typeof args.tag === "string" ? args.tag : undefined,
      note: typeof args.note === "string" ? args.note : undefined
    });
    toast(`已添加卡片：${title}`);
    return { ok: true, card, total: loadBoardCards().length };
  });
  useAIAction("remove_card", (args) => {
    const query = String(args.query || "").trim();
    if (!query) return { ok: false, error: "query 不能为空" };
    const res = removeBoardCard(query);
    if (res.removed > 0) toast(`已移除 ${res.removed} 张卡片`);
    return { ok: true, ...res };
  });
  useAIAction("clear_cards", () => {
    clearBoardCards();
    toast("已清空看板");
    return { ok: true, remaining: 0 };
  });

  const handleCreate = () => {
    const title = titleDraft.trim();
    if (!title) return;
    addBoardCard({ title, tag: tagDraft.trim() || "客厅备忘", note: noteDraft.trim() });
    setTitleDraft("");
    setNoteDraft("");
    setComposeOpen(false);
    toast(`已添加卡片：${title}`);
  };

  return (
    <TVScrollView className="board-app">
      <div className="board-header">
        <div>
          <div className="board-title">{t("board.title")}</div>
          <div className="board-sub">
            {t("board.sub", { count: cards.length })}
          </div>
        </div>

        <FocusGroup id="board-toolbar" className="board-actions">
          <TVButton
            autoFocus={cards.length === 0}
            icon={<Plus />}
            aiLabel={t("board.newCard")}
            onSelect={() => setComposeOpen(true)}
          >
            {t("board.newCard")}
          </TVButton>
          <TVButton
            icon={<Sparkles />}
            aiLabel={t("board.addSample")}
            onSelect={() => {
              addBoardCard({
                tag: t("board.title"),
                title: "4K HDR Cinema Night",
                note: "HDMI Bitstream + Cora Companion"
              });
              toast(t("board.addSample"));
            }}
          >
            {t("board.addSample")}
          </TVButton>
          {cards.length > 0 && (
            <TVButton
              icon={<Trash2 />}
              aiLabel={t("board.clearBoard")}
              onSelect={() => {
                clearBoardCards();
                toast(t("board.clearBoard"));
              }}
            >
              {t("board.clearBoard")}
            </TVButton>
          )}
        </FocusGroup>
      </div>

      {cards.length === 0 ? (
        <div className="board-empty">
          <div className="t-headline">{t("board.emptyTitle")}</div>
          <div className="t-callout t-secondary">
            {t("board.emptySub")}
          </div>
        </div>
      ) : (
        <FocusGroup id="board-cards" className="board-grid">
          {cards.map((card, idx) => (
            <TVCard
              key={card.id}
              variant="surface"
              padding="md"
              className="board-card"
              autoFocus={idx === 0}
              aiLabel={`${card.tag || "备忘"}: ${card.title}`}
              onSelect={() => {
                removeBoardCard(card.id);
                toast(`已完成并移除「${card.title}」`);
              }}
            >
              <span className="board-card-tag">{card.tag || "备忘"}</span>
              <div className="board-card-title">{card.title}</div>
              <div className="board-card-note">{card.note || "无补充备注"}</div>
              <div className="board-card-foot">
                <span>确认键标记完成并移除</span>
                <Check size="1em" />
              </div>
            </TVCard>
          ))}
        </FocusGroup>
      )}

      <Sheet
        id="board-compose"
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        title={t("board.modalTitle")}
        subtitle={t("board.modalSub")}
      >
        <div className="board-form">
          <FocusGroup id="board-compose-fields" className="board-form">
            <TVTextField
              label={t("board.cardTitle")}
              value={titleDraft}
              onChange={setTitleDraft}
              placeholder={t("board.cardTitle")}
              autoFocus
            />
            <TVTextField
              label={t("board.cardTag")}
              value={tagDraft}
              onChange={setTagDraft}
              placeholder={t("board.cardTag")}
            />
            <TVTextField
              label={t("board.cardNote")}
              value={noteDraft}
              onChange={setNoteDraft}
              placeholder="可选补充信息"
              onSubmit={handleCreate}
            />
          </FocusGroup>
          <FocusGroup id="board-compose-actions" className="board-actions">
            <TVButton icon={<Check />} aiLabel="创建卡片" onSelect={handleCreate}>
              创建卡片
            </TVButton>
            <TVButton aiLabel="取消新建" onSelect={() => setComposeOpen(false)}>
              取消
            </TVButton>
          </FocusGroup>
        </div>
      </Sheet>
    </TVScrollView>
  );
};

export default CoraBoardApp;
