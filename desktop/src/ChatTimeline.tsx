import { memo, useMemo, useState, type ReactNode } from "react";
import MarkdownView, { CodeBlock } from "./MarkdownView";
import { toolLabel } from "./chatSessions";
import type { ChatMessage } from "./types";

type DiffLine = { kind: "add" | "del" | "same" | "meta"; text: string; number?: number };

const EXPLORE_TOOLS = new Set(["list_directory", "read_file", "search_workspace"]);
const EDIT_TOOLS = new Set(["write_file", "replace_in_file"]);
const COMMAND_TOOLS = new Set(["run_powershell", "run_program", "run_project"]);
const CHANGE_TOOLS = new Set(["write_file", "replace_in_file", "create_directory", "move_file", "delete_file"]);

function parseJson(text?: string): any {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function basename(filePath: string) {
  return filePath.split(/[\\/]/).pop() || filePath;
}

function splitLines(text: string) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return seconds + "s";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return minutes + "m" + (rest ? " " + rest + "s" : "");
  const hours = Math.floor(minutes / 60);
  return hours + "h " + (minutes % 60) + "m";
}

export function lineDiff(before: string, after: string): DiffLine[] {
  const left = splitLines(before);
  const right = splitLines(after);
  if (left.length * right.length > 250_000) {
    return [
      ...left.map((text) => ({ kind: "del" as const, text })),
      ...right.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  const table: number[][] = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i][j] = left[i] === right[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      lines.push({ kind: "same", text: left[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: "del", text: left[i++] });
    } else {
      lines.push({ kind: "add", text: right[j++] });
    }
  }
  while (i < left.length) lines.push({ kind: "del", text: left[i++] });
  while (j < right.length) lines.push({ kind: "add", text: right[j++] });
  return lines;
}

function parseUnifiedDiff(text: string): { file: string; lines: DiffLine[] }[] {
  const files: { file: string; lines: DiffLine[] }[] = [];
  let current: { file: string; lines: DiffLine[] } | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const match = / b\/(.+)$/.exec(line);
      current = { file: match?.[1] || line.slice(11), lines: [] };
      files.push(current);
      continue;
    }
    if (line.startsWith("+++ ")) {
      const file = line.slice(4).replace(/^b\//, "");
      if (!current) {
        current = { file: file === "/dev/null" ? "changed file" : file, lines: [] };
        files.push(current);
      } else if (file !== "/dev/null") current.file = file;
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file")) continue;
    if (!current) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      current.lines.push({ kind: "meta", text: line });
      continue;
    }
    if (line.startsWith("+")) current.lines.push({ kind: "add", text: line.slice(1), number: newLine++ });
    else if (line.startsWith("-")) current.lines.push({ kind: "del", text: line.slice(1), number: oldLine++ });
    else if (line.startsWith(" ")) {
      current.lines.push({ kind: "same", text: line.slice(1), number: newLine });
      oldLine++;
      newLine++;
    } else if (line.startsWith("\\")) current.lines.push({ kind: "meta", text: line });
  }
  return files.filter((file) => file.lines.some((line) => line.kind === "add" || line.kind === "del"));
}

function toolArgs(message: ChatMessage) {
  const value = parseJson(message.toolArgs);
  return value && typeof value === "object" ? value : {};
}

function toolTarget(message: ChatMessage) {
  const args = toolArgs(message);
  if (typeof args.path === "string") return args.path;
  if (typeof args.to === "string") return args.to;
  if (typeof args.from === "string") return args.from;
  return "";
}

function outputFailed(message: ChatMessage) {
  if (message.toolStatus === "error") return true;
  const output = parseJson(message.toolOutput);
  return Boolean(output && typeof output === "object" && output.ok === false);
}

