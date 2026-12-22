export type WorkspaceRoot = { path: string; name: string };

export type WorkspaceInfo = {
  root: string;
  name: string;
  roots?: WorkspaceRoot[];
};

export type PublicSession = {
  username: string;
  email: string;
  userId: number | null;
  hasToken: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string;
  workspace?: string | null;
  workspaces?: WorkspaceRoot[];
};

export type AccountSummary = {
  username: string;
  email: string;
  balanceUsd: string | null;
  quota: number | null;
  hasApiKey: boolean;
  apiKeyMasked: string;
  keyRemainingQuota?: number;
  keyName?: string;
  modelLimitsEnabled?: boolean;
};

export type ModelTier = "standard" | "uncensored";

export type KeyInfo = {
  id: number;
  name: string;
  status: number;
  unlimited_quota: boolean;
  remain_quota: number;
  usable: boolean;
  connected: boolean;
  model_limits_enabled: boolean;
};

export type DirEntry = {
  name: string;
  path: string;
  type: "file" | "directory";
};

export type OpenFile = {
  path: string;
  name: string;
  content: string;
  original: string;
  binary: boolean;
  size?: number;
  dirty: boolean;
  language: string;
};

export type AttachmentLabel = {
  id: string;
  name: string;
  kind: string;
  detail: string;
  size: number;
  image?: string;
};

export type ChatAttachment = AttachmentLabel & { text?: string; image?: string };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "tool" | "approval" | "progress";
  requestId?: string;
  attachments?: AttachmentLabel[];
  final?: boolean;
  kind?: "thought" | "duration";
  createdAt?: number;
  durationMs?: number;
  approvalId?: string;
  approvalTitle?: string;
  approvalDetail?: string;
  approvalStatus?: "pending" | "allowed" | "denied" | "expired";
  content: string;
  reasoning?: string;
  streaming?: boolean;
  error?: boolean;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  toolName?: string;
  toolCallId?: string;
  toolArgs?: string;
  toolOutput?: string;
  toolStatus?: "running" | "ok" | "error" | "stopped";
  toolStep?: number;
  toolDurationMs?: number;
  toolReused?: boolean;
};

export type SearchMatch = {
  path: string;
  line: number;
  text: string;
};

declare global {
  interface Window {
    bf16: any;
  }
}


export type ProjectRun = {
  phase: "starting" | "ready" | "error" | "stopped";
  url?: string;
  message: string;
};
