"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");

const adapter = id => require("../providers/" + id + "/adapter.cjs");
const answer = "시청자 질문을 정리했습니다. ✅";
const usage = { input_tokens: 103, output_tokens: 10 };
const prompt = "## Instructions\n방송 질문만 정리하세요.\n\n시청자 질문\n두 번째 질문";
const jobDirectory = path.join(os.tmpdir(), "analysis-output-test");

const codex = [
  { type: "item.completed", item: { type: "agent_message", phase: "commentary", text: "progress" } },
  { type: "item.completed", item: { type: "agent_message", phase: "final_answer", text: answer } },
  { type: "turn.completed", usage },
];
const streams = {
  openai: codex,
  deepseek: codex,
  anthropic: [
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: answer.slice(0, 4) } } },
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: answer }] } },
    { type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: answer, usage },
  ],
  xai: [
    { type: "thought", data: "hidden" },
    { type: "text", data: answer.slice(0, 4) },
    { type: "text", data: answer.slice(4) },
    { type: "usage", stopReason: "end_turn", usage },
    { type: "end", stopReason: "end_turn" },
  ],
  google: [
    { event: "step_update", step_update: { step_type: "user_input", text_delta: "hidden" } },
    { event: "step_update", step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: answer.slice(0, 4) } },
    { event: "step_update", step_update: { step_type: "agent_response", state: "DONE", text_delta: answer.slice(4) } },
    { event: "result", result: { status: "SUCCESS", response: answer, usage } },
  ],
  moonshot: [
    { type: "system.version" },
    { role: "assistant", content: answer },
    { type: "session.resume_hint", content: "hidden" },
  ],
};

for (const [id, stream] of Object.entries(streams)) {
  test(id + " CLI reads the analysis once across supported model selections", () => {
    const { cli, pricing } = adapter(id);
    const models = new Set(pricing.map(row => row.modelId));
    if (id === "openai") models.add("gpt-6.3-astra");
    // Discovery can return newer models than the price table.
    models.add("fixture-new-model");
    for (const model of models) {
      const plan = cli.analysisPlan({ model, prompt, jobDirectory, verifiedModels: [{ id: model }] });
      assert.ok(plan.args.includes(model));
      assert.equal(plan.args.filter(arg => arg === prompt).length, plan.promptMode === "arg" ? 1 : 0);
    }
    let text = "", tokens;
    for (const event of stream) {
      const part = cli.parseEvent({ event });
      assert.ok(!part.error && !part.incomplete && !part.toolRequest);
      if (part.text) text = part.appendText ? text + part.text : part.text;
      if (part.usage) tokens = part.usage.totalTokens;
    }
    assert.equal(text, answer);
    if (id !== "moonshot") assert.equal(tokens, 113);
  });
}

test("single final results, content parts, and older CLI formats remain readable", () => {
  for (const id of ["anthropic", "google"]) {
    const result = adapter(id).cli.parseEvent({ event: streams[id].at(-1) });
    assert.equal(result.text, answer);
    assert.equal(result.done, true);
    assert.ok(!result.appendText);
  }
  const kimi = adapter("moonshot").cli;
  assert.equal(kimi.parseEvent({ event: { role: "assistant", content: [
    { type: "think", text: "hidden" }, { type: "text", text: answer },
  ] } }).text, answer);
  assert.deepEqual(kimi.parseEvent({ event: { method: "session/update", params: {
    update: { sessionUpdate: "agent_message_chunk", content: { text: answer } },
  } } }), { text: answer, appendText: true });
  assert.equal(adapter("google").cli.parseEvent({ event: { type: "agent_response", text: answer } }).text, answer);
  assert.equal(adapter("xai").cli.parseEvent({ event: { type: "delta", delta: { text: answer } } }).text, answer);
});

test("failed, incomplete, and tool results are never exposed as an analysis", () => {
  for (const [id, flag, event] of [
    ["openai", "incomplete", { type: "turn.completed", turn: { status: "incomplete" } }],
    ["deepseek", "error", { type: "turn.completed", turn: { status: "failed" } }],
    ["anthropic", "error", { type: "result", subtype: "error_during_execution", result: "hidden" }],
    ["anthropic", "incomplete", { type: "result", stop_reason: "max_tokens", result: "hidden" }],
    ["anthropic", "toolRequest", { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use" } } }],
    ["google", "error", { event: "result", result: { status: "ERROR", response: "hidden" } }],
    ["google", "toolRequest", { event: "step_update", step_update: { step_type: "tool", text_delta: "hidden" } }],
    ["xai", "incomplete", { type: "end", stopReason: "max_tokens" }],
    ["xai", "toolRequest", { type: "usage", stopReason: "tool_use" }],
    ["moonshot", "toolRequest", { role: "assistant", content: "hidden", tool_calls: [{}] }],
    ["moonshot", "incomplete", { role: "assistant", content: "hidden", finish_reason: "length" }],
  ]) {
    const part = adapter(id).cli.parseEvent({ event });
    assert.ok(part[flag], id + " " + flag);
    assert.equal(part.text, undefined);
  }
  for (const id of Object.keys(streams)) {
    assert.deepEqual(adapter(id).cli.parseEvent({ event: { type: "incomplete", text: "partial" } }), { incomplete: true });
    for (const event of [{ type: "thought", text: "hidden" }, { type: "thinking.completed", text: "hidden" }, { role: "user", content: "hidden" }]) {
      assert.equal(adapter(id).cli.parseEvent({ event }).text, undefined);
    }
  }
});

test("SSE default events use the payload type and a complete answer is a snapshot", () => {
  const openai = adapter("openai").api, claude = adapter("anthropic").api;
  for (const event of ["", "message"]) {
    const delta = { type: "response.output_text.delta", delta: answer };
    assert.deepEqual(openai.parseEvent({ event, data: JSON.stringify(delta) }), { text: answer, appendText: true });
    const final = { type: "response.completed", response: { status: "completed", output: [
      { type: "reasoning", content: [{ type: "text", text: "hidden" }] },
      { type: "message", role: "user", content: [{ type: "text", text: "hidden" }] },
      { type: "message", role: "assistant", phase: "commentary", content: [{ type: "text", text: "hidden" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] },
    ] } };
    assert.deepEqual(openai.parseEvent({ event, data: final }), { done: true, terminal: true, text: answer, appendText: false });
    final.response.output.push({ type: "function_call" });
    assert.deepEqual(openai.parseEvent({ event, data: final }), { toolRequest: true });
    const block = { type: "content_block_start", content_block: { type: "text", text: answer } };
    assert.deepEqual(claude.parseEvent({ event, data: block }), { text: answer, appendText: true });
    assert.ok(claude.parseEvent({ event, data: { type: "message_stop" } }).done);
    assert.ok(claude.parseEvent({ event, data: { type: "error" } }).error);
    assert.ok(openai.parseEvent({ event, data: { type: "response.incomplete" } }).incomplete);
    assert.ok(openai.parseEvent({ event, data: { type: "response.completed", response: { error: { message: "hidden" } } } }).error);
  }
});