export function changedFiles(messages: ChatMessage[]) {
  const files = new Map<string, { path: string; action: string; added: number; removed: number }>();
  for (const message of messages) {
    if (message.role !== "tool" || !CHANGE_TOOLS.has(message.toolName || "") || message.streaming || outputFailed(message) || message.toolStatus !== "ok") continue;
    const args = toolArgs(message);
    const target = toolTarget(message);
    if (!target) continue;
    let added = 0;
    let removed = 0;
    if (message.toolName === "replace_in_file") {
      const diff = lineDiff(String(args.old_text ?? ""), String(args.new_text ?? ""));
      added = diff.filter((line) => line.kind === "add").length;
      removed = diff.filter((line) => line.kind === "del").length;
    } else if (message.toolName === "write_file") {
      added = splitLines(String(args.content ?? "")).length;
    }
    const previous = files.get(target);
    const action = message.toolName === "delete_file" ? "Deleted" : message.toolName === "move_file" ? "Moved" : message.toolName === "create_directory" ? "Created" : "Edited";
    files.set(target, {
      path: target,
      action: previous?.action === "Deleted" && action !== "Deleted" ? action : action,
      added: (previous?.added || 0) + added,
      removed: (previous?.removed || 0) + removed,
    });
  }
  return [...files.values()];
}

function copyText(text: string) {
  void window.bf16?.shell?.copyText?.(text);
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  if (!text.trim()) return null;
  return (
    <button type="button" className="timeline-copy" title={label} onClick={() => {
      copyText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    }}>{copied ? "Copied" : label}</button>
  );
}

function DiffView({ lines, limit = 80 }: { lines: DiffLine[]; limit?: number }) {
  const [all, setAll] = useState(false);
  const visible = all || lines.length <= limit ? lines : lines.slice(0, limit);
  return (
    <div className="diff-view">
      <div className="diff-lines">
        {visible.map((line, index) => (
          <div className={"diff-line " + line.kind} key={index}>
            <span className="diff-number">{line.number ?? ""}</span>
            <span className="diff-sign">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : line.kind === "meta" ? "" : " "}</span>
            <code>{line.text || " "}</code>
          </div>
        ))}
      </div>
      {lines.length > limit && (
        <button type="button" className="diff-more" onClick={() => setAll((value) => !value)}>
          {all ? "Show less" : "Show all " + lines.length + " lines"}
        </button>
      )}
    </div>
  );
}

function DiffCard({ file, lines, onOpen, status, failed }: {
  file: string;
  lines: DiffLine[];
  onOpen?: (path: string) => void;
  status?: string;
  failed?: boolean;
}) {
  const [open, setOpen] = useState(true);
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "del").length;
  return (
    <section className={"diff-card" + (failed ? " failed" : "")}>
      <div className="diff-card-head">
        <button type="button" className="diff-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)} title={open ? "Collapse diff" : "Expand diff"}>{open ? "▾" : "▸"}</button>
        <span className="diff-file-icon" aria-hidden="true">▤</span>
        {onOpen && file && !failed ? (
          <button type="button" className="diff-file-name" title={"Open " + file} onClick={() => onOpen(file)}>{basename(file)}</button>
        ) : <span className="diff-file-name">{basename(file) || "File"}</span>}
        {added > 0 && <span className="diff-added">+{added}</span>}
        {removed > 0 && <span className="diff-removed">−{removed}</span>}
        {status && <span className="diff-status">{status}</span>}
        <span className="diff-path" title={file}>{file}</span>
      </div>
      {open && <DiffView lines={lines} />}
    </section>
  );
}

