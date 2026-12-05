// Marks searched words in rendered text with the CSS Custom Highlight API,
// so Markdown bodies are highlighted without changing how they're rendered.
// Where the API is missing, nothing is marked.

import { useEffect, type RefObject } from "react";

const NAME = "openrelay-search";

type Registry = { set(name: string, value: unknown): void; delete(name: string): void };
const registry = (): Registry | undefined =>
  (globalThis.CSS as unknown as { highlights?: Registry } | undefined)?.highlights;
const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown })
  .Highlight;

/** Highlights `words` in the elements under `root` matching `selector`. */
export function useHighlight(
  root: RefObject<HTMLElement | null>,
  selector: string,
  words: string[],
  version: unknown,
) {
  const key = words.join("\u0000");
  useEffect(() => {
    const highlights = registry();
    if (!highlights || !Highlight || !root.current) return;
    const wanted = key
      .split("\u0000")
      .map((word) => word.toLowerCase())
      .filter(Boolean);
    const ranges: Range[] = [];
    for (const element of root.current.querySelectorAll(selector)) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = (node.nodeValue ?? "").toLowerCase();
        for (const word of wanted)
          for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + word.length);
            ranges.push(range);
          }
      }
    }
    highlights.set(NAME, new Highlight(...ranges));
    return () => highlights.delete(NAME);
  }, [root, selector, key, version]);
}
