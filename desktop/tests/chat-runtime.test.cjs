const assert = require("node:assert/strict");
const { test } = require("node:test");
const { availableTiers, compactAgentContext, createModelRedactor, tierModels } = require("../dist-electron/chatRuntime");
const { attachmentMessage, validateAttachments, visionCapable } = require("../dist-electron/attachmentContext");
const { runProcess } = require("../dist-electron/processRunner");

test("the active key exposes only its available access modes", () => {
  const catalog = [
    { model: "test-standard", category: "standard" },
    { model: "test-private-uncensored", category: "uncensored" },
  ];
  const keyModels = tierModels(["test-private-uncensored"], catalog);
  assert.deepEqual(availableTiers(keyModels), ["uncensored"]);
  assert.deepEqual(keyModels.uncensored, ["test-private-uncensored"]);
  assert.deepEqual(availableTiers(tierModels(["test-uncensored"], [])), ["uncensored"]);
});

test("private model labels stay hidden across stream fragments", () => {
  const redact = createModelRedactor(["ExampleModel Premium 1.0", "vendor/model-pro"]);
  assert.equal(redact("Using ExampleMo", false), "Using ");
  assert.equal(redact("Using ExampleModel Premium 1.0 and vendor/model-pro."), "Using Bf16Tech and Bf16Tech.");
});

test("shell commands return exit status and live output", async () => {
  const chunks = [];
  const result = await runProcess(process.execPath, ["-e", 'console.log("visible"); process.exitCode = 3'], process.cwd(), 3_000,
    { onOutput: (text) => chunks.push(text) });
  assert.equal(result.code, 3);
  assert.match(result.stdout, /visible/);
  assert.match(chunks.join(""), /visible/);
});

test("a shell timeout and user abort resolve pending steps", async () => {
  const script = ["-e", 'setTimeout(() => {}, 20_000)'];
  const timeout = await runProcess(process.execPath, script, process.cwd(), 150);
  assert.equal(timeout.code, null);
  assert.match(timeout.stderr, /timed out/);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const stopped = await runProcess(process.execPath, script, process.cwd(), 3000, { signal: controller.signal });
  assert.equal(stopped.code, null);
  assert.match(stopped.stderr, /stopped/);
});

test("attachments send pixels only on authorized vision routes and fall back to local OCR", async () => {
  const image = "data:image/jpeg;base64," + "A".repeat(32);
  const attachments = validateAttachments([
    { name: "screenshot.jpg", kind: "Image", detail: "80 × 40", size: 20, image },
    { name: "requirements.txt", kind: "Text", detail: "Full text", size: 10, text: "show totals" },
  ]);
  assert(visionCapable({ display_name: "Fixture Vision" }));
  assert(!visionCapable({ display_name: "Fixture Vision", capabilities: { vision: false } }));
  assert.throws(() => validateAttachments([{ ...attachments[0], image: "https://example.test/remote.png" }]));
  assert.throws(() => validateAttachments(new Array(6).fill(attachments[0])));

  const visual = await attachmentMessage("Review these", attachments, true, async () => {
    assert.fail("OCR should not run for an authorized vision route");
  });
  assert.deepEqual(visual.at(-1), { type: "image_url", image_url: { url: image } });
  assert.match(visual[3].text, /show totals/);

  const text = await attachmentMessage("Review these", attachments, false, async () => "Recognized screenshot text");
  assert.match(text, /Local OCR excerpt.*\nRecognized screenshot text/);
  assert(!text.includes(image));
  const unreadable = await attachmentMessage("Review these", attachments, false, async () => "");
  assert.match(unreadable, /did not return readable text/);
});

test("long agent runs drop whole old tool rounds without losing the user's context", () => {
  const messages = [{ role: "system" }, { role: "user" }];
  for (let index = 0; index < 100; index++) {
    messages.push({ role: "assistant", tool_calls: [{ id: String(index) }] });
    messages.push({ role: "tool", tool_call_id: String(index) });
  }
  compactAgentContext(messages, 2);
  assert(messages.length <= 180);
  assert.deepEqual(messages.slice(0, 2), [{ role: "system" }, { role: "user" }]);
  for (let index = 2; index < messages.length; index += 2) {
    assert.equal(messages[index].tool_calls[0].id, messages[index + 1].tool_call_id);
  }
});
