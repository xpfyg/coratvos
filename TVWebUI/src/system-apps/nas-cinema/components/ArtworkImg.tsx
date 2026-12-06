import React, { useEffect, useMemo, useState } from "react";
import { resolveArtworkURL } from "../store";
import { buildAuthHeader } from "../services/webdavClient";
import type { WebDAVServerConfig } from "../types";

const webdavBlobCache = new Map<string, string>();
const webdavFailedSet = new Set<string>();

interface ArtworkImgProps {
  src?: string;
  fallbackSrc?: string;
  servers?: WebDAVServerConfig[];
  serverId?: string;
  alt?: string;
  className?: string;
  loading?: "lazy" | "eager";
  draggable?: boolean;
  onFinalError?: () => void;
}

function matchesServerPrefix(
  parsedUrl: URL,
  urlOrigin: string,
  server: WebDAVServerConfig
): boolean {
  const rawBase = server.baseURL.trim();
  if (!rawBase) return false;
  try {
    const srvUrl = new URL(rawBase);
    if (srvUrl.origin !== urlOrigin) return false;
    const srvPath = srvUrl.pathname.replace(/\/+$/, "") || "/";
    const srvPrefix = srvPath.endsWith("/") ? srvPath : `${srvPath}/`;
    return parsedUrl.pathname === srvPath || parsedUrl.pathname.startsWith(srvPrefix);
  } catch {
    return false;
  }
}

function findMatchingAuth(
  url: string | undefined,
  servers?: WebDAVServerConfig[],
  serverId?: string
): string | undefined {
  if (!url || !servers || servers.length === 0) return undefined;
  if (!url.startsWith("http://") && !url.startsWith("https://")) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(url);
    if (parsed.hostname === "image.tmdb.org" || parsed.hostname === "assets.fanart.tv") {
      return undefined;
    }
  } catch {
    return undefined;
  }
  const urlOrigin = parsed.origin;

  if (serverId) {
    const byId = servers.find((s) => s.id === serverId);
    if (byId && matchesServerPrefix(parsed, urlOrigin, byId)) {
      return buildAuthHeader(byId);
    }
  }
  for (const s of servers) {
    if (matchesServerPrefix(parsed, urlOrigin, s)) {
      return buildAuthHeader(s);
    }
  }
  return undefined;
}

export const ArtworkImg: React.FC<ArtworkImgProps> = ({
  src,
  fallbackSrc,
  servers,
  serverId,
  alt = "",
  className,
  loading = "lazy",
  draggable = false,
  onFinalError
}) => {
  const primaryResolved = useMemo(() => resolveArtworkURL(src), [src]);
  const fallbackResolved = useMemo(() => resolveArtworkURL(fallbackSrc), [fallbackSrc]);
  const authHeader = useMemo(
    () => findMatchingAuth(src, servers, serverId),
    [src, servers, serverId]
  );

  const cacheKey = src && authHeader ? `${authHeader}|${src}` : "";
  const [blobSrc, setBlobSrc] = useState<string | undefined>(() =>
    cacheKey ? webdavBlobCache.get(cacheKey) : undefined
  );
  const [useFallback, setUseFallback] = useState(false);
  const [dead, setDead] = useState(false);

  useEffect(() => {
    setUseFallback(false);
    setDead(false);
    if (!cacheKey) {
      setBlobSrc(undefined);
      return;
    }
    const cached = webdavBlobCache.get(cacheKey);
    if (cached) {
      setBlobSrc(cached);
      return;
    }
    if (webdavFailedSet.has(cacheKey)) {
      setBlobSrc(undefined);
      setUseFallback(true);
      return;
    }

    let active = true;
    setBlobSrc(undefined);
    void fetch(src!, { headers: { Authorization: authHeader! } })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        const objUrl = URL.createObjectURL(blob);
        webdavBlobCache.set(cacheKey, objUrl);
        if (active) setBlobSrc(objUrl);
      })
      .catch(() => {
        webdavFailedSet.add(cacheKey);
        if (active) {
          if (fallbackResolved && fallbackResolved !== primaryResolved) {
            setUseFallback(true);
          } else {
            setDead(true);
            onFinalError?.();
          }
        }
      });

    return () => {
      active = false;
    };
  }, [cacheKey, src, authHeader, fallbackResolved, primaryResolved, onFinalError]);

  const effectiveSrc = useMemo(() => {
    if (dead) return undefined;
    if (useFallback) return fallbackResolved;
    if (cacheKey) return blobSrc;
    return primaryResolved || fallbackResolved;
  }, [dead, useFallback, fallbackResolved, cacheKey, blobSrc, primaryResolved]);

  if (!effectiveSrc) return null;

  return (
    <img
      src={effectiveSrc}
      alt={alt}
      className={className}
      loading={loading}
      draggable={draggable}
      onError={() => {
        if (!useFallback && fallbackResolved && effectiveSrc !== fallbackResolved) {
          setUseFallback(true);
        } else {
          setDead(true);
          onFinalError?.();
        }
      }}
    />
  );
};
