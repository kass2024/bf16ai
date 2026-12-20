import type { ChatAttachment, ChatMessage } from "./types";

export type ChatSession = {
  id: string;
  title: string;
  messages: ChatMessage[];
  draft: string;
  attachments: ChatAttachment[];
  recentAttachments: ChatAttachment[];
  pendingAttachments: number;
  attachmentError: string;
  requestId: string;
  lastRequestId: string;
  startedAt: number;
  stage: string;
  error: string;
};

export function newSession(messages: ChatMessage[] = [], id: string = crypto.randomUUID()): ChatSession {
  const first = messages.find((message) => message.role === "user");
  return {
    id, title: first ? chatTitle(first.content) : "New agent", messages, draft: "", attachments: [], recentAttachments: [], pendingAttachments: 0, attachmentError: "",
    requestId: "", lastRequestId: "", startedAt: 0, stage: "Ready", error: "",
  };
}

export function chatTitle(text: string) {
  return text.trim().replace(/\s+/g, " ").slice(0, 64) || "New agent";
}

export function loadChats(): ChatSession[] {
  try {
    const saved = JSON.parse(localStorage.getItem("bf16.chat.sessions") || "null");
    if (Array.isArray(saved) && saved.length) {
      return saved.flatMap((chat) => typeof chat?.id === "string"
        ? [{ ...newSession(cleanMessages(chat.messages), chat.id), draft: typeof chat.draft === "string" ? chat.draft : "" }] : []);
    }
    const legacy = cleanMessages(JSON.parse(localStorage.getItem("bf16.chat.history") || "[]"));
    if (legacy.length) return [newSession(legacy)];
  } catch { /* use an empty session */ }
  return [];
}

function cleanMessages(messages: unknown): ChatMessage[] {
  if (!Array.isArray(messages)) return [];
  return messages.filter((item) => item && typeof item.id === "string" && typeof item.content === "string")
    .filter((item) => ["user", "assistant", "tool", "approval", "progress"].includes(item.role) && item.approvalStatus !== "pending")
    .map(({ reasoning, ...item }) => item.streaming ? { ...item, streaming: false, toolStatus: item.role === "tool" ? "stopped" : item.toolStatus } : item);
}

export function saveChats(chats: ChatSession[]) {
  const saved = chats.map(({ id, draft, messages }) => ({
    id, draft, messages: cleanMessages(messages).map((message) => ({
      ...message, toolOutput: message.toolOutput?.slice(0, 12_000),
    })),
  }));
  try {
    localStorage.setItem("bf16.chat.sessions", JSON.stringify(saved));
    localStorage.removeItem("bf16.chat.history");
  } catch { /* keep active sessions in memory */ }
}

export function toolLabel(name?: string) {
  const labels: Record<string, string> = {
    list_directory: "List folder", read_file: "Read file", search_workspace: "Search workspace",
    write_file: "Write file", replace_in_file: "Edit file", create_directory: "Create folder",
    move_file: "Move file", delete_file: "Delete file", git_status: "Check Git status",
    git_diff: "Review changes", run_powershell: "Run shell command", run_program: "Run program", run_project: "Start and verify project",
  };
  return name && labels[name] || "Workspace action";
}

export function updateFromEvent(chat: ChatSession, event: any): ChatSession {
  if (!chat.requestId || chat.requestId !== event.requestId) return chat;
  const messages = chat.messages;
  const assistant = (changes: Partial<ChatMessage>) =>
    messages.map((message) => message.id === event.requestId ? { ...message, ...changes } : message);
  switch (event.type) {
    case "stage":
      return { ...chat, stage: event.message };
    case "text":
      return { ...chat, messages: assistant({ content: event.content }) };
    case "note": {
      const content = event.content.replace(/^\s*\[\[TASK_INCOMPLETE\]\]\s*$/gm, "").trim();
      if (!content) return { ...chat, messages: assistant({ content: "" }) };
      return { ...chat, messages: [...assistant({ content: "" }), {
        id: "note_" + chat.requestId + "_" + event.step, requestId: chat.requestId, role: "progress", content,
      }] };
    }
    case "tool_start":
      return { ...chat, stage: "Step " + event.step + " · " + toolLabel(event.name), messages: [...messages, {
        id: "tool_" + chat.requestId + "_" + event.step, role: "tool", requestId: chat.requestId,
        content: toolLabel(event.name), streaming: true, toolName: event.name, toolCallId: event.tool_call_id,
        toolArgs: event.arguments || "{}", toolStep: event.step, toolStatus: "running",
      }] };
    case "approval_request":
      return { ...chat, stage: "Waiting for approval", messages: [...messages, {
        id: "approval_" + event.approvalId, requestId: chat.requestId, role: "approval", content: event.title,
        approvalId: event.approvalId, approvalTitle: event.title, approvalDetail: event.detail,
        approvalStatus: "pending", toolStep: event.step,
      }] };
    case "tool_output":
    case "tool_result": {
      const done = event.type === "tool_result";
      return { ...chat, messages: messages.map((message) => {
        if (message.role !== "tool" || !message.streaming || message.toolCallId !== event.tool_call_id) return message;
        return done ? { ...message, streaming: false, toolStatus: event.ok ? "ok" : "error",
          toolOutput: event.output || "", toolDurationMs: event.durationMs, toolReused: event.reused === true } :
          { ...message, toolOutput: event.output };
      }) };
    }
    case "done":
    case "error": {
      const failed = event.type === "error";
      const stopped = event.finishReason === "aborted";
      const incomplete = ["max_rounds", "auto_continue_limit", "incomplete", "length"].includes(event.finishReason);
      const stage = failed ? "Request failed" : stopped ? "Stopped" : incomplete ? "Paused · Continue to resume" : "Completed";
      const final = messages.find((message) => message.id === event.requestId);
      const next = messages.filter((message) => message.id !== event.requestId).map((message) => {
        if (message.requestId !== event.requestId) return message;
        if (message.streaming) return { ...message, streaming: false, toolStatus: "stopped" as const };
        if (message.approvalStatus === "pending") return { ...message, approvalStatus: "expired" as const };
        return message;
      });
      const content = final?.content.replace(/^\s*\[\[TASK_(?:IN)?COMPLETE\]\]\s*$/gm, "").trimEnd();
      if (final && content) next.push({ ...final, content, streaming: false, error: failed, final: !incomplete && !stopped && !failed, usage: event.usage });
      return { ...chat, stage, error: failed ? event.message || "The request failed. Try again." : "", requestId: "", lastRequestId: event.requestId, messages: next };
    }
    default:
      return chat;
  }
}
