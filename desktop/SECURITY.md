# Bf16Tech Studio Security

## Current controls

- Electron renderer uses `contextIsolation: true`, `nodeIntegration: false`, CSP, disabled permission requests and external-window denial.
- Account tokens, refresh token, session id, API key and workspace path are stored with Electron `safeStorage` where available (Windows DPAPI-backed).
- Passwords are never persisted.
- All Bf16Tech HTTP traffic is made from the Electron main process; API keys are not exposed to the renderer DOM.
- Filesystem and agent tools resolve paths and enforce the selected workspace root; traversal outside root is rejected.
- Agent writes, edits, directory creation, moves, deletes and PowerShell commands require a native approval dialog.
- Tool outputs are actual process/filesystem results; failures are returned as errors and repeated failing calls are blocked after two attempts.
- `run_powershell` uses non-interactive PowerShell with a 30s timeout and no `-NoExit`; approval is required before execution.
- Release builds contain no production secrets.

## Known gaps / next work

- Multi-root boundary must be introduced deliberately with per-root scoping and symlink-aware canonical path validation.
- Add explicit workspace trust modes, command allow/deny policies and destructive-operation confirmations.
- Add audit log and redaction for secrets in agent context, tool arguments and diagnostics.
- Add host allowlist/network policy for future arbitrary model providers and MCP servers.
- Add structured local logs without credentials and a diagnostics export command.
- Code signing certificate is required for trusted Windows distribution; self-signed certificates do not remove SmartScreen warnings for customers.
- MCP output, when implemented, must be treated as untrusted and subject to the same permission policy as tool output.
- Renderer `sandbox: false` should be evaluated once native preload dependencies allow enabling it.

## Secret handling

- Never place API keys or tokens in Git, logs, screenshots, agent prompts or tool output.
- The admin operations console returns stored provider keys only to root-authenticated requests over HTTPS with `no-store`; desktop sessions use the customer API key only in the main process.
