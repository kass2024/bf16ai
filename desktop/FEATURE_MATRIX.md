# Bf16Tech Studio Feature Matrix

Status values: **Implemented**, **Partial**, **Pending**, **Blocked**. This matrix tracks the full professional IDE specification without overstating completeness.

| Spec area | Status | Notes |
| --- | --- | --- |
| 1. Objective / preserve auth & billing | Implemented | Existing Bf16Tech login, API-key flow, model filtering and billing UI preserved |
| 2. Professional UI shell | Partial | Native menu bar, command palette, dark/light theme setting, editor font size/word wrap, Zen/chat-hidden/fullscreen, top bar, explorer, editor, terminal, AI panel, status bar, toasts. Pending activity bar, resizable panels, persistent layout, notification center |
| 3. Application menus | Partial | Native File/Edit/Selection/View/Go/Run/Terminal/AI/Git/Window/Help menus with submenus. Core commands wired to real actions (file ops, Monaco, navigation, Git, AI prompts, run, window/help, settings); advanced items such as DAP debugging, agent manager, MCP, extensions, tasks, provider manager remain visibly pending/disabled |
| 4. Multi-root workspaces | Partial | Open/Add/Remove/Rename folder roots in one window, multi-root explorer, search across all roots, `.bf16-workspace`/`.code-workspace` open/save, restore roots, CLI multiple `--workspace`. Pending reorder/drag-drop, per-root Git/task UI, independent env, selected-root AI scope |
| 5. Advanced file explorer | Partial | Multi-root lazy tree, create/rename/delete, search across roots, refresh, Git panel, right-click menu (Copy Path, Copy Relative Path, Reveal, Open in Terminal, New File/Folder, Rename, Delete, Refresh, AI Explain). Pending drag/drop, cut/copy/paste/duplicate, bookmarks, watcher, virtual scrolling |
| 6. Professional editor | Partial | Monaco tabs, syntax highlighting, save, dirty state, language detection, large/binary guards. Pending splits/groups, preview/pin tabs, find/replace/regex, go-to-definition, LSP, diff editor, markdown/image preview, formatting |
| 7. Advanced terminal | Partial | Real node-pty PowerShell with fallback, multiple terminal sessions internally. Pending terminal tabs/selector UI, shell profiles, splits, search/history, per-root cwd, AI terminal tools |
| 8. AI assistant/agent modes | Partial | Ask, Plan (read-only), Agent modes; streaming, reasoning, tokens, tool step cards, abort. Pending custom agents, edit-diff UI, review/debug dedicated modes |
| 9. Agent execution engine | Partial | Streaming tool-calls fixed for providers omitting `index`; 60-round loop, auto-continue until `[[TASK_COMPLETE]]` (20-continuation safety cap), Continue button, approvals, duplicate-failure guard, abort, real results, 11 tools. Pending persistent task state across restart, cost budgets, checkpoints, MCP tools |
| 10. Multi-agent management | Pending | Planned with isolated worktrees and per-agent sessions/cost |
| 11. Professional AI chat | Partial | History in localStorage, model selector, streaming stop/clear, context current file, usage, current-stage bar, Markdown rendering (headings/lists/tables/syntax-colored code blocks with line numbers + copy), grouped single Agent activity panel, final answer below, inline approval cards, auto-allowed PowerShell (settings toggle). Pending searchable/rename/export conversations, attachments, mentions, regenerate/edit, cost/duration |
| 12. Inline AI editing | Pending | Ghost text/completion/selection actions planned |
| 13. Codebase indexing | Pending | Basic text search only; incremental index and ranking planned |
| 14. Providers | Partial | Bf16Tech catalog/key limits + OpenAI-compatible gateway. Pending arbitrary providers (OpenAI, Anthropic, Gemini, Ollama, LM Studio), discovery/testing/fallback/capabilities |
| 15. Billing/provider errors | Partial | Upstream balance guard and distinct error messages exist server-side; app preserves conversation and shows errors. Pending model fallback UI and retry classification |
| 16. Git/source control | Partial | Single-repo status/diff/commit-all + git tools for agent. Pending stage/unstage, branch/merge/rebase/stash, history/blame, conflicts, worktrees |
| 17. Change review/checkpoints | Pending | Agent changes are direct with approval; diff review/checkpoint rollback planned |
| 18. Debugging/testing | Pending | DAP/test explorer planned |
| 19. Search & command palette | Partial | Workspace search across roots; native `Ctrl+Shift+P` command palette with fuzzy substring filtering over implemented commands. Quick-open uses path prompt; options/replace previews pending |
| 20. MCP | Pending | No mock MCP; planned trusted server manager and permissioned tools |
| 21. Rules/skills/workflows | Pending | Planned AGENTS.md / `.bf16/` support |
| 22. Extensions | Pending | Planned documented API + manager; no claim of VS Code compatibility |
| 23. Developer tools | Pending | JSON/Markdown/REST/DB/SQL/process/ports/tasks/TODO planned |
| 24. Permissions/security | Partial | Workspace path enforcement, auto-approved routine workspace writes/edits/moves + auto-allowed PowerShell, inline top-level Allow/Deny cards for deletes or when auto-approve is disabled, safeStorage, context isolation, CSP. Pending trust modes, audit log, symlink checks, network policy, secret redaction |
| 25. Settings | Partial | Preferences dialog with theme, editor font size, word wrap, auto-save persisted in localStorage. Pending full searchable user/workspace categories, JSON import/export |
| 26. Status bar | Partial | Workspace roots, language/dirty, balance, terminal toggle, API base. Pending Git branch/sync, line/col, encoding/EOL, model, agent status, indexing, notifications |
| 27. Architecture | Partial | See `ARCHITECTURE.md`; modular services planned |
| 28. Performance/reliability | Partial | Bounded search, large-file guards, cancellation. Pending virtualization, index, crash recovery, logs |
| 29. Packaging/distribution | Partial | Windows NSIS/portable/unpacked builds, icon, version; no signing/auto-update/macOS/Linux yet |
| 30. Testing/QA | Partial | Build + real-provider packaged E2E for login and agent tools; automated unit/integration suites pending |
| 31. Phased delivery | Implemented | Phases documented in `IMPLEMENTATION_PLAN.md` |
| 32. Acceptance criteria | Partial | Several satisfied (real terminals/files/agent tools/workspace state); multi-root, menus, review, LSP, tests pending |
