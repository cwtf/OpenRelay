import assert from "node:assert/strict";
import test from "node:test";
import { foreignLanguage, needsTranslation, translate } from "./translate.ts";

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

test("the bundled detector finds foreign replies without a browser language API", async () => {
  const chinese = "唐朝的皇帝都不知道他有这么多土地吧";
  assert.equal(await needsTranslation(chinese, "en-US"), true);
  assert.equal(await needsTranslation(chinese, "zh-Hant"), false);
  assert.equal(await needsTranslation("這個問題要怎麼解決呢？", "en"), true);
  assert.equal(await needsTranslation("この写真はとてもきれいですね。", "en"), true);
  assert.equal(await needsTranslation("Hola, ¿cómo estás? Espero que tengas un buen día.", "en"), true);
  assert.equal(await needsTranslation("This is written in English and needs no translation.", "en-GB"), false);
  for (const text of ["OK", "😂", "[deleted]", "https://example.org/random/video", "Hello there! 你好世界！"])
    assert.equal(await needsTranslation(text, "en"), false, text);
});

test("translation hints respect the host and fall back when detection fails", async () => {
  const text = "这是一个测试";
  assert.equal(await needsTranslation(text, "en", async () => "en-US"), false);
  assert.equal(await needsTranslation(text, "en", async () => undefined), true);
  assert.equal(await needsTranslation(text, "en", async () => { throw new Error("unavailable"); }), true);
});
