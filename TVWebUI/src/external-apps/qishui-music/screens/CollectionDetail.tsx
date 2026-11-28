import React, { useEffect, useState } from "react";
import { ChevronLeft, Disc3, Play, Shuffle } from "lucide-react";
import {
  FocusGroup,
  TVButton,
  TVListRow,
  TVScrollView,
  TVSection,
  useAudioSession
} from "@cora/sdk";
import {
  fetchQishuiArtistDetail,
  fetchQishuiArtistSongs,
  fetchQishuiPlaylistDetail,
  fetchQishuiPlaylistTracks,
  type QishuiCollection,
  type QishuiTrack
} from "../services/qishuiApi";
import { playQishuiQueue } from "../services/playerBridge";

interface Props {
  kind: "playlist" | "artist";
  id: string;
  ownerId?: string;
  seed?: QishuiCollection;
  onPlayOpenStage: () => void;
  onBack: () => void;
}

function formatSec(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return "";
  return `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
}

export const CollectionDetail: React.FC<Props> = ({ kind, id, ownerId, seed, onPlayOpenStage, onBack }) => {
  const audio = useAudioSession();
  const [info, setInfo] = useState<QishuiCollection | null>(seed || null);
  const [tracks, setTracks] = useState<QishuiTrack[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    if (kind === "artist") {
      void Promise.all([
        fetchQishuiArtistDetail(id).catch(() => null),
        fetchQishuiArtistSongs(id, 50, 0).catch(() => ({ items: [] as QishuiTrack[] }))
      ]).then(([detail, songs]) => {
        if (!alive) return;
        if (detail) setInfo(detail);
        setTracks(songs.items);
        setLoading(false);
      });
    } else {
      void Promise.all([
        fetchQishuiPlaylistDetail(id, ownerId).catch(() => null),
        fetchQishuiPlaylistTracks(id, ownerId, 60, 0).catch(() => ({ items: [] as QishuiTrack[] }))
      ]).then(([detail, songs]) => {
        if (!alive) return;
        if (detail) setInfo((prev) => ({ ...prev, ...detail }));
        setTracks(songs.items);
        setLoading(false);
      });
    }
    return () => {
      alive = false;
    };
  }, [kind, id, ownerId]);

  const startAt = async (idx: number) => {
    if (!tracks.length) return;
    await playQishuiQueue(tracks, idx, null);
    onPlayOpenStage();
  };

  const shufflePlay = async () => {
    if (!tracks.length) return;
    const shuffled = [...tracks].sort(() => Math.random() - 0.5);
    await playQishuiQueue(shuffled, 0, null);
    onPlayOpenStage();
  };

  return (
    <div className="qm-collection-root">
      <div className="qm-collection-side">
        <FocusGroup id="qm-col-back">
          <TVButton variant="plain" icon={<ChevronLeft size="1em" />} aiLabel="返回上一页" onSelect={onBack}>
            返回
          </TVButton>
        </FocusGroup>

        <div className={`qm-collection-cover ${kind === "artist" ? "is-artist" : ""}`}>
          {info?.coverUrl ? (
            <img src={info.coverUrl} alt={info.name} />
          ) : (
            <Disc3 size="3em" />
          )}
        </div>

        <h1 className="qm-collection-title">{info?.name || (kind === "artist" ? "歌手主页" : "歌单详情")}</h1>
        <div className="qm-collection-meta t-callout t-secondary">
          {info?.creatorName ? `${info.creatorName} · ` : ""}
          {tracks.length > 0 ? `共 ${tracks.length} 首曲目` : loading ? "加载中…" : "暂无曲目"}
        </div>
        {info?.description && <p className="qm-collection-desc t-footnote">{info.description}</p>}

        <FocusGroup id="qm-col-actions" className="qm-collection-actions">
          <TVButton
            autoFocus
            variant="solid"
            icon={<Play size="1em" fill="currentColor" />}
            aiLabel="播放全部曲目"
            disabled={tracks.length === 0}
            onSelect={() => void startAt(0)}
          >
            播放全部
          </TVButton>
          <TVButton
            icon={<Shuffle size="1em" />}
            aiLabel="随机播放列表"
            disabled={tracks.length === 0}
            onSelect={() => void shufflePlay()}
          >
            随机播放
          </TVButton>
        </FocusGroup>
      </div>

      <TVScrollView maskTop className="qm-collection-list">
        <FocusGroup id="qm-col-tracks">
          {loading ? (
            <div className="qm-empty-box t-callout t-secondary">正在获取曲目列表…</div>
          ) : tracks.length === 0 ? (
            <div className="qm-empty-box t-callout t-secondary">该列表暂无可读取曲目</div>
          ) : (
            <TVSection title={kind === "artist" ? "热门单曲" : "歌曲列表"}>
              {tracks.map((tr, idx) => (
                <TVListRow
                  key={tr.id}
                  title={`${idx + 1}. ${tr.title}`}
                  subtitle={`${tr.artist}${tr.album ? ` · ${tr.album}` : ""}`}
                  value={formatSec(tr.durationSec)}
                  checked={audio.currentTrack?.id === tr.id}
                  aiLabel={`播放 ${tr.title} - ${tr.artist}`}
                  onSelect={() => void startAt(idx)}
                />
              ))}
            </TVSection>
          )}
        </FocusGroup>
      </TVScrollView>
    </div>
  );
};
