import React from "react";
import { Poster, Sheet, FocusGroup } from "@cora/sdk";
import { episodeLabel, resolveArtworkURL } from "../store";
import type { NASMediaItem, NASVideoFile, WatchHistory } from "../types";

interface Props {
  item: NASMediaItem | null;
  history: WatchHistory;
  onClose: () => void;
  onPlay: (f: NASVideoFile) => void;
}

export const EpisodeSheet: React.FC<Props> = ({ item, history, onClose, onPlay }) => (
  <Sheet
    id="episodes"
    open={!!item}
    onClose={onClose}
    size="tall"
    title={item?.title}
    subtitle={item ? `共 ${item.files.length} 集${item.year ? ` · ${item.year}` : ""}` : undefined}
  >
    {item && (
      <FocusGroup id="episode-grid" className="nas-episode-grid">
        {item.files.map((f, idx) => {
          const h = history[f.id];
          return (
            <Poster
              key={f.id}
              aspect="landscape"
              autoFocus={item.lastPlayedFileID ? f.id === item.lastPlayedFileID : idx === 0}
              image={resolveArtworkURL(item.backdropURL || item.posterURL)}
              title={episodeLabel(f, idx)}
              subtitle={f.fileName}
              progress={h && h.dur > 0 ? h.pos / h.dur : undefined}
              onSelect={() => onPlay(f)}
            />
          );
        })}
      </FocusGroup>
    )}
  </Sheet>
);
