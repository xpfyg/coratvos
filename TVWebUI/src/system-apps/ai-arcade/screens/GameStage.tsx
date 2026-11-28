import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Gamepad2, LogOut, Play, RotateCcw, Sliders } from "lucide-react";
import {
  FocusGroup,
  FocusScope,
  NativeBridge,
  TVButton,
  useBack,
  useI18n,
  useInputPassthrough,
  useIsAppActive,
  useRawKey,
  useRemoteCommand,
  useRemoteProfile,
  type GameManifestItem
} from "@cora/sdk";
import { createVirtualGamepadController } from "../services/gameBridge";
import {
  loadGameKeymapProfile,
  resetGameKeymapProfile,
  saveGameKeymapProfile,
  type GameKeymapProfile
} from "../services/keymapStore";
import { KeymapModal } from "./KeymapModal";

interface Props {
  game: GameManifestItem;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  onExit: () => void;
}

export const GameStage: React.FC<Props> = ({ game, backHandlerRef, onExit }) => {
  const { t } = useI18n();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [keymapOpen, setKeymapOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [connectedSlots, setConnectedSlots] = useState<number[]>([0]);
  const [profile, setProfile] = useState<GameKeymapProfile>(() => loadGameKeymapProfile(game));

  const appActive = useIsAppActive();
  const controller = useMemo(() => createVirtualGamepadController(), []);
  const overlayOpen = menuOpen || keymapOpen;
  const shouldSuspend = !appActive || overlayOpen;
  const isCrossOriginGame = /^https?:\/\//i.test(game.url);
  const iframeSrc = !appActive && isCrossOriginGame ? "about:blank" : game.url;

  useEffect(() => {
    setProfile(loadGameKeymapProfile(game));
  }, [game]);

  useEffect(() => {
    controller.setProfile(profile);
  }, [controller, profile]);

  useEffect(() => {
    if (!appActive) {
      setKeymapOpen(false);
      setMenuOpen(true);
    }
  }, [appActive]);

  useEffect(() => {
    controller.setSuspended(shouldSuspend);
  }, [controller, shouldSuspend]);

  const handleProfileChange = useCallback(
    (next: GameKeymapProfile) => {
      setProfile(next);
      saveGameKeymapProfile(game.id, next);
    },
    [game.id]
  );

  const handleProfileReset = useCallback(() => {
    const next = resetGameKeymapProfile(game);
    setProfile(next);
  }, [game]);

  useRemoteProfile({
    scene: "game.play",
    activeAppName: game.title,
    activeGameId: game.id,
    gamepadLayout: profile.gamepadLayout
  });

  // 游戏进行中启用全键盘直通；打开暂停菜单或键位映射时切回电视焦点引擎
  useInputPassthrough(!overlayOpen);

  useRawKey(
    (ev) => {
      const iframe = iframeRef.current;
      if (!iframe) return;
      if (document.activeElement !== iframe) {
        controller.forwardRawKey(ev);
      }
    },
    !overlayOpen
  );

  useRemoteCommand((cmd) => {
    if (cmd.type === "game") {
      if (cmd.action === "menu") {
        setKeymapOpen(false);
        setMenuOpen((v) => !v);
        return true;
      }
      if (cmd.action === "keymap") {
        setMenuOpen(false);
        setKeymapOpen((v) => !v);
        return true;
      }
      if (cmd.action === "restart") {
        setKeymapOpen(false);
        setMenuOpen(false);
        setReloadKey((k) => k + 1);
        return true;
      }
      if (cmd.action === "exit") {
        onExit();
        return true;
      }
    }
    if (cmd.type === "gamepad") {
      controller.applyCommand(cmd);
      const active = controller.slots.filter((s) => s.connected).map((s) => s.index);
      if (active.length > 0) {
        setConnectedSlots((prev) =>
          prev.length === active.length && prev.every((v, i) => v === active[i]) ? prev : active
        );
      }
      return true;
    }
    return false;
  });

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (keymapOpen) {
        setKeymapOpen(false);
        return true;
      }
      setMenuOpen((v) => !v);
      return true;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [backHandlerRef, keymapOpen]);

  useBack(() => {
    if (keymapOpen) {
      setKeymapOpen(false);
      return;
    }
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    setMenuOpen(true);
  }, !backHandlerRef);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let cleanup: (() => void) | undefined;

    const attach = () => {
      cleanup?.();
      cleanup = controller.installIntoIframe(iframe, game.keymap, (ev) => {
        NativeBridge.sendHostKeyEvent(ev);
      });
      try {
        iframe.contentWindow?.focus();
      } catch {
        /* ignore */
      }
    };

    iframe.addEventListener("load", attach);
    return () => {
      iframe.removeEventListener("load", attach);
      cleanup?.();
    };
  }, [controller, game.keymap, reloadKey]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    if (overlayOpen) {
      try {
        const doc = iframe.contentDocument;
        if (doc?.pointerLockElement) doc.exitPointerLock?.();
      } catch {
        /* ignore */
      }
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        iframe.focus();
        iframe.contentWindow?.focus();
      } catch {
        /* ignore */
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [overlayOpen, reloadKey]);

  const modeBadge =
    profile.mode === "keyboard"
      ? "键鼠映射"
      : profile.gamepadLayout === "fps"
        ? "3D 双摇杆 · L2瞄/R2射"
        : "街机手柄";

  return (
    <div className="arcade-stage">
      <iframe
        key={`${game.id}-${reloadKey}`}
        ref={iframeRef}
        className="arcade-iframe"
        src={iframeSrc}
        title={game.title}
        allow="gamepad; autoplay; fullscreen; pointer-lock"
      />

      {!overlayOpen && (
        <div className="arcade-stage-hud glass-thin t-footnote">
          <Gamepad2 size="1em" />
          <span>{connectedSlots.map((i) => `P${i + 1}`).join(" · ")}</span>
          <span className="t-secondary">{modeBadge}</span>
          <span className="t-tertiary">⌘+Esc / F10 菜单</span>
        </div>
      )}

      {menuOpen && !keymapOpen && (
        <div className="arcade-menu-backdrop">
          <FocusScope id="arcade-pause-menu">
            <div className="arcade-menu-card glass-thick">
              <div>
                <div className="t-title3">{game.title}</div>
                <div className="t-caption t-secondary">
                  {game.controlsHint || `当前模式：${modeBadge}（手机端可切换 3D 双摇杆或自定义按键）`}
                </div>
              </div>
              <FocusGroup id="arcade-pause-btns" className="arcade-menu-actions">
                <TVButton autoFocus icon={<Play size="1em" />} aiLabel="继续游戏" onSelect={() => setMenuOpen(false)}>
                  继续游戏
                </TVButton>
                  <TVButton
                    icon={<Sliders size="1em" />}
                    aiLabel={t("arcade.keymapBtn")}
                    onSelect={() => {
                      setMenuOpen(false);
                      setKeymapOpen(true);
                    }}
                  >
                    {t("arcade.keymapBtn")} ({modeBadge})
                  </TVButton>
                  <TVButton
                    icon={<RotateCcw size="1em" />}
                    aiLabel={t("common.refresh")}
                    onSelect={() => {
                      setMenuOpen(false);
                      setReloadKey((k) => k + 1);
                    }}
                  >
                    {t("common.refresh")}
                  </TVButton>
                  <TVButton icon={<LogOut size="1em" />} aiLabel={t("arcade.backToHall")} onSelect={onExit}>
                    {t("arcade.backToHall")}
                  </TVButton>
              </FocusGroup>
            </div>
          </FocusScope>
        </div>
      )}

      {keymapOpen && (
        <KeymapModal
          game={game}
          profile={profile}
          onChange={handleProfileChange}
          onReset={handleProfileReset}
          onClose={() => setKeymapOpen(false)}
        />
      )}
    </div>
  );
};
