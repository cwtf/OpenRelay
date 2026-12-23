import { safeUrl } from "../../providers/reddit/reddit";
import { site } from "./api";
import { redditVideo, redditVideoId } from "./video";
import { readerHost } from "../../hosts/reader";
import { decodeImage } from "../../providers/upload";
import { readSavedCopy } from "./savedCopies";
import type { SavedMedia } from "./savedMedia";
import type { Downloads } from "../../hosts/types";

export const toast = (text: string): void => {
  window.dispatchEvent(new CustomEvent("openrelay:toast", { detail: text }));
};
export const redditUrl = (permalink: string): string => safeUrl(permalink);
export const openUrl = (value: string): void => {
  const url = safeUrl(value);
  if (!url) return;
  const target = new URL(url);
  if (
    ["www.reddit.com", "old.reddit.com", "reddit.com"].includes(target.hostname)
  ) {
    target.searchParams.set("openrelay", "off");
  }
  window.open(target.href, "_blank", "noopener,noreferrer");
};
export const promptLogin = () => openUrl(site.loginUrl);
export async function copyText(
  text: string,
  confirmation = "Copied",
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(confirmation);
  } catch {
    toast("Copy is not available here");
  }
}
/**
 * Asks the host for file saving and toasts when it can't. Call it before
 * awaiting anything else: Chrome's permission prompt needs the click's user
 * gesture.
 */
async function allowDownloads(declined: string): Promise<Downloads | null> {
  const downloads = await readerHost().downloads();
  if (downloads === "unavailable") toast("Download is not available here");
  else if (downloads === "declined") toast(declined);
  else return downloads;
  return null;
}

const fileName = (url: string): { filename?: string } => {
  const name = new URL(url).pathname.split("/").pop() ?? "";
  return /^[\w.-]+\.\w+$/.test(name) ? { filename: name } : {};
};

/**
 * Saves an image through the host, by URL. Reddit's image hosts send no CORS
 * headers, so the reader can't fetch the file itself.
 */
export async function downloadImage(value: string, item?: SavedMedia): Promise<void> {
  const url = safeUrl(value);
  if (!url) return;
  try {
    const downloads = await allowDownloads(
      "Downloads not allowed. Right-click the image to save it",
    );
    if (!downloads) return;
    const local = item?.url === value ? await readSavedCopy(item).catch(() => null) : null;
    if (local) {
      const { bytes, name, type } = decodeImage(local);
      await downloads.save({ data: bytes, filename: name, type });
    } else await downloads.save({ url, ...fileName(url) });
  } catch {
    toast("Download is not available here");
  }
}

export const isRedditVideo = (url: string): boolean => redditVideoId(url) !== null;

const savingVideos = new Set<string>();

/**
 * Saves a video, joining Reddit's separate audio track when there is one.
 * `value` is its MP4, or for a video with only a stream (one posted in a
 * comment, or read from Reddit's page HTML) its v.redd.it HLS playlist.
 */
export async function downloadVideo(value: string): Promise<void> {
  const given = safeUrl(value);
  if (!given || savingVideos.has(given)) return;
  savingVideos.add(given);
  try {
    const downloads = await allowDownloads("Downloads not allowed");
    if (!downloads) return;
    toast("Preparing video…");
    const video = await redditVideo(given);
    if (!video) {
      if (/\.m3u8$/i.test(new URL(given).pathname)) {
        toast("Couldn't find the video file");
        return;
      }
      if (redditVideoId(given)) toast("Couldn't add the sound. Saving the video alone");
      await downloads.save({ url: given, ...fileName(given) });
      return;
    }
    if (video.silent) toast("Couldn't add the sound. Saving the video alone");
    await downloads.save({
      data: video.data,
      filename: video.name,
      type: "video/mp4",
    });
  } catch {
    toast("Download is not available here");
  } finally {
    savingVideos.delete(given);
  }
}
export const sharePost = async (_postId: string, permalink: string) =>
  copyText(redditUrl(permalink), "Link copied");
