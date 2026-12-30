import test from "node:test";
import assert from "node:assert/strict";
import { insertMedia, replyMedia, repositionMedia } from "./replyMedia.ts";

const gif = "![gif](giphy|example)";
const image = "![img](asset1)";

test("media goes on its own line at the cursor, including inside a paragraph", () => {
  const result = insertMedia("beforeafter", gif, 6);
  assert.equal(result.text, `before\n\n${gif}\n\nafter`);
  assert.equal(result.text.slice(result.cursor), "after");
});

test("moves in either direction preserve the other media and the surrounding text", () => {
  const text = `${gif}\n\nfirst\n\n${image}\n\nlast`;
  const moved = repositionMedia(text, replyMedia(text)[0]!, text.indexOf("last") + 2);
  assert.equal(moved.text, `first\n\n${image}\n\nla\n\n${gif}\n\nst`);
  const back = repositionMedia(text, replyMedia(text)[1]!, 0);
  assert.equal(back.text, `${image}\n\n${gif}\n\nfirst\n\nlast`);
});

test("removing one repeated item leaves the other copy and ordinary links alone", () => {
  const text = `${gif}\n\n[link](url)\n\n${gif}\n\nend`;
  const items = replyMedia(text);
  assert.equal(items.length, 2);
  assert.equal(repositionMedia(text, items[1]!).text, `${gif}\n\n[link](url)\n\nend`);
});

test("recognizes Lemmy images and saved link fallbacks in reopened drafts", () => {
  const lines = ["![](https://example.org/photo.png)", "[GIF](https://example.org/a.gif)", "[Image](https://example.org/b.png)"];
  assert.deepEqual(replyMedia(lines.join("\n\n")).map(item => item.markdown), lines);
});
