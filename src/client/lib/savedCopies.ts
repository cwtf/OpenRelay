/** Files stay in the host's offline store. Only small references load at startup. */
import { MEDIA_MAX_BYTES, type MediaFetcher, type MediaFile } from "../../hosts/types.ts";
import { decodeImage, encodeImage } from "../../providers/upload.ts";
import { loadOfflineIndex, offlineStore, readOfflineCopy } from "./offlineStore.ts";
import { redditHosted, savedKey, type SavedMedia } from "./savedMedia.ts";
import { readJson, removeKey, watchKey, writeJson } from "./storage.ts";

type Copy = { key: string; bytes: number };
const metaKey = (item: SavedMedia) => "saved-copy:" + savedKey(item);
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const listener of listeners) listener();
};
export const copyVersion = () => version;
export const subscribeCopies = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function copyInfo(item: SavedMedia): Copy | null {
  const copy = readJson<Copy | null>(metaKey(item), null);
  return copy && /^reply:[a-f0-9]{32}$/.test(copy.key) && copy.bytes > 0 ? copy : null;
}

export const watchCopy = (item: SavedMedia) => watchKey(metaKey(item), changed);

export function checkedImage(value: unknown): MediaFile {
  const file = value as MediaFile;
  if (typeof file?.data !== "string" || file.data.length > Math.ceil(MEDIA_MAX_BYTES / 3) * 4 ||
      decodeImage(file).bytes.length > MEDIA_MAX_BYTES) throw new Error("Invalid or oversized image");
  return { type: file.type, data: file.data };
}

export async function readSavedCopy(item: SavedMedia): Promise<MediaFile | null> {
  const copy = copyInfo(item);
  const store = offlineStore();
  if (!copy || !store) return null;
  const value = await store.get(copy.key);
  if (value) {
    try {
      return checkedImage(value);
    } catch {
      // A damaged file must not leave the item marked as protected.
      await store.remove([copy.key]);
    }
  }
  if (copyInfo(item)?.key === copy.key) {
    removeKey(metaKey(item));
    changed();
  }
  return null;
}

export async function keepCopy(item: SavedMedia, value: unknown, stillSaved: () => boolean) {
  const store = offlineStore();
  if (!store || !stillSaved() || copyInfo(item)) return;
  const file = checkedImage(value);
  const key = "reply:" + crypto.randomUUID().replaceAll("-", "");
  await store.set(key, file);
  // A removal or a second download may have finished during the write.
  if (!stillSaved() || copyInfo(item)) return store.remove([key]);
  const bytes = file.data.length * 3 / 4 - (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0);
  writeJson(metaKey(item), { key, bytes });
  changed();
}

export async function discardCopies(items: SavedMedia[]) {
  const keys: string[] = [];
  for (const item of items) {
    const copy = copyInfo(item);
    if (!copy) continue;
    keys.push(copy.key);
    removeKey(metaKey(item));
  }
  if (keys.length) {
    changed();
    await offlineStore()?.remove(keys);
  }
}

/** One pass over offline posts, including comment images absent from their cards. */
async function recoverOffline(items: SavedMedia[], saved: (item: SavedMedia) => boolean) {
  const store = offlineStore();
  const wanted = new Map(items.filter(redditHosted).map((item) => [item.url, item]));
  if (!store || !wanted.size) return;
  for (const { post } of await loadOfflineIndex()) {
    const copy = await readOfflineCopy(post.id).catch(() => null);
    for (const [url, key] of Object.entries(copy?.media ?? {})) {
      const item = wanted.get(url);
      if (!item) continue;
      try {
        await keepCopy(item, await store.get(key), () => saved(item));
        wanted.delete(url);
      } catch {
        // A missing or malformed offline file can still be fetched below.
      }
    }
    if (!wanted.size) break;
  }
}

async function fetchImage(item: SavedMedia, access: Promise<MediaFetcher | null>) {
  if (redditHosted(item)) {
    const fetcher = await access;
    if (!fetcher) throw new Error("Image access denied");
    return fetcher.fetch(item.url);
  }
  // Other sites must allow cross-origin reads. Never ask for broad host access.
  const response = await fetch(item.url, {
    credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000),
  });
  if (!response.ok || Number(response.headers.get("Content-Length")) > MEDIA_MAX_BYTES)
    throw new Error("Image unavailable");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty image");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MEDIA_MAX_BYTES) {
      await reader.cancel();
      throw new Error("Image too large");
    }
    chunks.push(value);
  }
  const type = response.headers.get("Content-Type")?.split(";")[0]?.trim() ?? "";
  return encodeImage(new Blob(chunks, { type }));
}

export async function saveCopies(
  items: SavedMedia[], access: Promise<MediaFetcher | null>, saved: (item: SavedMedia) => boolean,
  recover: boolean, progress?: (done: number) => void,
) {
  if (recover) await recoverOffline(items, saved).catch(() => undefined);
  let done = 0;
  let failed = 0;
  for (const item of items) {
    if (saved(item) && !copyInfo(item)) {
      try {
        await keepCopy(item, await fetchImage(item, access), () => saved(item));
      } catch {
        if (saved(item)) failed++;
      }
    }
    progress?.(++done);
  }
  return failed;
}
