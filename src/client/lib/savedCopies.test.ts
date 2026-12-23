import test from "node:test";
import assert from "node:assert/strict";
import { MEDIA_MAX_BYTES, OFFLINE_KEY, type ReaderHost } from "../../hosts/types.ts";
import { clearOffline, writeOfflineCopy } from "./offlineStore.ts";
import { checkedImage, copyInfo, discardCopies, keepCopy, readSavedCopy, saveCopies } from "./savedCopies.ts";
import { syncFilename } from "./syncBackends.ts";
import { deleteSyncedCopies, syncCopies, type MediaBackend } from "./syncCopies.ts";
import type { PostResponse } from "../../shared/api.ts";

const files = new Map<string, unknown>();
(globalThis as any).openRelayReaderHost = {
  name: "test", storage: null, downloads: async () => "unavailable",
  offline: {
    async get(key) { return files.get(key); },
    async set(key, value) { assert.match(key, OFFLINE_KEY); files.set(key, value); },
    async remove(keys) { for (const key of keys) files.delete(key); },
  },
} satisfies ReaderHost;
const image = { url: "https://i.redd.it/test.png", width: 1, height: 1, savedAt: 1 };
const png = { type: "image/png", data: btoa("\x89PNG\r\n") };
const saved = () => true;

test("an offline comment can rescue a deleted image independently of the offline post", async () => {
  const page = { post: { id: "t3_test" }, comments: [{ media: image }] } as unknown as PostResponse;
  await writeOfflineCopy(page, 1, [{ url: image.url, file: png }]);
  assert.equal(await saveCopies([image], Promise.resolve(null), saved, true), 0);
  await clearOffline();
  assert.equal(copyInfo(image)?.bytes, 6);
  assert.deepEqual(await readSavedCopy(image), png);
  await discardCopies([image]);
  assert.equal(files.size, 0);
  assert.equal(await readSavedCopy(image), null);
});

test("refusal, invalid bytes, oversized responses and unsaving mid-write leave no copy", async () => {
  assert.equal(await saveCopies([image], Promise.resolve(null), saved, false), 1);
  assert.throws(() => checkedImage({ ...png, data: btoa("<html>") }));
  assert.throws(() => checkedImage({ ...png, data: "A".repeat(2 * MEDIA_MAX_BYTES) }));
  const pending = keepCopy(image, png, () => !files.size);
  await pending;
  assert.equal(copyInfo(image), null);
  assert.equal(files.size, 0);
});

function cloud() {
  const data = new Map<string, { text: string; version: string }>();
  let version = 0;
  const backend: MediaBackend = (name) => {
    syncFilename(name);
    return {
      async read() { return data.get(name) ?? null; },
      async write(text, expected) {
        if ((data.get(name)?.version ?? null) !== expected) return "conflict";
        data.set(name, { text, version: String(++version) });
        return "ok";
      },
      async remove() { data.delete(name); },
    };
  };
  return { data, backend };
}

test("file sync resumes interrupted parts and verifies the contents before restoring", async () => {
  const { data, backend } = cloud();
  const large = { ...png, data: btoa("\x89PNG" + "a".repeat(750000)) };
  await keepCopy(image, large, saved);
  const interrupted: MediaBackend = (name) => name.endsWith("-1")
    ? { ...backend(name), write: async () => { throw new Error("offline"); } } : backend(name);
  assert.equal((await syncCopies(interrupted, [image], saved, async () => true)).failed, 1);
  assert.deepEqual(await syncCopies(backend, [image], saved, async () => true), { failed: 0, total: 1 });
  assert.equal(data.size, 3);
  await discardCopies([image]);
  const part = [...data.keys()].find((name) => name.endsWith("-1"))!;
  const original = data.get(part)!;
  data.set(part, { text: '"bad"', version: "bad" });
  assert.equal((await syncCopies(backend, [image], saved, async () => true)).failed, 1);
  assert.equal(copyInfo(image), null);
  data.set(part, original);
  await syncCopies(backend, [image], saved, async () => true);
  assert.ok((await readSavedCopy(image))?.data === large.data);
  await assert.rejects(syncCopies(backend, [], saved, async () => false), /list changed/);
  assert.equal(data.size, 3);
  await syncCopies(backend, [], saved, async () => true);
  assert.deepEqual([...data.keys()], ["index"]);
  await deleteSyncedCopies(backend);
  assert.equal(data.size, 0);
  assert.ok(copyInfo(image));
  await discardCopies([image]);
});

test("untrusted backup names cannot reach other files", async () => {
  assert.throws(() => syncFilename("../settings"));
  const { data, backend } = cloud();
  data.set("index", { version: "1", text: JSON.stringify({
    version: 1, files: [{ key: image.url, id: "../bad", parts: 1, ready: true }],
  }) });
  await assert.rejects(deleteSyncedCopies(backend), /Invalid media index/);
  assert.equal(data.size, 1);
});
