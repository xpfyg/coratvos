import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  NativeBridge,
  TVNavigationStack,
  useAIAction,
  useAIContext,
  useNavigationStack,
  useRemoteProfile,
  useSystem,
  type AppProps,
  type GameManifestItem,
  type TVRouteBase
} from "@cora/sdk";
import { readCachedGames, writeCachedGames } from "./topShelf";
import { ArcadeHall } from "./screens/ArcadeHall";
import { GameStage } from "./screens/GameStage";
import { AddGameSheet } from "./screens/AddGameSheet";
import "./arcade.css";

type ArcadeRoute =
  | (TVRouteBase & { kind: "hall" })
  | (TVRouteBase & { kind: "stage"; game: GameManifestItem });

const AIArcadeApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const [games, setGames] = useState<GameManifestItem[]>(readCachedGames);
  const nav = useNavigationStack<ArcadeRoute>({ key: "hall", kind: "hall" });
  const [showAdd, setShowAdd] = useState(false);
  const [canOpenFolder, setCanOpenFolder] = useState(false);
  const launchDone = useRef(false);

  useEffect(() => {
    void NativeBridge.system
      .getStatus()
      .then((s) => {
        const isKiosk = Boolean(s.osAdmin?.isStandaloneOs || s.osAdmin?.isKioskSession || s.tvosMode);
        setCanOpenFolder(!isKiosk);
      })
      .catch(() => {});
  }, []);
  const stageBackRef = useRef<(() => boolean) | null>(null);

  const activeGame = nav.current.kind === "stage" ? nav.current.game : null;

  const openGame = useCallback(
    (game: GameManifestItem) => {
      const route: ArcadeRoute = { key: `stage-${game.id}`, kind: "stage", game };
      if (nav.current.kind === "stage") nav.replace(route);
      else nav.push(route);
    },
    [nav]
  );

  const exitGame = useCallback(() => {
    nav.reset({ key: "hall", kind: "hall" });
  }, [nav]);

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
        openGame(target);
      }
    } else {
      launchDone.current = true;
    }
  }, [launch, games, openGame]);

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
    openGame(hit);
    return { ok: true, playing: hit.title, gameId: hit.id };
  });

  useAIAction("exit_game", () => {
    exitGame();
    return { ok: true };
  });

  const handleAddGame = async (spec: {
    title?: string;
    url?: string;
    htmlContent?: string;
    fileName?: string;
    subtitle?: string;
    players: string;
  }) => {
    try {
      const next = await NativeBridge.games.addUrlGame(spec);
      if (next.length > 0) {
        setGames(next);
        writeCachedGames(next);
      }
      const addedTitle = next.find((g) => !g.builtin)?.title || spec.title || "网页游戏";
      toast(`已导入「${addedTitle}」`);
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : "添加失败，请检查地址或宿主连接";
      toast(msg);
      throw err;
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

  return (
    <div className="arcade-root">
      <TVNavigationStack
        stack={nav.stack}
        onPop={() => {
          if (stageBackRef.current?.()) return;
          exitGame();
        }}
        renderScreen={(route) =>
          route.kind === "stage" ? (
            <GameStage game={route.game} backHandlerRef={stageBackRef} onExit={exitGame} />
          ) : (
            <>
              <ArcadeHall
                games={games}
                canOpenFolder={canOpenFolder}
                onPlay={(g) => {
                  NativeBridge.sound("select");
                  openGame(g);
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
            </>
          )
        }
      />
    </div>
  );
};

export default AIArcadeApp;
