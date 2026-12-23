# Changelog

## 0.1.7

- Agent file tools resolve paths across every open workspace folder, including a folder name such as Rect test, instead of looking only under the first folder.
- File writes can use a larger response, and a write whose arguments were cut off is rejected instead of saving a partial file.
- Temporary chat-gateway interruptions are retried, and an interrupted coding run continues from the saved project activity.

## 0.1.6

- Fixed direct API-key access by reusing the same key binding across model loading and chat rounds, so a valid connected key loads its access modes and starts chat reliably.
- Chat follows the first available access mode when the selector has not finished loading, with clearer load errors.
- Edit any previous user message to branch the chat from that point; the conversation memory for the chat is reset for the edited branch.
- Close individual agent chats from the session list, including clearing that chat's saved conversation memory and stopping its active request.

## 0.1.5

- Conversation continuity: follow-up messages in the same chat and project reuse prior tool calls, file changes, command results and answers. Memory is encrypted locally, survives restarts, stays isolated per chat/project/account/key, and is cleared when a chat is cleared.
- Compaction now keeps a summary of earlier requests, answers and actions when old tool rounds are shortened.
- Faster agent rounds: read-only tool batches run in parallel, key ownership verification is cached for up to 60 seconds within a request, model rounds can run up to 5 minutes and requests up to 45 minutes.
- Direct API-key sign-in and pasted-key setup, interactive timeline with diff cards, command cards, exploration groups, reasoning/thinking blocks, elapsed work status, changed-files review and jump-to-latest.

## 0.1.4

- Fixed renderer crashes and freezes from unbounded streaming output, large chat history rendering, repeated localStorage writes and missing render error boundaries.
- Chat now always releases after abort, timeout, renderer reload or crash; pending approvals expire after three minutes and stale agent runs are stopped.
- Agent runs stop cleanly on repeated identical tool batches and repeated tool failures, and return a resumable paused state instead of looping.
- Live code follow: when the agent writes or edits a file, Studio refreshes or opens it in Monaco immediately.
- Web preview: Run Project now also serves static index.html sites, starts Vite/Node reliably in packaged builds, opens an in-app preview window automatically, and adds Preview in Studio and Open in browser actions.
- Large code and tool output render incrementally with a line cap, and old timeline items are folded behind a Show older control.

## 0.1.3

- Run Project starts or verifies Laravel and Vite locally, including development servers bound to IPv6 loopback.
- Resume retains completed tool results after a gateway interruption. Studio reports the HTTP failure separately from a command failure.
- PHP and Node can receive literal arguments without going through PowerShell quoting.
- Long agent runs normalize provider tool IDs and keep complete tool exchanges within the chat context budget.

## 0.1.2

- Chat follows the latest step, command output, and response as the timeline changes.
- Paste an image, drop files into the agent pane, or choose **Attach files**. Studio extracts local document text, routes images to a compatible model when the key allows it, and uses Windows OCR for text-only modes.
- Long runs retain new results within the request limits, reuse repeated read-only actions, and pause when the agent keeps repeating the same reads.
- Windows release includes the Setup installer, Portable executable, and unpacked application.

## 0.1.1

- Resizable Agent workspace with separate conversations, chronological steps, expandable code and command output, and live progress.
- Standard and Uncensored access modes based on the active API key. Raw route identifiers stay in the Electron main process.
- Local Monaco assets and explicit editor layout fix files that stalled or displayed a blank viewport.
- Shell and stream timeouts, reliable cancellation, and bounded continuation release the composer after a failed or interrupted run.


## Unreleased — Professional IDE rebuild foundation

### Fixed — Approval buttons + auto-approve routine workspace changes
- Fixed hidden approval buttons: pending approval cards are now rendered at top level, never inside a collapsed Agent activity panel, so Allow/Deny are always visible while waiting.
- Routine workspace file writes, edits, directory creation and moves are auto-approved by default (settings toggle: “Auto-approve workspace file writes/edits/moves”); PowerShell remains auto-allowed; file/folder deletion still requires explicit approval. Turning auto-approve off shows working inline Allow/Deny cards.

### Added — Power Chat auto-continue
- Agent mode now runs up to 60 tool rounds and auto-continues when the model stops before marking the task complete (`[[TASK_COMPLETE]]`), with a safety cap of 20 auto-continuations.
- System prompt requires continuing through implementation, migrations, builds, tests and verification; only a truly completed product ends with the hidden completion marker.
- Chat header has a **Continue** button (resume after Stop/safety limit), a live elapsed timer in the stage bar, an **Auto-continue** toggle in the composer and Studio Settings, and 8192 max output tokens.

### Added — Auto-allow PowerShell, unified agent activity, colored code blocks
- PowerShell agent commands are auto-allowed by default (configurable in Studio Settings → Auto-allow PowerShell commands); file writes/edits/moves/deletes still use inline Allow/Deny cards.
- Tool steps and approvals for a turn are grouped into one collapsible **Agent activity** panel; the final answer renders below it in a single clean chat flow.
- Markdown fenced code blocks now have Cursor-style syntax colors (keywords, strings, numbers, comments, functions, types, properties) plus line numbers and Copy.

