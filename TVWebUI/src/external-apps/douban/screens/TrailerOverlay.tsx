import React, { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { FocusGroup, FocusScope, TVButton, TVVideoPlayer, useBack } from "@cora/sdk";
import type { DoubanTrailer } from "../types";

interface TrailerProps {
  title: string;
  trailers: DoubanTrailer[];
  initialIndex: number;
  onClose: () => void;
}

export const TrailerOverlay: React.FC<TrailerProps> = ({ title, trailers, initialIndex, onClose }) => {
  const [idx, setIdx] = useState(initialIndex);
  const active = trailers[idx] || trailers[0];

  if (!active) return null;

  return (
    <div className="db-trailer-overlay">
      <TVVideoPlayer
        scopeId="douban-trailer-scope"
        src={active.videoUrl}
        mediaKey={active.id || active.videoUrl}
        title={title}
        subtitle={active.title}
        seekStepSec={10}
        rates={[]}
        extraControls={
          trailers.length > 1
            ? trailers.map((tr, i) => (
                <TVButton
                  key={tr.id}
                  active={i === idx}
                  aiLabel={`切换预告片 ${tr.title}`}
                  onSelect={() => setIdx(i)}
                >
                  预告 {i + 1}
                </TVButton>
              ))
            : undefined
        }
        onEnded={() => {
          if (idx + 1 < trailers.length) setIdx(idx + 1);
          else onClose();
        }}
        onExit={onClose}
      />
    </div>
  );
};

export const StillViewerOverlay: React.FC<{ imageUrl: string; title: string; onClose: () => void }> = ({
  imageUrl,
  title,
  onClose
}) => {
  useBack(() => {
    onClose();
  });

  return (
    <FocusScope id="douban-still-scope">
      <div className="db-trailer-overlay">
        <img src={imageUrl} alt={`${title} 高清剧照`} className="db-still-viewer-img" />
        <div className="db-trailer-top" style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
          <div className="t-headline">{title} · 高清剧照</div>
          <FocusGroup id="db-still-close">
            <TVButton autoFocus icon={<ArrowLeft size="1em" />} aiLabel="关闭剧照预览" onSelect={onClose}>
              关闭
            </TVButton>
          </FocusGroup>
        </div>
      </div>
    </FocusScope>
  );
};
