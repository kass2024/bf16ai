# Bf16Tech Studio (Windows desktop app)

Bf16Tech Studio is the Windows desktop client for `https://bf16.tech`. It combines an editor, folder workspace browser, AI chat, and an embedded PowerShell terminal in one application.

## Implemented in this build

- Account login with Bf16Tech/New API username or email + password, or direct API key login.
- Persistent login across app restarts: access token, rotating refresh cookie/session id, active API key and workspace path are stored encrypted with Electron `safeStorage`; the app silently refreshes the access token and keeps the user signed in until explicit sign-out or app-data deletion.
- AI modes: **Ask** (answers only), **Plan** (read-only inspection returning an implementation plan), and **Agent** (multi-step workspace tools). Agent tools: `list_directory`, `read_file`, `search_workspace`, `write_file`, `replace_in_file`, `create_directory`, `move_file`, `delete_file`, `git_status`, `git_diff`, and `run_powershell`; reads run automatically, while writes, edits, moves, deletes and PowerShell commands require explicit approval dialogs.
- Agent step cards show step number, arguments, real tool output, status and duration. Streaming tool-call accumulation handles providers that omit `index` on argument fragments.
- Workspace empty-state detection and warning banner; `--workspace=<path>` CLI option; agent system prompt includes workspace root and top-level entries.
- Git sidebar panel: branch/upstream/ahead/behind status, changed files, diff viewer and commit-all action.
- File operations: new file, new folder, rename, delete, refresh, search.
- Chat history persists locally per app profile (`localStorage`).
- API key management: list existing keys, create a desktop key, reveal/use an existing key, or paste a key.
- Streaming AI chat through `https://bf16.tech/v1/chat/completions`, with model selector populated from the Bf16Tech catalog and filtered by the active key's model limits.
- Standard and Uncensored access modes when available to the key.
- Workspace folder picker, lazy file tree, Open/New File, file search across workspace contents, Monaco editor, Save (`Ctrl+S`), language detection by extension, and large/binary file protection.
- Embedded PowerShell terminal using `node-pty` with auto-detection of PowerShell 7 (`pwsh.exe`) then Windows PowerShell 5.1 (`powershell.exe`), plus a fallback pipe-based PowerShell runner if the native PTY cannot load.
- Current-file context option and temperature control for AI chat.
- Windows packaging via electron-builder.

## Development

```powershell
cd desktop
npm.cmd install
npm.cmd run dev
```

Note: on this machine `npm.ps1` is blocked by PowerShell execution policy, so use `npm.cmd` or run from cmd/PowerShell with `cmd /c npm ...`.

## Production build / packaging

```powershell
cd desktop
npm.cmd run build
npm.cmd run pack
```

`npm.cmd run pack` creates `release/win-unpacked/Bf16Tech Studio.exe`. Installer/portable targets:

```powershell
npm.cmd run dist
```

The app uses `build/icon.ico` (yellow rounded square with the black Bf16Tech mark).

## Security model

- Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, and a strict CSP.
- All HTTP requests to Bf16Tech are made from the Electron main process, never directly from the renderer.
- Workspace file operations are restricted to the selected workspace root; path traversal outside the root is rejected.
- Passwords are never persisted. Session tokens/API keys are stored via Electron `safeStorage` when OS encryption is available.
- External links open in the system browser and permission requests are denied by default.

## Engineering documents

- `ARCHITECTURE.md` — current modules, agent execution flow, workspace boundary and target architecture.
- `IMPLEMENTATION_PLAN.md` — phased roadmap (Phases 1–8).
- `FEATURE_MATRIX.md` — honest requirement-by-requirement implementation status.
- `SECURITY.md` — current controls and remaining hardening work.
- `TESTING.md` — build/E2E verification and test gaps.
- `CHANGELOG.md` — changes.

## Production notes

- Code signing is not configured in this repository. Configure a Windows code-signing certificate in electron-builder before external distribution.
- Auto-update/telemetry, multi-root workspaces, full menus/command palette, LSP/DAP, MCP, granular git staging/merge UI, checkpoints and enterprise policy controls are tracked as pending in `FEATURE_MATRIX.md`.

## Agent workspace

Drag the divider to resize the pane, or choose **Expand** for a full-height chat beside the explorer. **New agent** opens a separate conversation with its own draft and activity. Steps show command output and code previews with copy buttons. Studio bundles the editor and its workers for offline file editing.

As the agent writes or edits files, Studio broadcasts the change and refreshes or opens the file live in Monaco (configurable under **Follow agent file edits live in the editor**). Long runs show live throttled command output, fold large code blocks behind a line limit, and keep the timeline responsive by rendering the newest items first.


### Images and attachments

Paste a screenshot into the message box, drop files on the agent pane, or select **Attach files**. A message can include up to five files, up to 20 MB each. Studio shows the file type and whether it prepared the text, an excerpt, a visual preview, or file details only. Attachment contents are kept in memory for follow-up questions in the same open chat. Saved history keeps filenames and attachment labels.

Studio reads text and source files, PDF, DOCX, XLSX, PPTX, and OpenDocument files. For a scanned PDF with no extracted text, it prepares a visual preview of the first page. A vision-capable route in the selected access mode receives image data. For a text-only route, Studio tries Windows OCR using installed recognition languages. Unsupported binaries and media are identified where possible and supplied as metadata. Studio never runs an attached program.


### Run a local project

Open the project root and choose **Run project** from the toolbar or Run menu (or let the agent call its `run_project` tool). Studio recognizes Laravel, Vite and plain static sites with `index.html`, checks loopback health, and only then opens the preview. Verified services already running on localhost can be reused. **Preview in Studio** opens an in-app preview window; **Open in browser** opens the same local URL in the system browser. Automatic preview opening can be toggled in Studio Settings. **Stop project** shuts down only the processes started by Studio.

For a failed or interrupted chat, **Resume** reuses the tool results retained in the current Studio session. Individual tool cards preserve the command and exit details so an application error can be investigated independently of the chat connection.
