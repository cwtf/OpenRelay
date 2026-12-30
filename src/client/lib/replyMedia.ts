/** Standalone media lines written by the reply composer, including link fallbacks. */
export function replyMedia(text: string) {
  return Array.from(text.matchAll(/^(?:!\[(?:img|gif)?\]|\[(?:GIF|Image)\])\(([^\s)]+)\)$/gm),
    (match) => ({ markdown: match[0], ref: match[1]!, start: match.index }));
}

export type ReplyMedia = ReturnType<typeof replyMedia>[number];

export function insertMedia(text: string, markdown: string, start: number, end = start) {
  const before = text.slice(0, start);
  const after = text.slice(end).replace(/^\n+/, "");
  const lead = !before || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const inserted = before + lead + markdown + "\n\n";
  return { text: inserted + after, cursor: inserted.length };
}

/** Remove the original block first, translating a later caret into the shorter draft. */
export function repositionMedia(text: string, item: ReplyMedia, destination?: number) {
  const end = item.start + item.markdown.length;
  const tail = text.slice(end).replace(/^\n{1,2}/, "");
  const before = text.slice(0, item.start);
  const rest = before + tail;
  if (destination === undefined) return { text: rest, cursor: before.length };
  const at = destination <= item.start ? destination : Math.max(item.start, destination - (text.length - rest.length));
  return insertMedia(rest, item.markdown, at);
}
