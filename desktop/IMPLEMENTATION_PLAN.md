# Bf16Tech Studio Implementation Plan

## Phase 1 — Repository audit (completed initial pass)

- Audited existing Electron/React/TypeScript app under `desktop/`.
- Identified critical agent bug: streaming tool-call fragments without `index` were assigned separate indices, producing empty `run_powershell` arguments (`command is required`).
- Identified empty-workspace UX gap: agents could loop on tools when the open folder was empty.
- Identified missing capabilities: multi-root workspaces, command/menu registry, LSP/DAP, multi-agent orchestration, checkpoints, MCP, settings UI, tests, indexing.

## Phase 2 — IDE foundation (in progress)

Implemented now:
- Workspace empty-state detection and prominent Open Folder warning in the chat panel.
- Workspace root/top-level entries injected into agent system prompt.
- CLI `--workspace=<path>` and `workspace:set` IPC support.
- Agent step cards with arguments, actual output, status and duration.
- Ask / Plan / Agent mode selector (Plan is read-only; Agent requires workspace).

Next:
- Command registry shared by menus, context menus, keybindings and command palette.
- Application menu bar and full keyboard shortcut table.
- Multi-root workspaces (`.bf16-workspace` / `.code-workspace`), recent workspaces and portable workspace state.
- Resizable/collapsible panels, Zen/full-screen modes, light/dark theme and font settings persistence.
- Explorer drag/drop, move/copy/duplicate, bookmarks, file watcher and context menus.

## Phase 3 — Editor and terminal (partially implemented)

Current: Monaco tabs, save, language detection, basic search; real node-pty PowerShell terminal.
Next: editor groups/splits, tab pin/preview/reopen, find/replace/regex, formatting, diff editor, Markdown/image preview, LSP client; multi-terminal tabs/splits with mandatory workspace root + cwd + shell selector, shell profiles (PowerShell 7/5.1, cmd, Git Bash, WSL), terminal search/history and AI terminal tools.

## Phase 4 — AI agent engine (partially implemented)

Completed: typed tool registry (list/read/search/write/replace/create-dir/move/delete/git-status/git-diff/powershell), streaming tool-call parsing fix, approval mode, 12-step loop, abort, duplicate-failure guard, real step display, Ask/Plan/Agent modes, provider errors preserved.
Next: structured tool calling normalization, task persistence/resume, pause/resume, token/cost budgets, checkpoints/diff review, custom agents/multi-agent orchestration/worktrees, model/provider abstraction (OpenAI-compatible, Anthropic, Gemini, Ollama, LM Studio), capabilities detection/fallback.

## Phase 5 — Context intelligence (pending)
Incremental workspace index, `.bf16ignore`/gitignore exclusions, symbol extraction, context ranking/compression, `@file/@folder/@workspace/@git/@problems` mentions, inline ghost-text completion with debounce/cancellation, AGENTS.md and `.bf16/rules|skills|workflows`.

## Phase 6 — Source control and review (partial)
Current: status/diff/commit-all for single root. Next: multi-repo Git, stage/unstage per file, branches/merge/rebase/stash/remotes/history/blame, AI commit messages, agent checkpoints and per-file/hunk accept/reject with external-change detection.

## Phase 7 — Developer tools (pending)
Debug Adapter Protocol, test explorer (pytest/Jest/Vitest), task runner, MCP client, extension API/manager, JSON/Markdown/REST/DB/SQL tools, port/process manager, TODO/problems/output panels.

## Phase 8 — Production readiness (partial)
Current: Windows NSIS + portable builds, safeStorage, context isolation, approval gates, path boundary; no code signing yet.
Next: comprehensive unit/integration/E2E suites, mocked AI providers, crash recovery, structured logs, auto-update, signing, macOS/Linux builds, documentation and security audit.

## Working rules
- Do not add placeholder/fake controls; every shipped menu/button must execute a real command.
- Verify each phase with typecheck/build and focused E2E tests.
- Record real status in `FEATURE_MATRIX.md` and update `CHANGELOG.md`.
