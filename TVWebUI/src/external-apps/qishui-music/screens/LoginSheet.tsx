import React, { useEffect, useState } from "react";
import { RefreshCw, Smartphone } from "lucide-react";
import { FocusGroup, Sheet, TVButton } from "@cora/sdk";
import {
  cancelDouyinQrLogin,
  fetchLoginStatus,
  pollDouyinQrLogin,
  startDouyinQrLogin,
  type QishuiUserProfile
} from "../services/qishuiApi";

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: (user: QishuiUserProfile | null) => void;
}

export const LoginSheet: React.FC<Props> = ({ open, onClose, onSuccess }) => {
  const [qrKey, setQrKey] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState("");
  const [statusText, setStatusText] = useState("正在生成抖音授权二维码…");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    let activeKey: string | null = null;
    setErrorText(null);
    setQrUrl("");
    setStatusText("正在连接抖音开放平台生成二维码…");

    void startDouyinQrLogin()
      .then(({ key, imageUrl }) => {
        if (!alive) {
          void cancelDouyinQrLogin(key).catch(() => {});
          return;
        }
        activeKey = key;
        setQrKey(key);
        setQrUrl(imageUrl);
        setStatusText("请使用手机「抖音 App」扫一扫确认登录汽水音乐");
      })
      .catch((err) => {
        if (!alive) return;
        setErrorText(err instanceof Error ? err.message : "二维码获取失败");
      });

    return () => {
      alive = false;
      if (activeKey) void cancelDouyinQrLogin(activeKey).catch(() => {});
      setQrKey(null);
    };
  }, [open, reloadTick]);

  useEffect(() => {
    if (!open || !qrKey) return;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const res = await pollDouyinQrLogin(qrKey);
        if (!alive) return;
        if (res.state === "scanned") {
          setStatusText("已扫码，请在手机上点击确认授权…");
        } else if (res.state === "confirmed") {
          setStatusText("登录成功，正在同步资料库…");
          const user = await fetchLoginStatus().catch(() => null);
          if (!alive) return;
          onSuccess(user);
          onClose();
        } else if (res.state === "expired") {
          setErrorText("二维码已过期，请刷新重试");
        } else if (res.state === "error") {
          setErrorText(res.failure?.case === "refused" ? "已取消授权登录" : "授权状态异常，请刷新重试");
        }
      } catch {
        /* ignore transient poll error */
      }
    }, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, qrKey, onClose, onSuccess]);

  return (
    <Sheet
      id="qishui-login-sheet"
      open={open}
      onClose={onClose}
      title="抖音扫码授权登录汽水音乐"
      subtitle="授权后可同步红心收藏、自建歌单与最近聆听；不登录也可畅听推荐流与场景电台"
    >
      <div className="qm-login-wrap">
        <div className="qm-login-qr">
          {qrUrl ? (
            <img src={qrUrl} alt="抖音扫码登录" />
          ) : (
            <div className="qm-login-qr-placeholder t-footnote">
              <Smartphone size="1.8em" />
              <span>{errorText ? "加载失败" : "生成中…"}</span>
            </div>
          )}
        </div>
        <div className="qm-login-info">
          <div className="t-headline">{errorText ? "登录未能完成" : "手机扫码即刻同步"}</div>
          <div className={`t-callout ${errorText ? "qm-error-text" : "t-secondary"}`}>
            {errorText || statusText}
          </div>
          <FocusGroup id="qm-login-actions" className="qm-login-actions">
            <TVButton
              autoFocus
              icon={<RefreshCw size="1em" />}
              aiLabel="刷新登录二维码"
              onSelect={() => setReloadTick((v) => v + 1)}
            >
              刷新二维码
            </TVButton>
            <TVButton aiLabel="关闭登录弹窗" onSelect={onClose}>
              暂不登录
            </TVButton>
          </FocusGroup>
        </div>
      </div>
    </Sheet>
  );
};
