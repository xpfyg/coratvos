import React, { useEffect, useState } from "react";
import { ArrowLeft, Crown, ListVideo, SkipForward } from "lucide-react";
import {
  FocusGroup,
  isNativeHost,
  Sheet,
  TVButton,
  TVCard,
  TVVideoPlayer,
  useDrmAuth,
  type TVVideoQualityOption
} from "@cora/sdk";
import { resolveQQVideoStream } from "../services/qqvideoApi";
import { setPreferredDefn } from "../services/store";
import type { QQCoverDetail, QQEpisodeItem, QQResolvedStream } from "../types";

interface Props {
  cover: Pick<QQCoverDetail, "cid" | "title" | "posterUrl" | "backdropUrl">;
  episode: QQEpisodeItem;
  episodeList: QQEpisodeItem[];
  initialProgressSec?: number;
  initialDefn: "sd" | "hd" | "shd" | "fhd";
  onSaveProgress: (ep: QQEpisodeItem, currentSec: number, durationSec: number) => void;
  onSwitchEpisode: (ep: QQEpisodeItem) => void;
  onExit: () => void;
}

const DEFN_OPTIONS: TVVideoQualityOption[] = [
  { id: "sd", label: "流畅 270P" },
  { id: "hd", label: "高清 480P" },
  { id: "shd", label: "超清 720P" },
  { id: "fhd", label: "蓝光 1080P" }
];

const DEFN_TEXT: Record<string, string> = {
  sd: "流畅 270P",
  hd: "高清 480P",
  shd: "超清 720P",
  fhd: "蓝光 1080P"
};