function previewLanguage(path: string) {
  const ext = path.toLowerCase().split(".").pop() || "";
  const map: Record<string, string> = { ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", json: "json", py: "python", php: "php", css: "css", html: "html", md: "markdown", ps1: "powershell" };
  return map[ext] || "text";
}

function commandText(message: ChatMessage) {
  const args = toolArgs(message);
  if (typeof args.command === "string") return args.command;
  if (typeof args.program === "string") return [args.program, ...(Array.isArray(args.args) ? args.args : [])].join(" ");
  if (message.toolName === "run_project") return "Start project" + (args.path ? " · " + args.path : "");
  return message.toolArgs || "";
}

function commandOutput(message: ChatMessage) {
  const output = parseJson(message.toolOutput);
  if (output && typeof output === "object") {
    if (typeof output.stdout === "string" || typeof output.stderr === "string") {
      const text = [output.stdout?.trimEnd(), output.stderr?.trimEnd()].filter(Boolean).join("\n");
      const code = typeof output.code === "number" ? "\nExit code " + output.code : "";
      return (text || "Command returned no output.") + code;
    }
    if (typeof output.message === "string") return output.message + (output.url ? "\n" + output.url : "");
    if (typeof output.error === "string") return output.error;
  }
  return message.toolOutput || "";
}

function CommandStep({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(Boolean(message.streaming || message.toolStatus === "error"));
  const output = commandOutput(message);
  const status = message.streaming ? "Running" : outputFailed(message) ? "Failed" : message.toolStatus === "stopped" ? "Stopped" : "Completed";
  return (
    <section className={"command-card " + (message.toolStatus || "running")}>
      <button type="button" className="command-card-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span className="command-icon" aria-hidden="true">&gt;_</span>
        <span className="command-title">{message.toolName === "run_project" ? "Project" : "Terminal"}</span>
        <code className="command-preview">{commandText(message)}</code>
        <span className="command-status">{status}{typeof message.toolDurationMs === "number" ? " · " + (message.toolDurationMs / 1000).toFixed(1) + "s" : ""}</span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="command-body">
          <div className="command-line"><span>$</span><code>{commandText(message)}</code><CopyButton text={commandText(message)} /></div>
          {output && <pre className="command-output">{output}</pre>}
          {message.streaming && !output && <div className="command-waiting">Waiting for output…</div>}
        </div>
      )}
    </section>
  );
}

function EditStep({ message, onOpen }: { message: ChatMessage; onOpen: (path: string) => void }) {
  const args = toolArgs(message);
  const file = toolTarget(message);
  const failed = outputFailed(message);
  const lines = message.toolName === "replace_in_file"
    ? lineDiff(String(args.old_text ?? ""), String(args.new_text ?? ""))
    : splitLines(String(args.content ?? "")).map((text) => ({ kind: "add" as const, text }));
  const status = message.streaming ? (message.toolName === "write_file" ? "Writing" : "Editing") : failed ? "Not applied" : message.toolStatus === "stopped" ? "Stopped" : "";
  if (!lines.length && failed) {
    return <GenericStep message={message} />;
  }
  return <DiffCard file={file} lines={lines} onOpen={failed ? undefined : onOpen} status={status} failed={failed} />;
}

function GitDiffStep({ message, onOpen }: { message: ChatMessage; onOpen: (path: string) => void }) {
  const output = parseJson(message.toolOutput);
  const diff = typeof output?.diff === "string" ? output.diff : message.toolOutput || "";
  const files = useMemo(() => parseUnifiedDiff(diff), [diff]);
  if (!files.length) return <GenericStep message={message} />;
  return (
    <div className="diff-group">
      <div className="timeline-label">Reviewed changes · {files.length} {files.length === 1 ? "file" : "files"}</div>
      {files.map((file, index) => <DiffCard key={file.file + index} file={file.file} lines={file.lines} onOpen={onOpen} />)}
    </div>
  );
}

function explorationLabel(message: ChatMessage) {
  const args = toolArgs(message);
  if (message.toolName === "read_file") return "Read " + basename(String(args.path || "file"));
  if (message.toolName === "search_workspace") return "Searched for “" + String(args.query || "") + "”";
  if (message.toolName === "list_directory") return "Listed " + (args.path ? String(args.path) : "workspace");
  return toolLabel(message.toolName);
}

