import { GALLERY_MAX, type ImageFile } from "../upload";
import { hasMediaRef } from "./richtext";

// Keep files in this tab only. Never fetch a URL supplied by the reader to
// populate a file input. Staged IDs are deliberately invalid Reddit IDs.
type Attachment = { file: File; owner: string; url?: string; timer: number };
const files = new Map<string, Attachment>();
function discard(id: string) {
  window.clearTimeout(files.get(id)?.timer);
  files.delete(id);
}
export function rememberFile(owner: string, image: ImageFile, uploaded?: { id: string; url?: string }) {
  const id = uploaded?.id ?? "local-" + crypto.randomUUID();
  discard(id);
  files.set(id, { owner, file: new File([image.bytes], image.name, { type: image.type }),
    url: uploaded?.url, timer: window.setTimeout(() => files.delete(id), 30 * 60_000) });
  while (files.size > GALLERY_MAX) discard(files.keys().next().value!);
  return { id, url: uploaded?.url ?? id };
}

export type MediaDraft = {
  kind?: string; url?: string; text?: string;
  items?: { id: string; caption?: string }[];
};
export function attachments(op: string, draft: MediaDraft, viewer: string) {
  const ids: string[] = [];
  const missing = "Reattach the original images or GIFs before sending.";
  let body = draft.text ?? "";
  let after = "";
  let giphy: string | undefined;
  if (op === "submit_gallery") {
    for (const item of draft.items!) {
      if (item.caption) throw new Error("Use Original Reddit to keep gallery captions.");
      ids.push(item.id);
    }
  } else if (op === "submit" && draft.kind === "image") {
    const id = [...files].find(([key, file]) => (file.url ?? key) === draft.url)?.[0];
    if (!id) throw new Error(missing);
    ids.push(id);
  } else if (hasMediaRef(body)) {
    // One contiguous group can be inserted at a single native caret.
    const group = /(?:!\[(?:img|gif)\]\((?:[a-z0-9-]+|giphy\|[a-z0-9]+)\)\s*)+/i.exec(body);
    if (!group) throw new Error(missing);
    after = body.slice(group.index + group[0].length);
    body = body.slice(0, group.index).trimEnd();
    if (hasMediaRef(body) || hasMediaRef(after)) throw new Error("Use Original Reddit to preserve inline image placement.");
    for (const match of group[0].matchAll(/!\[(img|gif)\]\(([^)]+)\)/gi)) {
      if (match[2]!.startsWith("giphy|")) {
        if (giphy || match[1] !== "gif") throw new Error(missing);
        giphy = match[2]!.slice(6);
      } else ids.push(match[2]!);
    }
    if (giphy && ids.length) throw new Error(missing);
  }
  const selected = ids.map(id => {
    const entry = files.get(id);
    if (!entry || entry.owner.toLowerCase() !== viewer.toLowerCase()) throw new Error(missing);
    return entry.file;
  });
  return { body, after, giphy, selected, count: selected.length + Number(!!giphy),
    release: () => ids.forEach(discard) };
}
