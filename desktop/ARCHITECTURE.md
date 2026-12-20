# Bf16Tech Studio Architecture

## Current stack

- **Runtime:** Electron 45 + Chromium, Windows priority.
- **Renderer:** React 19 + TypeScript + Vite; Monaco Editor; xterm.js.
- **Main process:** TypeScript compiled to `dist-electron/`, Node.js filesystem/process/Git/terminal services, Electron `safeStorage` session persistence.
- **AI transport:** all model HTTP calls go through the main process to `https://bf16.tech` using the active customer API key.
- **Packaging:** electron-builder, NSIS installer + portable executable + unpacked directory.

## Modules (current)

| Module | Location | Responsibility |
| --- | --- | --- |
| Application lifecycle | `electron/main.ts` | Window creation, CLI workspace option, app lifecycle, CSP/window security |
| Authentication | `electron/main.ts`, `src/App.tsx` | Account login, API-key login, refresh-token rotation, encrypted session storage |
| Workspace/file service | `electron/main.ts` | Workspace root selection, path validation, directory listing, read/write/create/rename/delete |
| Terminal service | `electron/main.ts` | `node-pty` PowerShell PTY with spawn fallback |
| Git service | `electron/main.ts` | Single-root status, diff, commit-all |
| Agent tool registry | `electron/main.ts` | Typed tool schemas, approval dialogs, tool execution |
| Agent engine | `electron/main.ts` | Streaming tool-call accumulation, multi-round tool loop, cancellation, duplicate-failure guard |
| UI shell | `src/App.tsx`, `src/styles.css` | Explorer, Monaco tabs, terminal pane, Git panel, AI chat/agent step cards, status bar |
| IPC bridge | `electron/preload.ts` | Context-bridged `window.bf16` API |

## Agent execution flow

1. Renderer builds system prompt with workspace root, top-level entries, mode and active file.
2. Renderer calls `chat:start` with `{model, messages, mode, agent}`.
3. Main process streams OpenAI-compatible `/v1/chat/completions` SSE.
4. Tool-call deltas are accumulated by tool-call index/id; chunks without `index` attach to the active tool call (fixes providers that omit `index` on argument fragments).
5. Tool calls execute in order; read-only tools run automatically, mutating/command tools require native approval.
6. Actual tool outputs are appended as `role:"tool"` messages and shown as agent step cards.
7. Loop continues up to 12 rounds; repeated failing signatures are blocked; abort cancels the active request.
8. Final assistant response and usage are streamed to the renderer.

## Workspace boundary

- Single workspace root in the current release.
- All filesystem tools resolve paths and verify they remain under the workspace root.
- Workspace root is persisted encrypted with the session; `--workspace=<path>` sets it at launch for power users and automated tests.
- Empty workspace roots are surfaced in the UI and in the model system prompt so agents do not hallucinate files or loop on shell commands.

## Target architecture (not yet complete)

See `IMPLEMENTATION_PLAN.md` and `FEATURE_MATRIX.md`. Planned service boundaries include multi-root workspace management, LSP/DAP services, indexing service, MCP client, permission policy service, provider abstraction, extension host, settings/persistence store, update service and test runner.
