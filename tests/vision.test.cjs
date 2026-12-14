"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = id => require("../providers/" + id + "/adapter.cjs");
const images = ["/9j/AAECA//Z", "/9j/AQIDBP/Z"];
const options = { model: "test-model", key: "fixture", prompt: { system: "test", user: "ordered" } };
for (const id of ["openai", "anthropic", "google", "xai", "moonshot", "deepseek"]) {
  test(id + " preserves text, attaches ordered frames and rejects external URLs", () => {
    const {api, cli} = adapter(id);
    assert.equal(api.imageInput, "jpeg-v1");
    assert.deepEqual(api.buildRequest(options), api.buildRequest({...options, images: []}));
    const body = JSON.parse(api.buildRequest({...options, images}).body);
    const parts = body.input?.at(-1).content ?? body.contents?.[0].parts ?? body.messages.at(-1).content;
    assert.equal(parts[0].text, "ordered");
    assert.deepEqual(parts.slice(1).map(p => p.source?.data || p.inlineData?.data ||
      (p.image_url?.url || p.image_url).split(",")[1]), images);
    for (const bad of [["https://example.com"], ["file:///test.jpg"], Array(17).fill(images[0]), ["x".repeat(1800001)]])
      assert.throws(() => api.buildRequest({...options, images:bad}), /invalid_images/);
    if (id !== "openai") assert.throws(() => cli.analysisPlan({...options, imageCount:1}), /unsupported_images/);
  });
}
test("Codex reads isolated JPEGs in the same order and receives the prompt on stdin",()=>{
  const result = adapter("openai").cli.analysisPlan({...options, imageCount:2});
  assert.deepEqual(result.args.slice(-5),["--image","frame-0.jpg","--image","frame-1.jpg","-"]);
  assert.equal(result.promptMode,"stdin");
  assert.ok(!result.args.includes(options.prompt.user));
});
