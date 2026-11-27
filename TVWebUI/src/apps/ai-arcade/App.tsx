import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  NativeBridge,
  useAIAction,
  useAIContext,
  useRemoteProfile,
  useSystem,
  type AppProps,
  type GameManifestItem
} from "@cora/sdk";
import { readCachedGames, writeCachedGames } from "./topShelf";
import { ArcadeHall } from "./screens/ArcadeHall";
import { GameStage } from "./screens/GameStage";
import { AddGameSheet } from "./screens/AddGameSheet";
import "./arcade.css";

const AIArcadeApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const [games, setGames] = useState<GameManifestItem[]>(readCachedGames);
  const [activeGame, setActiveGame] = useState<GameManifestItem | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const launchDone = useRef(false);

  const refreshGames = useCallback(async () => {
    const list = await NativeBridge.games.list();
    if (list.length > 0) {
      setGames(list);
      writeCachedGames(list);
    }
    return list;
  }, []);

  useEffect(() => {
    void refreshGames();
  }, [refreshGames]);

  useEffect(() => {
    if (launchDone.current) return;
    if (launch.route === "play" && launch.params?.gameId) {
      const target = games.find((g) => g.id === launch.params?.gameId);
      if (target) {
        launchDone.current = true;
        setActiveGame(target);
      }
    } else {
      launchDone.current = true;
    }
  }, [launch, games]);

  useRemoteProfile(activeGame ? null : { scene: "game.browse", activeAppName: "游戏工坊" });

  useAIContext({
    screen: activeGame ? "playing" : showAdd ? "add_game" : "hall",
    activeGame: activeGame ? { id: activeGame.id, title: activeGame.title, players: activeGame.players } : null,
    games: games.map((g) => ({ id: g.id, title: g.title, genre: g.genre, players: g.players }))
  });

  useAIAction("list_games", async () => {
    const list = await refreshGames();
    return { ok: true, games: list.map((g) => ({ id: g.id, title: g.title, genre: g.genre, players: g.players })) };
  });

  useAIAction("play_game", async (args) => {
    const q = String(args.query || "").trim().toLowerCase();
    const list = await refreshGames();
    const pool = list.length > 0 ? list : games;
    const hit = pool.find((g) => g.id.toLowerCase() === q || g.title.toLowerCase().includes(q));
    if (!hit) return { ok: false, error: `未找到游戏：${q}` };
    setActiveGame(hit);
    return { ok: true, playing: hit.title, gameId: hit.id };
  });

  useAIAction("exit_game", () => {
    setActiveGame(null);
    return { ok: true };
  });

  const handleAddGame = async (spec: { title: string; url: string; subtitle: string; players: string }) => {
    try {
      const next = await NativeBridge.games.addUrlGame(spec);
      if (next.length > 0) {
        setGames(next);
        writeCachedGames(next);
      }
      toast(`已添加「${spec.title}」`);
    } catch {
      toast("添加失败，请检查地址或宿主连接");
    }
  };

  const handleDeleteGame = async (id: string) => {
    try {
      const next = await NativeBridge.games.removeGame(id);
      setGames(next);
      writeCachedGames(next);
      toast("已移除自定义游戏");
    } catch {
      toast("移除失败");
    }
  };

  if (activeGame) {
    return <GameStage game={activeGame} onExit={() => setActiveGame(null)} />;
  }

  return (
    <div className="arcade-root">
      <ArcadeHall
        games={games}
        onPlay={(g) => {
          NativeBridge.sound("select");
          setActiveGame(g);
        }}
        onRefresh={() => {
          void refreshGames();
          toast("游戏目录已刷新");
        }}
        onOpenAdd={() => setShowAdd(true)}
        onOpenFolder={() => {
          NativeBridge.games.openFolder();
          toast("已请求打开 Games 目录");
        }}
        onDelete={(id) => void handleDeleteGame(id)}
      />
      <AddGameSheet open={showAdd} onClose={() => setShowAdd(false)} onSubmit={handleAddGame} />
    </div>
  );
};

export default AIArcadeApp;
