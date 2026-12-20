# Bf16Tech Studio Testing

## Build and type checks

```powershell
cd desktop
npm.cmd test
npm.cmd run build
npm.cmd run pack
npm.cmd run dist
```

`npm.cmd run build` runs TypeScript compilation for main/preload and the Vite renderer build.

## Studio 0.1.3 verification

Rect test served its Laravel health and API routes over IPv4 loopback and the Vite frontend over IPv6 loopback. The Laravel PHPUnit suite ran with SQLite in memory and passed 18 tests with 112 assertions. Studio's launcher verified the frontend and its API proxy without stopping the existing services or modifying student records. The Vite production build also passed in temporary output.

A Windows Electron smoke test exercised the actual project with a mocked chat API. It verified literal PHP arguments, one failing PHP statement followed by HTTP 502, and Resume proceeding through project verification to a final answer without repeating completed commands. A separate launcher test started and stopped a fixture process on localhost.

## Studio 0.1.2 verification

An isolated Windows Electron test pasted a screenshot, attached PDF, DOCX, XLSX and executable fixtures, and verified file-type detection. The test checked image routing, local Windows OCR, attachment follow-up context, progress scrolling, and read-result reuse. The API responses were mocked. No billable calls were used.

## Studio 0.1.1 verification

An isolated Windows Electron run used fixture API responses and a temporary workspace. It rendered a PHP file in the bundled editor, resized and expanded the chat pane, routed two independent conversations, displayed generated code and tool results, hid private model metadata, stopped a stalled stream, and recovered from a timed-out PowerShell command. No provider or payment requests were needed for these checks.

## Existing verification

- Packaged Windows E2E: account login, session/API-key persistence across restart, sign-out clearing, model filtering by key limits, key creation/reveal, chat completion and terminal initialization.
- Real-provider packaged Agent E2E (via a temporary restricted customer key, workspace `desktop/`): agent listed the workspace root, read `package.json` with correct arguments, produced a project summary, and had zero failed tool calls. Temporary key was revoked after the test.
- Real-provider packaged **two-turn** Agent E2E: turn 1 read `package.json`; turn 2 sent a follow-up in the same conversation and listed 20 top-level entries without any `tool_call_id` error, failed step or chat error. Temporary key was revoked.
- Packaged menu/multi-root smoke E2E: launched with two `--workspace` arguments, verified both roots rendered (`desktop + flashapi`, 2 root rows), opened the command palette with `Ctrl+Shift+P`, toggled AI chat off/on via palette command, switched to Ask mode and opened Studio Settings.
- Packaged inline-approval/UI E2E: verified workspace-root right-click menu (10 actions, Copy Path notice), agent PowerShell approval card appeared with command detail, clicking Allow executed `Write-Output 'approval-ok'` successfully, final answer rendered markdown heading/bullets and was positioned below the agent step/approval cards. Temporary key revoked.
- Packaged smart-UI/crash-log smoke: verified 5 chat suggestion chips, workspace tree expansion (21 rows), opening `package.json` with breadcrumb `desktop › package.json`, status bar cursor/mode, and creation of `logs/studio.log` with startup/renderer events.
- Packaged auto-allow/grouped-activity E2E: PowerShell `Write-Output 'auto-ok'` executed with 0 approval cards, tool steps grouped into one collapsed `Agent activity · 1 step · completed` panel, final Markdown answer below it, and syntax-colored code tokens/line numbers rendered.
- Power Chat auto-continue implementation: build/typecheck passes; mocked-provider automated coverage of continuation/safety-limit behavior is still pending (to avoid uncontrolled billable loops during development).
- Packaged write-approval E2E: default auto-approve created `auto-created.txt` with 0 approval cards; after disabling auto-approve, `manual-created.txt` triggered a top-level pending approval card with visible Allow/Deny buttons inside a collapsed-off activity panel, Allow created the file with exact content, and task completed.
- Streaming parser regression reproduced and fixed: providers that omit `index` on tool-call argument fragments previously produced empty arguments (`run_powershell` → `command is required`); fragments now attach to the active tool call.
- Health/build verification: Electron builder produced unpacked executable, NSIS installer and portable executable.

## Automated test gaps (planned)

- Unit tests for path validation, workspace CLI resolution, tool argument validation, streaming tool-call accumulator, duplicate guard and session persistence.
- Mocked-provider agent tests covering multi-step reads/writes, approval denied, tool timeout, abort, plan-mode read-only enforcement and error recovery.
- Multi-root workspace, terminal lifecycle, Git stage/branch/worktree, settings persistence, checkpoints and packaging verification suites.

## Manual smoke checklist

1. Launch app, sign in with account or API key.
2. Open a non-empty folder; confirm top bar + status bar show the real path.
3. Ask a question in Ask mode — no tool calls.
4. Switch to Plan mode — only read-only tools invoked; plan returned with no file changes.
5. Switch to Agent mode — request a small file read/analysis; expand step cards to verify real arguments/results.
6. Test write/edit/command approval and deny paths.
7. Open an empty folder — warning banner appears and agent is told the workspace is empty.
8. Restart app — session, API key and workspace restore.
