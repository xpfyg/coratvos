import React, { useEffect, useMemo, useRef, useState } from "react";
import { Gamepad2, LogOut, Play, RotateCcw } from "lucide-react";
import {
  FocusGroup,
  FocusScope,
  NativeBridge,
  TVButton,
  useBack,
  useInputPassthrough,
  useRawKey,
  useRemoteCommand,
  useRemoteProfile,
  type GameManifestItem
} from "@cora/sdk";
import { createVirtualGamepadController } from "../services/gameBridge";

interface Props {
  game: GameManifestItem;
  onExit: () => void;
}

export const GameStage: React.FC<Props> = ({ game, onExit }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [connectedSlots, setConnectedSlots] = useState<number[]>([0]);

  const controller = useMemo(() => createVirtualGamepadController(), []);

  useRemoteProfile({
    scene: "game.play",
    activeAppName: game.title
  });

  // 游戏进行中启用全键盘直通；打开暂停菜单时切回电视焦点引擎
  useInputPassthrough(!menuOpen);

  useRawKey(
    (ev) => {
      const iframe = iframeRef.current;
      if (!iframe) return;
      if (document.activeElement !== iframe) {
        controller.forwardRawKey(ev);
      }
    },
    !menuOpen
  );

  useRemoteCommand((cmd) => {
    if (cmd.type === "game") {
      if (cmd.action === "menu") {
        setMenuOpen((v) => !v);
        return true;
      }
      if (cmd.action === "restart") {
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

  useBack(() => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    setMenuOpen(true);
  });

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

  return (
    <div className="arcade-stage">
      <iframe
        key={`${game.id}-${reloadKey}`}
        ref={iframeRef}
        className="arcade-iframe"
        src={game.url}
        title={game.title}
        allow="gamepad; autoplay; fullscreen"
      />

      {!menuOpen && (
        <div className="arcade-stage-hud glass-thin t-footnote">
          <Gamepad2 size={18} />
          <span>{connectedSlots.map((i) => `P${i + 1}`).join(" · ")}</span>
          <span className="t-tertiary">⌘+Esc / F10 菜单</span>
        </div>
      )}

      {menuOpen && (
        <div className="arcade-menu-backdrop">
          <FocusScope id="arcade-pause-menu">
            <div className="arcade-menu-card glass-thick">
              <div>
                <div className="t-title3">{game.title}</div>
                <div className="t-caption t-secondary">
                  {game.controlsHint || "使用手机手柄或键盘方向键 / 空格进行操控"}
                </div>
              </div>
              <FocusGroup id="arcade-pause-btns" className="arcade-menu-actions">
                <TVButton autoFocus icon={<Play size={20} />} onSelect={() => setMenuOpen(false)}>
                  继续游戏
                </TVButton>
                <TVButton
                  icon={<RotateCcw size={20} />}
                  onSelect={() => {
                    setMenuOpen(false);
                    setReloadKey((k) => k + 1);
                  }}
                >
                  重新开始
                </TVButton>
                <TVButton icon={<LogOut size={20} />} onSelect={onExit}>
                  退出游戏返回大厅
                </TVButton>
              </FocusGroup>
            </div>
          </FocusScope>
        </div>
      )}
    </div>
  );
};