function GenericStep({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(Boolean(message.streaming || message.toolStatus === "error"));
  const target = toolTarget(message);
  const status = message.streaming ? "Running" : message.toolReused ? "Reused" : outputFailed(message) ? "Failed" : message.toolStatus === "stopped" ? "Stopped" : "";
  let output = message.toolOutput || "";
  const parsed = parseJson(output);
  if (parsed && typeof parsed === "object") {
    if (typeof parsed.content === "string") output = parsed.content;
    else if (typeof parsed.error === "string") output = parsed.error;
    else output = JSON.stringify(parsed, null, 2);
  }
  const args = toolArgs(message);
  const label = message.toolName === "read_file" || message.toolName === "search_workspace" || message.toolName === "list_directory"
    ? explorationLabel(message)
    : toolLabel(message.toolName) + (target ? " " + basename(target) : "");
  return (
    <div className={"timeline-step " + (message.toolStatus || "") + (outputFailed(message) ? " error" : "")}>
      <button type="button" className="timeline-step-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span className={"timeline-dot " + (message.streaming ? "running" : outputFailed(message) ? "error" : "ok")} />
        <span className="timeline-step-label">{label}</span>
        {message.toolName === "search_workspace" && args.query ? null : null}
        {status && <span className="timeline-step-status">{status}</span>}
        <span className="timeline-chevron">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="timeline-step-body">
          {message.toolArgs && message.toolArgs !== "{}" && !EXPLORE_TOOLS.has(message.toolName || "") && (
            <CodeBlock language="json" code={(() => { try { return JSON.stringify(JSON.parse(message.toolArgs), null, 2); } catch { return message.toolArgs; } })()} />
          )}
          {output
            ? <CodeBlock language={message.toolName === "read_file" ? previewLanguage(target) : "text"} code={output} follow={Boolean(message.streaming)} />
            : <div className="timeline-muted">{message.streaming ? "Working…" : "No output."}</div>}
        </div>
      )}
    </div>
  );
}

function ExploreGroup({ messages }: { messages: ChatMessage[] }) {
  const [open, setOpen] = useState(messages.some((message) => message.streaming || message.toolStatus === "error"));
  const files = new Set<string>();
  let searches = 0;
  let folders = 0;
  for (const message of messages) {
    const args = toolArgs(message);
    if (message.toolName === "read_file" && args.path) files.add(String(args.path));
    if (message.toolName === "search_workspace") searches++;
    if (message.toolName === "list_directory") folders++;
  }
  const parts: string[] = [];
  if (files.size) parts.push([...files].slice(0, 2).map(basename).join(", ") + (files.size > 2 ? " +" + (files.size - 2) : ""));
  if (searches) parts.push(searches + (searches === 1 ? " search" : " searches"));
  if (folders) parts.push(folders + (folders === 1 ? " folder" : " folders"));
  const running = messages.some((message) => message.streaming);
  return (
    <div className="explore-group">
      <button type="button" className="explore-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span>{running ? "Exploring" : "Explored"} {parts.join(", ") || messages.length + " items"}</span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="explore-body">{messages.map((message) => <GenericStep key={message.id} message={message} />)}</div>}
    </div>
  );
}

