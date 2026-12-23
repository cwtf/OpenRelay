import { copyInfo, keepCopy, readSavedCopy } from "./savedCopies.ts";
import { savedKey, SAVED_MEDIA_MAX, type SavedMedia } from "./savedMedia.ts";
import type { SyncBackend } from "./syncBackends.ts";

export type MediaBackend = (name: string) => SyncBackend;
type Entry = { key: string; id: string; parts: number; ready: boolean };
// Stay below the folder and GitHub JSON read limits, including JSON quotes.
const PART = 900_000;
const MAX_PARTS = 16;

async function digest(key: string, text: string) {
  const bytes = new TextEncoder().encode(key + "\n" + text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseIndex(text: string): Entry[] {
  const index = JSON.parse(text);
  if (index?.version !== 1 || !Array.isArray(index.files) || index.files.length > SAVED_MEDIA_MAX ||
      !index.files.every((entry: Entry) => typeof entry?.key === "string" &&
        typeof entry.id === "string" && /^[a-f0-9]{64}$/.test(entry.id) &&
        Number.isInteger(entry.parts) && entry.parts > 0 && entry.parts <= MAX_PARTS &&
        typeof entry.ready === "boolean")) throw new Error("Invalid media index");
  return index.files;
}

async function removeParts(backend: MediaBackend, entry: Entry) {
  for (let i = 0; i < entry.parts; i++) await backend(entry.id + "-" + i).remove();
}

export async function deleteSyncedCopies(backend: MediaBackend) {
  const index = backend("index");
  const remote = await index.read();
  if (!remote) return;
  for (const entry of parseIndex(remote.text)) await removeParts(backend, entry);
  await index.remove();
}

/** A separate index keeps link-only clients from rewriting or downloading the files.
 * Reserve part names before uploading so interrupted transfers can be retried or deleted. */
export async function syncCopies(
  backend: MediaBackend,
  items: SavedMedia[],
  stillSaved: (item: SavedMedia) => boolean,
  listUnchanged: () => Promise<boolean>,
) {
  const index = backend("index");
  const remote = await index.read();
  const files = remote ? parseIndex(remote.text) : [];
  const byKey = new Map(items.map((item) => [savedKey(item), item]));
  const entries = new Map<string, Entry>();
  // A newer list may have reached the service between merging links and reading the index.
  if (files.some((entry) => !byKey.has(entry.key)) && !(await listUnchanged()))
    throw new Error("Saved list changed during sync");
  for (const entry of files) {
    if (byKey.has(entry.key)) entries.set(entry.key, entry);
    else await removeParts(backend, entry);
  }
  for (const [key, item] of byKey) {
    if (entries.has(key) || !copyInfo(item) || !stillSaved(item)) continue;
    const file = await readSavedCopy(item);
    if (!file) continue;
    const text = JSON.stringify(file);
    entries.set(key, { key, id: await digest(key, text), parts: Math.ceil(text.length / PART), ready: false });
  }
  const serialize = () => JSON.stringify({ version: 1, files: [...entries.values()] });
  let version = remote?.version ?? null;
  if (JSON.stringify(files) !== JSON.stringify([...entries.values()])) {
    const text = serialize();
    if (await index.write(text, version) === "conflict") throw new Error("Media sync conflict");
    const saved = await index.read();
    if (saved?.text !== text) throw new Error("Media index changed");
    version = saved.version;
  }
  let completed = 0;
  let failed = 0;
  for (const entry of entries.values()) {
    const item = byKey.get(entry.key)!;
    if (!stillSaved(item) || (entry.ready && copyInfo(item))) continue;
    try {
      const local = await readSavedCopy(item);
      if (local) {
        const text = JSON.stringify(local);
        if (await digest(entry.key, text) !== entry.id) throw new Error("Different local copy");
        for (let i = 0; i < entry.parts; i++) {
          const part = backend(entry.id + "-" + i);
          const chunk = JSON.stringify(text.slice(i * PART, (i + 1) * PART));
          if (await part.write(chunk, null) === "conflict" && (await part.read())?.text !== chunk)
            throw new Error("Conflicting media file");
        }
      } else {
        let text = "";
        for (let i = 0; i < entry.parts; i++) {
          const part = await backend(entry.id + "-" + i).read();
          if (!part || part.text.length > PART + 256) throw new Error("Missing media file");
          const chunk = JSON.parse(part.text);
          if (typeof chunk !== "string") throw new Error("Invalid media file");
          text += chunk;
        }
        if (await digest(entry.key, text) !== entry.id) throw new Error("Invalid media checksum");
        await keepCopy(item, JSON.parse(text), () => stillSaved(item));
      }
      if (!entry.ready) completed++;
      entry.ready = true;
    } catch {
      failed++;
    }
  }
  if (completed && await index.write(serialize(), version) === "conflict")
    throw new Error("Media index changed");
  return { failed, total: entries.size };
}
