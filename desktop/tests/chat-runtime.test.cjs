const assert = require("node:assert/strict");
const { test } = require("node:test");
const { availableTiers, checkpointContext, classifyChatFailure, compactAgentContext, createModelRedactor, gatewayFailure, tierModels, toolCallId } = require("../dist-electron/chatRuntime");
const { attachmentMessage, validateAttachments, visionCapable } = require("../dist-electron/attachmentContext");
const { runProcess } = require("../dist-electron/processRunner");
const { displayWorkspacePath, parseToolArguments, resolveWorkspacePath } = require("../dist-electron/agentSupport");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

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
  assert.equal(messages[2].role, "system");
  assert.match(messages[2].content, /Earlier activity in this project/);
  for (let index = 3; index < messages.length; index += 2) {
    assert.equal(messages[index].tool_calls[0].id, messages[index + 1].tool_call_id);
  }
});

test("follow-up messages keep tool activity from the same chat and project", () => {
  const { canReuseConversation, continueConversation, projectIdentity } = require("../dist-electron/conversationMemory");
  const saved = {
    chatId: "chat-1",
    project: projectIdentity(["C:\\Projects\\Shop"]),
    mode: "agent",
    tier: "standard",
    model: "route",
    userId: 7,
    keyId: 3,
    baseLength: 2,
    updatedAt: 1,
    messages: [
      { role: "system", content: "old instructions" },
      { role: "user", content: "Add checkout" },
      { role: "assistant", content: null, tool_calls: [{ id: "edit", type: "function", function: { name: "write_file", arguments: "{\"path\":\"checkout.ts\"}" } }] },
      { role: "tool", tool_call_id: "edit", content: "{\"ok\":true}" },
      { role: "assistant", content: "Checkout was added." },
    ],
  };
  assert.equal(canReuseConversation(saved, { chatId: "chat-1", project: projectIdentity(["c:\\projects\\shop\\"]), tier: "standard", userId: 7, keyId: 3 }), true);
  assert.equal(canReuseConversation(saved, { chatId: "chat-2", project: saved.project, tier: "standard", userId: 7, keyId: 3 }), false);
  assert.equal(canReuseConversation(saved, { chatId: "chat-1", project: projectIdentity(["C:\\Projects\\Other"]), tier: "standard", userId: 7, keyId: 3 }), false);
  const next = continueConversation(saved.messages, [
    { role: "system", content: "current instructions" },
    { role: "user", content: "Add checkout" },
    { role: "assistant", content: "Checkout was added." },
    { role: "user", content: "Now validate the total" },
  ], "Continue the same project.");
  assert.equal(next[0].content, "current instructions");
  assert(next.some((message) => message.tool_call_id === "edit"));
  assert.match(next.at(-1).content, /Now validate the total/);
  assert.match(next.at(-1).content, /Continue the same project/);
});