function Thought({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const text = message.reasoning || message.content;
  return (
    <div className="thought-block">
      <button type="button" className="thought-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span>{message.streaming ? "Thinking" : "Thought briefly"}</span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="thought-body">{text}</div>}
    </div>
  );
}

function ApprovalCard({ message, onRespond }: { message: ChatMessage; onRespond: (message: ChatMessage, allow: boolean) => void }) {
  const command = ["run_powershell", "run_program", "run_project"].includes(message.toolName || "") || /command|project/i.test(message.approvalTitle || "");
  const pending = message.approvalStatus === "pending" || !message.approvalStatus;
  return (
    <section className={"approval-card interactive " + (message.approvalStatus || "pending")}>
      <div className="approval-card-head">
        <span className="command-icon" aria-hidden="true">{command ? ">_" : "!"}</span>
        <strong>{message.approvalTitle || "Approval required"}</strong>
        <span className="approval-state">{pending ? "Pending approval" : message.approvalStatus === "allowed" ? "Allowed" : message.approvalStatus === "denied" ? "Skipped" : "Expired"}</span>
      </div>
      {message.approvalDetail && <pre className="approval-detail">{command ? "$ " : ""}{message.approvalDetail}</pre>}
      {pending ? (
        <div className="approval-actions">
          <button type="button" className="ghost-button" onClick={() => onRespond(message, false)}>{command ? "Skip" : "Deny"}</button>
          <button type="button" className="primary-button" onClick={() => onRespond(message, true)}>{command ? "Run" : "Allow"}</button>
        </div>
      ) : (
        <div className="approval-result">{message.approvalStatus === "allowed" ? (command ? "Ran with your approval" : "Allowed by you") : message.approvalStatus === "denied" ? (command ? "Skipped by you" : "Denied by you") : "Approval closed"}</div>
      )}
    </section>
  );
}

function UserMessage({ message, onEdit, busy }: {
  message: ChatMessage;
  onEdit?: (message: ChatMessage, content: string) => void;
  busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);

  function save() {
    const content = draft.trim();
    if (!content || busy) return;
    setEditing(false);
    onEdit?.(message, content);
  }

  return (
    <article className="user-turn">
      {Boolean(message.attachments?.length) && (
        <div className="user-attachments">
          {message.attachments?.map((item) => item.image
            ? <img key={item.id} className="user-attachment-image" src={item.image} alt={item.name} title={item.name} />
            : <span key={item.id} className="user-attachment-file" title={item.detail}>{item.kind === "Image" ? "Image · " : ""}{item.name}</span>)}
        </div>
      )}
      {editing ? (
        <div className="user-bubble user-edit">
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Edit message" autoFocus
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                save();
              }
            }} />
          <div className="user-edit-actions">
            <button type="button" className="ghost-button small" onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className="primary-button small" disabled={busy || !draft.trim()} onClick={save}>Send edited message</button>
          </div>
        </div>
      ) : (
        <div className="user-bubble">
          <div className="chat-message-content">{message.content}</div>
          <div className="user-message-actions">
            <CopyButton text={message.content} />
            {onEdit && (
              <button type="button" className="message-edit" disabled={busy} title="Edit this message"
                onClick={() => { setDraft(message.content); setEditing(true); }}>Edit</button>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

function AssistantMessage({ message }: { message: ChatMessage }) {
  if (!message.content.trim() && !message.streaming) return null;
  return (
    <article className={"assistant-turn" + (message.error ? " error" : "") + (message.final ? " final" : "")}>
      {message.content.trim() ? <MarkdownView content={message.content} /> : <div className="timeline-muted">Writing response…</div>}
      <div className="assistant-actions">
        <CopyButton text={message.content} />
      </div>
    </article>
  );
}

function renderTool(message: ChatMessage, onOpen: (path: string) => void): ReactNode {
  if (EDIT_TOOLS.has(message.toolName || "")) return <EditStep key={message.id} message={message} onOpen={onOpen} />;
  if (COMMAND_TOOLS.has(message.toolName || "")) return <CommandStep key={message.id} message={message} />;
  if (message.toolName === "git_diff") return <GitDiffStep key={message.id} message={message} onOpen={onOpen} />;
  return <GenericStep key={message.id} message={message} />;
}

export const ChatTimeline = memo(function ChatTimeline({
  messages, showOlder, onShowOlder, onOpenFile, onRespond, busy, stage, onEditMessage,
}: {
  messages: ChatMessage[];
  showOlder: boolean;
  onShowOlder: () => void;
  onOpenFile: (path: string) => void;
  onRespond: (message: ChatMessage, allow: boolean) => void;
  busy: boolean;
  stage: string;
  onEditMessage?: (message: ChatMessage, content: string) => void;
}) {
  const timeline = messages.filter((message) => !(message.streaming && message.role === "assistant" && !message.content.trim()));
  const hidden = Math.max(0, timeline.length - 120);
  const visible = showOlder ? timeline : timeline.slice(-120);
  const nodes: ReactNode[] = [];
  if (hidden > 0 && !showOlder) {
    nodes.push(<button key="older" type="button" className="ghost-button small older-messages" onClick={onShowOlder}>Show {hidden} older timeline items</button>);
  }
  let index = 0;
  while (index < visible.length) {
    const message = visible[index];
    if (message.role === "tool" && EXPLORE_TOOLS.has(message.toolName || "")) {
      const group = [message];
      let next = index + 1;
      while (next < visible.length && visible[next].role === "tool" && EXPLORE_TOOLS.has(visible[next].toolName || "")) {
        group.push(visible[next]);
        next++;
      }
      if (group.length > 1) nodes.push(<ExploreGroup key={"explore_" + message.id} messages={group} />);
      else nodes.push(<GenericStep key={message.id} message={message} />);
      index = next;
      continue;
    }
    if (message.role === "tool") nodes.push(renderTool(message, onOpenFile));
    else if (message.role === "approval") nodes.push(<ApprovalCard key={message.id} message={message} onRespond={onRespond} />);
    else if (message.kind === "thought") nodes.push(<Thought key={message.id} message={message} />);
    else if (message.kind === "duration") {
      nodes.push(
        <div key={message.id} className="worked-for">
          <span>{message.content}{typeof message.durationMs === "number" ? " for " + formatDuration(message.durationMs) : ""}</span>
          <span aria-hidden="true">›</span>
        </div>,
      );
    } else if (message.role === "user") nodes.push(<UserMessage key={message.id} message={message} onEdit={onEditMessage} busy={busy} />);
    else if (message.role === "progress") {
      nodes.push(<div key={message.id} className="progress-note"><MarkdownView content={message.content} /></div>);
    } else nodes.push(<AssistantMessage key={message.id} message={message} />);
    index++;
  }
  if (busy && /think|waiting|reviewing|starting/i.test(stage) && !timeline.some((message) => message.streaming && message.role === "tool")) {
    const last = timeline.at(-1);
    if (!(last?.kind === "thought")) nodes.push(<div key="thinking" className="thought-block live"><span className="thought-head">Thinking<span className="thinking-dots">…</span></span></div>);
  }
  return <>{nodes}</>;
});

export function ChangesReview({ messages, busy, onOpenFile, onStop }: {
  messages: ChatMessage[];
  busy: boolean;
  onOpenFile: (path: string) => void;
  onStop: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState("");
  const files = useMemo(() => changedFiles(messages), [messages]);
  const signature = files.map((file) => file.path + ":" + file.action + ":" + file.added + ":" + file.removed).join("|");
  if (!files.length || dismissed === signature) return null;
  const added = files.reduce((total, file) => total + file.added, 0);
  const removed = files.reduce((total, file) => total + file.removed, 0);
  const review = () => {
    setOpen(true);
    const first = files.find((file) => file.action !== "Deleted" && file.action !== "Created") || files.find((file) => file.action !== "Deleted");
    if (first) onOpenFile(first.path);
  };
  return (
    <section className="changes-review" aria-label="Changed files">
      <div className="changes-review-bar">
        <button type="button" className="changes-review-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
          <span aria-hidden="true">{open ? "⌄" : "›"}</span>
          <strong>{files.length} {files.length === 1 ? "File" : "Files"}</strong>
          {added > 0 && <span className="diff-added">+{added}</span>}
          {removed > 0 && <span className="diff-removed">−{removed}</span>}
        </button>
        <div className="changes-review-actions">
          {busy && <button type="button" className="ghost-button small" onClick={onStop}>Stop</button>}
          <button type="button" className="ghost-button small" onClick={() => setDismissed(signature)}>Dismiss</button>
          <button type="button" className="review-button" onClick={review}>Review</button>
        </div>
      </div>
      {open && (
        <ul className="changes-review-list">
          {files.map((file) => (
            <li key={file.path}>
              <span className="changes-action">{file.action}</span>
              {file.action === "Deleted" || file.action === "Created" ? (
                <span className="changes-file" title={file.path}>{file.path}</span>
              ) : (
                <button type="button" className="changes-file" title={"Open " + file.path} onClick={() => onOpenFile(file.path)}>{file.path}</button>
              )}
              {file.added > 0 && <span className="diff-added">+{file.added}</span>}
              {file.removed > 0 && <span className="diff-removed">−{file.removed}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