export const PlayerStage: React.FC<Props> = ({
  cover,
  episode,
  episodeList,
  initialProgressSec = 0,
  initialDefn,
  onSaveProgress,
  onSwitchEpisode,
  onExit
}) => {
  const nativeHost = isNativeHost();
  const vipAuth = useDrmAuth("qqvideo");

  const [defn, setDefn] = useState<"sd" | "hd" | "shd" | "fhd">(initialDefn);
  const [loading, setLoading] = useState(!nativeHost);
  const [stream, setStream] = useState<QQResolvedStream | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  const [epDrawerOpen, setEpDrawerOpen] = useState(false);
  const [previewEnded, setPreviewEnded] = useState(false);
  const [loadedDuration, setLoadedDuration] = useState(0);
  const [previewState, setPreviewState] = useState<{ isPreview: boolean; previewDurationSec: number }>({
    isPreview: false,
    previewDurationSec: 0
  });

  const currentIdx = episodeList.findIndex((e) => e.vid === episode.vid);
  const nextEp = currentIdx >= 0 && currentIdx + 1 < episodeList.length ? episodeList[currentIdx + 1] : null;

  useEffect(() => {
    setPlayError(null);
    setPreviewEnded(false);
    setLoadedDuration(0);
    setPreviewState({ isPreview: false, previewDurationSec: 0 });
    if (nativeHost) {
      setLoading(false);
      setStream(null);
      return;
    }

    let alive = true;
    setLoading(true);
    void resolveQQVideoStream(episode.vid, defn).then((res) => {
      if (!alive) return;
      setStream(res);
      setLoading(false);
    });

    return () => {
      alive = false;
    };
  }, [nativeHost, episode.vid, defn]);

  const needsVipGate = nativeHost
    ? !loading && previewEnded && !vipAuth.status.loggedIn
    : !loading && (stream?.state === "vip_only" || previewEnded || Boolean(playError) || !stream?.url);
  const isPartialClip = nativeHost
    ? previewState.isPreview
    : Boolean(stream && stream.durationSec > 360 && loadedDuration > 0 && loadedDuration < stream.durationSec * 0.65);

  const vipGateOverlay = needsVipGate ? (
    <div className="qv-vip-gate">
      <div className="qv-vip-gate-card">
        <span className="qv-chip is-vip t-footnote">
          <Crown size="1em" />
          腾讯视频 VIP 会员正片授权
        </span>
        <div className="t-title2">{episode.playTitle || cover.title}</div>
        <div className="t-callout t-secondary">
          {previewEnded
            ? "免费试看片段已结束。使用手机微信或 QQ 扫码登录腾讯 VIP 后，将原地自动解锁完整正片，全程不跳转网页。"
            : playError || stream?.message || "该集受版权保护或 VIP 会员限制，请在当前原生界面扫码授权播放。"}
        </div>
        <FocusGroup id="qv-vip-gate-actions" className="qv-detail-actions">
          <TVButton
            size="lg"
            autoFocus
            className="qv-btn-primary"
            icon={<Crown size="1em" />}
            aiLabel="微信或 QQ 扫码登录腾讯视频 VIP 解锁正片"
            onSelect={() => {
              setPreviewEnded(false);
              setPlayError(null);
              void vipAuth.openLogin();
            }}
          >
            微信 / QQ 扫码登录腾讯 VIP
          </TVButton>
          {nextEp && (
            <TVButton
              size="lg"
              icon={<SkipForward size="1em" />}
              aiLabel={`切换到下一集 ${nextEp.playTitle}`}
              onSelect={() => onSwitchEpisode(nextEp)}
            >
              下一集
            </TVButton>
          )}
          <TVButton
            size="lg"
            icon={<ArrowLeft size="1em" />}
            aiLabel="返回剧集详情页"
            onSelect={onExit}
          >
            返回选集
          </TVButton>
        </FocusGroup>
      </div>
    </div>
  ) : undefined;

  return (
    <TVVideoPlayer
      scopeId="qqvideo-player-scope"
      drmRequest={
        nativeHost
          ? {
              provider: "qqvideo",
              mediaId: episode.vid,
              collectionId: cover.cid,
              quality: defn,
              startSeconds: initialProgressSec
            }
          : undefined
      }
      src={nativeHost ? undefined : stream?.url}
      mediaKey={episode.vid}
      title={episode.playTitle || cover.title}
      subtitle={cover.title !== episode.playTitle ? cover.title : undefined}
      badges={
        <>
          <span className="qv-chip is-aurora t-footnote">{DEFN_TEXT[defn] || defn}</span>
          {vipAuth.status.loggedIn ? (
            <span className="qv-chip is-vip t-footnote">官方授权内核 · VIP 已就绪</span>
          ) : isPartialClip ? (
            <span className="qv-chip is-vip t-footnote">试看片段 · 扫码登录解锁整集</span>
          ) : (
            <span className="qv-chip is-emerald t-footnote">原生解码内核</span>
          )}
        </>
      }
      topRightActions={
        <TVButton
          icon={<Crown size="1em" />}
          className="qv-btn-vip"
          aiLabel={vipAuth.status.loggedIn ? "管理或重新扫码腾讯 VIP 账号" : "微信或 QQ 扫码登录腾讯视频 VIP"}
          onSelect={() => void vipAuth.openLogin()}
        >
          {vipAuth.status.loggedIn ? "VIP 已登录" : "扫码登录 VIP"}
        </TVButton>
      }
      extraControls={
        episodeList.length > 1 ? (
          <TVButton
            icon={<ListVideo size="1em" />}
            aiLabel="打开选集列表"
            onSelect={() => setEpDrawerOpen(true)}
          >
            选集 ({episodeList.length})
          </TVButton>
        ) : undefined
      }
      loading={loading}
      loadingText={`正在启动官方高清解码内核 · ${episode.playTitle}`}
      gateOverlay={vipGateOverlay}
      initialTimeSec={initialProgressSec}
      durationHintSec={stream?.durationSec || episode.durationSec}
      qualities={DEFN_OPTIONS}
      activeQualityId={defn}
      onChangeQuality={(id) => {
        const next = id as "sd" | "hd" | "shd" | "fhd";
        setDefn(next);
        setPreferredDefn(next);
      }}
      onNext={nextEp ? () => onSwitchEpisode(nextEp) : undefined}
      overlayOpen={epDrawerOpen}
      onSaveProgress={(curSec, durSec) => onSaveProgress(episode, curSec, durSec)}
      onDurationLoaded={setLoadedDuration}
      onPreviewStateChange={setPreviewState}
      onEnded={() => {
        if (isPartialClip && !vipAuth.status.loggedIn) {
          setPreviewEnded(true);
        } else if (nextEp) {
          onSwitchEpisode(nextEp);
        } else {
          onExit();
        }
      }}
      onError={(msg) => setPlayError(msg || "视频加载受限，可扫码登录 VIP 后重试")}
      onExit={onExit}
    >
      <Sheet
        id="qqvideo-player-episodes"
        open={epDrawerOpen}
        size="tall"
        onClose={() => setEpDrawerOpen(false)}
        title={`${cover.title} · 剧集选集`}
        subtitle="选择任意集数立即切换播放"
      >
        <FocusGroup id="qv-player-ep-grid" className="qv-drawer-grid">
          {episodeList.map((ep) => (
            <TVCard
              key={ep.vid}
              variant="surface"
              padding="sm"
              active={ep.vid === episode.vid}
              className="qv-ep-card"
              aiLabel={`切换到 ${ep.playTitle}`}
              onSelect={() => {
                setEpDrawerOpen(false);
                onSwitchEpisode(ep);
              }}
            >
              <div className="qv-ep-card-head">
                <span className="qv-ep-num">{ep.title || ep.vid}</span>
                {ep.badge && <span className="qv-chip is-vip t-footnote">{ep.badge}</span>}
              </div>
              <div className="qv-ep-sub">{ep.subtitle || ep.playTitle}</div>
            </TVCard>
          ))}
        </FocusGroup>
      </Sheet>
    </TVVideoPlayer>
  );
};