test("workspace paths resolve across open folders and truncated tool JSON is rejected for writes", () => {
  const primary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-primary-"));
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "studio-rect-"));
  try {
    fs.writeFileSync(path.join(project, "README.md"), "# Student Registration\n");
    fs.mkdirSync(path.join(project, "frontend", "src"), { recursive: true });
    const roots = [
      { path: primary, name: "mis.ccnparrotcanada.com" },
      { path: project, name: "Rect test" },
    ];
    assert.equal(resolveWorkspacePath("Rect test", roots, primary), path.resolve(project));
    assert.equal(resolveWorkspacePath("README.md", roots, primary), path.join(project, "README.md"));
    assert.equal(resolveWorkspacePath(path.join(primary, "Rect test", "README.md"), roots, primary), path.join(project, "README.md"));
    assert.equal(resolveWorkspacePath("frontend/src/styles.css", roots, primary), path.join(project, "frontend", "src", "styles.css"));
    assert.equal(displayWorkspacePath(path.join(project, "README.md"), roots, primary), path.join(project, "README.md"));
    assert.equal(displayWorkspacePath(path.join(primary, "index.php"), roots, primary), "index.php");
    const complete = parseToolArguments('{"path":"README.md","content":"ok"}');
    assert.equal(complete.truncated, false);
    assert.equal(complete.value.content, "ok");
    const truncated = parseToolArguments('{"path":"styles.css","content":"@import \'tailwindcss\';\\n');
    assert.equal(truncated.truncated, true);
    assert.equal(truncated.value.path, "styles.css");
  } finally {
    fs.rmSync(primary, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test("gateway diagnostics separate an accepted key from a later service failure", () => {
  assert.equal(classifyChatFailure(gatewayFailure(401, "", true)).reason, "access");
  const gateway = classifyChatFailure(gatewayFailure(502, "private-provider internal name"));
  assert.equal(gateway.reason, "gateway");
  assert.match(gateway.message, /HTTP 502/);
  assert.doesNotMatch(gateway.message, /API key|private-provider/);
  assert.equal(gatewayFailure(400, "prompt is too large").reason, "context-limit");
  assert.equal(classifyChatFailure(new TypeError("fetch failed")).reason, "connection");
});

test("resume preserves completed tool results and removes calls interrupted before execution", () => {
  const original = [{ role: "system", content: "settings" }, { role: "user", content: "run project" }];
  const calls = [{ id: "done" }, { id: "pending" }];
  const result = { role: "tool", tool_call_id: "done", content: "failed with PHP parse error" };
  const saved = checkpointContext([...original, { role: "assistant", tool_calls: calls }, result], 2);
  assert.deepEqual(saved, [...original, { role: "assistant", tool_calls: [calls[0]] }, result]);
  assert.deepEqual(checkpointContext([...original, { role: "assistant", tool_calls: calls }], 2), original);
});

test("gateway tool IDs stay valid, and a large current batch fits without losing result pairs", () => {
  const seen = new Set();
  assert.equal(toolCallId("keep_this", 0, "request-id", seen), "keep_this");
  assert.match(toolCallId("tool.read:4", 1, "request-id", seen), /^[A-Za-z0-9_-]+$/);
  assert.notEqual(toolCallId("keep_this", 2, "request-id", seen), "keep_this");
  const messages = [{ role: "user", content: "current request" },
    { role: "assistant", tool_calls: [{ id: "large" }] },
    { role: "tool", tool_call_id: "large", content: "a".repeat(10_000) }];
  compactAgentContext(messages, 1, 2500);
  assert.equal(messages[2].tool_call_id, "large");
  assert.equal(JSON.parse(messages[2].content).truncated, true);
});

test("Run Project starts and stops its own local server", async () => {
  const { ProjectRunner } = require("../dist-electron/projectRunner");
  const fs = require("node:fs/promises");
  const http = require("node:http");
  const path = require("node:path");
  const temporary = await fs.realpath(require("node:os").tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "studio-launch-test-"));
  const reserve = http.createServer();
  await new Promise((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const port = reserve.address().port;
  await new Promise((resolve) => reserve.close(resolve));
  const launcher = new ProjectRunner(8000, port);
  try {
    const entry = path.join(root, "node_modules", "vite", "bin");
    await fs.mkdir(entry, { recursive: true });
    await fs.writeFile(path.join(root, "package.json"), JSON.stringify({ devDependencies: { vite: "*" } }));
    await fs.writeFile(path.join(root, "index.html"), "<title>Workspace fixture</title>");
    await fs.writeFile(path.join(entry, "vite.js"), [
      "const http = require('node:http');",
      "const port = Number(process.argv[process.argv.indexOf('--port') + 1]);",
      "http.createServer((_request, response) => response.end('workspace fixture')).listen(port, '127.0.0.1');",
    ].join("\n"));
    const state = await launcher.run(root, () => {}, () => {});
    assert.equal(state.phase, "ready", state.message);
    assert.equal(await (await fetch(state.url)).text(), "workspace fixture");
    assert.equal(launcher.stop(root).phase, "stopped");
    await new Promise((resolve) => setTimeout(resolve, 300));
    await assert.rejects(fetch(state.url, { signal: AbortSignal.timeout(1200) }));
  } finally {
    launcher.stop(root);
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("Run Project serves a static HTML web app for preview", async () => {
  const { ProjectRunner } = require("../dist-electron/projectRunner");
  const fs = require("node:fs/promises");
  const path = require("node:path");
  const temporary = await fs.realpath(require("node:os").tmpdir());
  const root = await fs.mkdtemp(path.join(temporary, "studio-static-test-"));
  const launcher = new ProjectRunner(8000, 5193);
  try {
    await fs.writeFile(path.join(root, "index.html"), "<!doctype html><title>Static preview</title><h1>Hello from Studio</h1>");
    await fs.mkdir(path.join(root, "assets"));
    await fs.writeFile(path.join(root, "assets", "app.css"), "body { color: red; }");
    const state = await launcher.run(root, () => {}, () => {});
    assert.equal(state.phase, "ready", state.message);
    assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const html = await (await fetch(state.url)).text();
    assert.match(html, /Hello from Studio/);
    const css = await fetch(state.url + "/assets/app.css");
    assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
    assert.match(await css.text(), /color: red/);
    const traversal = await fetch(state.url + "/..%2f..%2fpackage.json");
    assert.ok([403, 404].includes(traversal.status));
    assert.equal(launcher.stop(root).phase, "stopped");
  } finally {
    launcher.stop(root);
    assert.equal(path.dirname(await fs.realpath(root)), temporary);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