### Added — Crash hardening, logging, smart workspace UI
- Main-process crash hardening: `uncaughtException`/`unhandledRejection` are logged instead of terminating; renderer crashes are logged, pending approvals denied, and the renderer is auto-reloaded up to twice per minute; child-process crashes are logged; terminal PTY spawn failures fall back to the pipe shell and shell spawn errors are reported in-terminal instead of crashing.
- Structured logs at `<userData>/logs/studio.log` with 2 MB rotation; renderer error/unhandled-rejection events are forwarded to the main log.
- Smart workspace UI: chat quick-action suggestion chips (Analyze workspace, Explain current file, Find & fix bugs, Generate tests, Review project) that launch the right Ask/Plan/Agent mode immediately; active-file breadcrumbs; live cursor line/column and agent mode in the status bar.

### Added — Inline approvals, markdown responses, stage display, explorer context menu
- Agent write/edit/create/move/delete/PowerShell approvals now appear as inline cards in the AI chat with **Allow** / **Deny** buttons instead of native OS dialogs. Pending approvals are denied automatically on Abort/Stop.
- Chat shows a persistent current-stage bar (Thinking, Running step, Waiting for approval, Writing response, Completed/Stopped).
- Assistant responses render real Markdown (headings, paragraphs, lists, tables, blockquotes, fenced code blocks with copy button, inline code/bold/links), and the final answer is moved below the agent steps/approval cards for its turn.
- Explorer/workspace-root right-click context menu: Open, Copy Path, Copy Relative Path, Reveal in File Explorer, Open in Terminal (real cwd), New File/Folder Here, Rename, Delete, Refresh, AI Explain File.

### Added (Phase 2 increment)
- Native Electron application menu with File, Edit, Selection, View, Go, Run, Terminal, AI, Git, Window and Help menus/submenus. Implemented commands execute real actions; unavailable advanced features are explicitly marked pending/disabled rather than faked.
- Command palette (`Ctrl+Shift+P`) built on the same command dispatcher, plus View/Preferences/Zen/chat-hidden/fullscreen/zoom wiring.
- Multi-root workspace support: Add Folder, Remove Folder, Rename root, restore roots, `.bf16-workspace` / `.code-workspace` open/save, repeated `--workspace` CLI arguments, multi-root explorer trees and search across roots.
- Run Current File (.ps1/.js/.mjs/.cjs/.py/.sh/.cmd/.bat) and Run Tests (npm test or pytest fallback) execute real processes and show output in a run-output panel.
- Git menu actions (init, stage all, unstage all, commit, amend, push, pull, fetch, branch create/switch, merge, rebase, stash/apply, history, remotes) through real Git processes.
- Preferences modal (theme, editor font size, word wrap, auto-save), keyboard shortcuts dialog, simple Emmet expansion, Replace in Files, and light theme variable override.

### Fixed
- **Multi-turn `Each tool message needs a tool_call_id` error:** prior tool-step cards were being re-sent as chat history without their `tool_call_id` (and without the paired assistant `tool_calls`), causing the gateway to reject the next prompt. Renderer history now includes only completed user/assistant text turns; main-process conversation filtering also drops malformed/orphan tool messages, and `tool_call_id` is propagated in tool events. Packaged two-turn Agent E2E passed with unchanged files and zero tool errors.
- **Agent tool calls losing arguments:** Compatible streams can omit `index` on tool-call argument fragments. The accumulator previously created a new unnamed tool call per fragment, dropping `command`/`path`/other arguments and causing `run_powershell → {"error":"command is required."}`. Fragments now attach to the active or matching tool call by id/index; verified with a real packaged-agent run reading files with correct arguments.
- Empty workspace confusion: app now warns when the open folder is empty, offers Open Folder/Choose Folder, and tells the model explicitly that the workspace is empty instead of letting it loop on shell calls.
- Workspace restore only sets the workspace after directory listing succeeds; errors are surfaced.
- Agent loops no longer report a failed save/refresh as success and duplicate failing tool calls are blocked after two attempts.

### Added
- Ask / Plan / Agent mode selector. Plan uses only read-only tools and returns a plan; Agent requires an open workspace.
- Agent step cards showing step number, tool name, arguments, actual result, duration and pass/fail state.
- New real agent tools: `create_directory`, `move_file`, `delete_file`, `git_status`, `git_diff`.
- 12-round agent loop, real tool result confirmation, abort support, system prompt with workspace root and top-level entries.
- CLI `--workspace=<path>` and `workspace:set` IPC.
- Documentation: `ARCHITECTURE.md`, `IMPLEMENTATION_PLAN.md`, `FEATURE_MATRIX.md`, `SECURITY.md`, `TESTING.md`, `CHANGELOG.md`.

### Changed
- Chat payload now sends `mode` and `maxTokens: 4096`.
- Workspace warnings in chat panel for no workspace/empty workspace.

## 0.1.0 — Prior desktop milestones
- Bf16Tech account + API-key login, persistent encrypted session, refresh-token rotation.
- API-key-linked model filtering, key creation/reveal.
- Streaming chat with reasoning/usage, Monaco editor, workspace explorer/search, Git panel, real node-pty PowerShell terminal.
- Windows NSIS installer, portable executable and unpacked build.
