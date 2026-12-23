import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { offlineMode } from "../../extension/bridge";
import { usePrefs } from "../app/prefs";
import { copyInfo, copyVersion, readSavedCopy, subscribeCopies } from "../lib/savedCopies";
import { savedFile, type SavedMedia } from "../lib/savedMedia";

/** A blob URL belongs to the mounted view, never to the saved list or a reply. */
export function useCopyUrl(item: SavedMedia | undefined, visible: boolean) {
  useSyncExternalStore(subscribeCopies, copyVersion);
  const key = item && copyInfo(item)?.key;
  const [local, setLocal] = useState<{ key: string; url: string }>();
  useEffect(() => {
    if (!item || !key || !visible) return;
    let live = true;
    let url: string | undefined;
    void readSavedCopy(item).then((file) => {
      if (!live) return;
      if (file) url = URL.createObjectURL(savedFile(file));
      if (url || !offlineMode) setLocal({ key, url: url ?? item.url });
    }).catch(() => {
      if (live && !offlineMode) setLocal({ key, url: item.url });
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
      setLocal(undefined);
    };
  }, [item, key, visible]);
  return key ? (visible && local?.key === key ? local.url : undefined) : offlineMode ? undefined : item?.url;
}

export const SavedImage = ({ item }: { item: SavedMedia }) => {
  const { prefs } = usePrefs();
  const hidden = item.giphy && !prefs.giphyGifs;
  const linkOnly = offlineMode && !copyInfo(item);
  const ref = useRef<HTMLImageElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState<string>();
  const src = useCopyUrl(hidden ? undefined : item, visible);
  useEffect(() => {
    const img = ref.current;
    if (!img) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting), {
      rootMargin: "200px",
    });
    observer.observe(img.parentElement ?? img);
    return () => observer.disconnect();
  }, [hidden, linkOnly]);
  if (hidden) return <span className="saved-tile-text">GIF</span>;
  if (linkOnly) return <span className="saved-tile-text">Link only</span>;
  const broken = src && failed === src;
  return <>
    <img ref={ref} src={src} alt="" loading="lazy" decoding="async" hidden={!!broken}
      referrerPolicy="no-referrer" onError={() => setFailed(src)} />
    {broken ? <span className="saved-tile-text">Unavailable</span> : null}
  </>;
};
