import assert from "node:assert/strict";
import test from "node:test";
import { foreignLanguage, translate } from "./translate.ts";

test("translation sends only selected text and preserves long input across requests", async () => {
  const body = "Un café.\n\n".repeat(500) + "😀";
  let calls = 0;
  const result = await translate(async (instruction, messages) => {
    assert.match(instruction, /fr-CA/);
    assert.equal(messages.length, 1);
    const part = JSON.parse(messages[0].content);
    assert.equal(part.title, calls++ ? "" : "Título");
    assert.ok(part.body.length <= 1800);
    return JSON.stringify({ ...part, language: "es" });
  }, "fr-CA", "Título", body);
  assert.ok(calls > 1);
  assert.deepEqual(result, { title: "Título", language: "es", body });
});

test("translation supports title-only posts and rejects partial or malformed output", async () => {
  const post = await translate(async () => '{"title":"Hello","language":"es"}', "en", "Hola", "");
  assert.equal(post.title, "Hello");
  for (const reply of ['{"title":"Hello"}', 'invalid', '{"body":"hi"}']) {
    await assert.rejects(translate(async () => reply, "en", "Hola", "Texto"), /Incomplete translation/);
  }
});

test("local translation hint ignores undetermined and same-language variants", () => {
  assert.equal(foreignLanguage("und", "en"), false);
  assert.equal(foreignLanguage("en", "en-GB"), false);
  assert.equal(foreignLanguage("zh-CN", "zh-Hans"), false);
  assert.equal(foreignLanguage("es", "en-US"), true);
});
