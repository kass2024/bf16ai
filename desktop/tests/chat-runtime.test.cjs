const assert = require("node:assert/strict");
const { test } = require("node:test");
const { availableTiers, createModelRedactor, tierModels } = require("../dist-electron/chatRuntime");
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
