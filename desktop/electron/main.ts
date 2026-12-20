import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  availableTiers, ChatFailure, checkpointContext, classifyChatFailure, compactAgentContext,
  createModelRedactor, gatewayFailure, tierModels, toolCallId, type ModelTier,
} from "./chatRuntime";
import { runProcess } from "./processRunner";
import { attachmentMessage, validateAttachments, visionCapable } from "./attachmentContext";
import { windowsOcr } from "./windowsOcr";
import { phpProgram, ProjectRunner, type ProjectRun } from "./projectRunner";

const API_BASE = "https://bf16.tech";

function studioLogFile() {
  try { return path.join(app.getPath("userData"), "logs", "studio.log"); }
  catch { return path.join(os.tmpdir(), "bf16-studio.log"); }
}

function logEvent(level: string, message: string, detail = "") {
  try {
    const file = studioLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = `${new Date().toISOString()} [${level}] ${message}${detail ? " | " + String(detail).replace(/\s+/g, " ").slice(0, 4000) : ""}\n`;
    fs.appendFileSync(file, line, "utf8");
    if (fs.statSync(file).size > 2_000_000) {
      try { fs.renameSync(file, file + ".1"); } catch { /* ignore */ }
    }
  } catch { /* logging must never crash the app */ }
}

process.on("uncaughtException", (error: any) => {
  logEvent("error", "uncaughtException", error?.stack || String(error));
});
process.on("unhandledRejection", (reason: any) => {
  logEvent("error", "unhandledRejection", reason?.stack || String(reason));
});

type WorkspaceRoot = { path: string; name: string };

type Session = {
  token?: string;
  userId?: number;
  username?: string;
  email?: string;
  apiKey?: string;
  workspace?: string;
  workspaces?: WorkspaceRoot[];
  refreshToken?: string;
  sessionSid?: string;
  tokenExpiresAt?: number;
};

type TerminalRecord =
  | { kind: "pty"; process: any; shell: string }
  | { kind: "pipe"; process: any; shell: string };

let session: Session = {};
let workspaceRoot: string | null = null;
let workspaceRoots: WorkspaceRoot[] = [];
let mainWindow: BrowserWindow | null = null;
const terminals = new Map<string, TerminalRecord>();
const chats = new Map<string, AbortController>();
const projects = new ProjectRunner();
const resumePoints = new Map<string, {
  senderId: number; root: string | null; mode: string; tier: ModelTier; model: string;
  messages: any[]; baseLength: number; steps: number;
}>();
app.on("before-quit", () => projects.stopAll());

function sendProject(sender: Electron.WebContents, root: string, status: ProjectRun, output?: string) {
  if (!sender.isDestroyed()) sender.send("project:event", { root, status, output });
}
const workspaceChats = new Set<string>();
let writingChat = "";
const pendingApprovals = new Map<string, { resolve: (allow: boolean) => void; requestId: string }>();

function sessionFile() {
  return path.join(app.getPath("userData"), "session.bin");
}

function loadSession() {
  try {
    const file = sessionFile();
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file);
    const text = safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(raw)
      : raw.toString("utf8");
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") session = parsed;
    const savedRoots: WorkspaceRoot[] = Array.isArray(session.workspaces) && session.workspaces.length
      ? session.workspaces
      : (session.workspace ? [{ path: session.workspace, name: path.basename(session.workspace) }] : []);
    workspaceRoots = savedRoots
      .filter((root) => root && typeof root.path === "string" && fs.existsSync(root.path))
      .map((root) => ({ path: path.resolve(root.path), name: String(root.name || path.basename(root.path)) }));
    workspaceRoot = workspaceRoots[0]?.path || null;
  } catch {
    session = {};
    workspaceRoots = [];
    workspaceRoot = null;
  }
}

function persistWorkspace() {
  session.workspaces = workspaceRoots;
  session.workspace = workspaceRoot || undefined;
  saveSession();
}

function workspaceInfo() {
  if (!workspaceRoots.length) return null;
  return { root: workspaceRoot || workspaceRoots[0].path, name: workspaceRoots[0].name, roots: workspaceRoots };
}

function saveSession() {
  try {
    const text = JSON.stringify(session);
    const data = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(text)
      : Buffer.from(text, "utf8");
    fs.mkdirSync(path.dirname(sessionFile()), { recursive: true });
    fs.writeFileSync(sessionFile(), data, { mode: 0o600 });
  } catch {
    // Session persistence is best-effort; the active session remains in memory.
  }
}

function maskKey(key?: string) {
  if (!key) return "";
  if (key.length <= 12) return "•".repeat(key.length);
  return key.slice(0, 6) + "…" + key.slice(-4);
}

function publicSession() {
  return {
    username: session.username || "",
    email: session.email || "",
    userId: session.userId || null,
    hasToken: Boolean(session.token),
    hasApiKey: Boolean(session.apiKey),
    apiKeyMasked: maskKey(session.apiKey),
    workspace: workspaceRoot,
    workspaces: workspaceRoots,
  };
}

async function readJson(response: Response, fallback = "Request failed.") {
  let data: any = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const detail = data?.error?.message || data?.message || data?.error || fallback;
    throw new Error(typeof detail === "string" ? detail : fallback);
  }
  if (data && data.success === false) {
    throw new Error(data.message || data.error?.message || fallback);
  }
  return data;
}

async function validateApiKey(apiKey: string) {
  const modelsResponse = await fetch(API_BASE + "/v1/models", {
    headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
  });
  const models = await readJson(modelsResponse, "The API key was rejected.");
  let usage: any = null;
  try {
    const usageResponse = await fetch(API_BASE + "/api/usage/token/", {
      headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
    });
    if (usageResponse.ok) usage = ((await usageResponse.json()) as any).data;
  } catch {
    usage = null;
  }
  return { models: models?.data || [], usage };
}

async function publicCatalog(signal: AbortSignal = AbortSignal.timeout(12_000)) {
  const response = await fetch(API_BASE + "/flashapi/api/catalog", { headers: { Accept: "application/json" }, signal });
  const data = await readJson(response, "Could not load catalog.");
  return Array.isArray(data.models) ? data.models : [];
}

async function linkedModelIds(apiKey: string, signal: AbortSignal = AbortSignal.timeout(12_000)): Promise<string[]> {
  const response = await fetch(API_BASE + "/v1/models", {
    signal,
    headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw gatewayFailure(response.status, "", true);
  }
  const payload = await readJson(response, "The API key response was invalid.");
  const items = Array.isArray(payload?.data) ? payload.data : [];
  return [...new Set<string>(items.map((item: any) => String(item?.id || "").trim()).filter(Boolean))];
}

function opsHeaders() {
  if (!session.token || !session.userId) throw new Error("Sign in with your Bf16Tech account first.");
  return {
    Authorization: "Bearer " + session.token,
    "New-Api-User": String(session.userId),
    Origin: API_BASE,
    Referer: API_BASE + "/",
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

function getSetCookies(headers: Headers): string[] {
  const anyHeaders = headers as any;
  if (typeof anyHeaders.getSetCookie === "function") return anyHeaders.getSetCookie();
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function captureAuthCookies(headers: Headers) {
  for (const cookie of getSetCookies(headers)) {
    if (cookie.startsWith("new_api_refresh=")) {
      session.refreshToken = cookie.split(";")[0].slice("new_api_refresh=".length);
    }
  }
}

async function refreshSession() {
  if (!session.refreshToken) return false;
  try {
    const cookie = "new_api_refresh=" + session.refreshToken + "; new_api_has_session=1";
    const response = await fetch(API_BASE + "/api/user/auth/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: API_BASE,
        Referer: API_BASE + "/",
        Cookie: cookie,
        ...(session.sessionSid ? { "X-Auth-Session": session.sessionSid } : {}),
      },
      body: "{}",
    });
    if (!response.ok) return false;
    const result: any = await response.json();
    if (!result?.success || !result?.data?.access_token) return false;
    session.token = result.data.access_token;
    session.tokenExpiresAt = Number(result.data.access_expires_at) || undefined;
    if (result.data.session?.sid) session.sessionSid = result.data.session.sid;
    if (result.data.user?.id) session.userId = result.data.user.id;
    if (result.data.user?.username) session.username = result.data.user.username;
    if (result.data.user?.email) session.email = result.data.user.email;
    captureAuthCookies(response.headers);
    saveSession();
    return true;
  } catch {
    return false;
  }
}

async function ensureFreshToken(force = false) {
  if (!session.token) return false;
  const now = Math.floor(Date.now() / 1000);
  if (!force && session.tokenExpiresAt && now < session.tokenExpiresAt - 120) return true;
  return refreshSession();
}

async function opsRequest(pathname: string, init: RequestInit = {}) {
  const send = async () => fetch(API_BASE + pathname, {
    ...init,
    signal: init.signal || AbortSignal.timeout(12_000),
    headers: { ...opsHeaders(), ...((init.headers as Record<string, string>) || {}) },
  });
  await ensureFreshToken();
  let response = await send();
  if (response.status === 401 && await refreshSession()) response = await send();
  return response;
}

async function accountSummary() {
  if (session.token && session.userId) {
    try {
      const response = await opsRequest("/flashapi/api/portal");
      const data = await readJson(response, "Could not load account.");
      return {
        username: data.username || session.username || "",
        email: session.email || "",
        balanceUsd: data.balance?.usd ?? "0",
        quota: data.balance?.quota ?? 0,
        hasApiKey: Boolean(session.apiKey),
        apiKeyMasked: maskKey(session.apiKey),
      };
    } catch {
      // Fall through to API key summary.
    }
  }
  if (session.apiKey) {
    try {
      const response = await fetch(API_BASE + "/api/usage/token/", {
        headers: { Authorization: "Bearer " + session.apiKey, Accept: "application/json" },
      });
      const payload: any = await response.json();
      const data = payload?.data || {};
      const available = Number(data.user_quota?.total_available ?? 0);
      return {
        username: session.username || data.name || "API key customer",
        email: session.email || "",
        balanceUsd: (available / 500000).toFixed(6),
        quota: available,
        keyRemainingQuota: Number(data.total_available ?? 0),
        keyName: data.name || "",
        modelLimitsEnabled: Boolean(data.model_limits_enabled),
        hasApiKey: true,
        apiKeyMasked: maskKey(session.apiKey),
      };
    } catch {
      // Ignore and return minimal summary.
    }
  }
  return { username: session.username || "", email: session.email || "", balanceUsd: "0", quota: 0, hasApiKey: Boolean(session.apiKey), apiKeyMasked: maskKey(session.apiKey) };
}

function isWithinRoot(root: string, candidate: string) {
  const resolved = path.resolve(candidate);
  const rel = path.relative(path.resolve(root), resolved);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function rootForPath(candidate: string) {
  return workspaceRoots.find((root) => isWithinRoot(root.path, candidate)) || null;
}

function withinWorkspace(candidate: string, root?: string) {
  if (!workspaceRoots.length) throw new Error("Open a workspace folder first.");
  if (root) {
    if (!isWithinRoot(root, candidate)) throw new Error("Path is outside the selected workspace root.");
    return path.resolve(candidate);
  }
  const resolved = path.resolve(candidate);
  if (!workspaceRoots.some((item) => isWithinRoot(item.path, resolved))) {
    throw new Error("Path is outside the open workspace.");
  }
  return resolved;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "dist-electron", "build", ".next", "release", "vendor", "__pycache__", ".venv", "venv"]);

async function listDirectory(dir: string) {
  const target = withinWorkspace(dir);
  const entries = await fsp.readdir(target, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.name.startsWith(".") || entry.name === ".env.example")
    .map((entry) => ({
      name: entry.name,
      path: path.join(target, entry.name),
      type: entry.isDirectory() ? "directory" : "file",
    }))
    .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1));
}

async function searchWorkspace(query: string, roots?: string[]) {
  if (!workspaceRoots.length) throw new Error("Open a workspace folder first.");
  if (!query || query.length > 200) return [];
  const selectedRoots = roots && roots.length
    ? workspaceRoots.filter((root) => roots.some((item) => path.resolve(item) === root.path))
    : workspaceRoots;
  if (!selectedRoots.length) throw new Error("Choose at least one workspace root to search.");
  const lower = query.toLowerCase();
  const matches: Array<{ path: string; line: number; text: string }> = [];
  let filesScanned = 0;
  async function walk(dir: string) {
    if (matches.length >= 100 || filesScanned >= 4000) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= 100 || filesScanned >= 4000) return;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        await walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        const full = path.join(dir, entry.name);
        if (entry.name.toLowerCase().includes(lower)) {
          matches.push({ path: full, line: 0, text: entry.name });
        }
        try {
          const stat = await fsp.stat(full);
          if (stat.size > 750_000) continue;
          const buffer = await fsp.readFile(full);
          if (buffer.includes(0)) continue;
          filesScanned += 1;
          const lines = buffer.toString("utf8").split(/\r?\n/);
          for (let index = 0; index < lines.length; index++) {
            if (lines[index].toLowerCase().includes(lower)) {
              matches.push({ path: full, line: index + 1, text: lines[index].trim().slice(0, 240) });
              if (matches.length >= 100) break;
            }
          }
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }
  for (const root of selectedRoots) await walk(root.path);
  return matches;
}

function resolvePowerShell() {
  if (process.platform === "win32") {
    const pwsh = path.join(process.env.ProgramFiles || "C:\\Program Files", "PowerShell", "7", "pwsh.exe");
    if (fs.existsSync(pwsh)) return { command: pwsh, args: ["-NoLogo"], label: "PowerShell 7" };
    const fallback = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (fs.existsSync(fallback)) return { command: fallback, args: ["-NoLogo", "-NoExit"], label: "Windows PowerShell 5.1" };
    return { command: "powershell.exe", args: ["-NoLogo", "-NoExit"], label: "PowerShell" };
  }
  const check = spawnSync("bash", ["-lc", "command -v pwsh || command -v powershell || command -v bash"], { encoding: "utf8" });
  const found = (check.stdout || "").trim();
  if (found.includes("pwsh")) return { command: "pwsh", args: ["-NoLogo"], label: "PowerShell 7" };
  if (found.includes("powershell")) return { command: "powershell", args: ["-NoLogo"], label: "PowerShell" };
  return { command: "bash", args: [], label: "Shell" };
}

async function gitStatus() {
  if (!workspaceRoot) throw new Error("Open a workspace folder first.");
  const result = await runProcess("git", ["status", "--porcelain=v1", "-b"], workspaceRoot, 15000);
  if (result.code !== 0) {
    return { isRepo: false, message: (result.stderr || result.stdout || "Not a git repository.").trim() };
  }
  const lines = result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  let branch = "";
  let upstream = "";
  let ahead = 0;
  let behind = 0;
  let head = lines[0] || "";
  if (head.startsWith("## ")) {
    head = head.slice(3);
    const tracking = head.match(/\[(.+)\]$/);
    const branchPart = tracking ? head.slice(0, tracking.index).trim() : head.trim();
    if (tracking) {
      const aheadMatch = tracking[1].match(/ahead (\d+)/);
      const behindMatch = tracking[1].match(/behind (\d+)/);
      ahead = aheadMatch ? Number(aheadMatch[1]) : 0;
      behind = behindMatch ? Number(behindMatch[1]) : 0;
    }
    const parts = branchPart.split("...");
    branch = parts[0].replace(/^No commits yet on /i, "").trim();
    upstream = parts[1] || "";
    lines.shift();
  }
  const changes = lines.map((line) => {
    const rawStatus = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    if (filePath.includes(" -> ")) filePath = filePath.split(" -> ").pop() || filePath;
    return {
      status: rawStatus.trim() || "?",
      path: filePath,
      staged: rawStatus[0] !== " " && rawStatus[0] !== "?",
      untracked: rawStatus === "??",
    };
  });
  return { isRepo: true, branch, upstream, ahead, behind, changes };
}

async function gitDiff(filePath?: string, staged = false) {
  if (!workspaceRoot) throw new Error("Open a workspace folder first.");
  const args = ["diff", "--no-color"];
  if (staged) args.push("--cached");
  if (filePath) {
    const target = withinWorkspace(path.isAbsolute(filePath) ? filePath : path.resolve(workspaceRoot, filePath));
    args.push("--", path.relative(workspaceRoot, target));
  }
  const result = await runProcess("git", args, workspaceRoot, 20000);
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || "git diff failed").trim());
  return { diff: result.stdout.slice(0, 300_000) };
}

async function gitCommit(message: string) {
  if (!workspaceRoot) throw new Error("Open a workspace folder first.");
  const clean = String(message || "").trim();
  if (!clean || clean.length > 2000) throw new Error("Enter a commit message (up to 2000 characters).");
  const add = await runProcess("git", ["add", "-A"], workspaceRoot, 20000);
  if (add.code !== 0) throw new Error((add.stderr || add.stdout || "git add failed").trim());
  const commit = await runProcess("git", ["commit", "-m", clean], workspaceRoot, 30000);
  if (commit.code !== 0) throw new Error((commit.stderr || commit.stdout || "git commit failed").trim());
  return { output: (commit.stdout || commit.stderr).trim() };
}

function toolPath(value: unknown) {
  if (!workspaceRoot) throw new Error("Open a workspace folder first so the agent can access files.");
  if (typeof value !== "string" || !value.trim()) throw new Error("A path is required.");
  const raw = value.trim();
  const candidate = path.isAbsolute(raw) ? raw : path.resolve(workspaceRoot, raw);
  return withinWorkspace(candidate);
}

type ApprovalContext = {
  requestId: string; step: number; toolName: string; sender: Electron.WebContents; redact: (text: string) => string;
  signal: AbortSignal; onOutput: (output: string) => void;
  autoAllowPowerShell?: boolean; autoApproveFileChanges?: boolean;
};

function denyApprovalsFor(requestId: string) {
  for (const [approvalId, entry] of pendingApprovals) {
    if (entry.requestId === requestId) {
      entry.resolve(false);
      pendingApprovals.delete(approvalId);
    }
  }
}

function denyAllApprovals() {
  for (const [approvalId, entry] of pendingApprovals) {
    entry.resolve(false);
    pendingApprovals.delete(approvalId);
  }
}

function promptApproval(title: string, detail: string, context?: ApprovalContext) {
  if (context?.signal.aborted) return Promise.resolve(false);
  if (context?.requestId) {
    const approvalId = `appr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<boolean>((resolve) => {
      pendingApprovals.set(approvalId, { resolve, requestId: context.requestId });
      const send = (data: any) => {
        if (context.sender.isDestroyed()) return false;
        context.sender.send("chat:event", { requestId: context.requestId, ...data });
        return true;
      };
      const delivered = send({
        type: "approval_request",
        approvalId,
        title,
        detail: context.redact(String(detail || "")).slice(0, 4000),
        step: context.step,
        toolName: context.toolName,
      });
      if (!delivered) {
        pendingApprovals.delete(approvalId);
        resolve(false);
      }
    });
  }
  if (!mainWindow) return Promise.resolve(false);
  return dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["Allow", "Deny"],
    defaultId: 1,
    cancelId: 1,
    title: "Bf16Tech Studio agent",
    message: title,
    detail: String(detail || "").slice(0, 1800),
  }).then((result) => result.response === 0);
}

const AGENT_TOOLS: Array<{ type: "function"; function: { name: string; description: string; parameters: object } }> = [
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List files and folders inside the open workspace. Use relative paths; omit path or use '.' for the workspace root.",
      parameters: { type: "object", properties: { path: { type: "string", description: "Relative directory path" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file from the open workspace. Use a path relative to the workspace root.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "search_workspace",
      description: "Search file names and text across the open workspace.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a file inside the workspace. Requires user approval.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
  },
  {
    type: "function",
    function: {
      name: "replace_in_file",
      description: "Replace exact text in a file inside the workspace. Requires user approval.",
      parameters: { type: "object", properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_text", "new_text"] },
    },
  },
  {
    type: "function",
    function: {
      name: "create_directory",
      description: "Create a directory inside the workspace. Requires user approval.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "move_file",
      description: "Move or rename a file or directory inside the workspace. Requires user approval.",
      parameters: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete a file or directory inside the workspace. Requires explicit user approval.",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "git_status",
      description: "Show the current Git status for the open workspace.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "git_diff",
      description: "Show the Git diff for the workspace or one file. Use a workspace-relative path.",
      parameters: { type: "object", properties: { path: { type: "string" }, staged: { type: "boolean" } } },
    },
  },
  {
    type: "function",
    function: {
      name: "run_powershell",
      description: "Run a finite PowerShell command in the current folder. Use the Workspace Terminal for servers and other persistent processes.",
      parameters: { type: "object", properties: {
        command: { type: "string", description: "PowerShell command to execute" },
        timeout_seconds: { type: "integer", description: "Maximum command runtime, 1 to 180 seconds (default 60)" },
      }, required: ["command"] },
    },
  },
];

AGENT_TOOLS.push(
  { type: "function", function: {
    name: "run_project",
    description: "Start and verify Laravel or Vite in the current workspace. Keeps healthy dev services running after chat. Use this when asked to run, launch or preview the project.",
    parameters: { type: "object", properties: { path: { type: "string", description: "Project directory, relative to the workspace" } } },
  } },
  { type: "function", function: {
    name: "run_program",
    description: "Run a finite PHP or Node command with literal arguments and an explicit working directory. Prefer this over PowerShell for PHP inline code, namespace separators and Artisan arguments.",
    parameters: { type: "object", properties: {
      program: { type: "string", enum: ["php", "node"] },
      args: { type: "array", items: { type: "string" } },
      cwd: { type: "string", description: "Working directory relative to the workspace" },
      timeout_seconds: { type: "integer" },
    }, required: ["program", "args"] },
  } },
);

const READ_ONLY_AGENT_TOOLS = new Set(["list_directory", "read_file", "search_workspace", "git_status", "git_diff"]);

async function executeAgentTool(name: string, args: any, approval?: ApprovalContext) {
  approval?.signal.throwIfAborted();
  if (!args || typeof args !== "object") args = {};
  if (!workspaceRoot) throw new Error("Open a workspace folder first so the agent can access files.");
  if (name === "list_directory") {
    const target = args.path ? toolPath(args.path) : withinWorkspace(workspaceRoot);
    const entries = await listDirectory(target);
    return { path: path.relative(workspaceRoot, target) || ".", entries: entries.slice(0, 300) };
  }
  if (name === "read_file") {
    const target = toolPath(args.path);
    const stat = await fsp.stat(target);
    if (stat.size > 300_000) throw new Error("File is too large for the agent (limit 300 KB).");
    const buffer = await fsp.readFile(target);
    if (buffer.includes(0)) throw new Error("File appears to be binary.");
    return { path: path.relative(workspaceRoot, target), content: buffer.toString("utf8").slice(0, 120_000) };
  }
  if (name === "search_workspace") {
    const matches = await searchWorkspace(String(args.query || ""));
    return { matches: matches.map((match) => ({ path: path.relative(workspaceRoot as string, match.path), line: match.line, text: match.text })) };
  }
  if (name === "write_file") {
    const target = toolPath(args.path);
    const content = String(args.content ?? "");
    if (content.length > 2_000_000) throw new Error("File content is too large.");
    if (!approval?.autoApproveFileChanges && !(await promptApproval("Allow the agent to write this file?", path.relative(workspaceRoot, target), approval))) {
      return { ok: false, error: "User denied the write." };
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, content, "utf8");
    return { ok: true, path: path.relative(workspaceRoot, target), bytes: Buffer.byteLength(content) };
  }
  if (name === "replace_in_file") {
    const target = toolPath(args.path);
    const oldText = String(args.old_text ?? "");
    const newText = String(args.new_text ?? "");
    if (!oldText) throw new Error("old_text is required.");
    const current = await fsp.readFile(target, "utf8");
    if (!current.includes(oldText)) throw new Error("old_text was not found in the file.");
    if (!approval?.autoApproveFileChanges && !(await promptApproval("Allow the agent to edit this file?", path.relative(workspaceRoot, target), approval))) {
      return { ok: false, error: "User denied the edit." };
    }
    const next = args.replace_all === true ? current.split(oldText).join(newText) : current.replace(oldText, newText);
    await fsp.writeFile(target, next, "utf8");
    return { ok: true, path: path.relative(workspaceRoot, target) };
  }
  if (name === "create_directory") {
    const target = toolPath(args.path);
    if (!approval?.autoApproveFileChanges && !(await promptApproval("Allow the agent to create this directory?", path.relative(workspaceRoot, target), approval))) {
      return { ok: false, error: "User denied the directory creation." };
    }
    await fsp.mkdir(target, { recursive: true });
    return { ok: true, path: path.relative(workspaceRoot, target) };
  }
  if (name === "move_file") {
    const source = toolPath(args.from);
    const destination = toolPath(args.to);
    if (path.resolve(source) === path.resolve(workspaceRoot)) throw new Error("Cannot move the workspace root.");
    if (!approval?.autoApproveFileChanges && !(await promptApproval("Allow the agent to move this item?", path.relative(workspaceRoot, source) + " -> " + path.relative(workspaceRoot, destination), approval))) {
      return { ok: false, error: "User denied the move." };
    }
    await fsp.mkdir(path.dirname(destination), { recursive: true });
    await fsp.rename(source, destination);
    return { ok: true, from: path.relative(workspaceRoot, source), to: path.relative(workspaceRoot, destination) };
  }
  if (name === "delete_file") {
    const target = toolPath(args.path);
    if (path.resolve(target) === path.resolve(workspaceRoot)) throw new Error("Cannot delete the workspace root.");
    if (!(await promptApproval("Allow the agent to delete this item?", path.relative(workspaceRoot, target), approval))) {
      return { ok: false, error: "User denied the deletion." };
    }
    await fsp.rm(target, { recursive: true, force: false });
    return { ok: true, path: path.relative(workspaceRoot, target) };
  }
  if (name === "git_status") {
    return gitStatus();
  }
  if (name === "git_diff") {
    return gitDiff(args.path ? String(args.path) : undefined, args.staged === true);
  }
  if (name === "run_project") {
    const root = args.path ? toolPath(args.path) : workspaceRoot;
    if (!approval?.autoAllowPowerShell &&
        !(await promptApproval("Start the local project?", root, approval))) {
      return { ok: false, error: "User declined to start the project." };
    }
    const status = await projects.run(root, (state) => {
      if (approval) sendProject(approval.sender, root, state);
    }, (line) => {
      if (approval) sendProject(approval.sender, root, projects.status(root), line);
      approval?.onOutput(line);
    }, approval?.signal);
    return { ok: status.phase === "ready", ...status };
  }
  if (name === "run_powershell" || name === "run_program") {
    let executable: string;
    let argsList: string[];
    const cwd = args.cwd ? toolPath(args.cwd) : workspaceRoot;
    if (name === "run_program") {
      if (!["php", "node"].includes(args.program) || !Array.isArray(args.args) ||
          args.args.length > 120 || args.args.some((argument: unknown) => typeof argument !== "string" || argument.length > 30_000)) {
        throw new Error("Supply PHP or Node with up to 120 literal string arguments.");
      }
      executable = args.program === "php" ? await phpProgram() : "node";
      argsList = args.args;
    } else {
      const command = String(args.command ?? args.script ?? args.cmd ?? "");
      if (!command.trim()) throw new Error("A PowerShell command is required.");
      const shell = resolvePowerShell();
      executable = shell.command;
      argsList = shell.args.filter((arg) => arg !== "-NoExit").concat(["-NoProfile", "-NonInteractive", "-Command", command]);
    }
    if (!approval?.autoAllowPowerShell &&
        !(await promptApproval("Allow the agent to run this command?", executable + "\n" + argsList.join("\n"), approval))) {
      return { ok: false, error: "User denied the command." };
    }
    const seconds = Number.isInteger(args.timeout_seconds) ? Math.max(1, Math.min(180, args.timeout_seconds)) : 60;
    const result = await runProcess(executable, argsList, cwd, seconds * 1000, {
      signal: approval?.signal, onOutput: approval?.onOutput,
    });
    return { ok: result.code === 0, exitCode: result.code, stdout: result.stdout.slice(0, 40000), stderr: result.stderr.slice(0, 12000) };
  }
  throw new Error("Unknown agent tool: " + name);
}

function registerIpc() {
  ipcMain.handle("app:info", () => ({
    apiBase: API_BASE,
    platform: process.platform,
    version: app.getVersion(),
    powershell: resolvePowerShell().label,
    home: os.homedir(),
  }));

  ipcMain.handle("auth:session", async () => {
    if (session.token) await ensureFreshToken();
    return publicSession();
  });

  ipcMain.handle("auth:login", async (_event, payload: { username: string; password: string }) => {
    const response = await fetch(API_BASE + "/api/user/login", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: API_BASE,
        Referer: API_BASE + "/",
      },
      body: JSON.stringify({ username: payload.username.trim(), password: payload.password }),
    });
    const result = await readJson(response, "Sign in failed.");
    const data = result.data;
    if (!data?.access_token || !data?.user?.id) throw new Error("The gateway did not return a session.");
    session = {
      ...session,
      token: data.access_token,
      userId: data.user.id,
      username: data.user.username || payload.username.trim(),
      email: data.user.email || "",
      apiKey: session.apiKey,
      sessionSid: data.session?.sid,
      tokenExpiresAt: Number(data.access_expires_at) || undefined,
    };
    captureAuthCookies(response.headers);
    saveSession();
    return { session: publicSession(), account: await accountSummary() };
  });

  ipcMain.handle("auth:apiKeyLogin", async (_event, payload: { apiKey: string }) => {
    const apiKey = String(payload.apiKey || "").trim();
    if (!apiKey) throw new Error("Enter an API key.");
    const validation = await validateApiKey(apiKey);
    resumePoints.clear();
    session = { apiKey, username: validation.usage?.name || "API key customer", email: "", token: undefined, userId: undefined, workspace: session.workspace };
    saveSession();
    return { session: publicSession(), account: await accountSummary() };
  });

  ipcMain.handle("auth:logout", async () => {
    for (const chat of chats.values()) chat.abort();
    resumePoints.clear();
    denyAllApprovals();
    try {
      if (session.token) {
        const headers: Record<string, string> = {
          Authorization: "Bearer " + session.token,
          "Content-Type": "application/json",
          Origin: API_BASE,
          Referer: API_BASE + "/",
          Accept: "application/json",
        };
        if (session.sessionSid) headers["X-Auth-Session"] = session.sessionSid;
        if (session.refreshToken) headers.Cookie = "new_api_refresh=" + session.refreshToken + "; new_api_has_session=1";
        await fetch(API_BASE + "/api/user/auth/logout", { method: "POST", headers, body: "{}" }).catch(() => null);
      }
    } catch { /* best-effort server logout */ }
    for (const record of terminals.values()) {
      try { record.process.kill(); } catch { /* ignore */ }
    }
    terminals.clear();
    session = { workspace: session.workspace };
    saveSession();
    return publicSession();
  });

  ipcMain.handle("auth:setApiKey", async (_event, payload: { apiKey: string }) => {
    const apiKey = String(payload.apiKey || "").trim();
    if (!apiKey) throw new Error("Enter an API key.");
    const validation = await validateApiKey(apiKey);
    session.apiKey = apiKey;
    if (!session.username) session.username = validation.usage?.name || "API key customer";
    saveSession();
    return { session: publicSession(), account: await accountSummary() };
  });

  ipcMain.handle("account:summary", () => accountSummary());

  ipcMain.handle("keys:list", async () => {
    const response = await opsRequest("/flashapi/api/keys");
    const data = await readJson(response, "Could not load API keys.");
    return Array.isArray(data.items) ? data.items.map((item: any) => ({
      id: item.id, name: item.name, status: item.status, unlimited_quota: item.unlimited_quota,
      remain_quota: item.remain_quota, model_limits_enabled: item.model_limits_enabled,
    })) : [];
  });

  ipcMain.handle("keys:create", async (_event, payload: any) => {
    const catalog = await publicCatalog();
    const tiers = tierModels(catalog.map((item: any) => item.model), catalog);
    const selected = Array.isArray(payload.tiers) ? payload.tiers : [];
    const models = availableTiers(tiers).filter((tier) => selected.includes(tier)).flatMap((tier) => tiers[tier]);
    if (!models.length) throw new Error("Select at least one available access mode.");
    const response = await opsRequest("/flashapi/api/keys", {
      method: "POST",
      body: JSON.stringify({ name: payload.name, unlimited_quota: payload.unlimited_quota,
        limit_usd: payload.limit_usd, expires_in_days: payload.expires_in_days, models }),
    });
    const data = await readJson(response, "Could not create API key.");
    return { id: data.id ?? data.data?.id };
  });

  ipcMain.handle("keys:reveal", async (_event, payload: { id: number }) => {
    const response = await opsRequest("/flashapi/api/keys/" + Number(payload.id) + "/reveal", {
      method: "POST", body: "{}",
    });
    const data = await readJson(response, "Could not use this API key.");
    if (typeof data.key !== "string" || !data.key) throw new Error("No usable API key was returned.");
    resumePoints.clear();
    session.apiKey = data.key;
    saveSession();
    return { ok: true };
  });

  ipcMain.handle("catalog:list", async () => {
    const catalog = await publicCatalog();
    return availableTiers(tierModels(catalog.map((item: any) => item.model), catalog));
  });

  ipcMain.handle("models:list", async () => {
    if (!session.apiKey) return [];
    const [allowed, catalog] = await Promise.all([linkedModelIds(session.apiKey), publicCatalog().catch(() => [])]);
    return availableTiers(tierModels(allowed, catalog));
  });

  ipcMain.handle("project:status", () => workspaceRoot ? projects.status(workspaceRoot) : { phase: "stopped", message: "" });
  ipcMain.handle("project:stop", () => workspaceRoot ? projects.stop(workspaceRoot) : { phase: "stopped", message: "" });
  ipcMain.handle("project:start", async (event) => {
    const root = workspaceRoot;
    if (!root) throw new Error("Open a workspace folder before starting the project.");
    return projects.run(root, (status) => sendProject(event.sender, root, status),
      (text) => sendProject(event.sender, root, projects.status(root), text));
  });

  ipcMain.handle("chat:start", async (event, payload: { requestId: string; resumeFrom?: string; model: ModelTier; messages: any[]; attachments?: unknown; temperature?: number; maxTokens?: number; agent?: boolean; mode?: string; autoAllowPowerShell?: boolean; autoApproveFileChanges?: boolean; autoContinue?: boolean }) => {
    if (!session.apiKey) throw new Error("Add an API key before starting chat.");
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(payload.requestId)) throw new Error("Invalid chat request ID.");
    if (payload.model !== "standard" && payload.model !== "uncensored") throw new Error("Choose an available access mode.");
    if (payload.agent && !workspaceRoot) throw new Error("Open a workspace folder first before running plan or agent mode.");
    if (chats.has(payload.requestId)) throw new Error("This request is already active.");
    const attachments = validateAttachments(payload.attachments);
    const writes = payload.agent && payload.mode !== "plan";
    if (writes && writingChat) throw new Error("Another agent is editing the workspace. Use Ask or Plan, or finish that run first.");
    if (writes) writingChat = payload.requestId;
    if (payload.agent) workspaceChats.add(payload.requestId);
    const key = session.apiKey;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60_000)]);
    chats.set(payload.requestId, controller);
    const sender = event.sender;
    const send = (data: any) => {
      if (!sender.isDestroyed()) sender.send("chat:event", { requestId: payload.requestId, ...data });
    };
    const cancelApprovals = () => denyApprovalsFor(payload.requestId);
    const abort = () => controller.abort();
    signal.addEventListener("abort", cancelApprovals);
    sender.once("destroyed", abort);
    void (async () => {
      const root = workspaceRoot;
      const mode = payload.mode === "plan" ? "plan" : payload.mode === "agent" ? "agent" : payload.agent ? "agent" : "ask";
      const candidate = payload.resumeFrom ? resumePoints.get(payload.resumeFrom) : undefined;
      const checkpoint = candidate?.senderId === sender.id && candidate.root === root &&
        candidate.mode === mode && candidate.tier === payload.model ? candidate : undefined;
      const conversation = checkpoint ? [...checkpoint.messages] : (Array.isArray(payload.messages) ? payload.messages : [])
        .filter((message: any) => {
          if (!message || typeof message !== "object") return false;
          if (message.role === "tool") return typeof message.tool_call_id === "string" && message.tool_call_id.length > 0;
          return ["system", "user", "assistant"].includes(message.role) && typeof message.content === "string";
        })
        .map((message: any) => ({ ...message, content: message.content }));
      if (checkpoint) {
        conversation.push({ role: "user", content: "Continue the original task. The preceding tool outputs describe completed actions. Do not repeat changes just because a request was interrupted. Verify the current state and finish any remaining authorized work." });
        if (payload.resumeFrom) resumePoints.delete(payload.resumeFrom);
      }
      const modeTools = mode === "plan"
        ? AGENT_TOOLS.filter((tool) => READ_ONLY_AGENT_TOOLS.has(tool.function.name))
        : AGENT_TOOLS;
      const failedSignatures = new Map<string, number>();
      const readCache = new Map<string, string>();
      let repeatedRounds = 0;
      const maxRounds = 60;
      const maxAutoContinues = 3;
      let autoContinues = 0;
      let toolStep = checkpoint?.steps || 0;
      let lastContinuedAt = toolStep;
      let baseMessages = checkpoint?.baseLength || conversation.length;
      let model = "";
      let round = 0;
      let sessionAccepted = false;
      let lastToolFailed = false;

      function remember() {
        if (!model || !conversation.length || session.apiKey !== key) return;
        resumePoints.delete(payload.requestId);
        resumePoints.set(payload.requestId, {
          senderId: sender.id, root, mode, tier: payload.model, model,
          messages: checkpointContext(conversation, baseMessages), baseLength: baseMessages, steps: toolStep,
        });
        if (resumePoints.size > 10) resumePoints.delete(resumePoints.keys().next().value!);
      }
      try {
        const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
        const [allowed, catalog] = await Promise.all([linkedModelIds(key, probeSignal), publicCatalog(probeSignal).catch(() => [])]);
        const choices = tierModels(allowed, catalog)[payload.model];
        const hasImages = attachments.some((item) => Boolean(item.image));
        const visualModel = hasImages ? choices.find((id) => visionCapable(catalog.find((entry: any) => entry.model === id))) : undefined;
        model = checkpoint && choices.includes(checkpoint.model) ? checkpoint.model : visualModel || choices[0];
        if (!model) throw new ChatFailure("access", "This access mode is unavailable for the active API key.");
        if (checkpoint && model !== checkpoint.model) {
          throw new ChatFailure("access", "The active key no longer has access to this chat's route. Start a new chat or restore its access.");
        }
        if (!checkpoint && attachments.length) {
          const message = conversation.filter((item) => item.role === "user").at(-1);
          if (!message) throw new ChatFailure("invalid-request", "Add a message for the attachments.");
          send({ type: "stage", message: hasImages && !visualModel ? "Reading text from images locally…" : "Preparing attachments…" });
          message.content = await attachmentMessage(message.content, attachments, Boolean(visualModel), (image) => windowsOcr(image, signal));
          signal.throwIfAborted();
        }
        if (!checkpoint) baseMessages = conversation.length;
        const privateNames = [...allowed, ...catalog.flatMap((item: any) => [item.model, item.display_name].filter((name) => typeof name === "string"))];
        const redact = createModelRedactor(privateNames);
        const seenToolIds = new Set<string>(conversation.flatMap((message: any) => message.tool_calls?.map((call: any) => call.id) || []));
        for (let step = 0; step < maxRounds; step++) {
          signal.throwIfAborted();
          round = step + 1;
          compactAgentContext(conversation, baseMessages);
          send({ type: "stage", message: step ? "Reviewing results · round " + (step + 1) : "Waiting for the service…" });
          const roundSignal = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
          const body: Record<string, any> = {
            model,
            messages: conversation,
            stream: true,
            stream_options: { include_usage: true },
            max_tokens: Math.min(4096, payload.maxTokens || 4096),
          };
          if (typeof payload.temperature === "number") body.temperature = payload.temperature;
          if (payload.agent) {
            body.tools = modeTools;
            body.tool_choice = "auto";
          }
          const response = await fetch(API_BASE + "/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + key,
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify(body),
            signal: roundSignal,
          });
          if (!response.ok) {
            const body = await response.json().catch(() => ({})) as { error?: { message?: string }; message?: string };
            throw gatewayFailure(response.status, body.error?.message || body.message || "");
          }
          if (!response.body) throw new ChatFailure("stream", "The chat service returned an empty response.");
          sessionAccepted = true;
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let content = "";
          let reasoning = "";
          let usage: any = null;
          let finishReason: string | null = null;
          const pendingTools: Record<number, { id: string; name: string; arguments: string }> = {};
          let nextToolIndex = 0;
          let lastTextAt = 0;
          let finished = false;
          let receivedDone = false;
          try {
            while (!finished) {
              const { value, done } = await reader.read();
              buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
              if (buffer.length > 2_000_000) throw new ChatFailure("stream", "The response exceeded Studio's stream limit.");
              const lines = buffer.split(/\r?\n/);
              buffer = lines.pop() || "";
              finished = done;
              for (const line of lines) {
                if (!line.startsWith("data:")) continue;
                const raw = line.slice(5).trim();
                if (!raw) continue;
                if (raw === "[DONE]") { receivedDone = true; finished = true; break; }
                let data: any;
                try {
                  data = JSON.parse(raw);
                } catch {
                  continue;
                }
                if (data?.error) {
                  throw typeof data.error.status === "number" ? gatewayFailure(data.error.status, data.error.message) :
                    new ChatFailure("stream", "The chat service stopped the response mid-stream.");
                }
                if (data?.usage) usage = data.usage;
                const choice = data?.choices?.[0];
                if (!choice) continue;
                if (choice.finish_reason) finishReason = choice.finish_reason;
                const delta = choice.delta || {};
                if (typeof delta.content === "string" && delta.content) {
                  if (!content) send({ type: "stage", message: "Receiving a response…" });
                  content += delta.content;
                  if (Date.now() - lastTextAt >= 80) {
                    lastTextAt = Date.now();
                    send({ type: "text", content: redact(content, false) });
                  }
                }
                if (typeof delta.reasoning_content === "string" && reasoning.length < 120_000) reasoning += delta.reasoning_content;
                if (Array.isArray(delta.tool_calls)) {
                  for (const call of delta.tool_calls) {
                    let index: number;
                    if (typeof call?.index === "number") {
                      index = call.index;
                      nextToolIndex = Math.max(nextToolIndex, index + 1);
                    } else if (typeof call?.id === "string" && call.id) {
                      const existing = Object.entries(pendingTools).find(([, item]) => item.id === call.id);
                      if (existing) index = Number(existing[0]);
                      else index = nextToolIndex++;
                    } else {
                      const keys = Object.keys(pendingTools).map(Number);
                      index = keys.length ? Math.max(...keys) : 0;
                    }
                    const entry = pendingTools[index] || { id: "", name: "", arguments: "" };
                    if (typeof call?.id === "string" && call.id) entry.id = call.id;
                    if (typeof call?.function?.name === "string" && call.function.name) entry.name = call.function.name;
                    if (typeof call?.function?.arguments === "string") entry.arguments += call.function.arguments;
                    pendingTools[index] = entry;
                  }
                }
              }
            }
          } finally {
            void reader.cancel().catch(() => null);
            reader.releaseLock();
          }
          send({ type: "text", content: redact(content) });
          if (!receivedDone && !finishReason) throw new ChatFailure("stream", "The chat service disconnected before completing the response.");
          const toolCalls = Object.keys(pendingTools)
            .sort((left, right) => Number(left) - Number(right))
            .map((key, index) => {
              const item = pendingTools[Number(key)];
              return { id: toolCallId(item.id, step * 64 + index, payload.requestId, seenToolIds), name: item.name, arguments: item.arguments || "{}" };
            })
            .filter((item) => /^[A-Za-z0-9_-]{1,128}$/.test(item.name))
            .slice(0, 64);
          if (payload.agent && toolCalls.length) {
            if (content.trim()) send({ type: "note", content: redact(content.trim()), step: step + 1 });
            conversation.push({
              role: "assistant",
              content: content || null,
              ...(reasoning ? { reasoning_content: reasoning.slice(0, 45_000) } : {}),
              tool_calls: toolCalls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
            });
            let reused = 0;
            for (const call of toolCalls) {
              signal.throwIfAborted();
              const signature = call.name + "|" + call.arguments;
              const startedAt = Date.now();
              toolStep += 1;
              send({ type: "tool_start", name: call.name, arguments: redact(call.arguments), step: toolStep, tool_call_id: call.id });
              let output = "";
              let ok = false;
              const cached = readCache.get(signature);
              if (cached !== undefined) {
                reused++;
                conversation.push({ role: "tool", tool_call_id: call.id, content: cached.length > 18_000 ? JSON.stringify({ truncated: true, preview: cached.slice(0, 17_000) }) : cached });
                send({ type: "tool_result", name: call.name, ok: true, output: redact(cached).slice(0, 48_000),
                  durationMs: 0, reused: true, tool_call_id: call.id });
                continue;
              }
              if (!READ_ONLY_AGENT_TOOLS.has(call.name)) readCache.clear();
              try {
                if (mode === "plan" && !READ_ONLY_AGENT_TOOLS.has(call.name)) {
                  throw new Error("Plan mode is read-only. Use read-only tools and present a plan for approval.");
                }
                if ((failedSignatures.get(signature) || 0) >= 2) {
                  throw new Error("Duplicate failing tool call blocked. Change the approach instead of repeating the same call.");
                }
                let parsed: any = {};
                try {
                  parsed = JSON.parse(call.arguments || "{}");
                } catch {
                  throw new Error("Invalid tool arguments JSON.");
                }
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                  throw new Error("Tool arguments must be a JSON object.");
                }
                let streamedOutput = "";
                const result = await executeAgentTool(call.name, parsed, {
                  requestId: payload.requestId, step: toolStep, toolName: call.name, sender, signal, redact,
                  autoAllowPowerShell: payload.autoAllowPowerShell !== false,
                  autoApproveFileChanges: payload.autoApproveFileChanges !== false,
                  onOutput: (text) => {
                    const chunk = text.slice(0, Math.max(0, 12_000 - streamedOutput.length));
                    if (!chunk) return;
                    streamedOutput += chunk;
                    send({ type: "tool_output", output: redact(streamedOutput, false), tool_call_id: call.id });
                  },
                });
                output = JSON.stringify(result);
                ok = !(result && typeof result === "object" && (("ok" in result && result.ok === false) || "error" in result));
                lastToolFailed = !ok;
                if (!ok) failedSignatures.set(signature, (failedSignatures.get(signature) || 0) + 1);
                else if (READ_ONLY_AGENT_TOOLS.has(call.name) && readCache.size < 48) readCache.set(signature, output);
                send({ type: "tool_result", name: call.name, ok, output: redact(output).slice(0, 48_000), durationMs: Date.now() - startedAt, tool_call_id: call.id });
              } catch (error: any) {
                if (signal.aborted) throw error;
                lastToolFailed = true;
                failedSignatures.set(signature, (failedSignatures.get(signature) || 0) + 1);
                output = JSON.stringify({ error: error?.message || "Tool failed." });
                send({ type: "tool_result", name: call.name, ok: false, output: redact(output), durationMs: Date.now() - startedAt, tool_call_id: call.id });
              }
              // Keep tool results valid JSON when bounding the context.
              const excerpt = output.length > 18_000
                ? JSON.stringify({ truncated: true, preview: output.slice(0, 17_000) }) : output;
              conversation.push({ role: "tool", tool_call_id: call.id, content: excerpt });
              signal.throwIfAborted();
            }
            repeatedRounds = reused === toolCalls.length ? repeatedRounds + 1 : 0;
            if (repeatedRounds >= 3) {
              send({ type: "note", content: "Paused after repeated reads returned the same results. Review the timeline or give the agent a more specific next step.", step: step + 1 });
              remember();
              send({ type: "done", finishReason: "incomplete", steps: step + 1 });
              return;
            }
            continue;
          }
          const incomplete = /^\s*\[\[TASK_INCOMPLETE\]\]\s*$/m.test(content);
          if (mode === "agent" && payload.autoContinue !== false && incomplete &&
              step < maxRounds - 1 && autoContinues < maxAutoContinues && toolStep > lastContinuedAt) {
            autoContinues += 1;
            lastContinuedAt = toolStep;
            send({ type: "note", content: redact(content), step: step + 1 });
            conversation.push({ role: "assistant", content });
            conversation.push({ role: "user", content: "Resume the remaining authorized work. Stop and explain any blocker that requires my input." });
            continue;
          }
          if (!content.trim()) throw new ChatFailure("stream", "The chat service returned no final answer.");
          if (incomplete || finishReason === "length") remember();
          send({ type: "done", usage, finishReason: incomplete ? "incomplete" : finishReason, steps: step + 1 });
          return;
        }
        remember();
        send({ type: "done", usage: null, finishReason: "max_rounds", steps: maxRounds });
      } catch (error: unknown) {
        remember();
        if (controller.signal.aborted) {
          send({ type: "done", usage: null, finishReason: "aborted" });
        } else {
          const failure = classifyChatFailure(error);
          logEvent("warn", "chat interrupted", "reason=" + failure.reason + " status=" + (failure.status ?? "-") +
            " round=" + round + " toolSteps=" + toolStep + " accepted=" + sessionAccepted);
          const evidence = lastToolFailed ? " The last tool also failed. Its output is in the activity timeline." : "";
          const resume = resumePoints.has(payload.requestId) ? " Choose Continue to resume from the saved results." : "";
          send({ type: "error", message: failure.message + evidence + resume });
        }
      } finally {
        signal.removeEventListener("abort", cancelApprovals);
        sender.removeListener("destroyed", abort);
        cancelApprovals();
        chats.delete(payload.requestId);
        workspaceChats.delete(payload.requestId);
        if (writingChat === payload.requestId) writingChat = "";
      }
    })();
    return { started: true };
  });

  ipcMain.handle("chat:abort", (_event, payload: { requestId: string }) => {
    denyApprovalsFor(payload.requestId);
    const controller = chats.get(payload.requestId);
    if (controller) controller.abort();
    return { aborted: Boolean(controller) };
  });

  ipcMain.handle("chat:approval", (_event, payload: { approvalId: string; allow: boolean }) => {
    const entry = pendingApprovals.get(String(payload?.approvalId || ""));
    if (!entry) return { ok: false, message: "This approval request is no longer active." };
    pendingApprovals.delete(String(payload.approvalId));
    entry.resolve(Boolean(payload.allow));
    return { ok: true };
  });

  function requireIdleWorkspace() {
    if (workspaceChats.size) throw new Error("Finish or stop the active workspace chat before changing project folders.");
  }

  ipcMain.handle("workspace:current", () => workspaceInfo());

  ipcMain.handle("workspace:open", async () => {
    requireIdleWorkspace();
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths.length) return null;
    const chosen = path.resolve(result.filePaths[0]);
    workspaceRoots = [{ path: chosen, name: path.basename(chosen) }];
    workspaceRoot = chosen;
    persistWorkspace();
    return workspaceInfo();
  });

  ipcMain.handle("workspace:addRoot", async () => {
    requireIdleWorkspace();
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
    if (result.canceled || !result.filePaths.length) return null;
    const chosen = path.resolve(result.filePaths[0]);
    if (!workspaceRoots.some((root) => root.path.toLowerCase() === chosen.toLowerCase())) {
      workspaceRoots.push({ path: chosen, name: path.basename(chosen) });
    }
    if (!workspaceRoot) workspaceRoot = workspaceRoots[0].path;
    persistWorkspace();
    return { added: chosen, workspace: workspaceInfo() };
  });

  ipcMain.handle("workspace:removeRoot", async (_event, payload: { path: string }) => {
    requireIdleWorkspace();
    const target = path.resolve(String(payload?.path || ""));
    workspaceRoots = workspaceRoots.filter((root) => root.path.toLowerCase() !== target.toLowerCase());
    workspaceRoot = workspaceRoots[0]?.path || null;
    persistWorkspace();
    return workspaceInfo();
  });

  ipcMain.handle("workspace:renameRoot", async (_event, payload: { path: string; name: string }) => {
    const target = path.resolve(String(payload?.path || ""));
    const name = String(payload?.name || "").trim();
    if (!name || name.length > 80) throw new Error("Enter a root name up to 80 characters.");
    const root = workspaceRoots.find((item) => item.path.toLowerCase() === target.toLowerCase());
    if (!root) throw new Error("Workspace root not found.");
    root.name = name;
    persistWorkspace();
    return workspaceInfo();
  });

  ipcMain.handle("workspace:set", async (_event, payload: { path: string }) => {
    requireIdleWorkspace();
    const candidate = path.resolve(String(payload?.path || ""));
    const stat = await fsp.stat(candidate);
    if (!stat.isDirectory()) throw new Error("The workspace path must be a folder.");
    workspaceRoots = [{ path: candidate, name: path.basename(candidate) }];
    workspaceRoot = candidate;
    persistWorkspace();
    return workspaceInfo();
  });

  ipcMain.handle("workspace:clear", () => {
    requireIdleWorkspace();
    workspaceRoots = [];
    workspaceRoot = null;
    persistWorkspace();
    return null;
  });

  ipcMain.handle("workspace:openFromFile", async () => {
    requireIdleWorkspace();
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Open Workspace from File",
      properties: ["openFile"],
      filters: [{ name: "Workspace files", extensions: ["bf16-workspace", "code-workspace", "json"] }],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const file = result.filePaths[0];
    const parsed = JSON.parse(await fsp.readFile(file, "utf8"));
    const folders = Array.isArray(parsed?.folders) ? parsed.folders : [];
    const base = path.dirname(file);
    const next: WorkspaceRoot[] = [];
    for (const folder of folders) {
      const raw = typeof folder === "string" ? folder : folder?.path;
      if (typeof raw !== "string" || !raw.trim()) continue;
      const resolved = path.resolve(base, raw.trim());
      try {
        if (!(await fsp.stat(resolved)).isDirectory()) continue;
      } catch { continue; }
      if (next.some((root) => root.path.toLowerCase() === resolved.toLowerCase())) continue;
      next.push({ path: resolved, name: String((typeof folder === "object" && folder?.name) || path.basename(resolved)) });
    }
    if (!next.length) throw new Error("No existing folders were found in that workspace file.");
    workspaceRoots = next;
    workspaceRoot = next[0].path;
    persistWorkspace();
    return workspaceInfo();
  });

  ipcMain.handle("workspace:saveWorkspace", async (_event, payload: { saveAs?: boolean; path?: string }) => {
    if (!workspaceRoots.length) throw new Error("Open at least one workspace folder before saving a workspace.");
    const contents = JSON.stringify({
      folders: workspaceRoots.map((root) => ({ path: root.path, name: root.name })),
      settings: {},
    }, null, 2);
    let target = payload?.path || "";
    if (!target || payload?.saveAs) {
      if (!mainWindow) return null;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: "Save Bf16Tech Workspace",
        defaultPath: target || path.join(workspaceRoot || os.homedir(), "workspace.bf16-workspace"),
        filters: [{ name: "Bf16Tech Workspace", extensions: ["bf16-workspace", "code-workspace", "json"] }],
      });
      if (result.canceled || !result.filePath) return null;
      target = result.filePath;
    }
    await fsp.writeFile(target, contents, "utf8");
    return { path: target };
  });

  ipcMain.handle("workspace:list", async (_event, payload: { dir: string }) => listDirectory(payload.dir));
  ipcMain.handle("workspace:read", async (_event, payload: { path: string }) => {
    const target = withinWorkspace(payload.path);
    const stat = await fsp.stat(target);
    if (!stat.isFile()) throw new Error("The workspace entry is not a regular file.");
    if (stat.size > 5_000_000) throw new Error("File is too large to open in the editor (limit 5 MB).");
    const buffer = await fsp.readFile(target, { signal: AbortSignal.timeout(8_000) });
    return { path: target, binary: buffer.includes(0), content: buffer.includes(0) ? "" : buffer.toString("utf8"), size: stat.size };
  });
  ipcMain.handle("workspace:write", async (_event, payload: { path: string; content: string }) => {
    const target = withinWorkspace(payload.path);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, String(payload.content ?? ""), "utf8");
    return { ok: true, path: target };
  });
  ipcMain.handle("workspace:create", async (_event, payload: { dir: string; name: string; type: "file" | "directory" }) => {
    const dir = withinWorkspace(payload.dir);
    const name = String(payload.name || "").trim();
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) throw new Error("Enter a valid name.");
    const target = path.join(dir, name);
    withinWorkspace(target);
    if (payload.type === "directory") await fsp.mkdir(target, { recursive: false });
    else await fsp.writeFile(target, "", { encoding: "utf8", flag: "wx" });
    return { name, path: target, type: payload.type };
  });
  ipcMain.handle("workspace:search", (_event, payload: { query: string }) => searchWorkspace(String(payload.query || "")));
  ipcMain.handle("workspace:rename", async (_event, payload: { path: string; name: string }) => {
    const target = withinWorkspace(payload.path);
    const name = String(payload.name || "").trim();
    if (!name || name === "." || name === ".." || /[\\/]/.test(name)) throw new Error("Enter a valid name.");
    const next = path.join(path.dirname(target), name);
    withinWorkspace(next);
    await fsp.rename(target, next);
    return { name, path: next, type: "file" };
  });
  ipcMain.handle("workspace:delete", async (_event, payload: { path: string }) => {
    const target = withinWorkspace(payload.path);
    if (workspaceRoots.some((root) => path.resolve(root.path) === path.resolve(target))) {
      throw new Error("Cannot delete a workspace root folder.");
    }
    await fsp.rm(target, { recursive: true, force: false });
    return { ok: true };
  });
  ipcMain.handle("git:status", () => gitStatus());
  ipcMain.handle("git:diff", (_event, payload: { path?: string; staged?: boolean }) => gitDiff(payload?.path, Boolean(payload?.staged)));
  ipcMain.handle("git:commit", (_event, payload: { message: string }) => gitCommit(payload?.message));

  ipcMain.handle("terminal:create", (event, payload: { cols: number; rows: number; cwd?: string }) => {
    const id = `term_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const shellInfo = resolvePowerShell();
    let cwd = workspaceRoot || os.homedir();
    if (payload?.cwd) {
      try {
        const requested = withinWorkspace(payload.cwd);
        if (fs.existsSync(requested) && fs.statSync(requested).isDirectory()) cwd = requested;
      } catch { /* keep default workspace root */ }
    }
    const sender = event.sender;
    let pty: any = null;
    try {
      // Optional native dependency: enables a real interactive PowerShell PTY.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      pty = require("node-pty");
    } catch {
      pty = null;
    }
    let startedPty = false;
    if (pty && typeof pty.spawn === "function") {
      try {
        const child = pty.spawn(shellInfo.command, shellInfo.args, {
          name: "xterm-256color",
          cols: Math.max(20, payload.cols || 100),
          rows: Math.max(5, payload.rows || 24),
          cwd,
          env: { ...process.env, TERM: "xterm-256color" },
        });
        child.onData((data: string) => {
          if (!sender.isDestroyed()) sender.send("terminal:data", { id, data });
        });
        child.onExit(() => {
          terminals.delete(id);
          if (!sender.isDestroyed()) sender.send("terminal:exit", { id });
        });
        terminals.set(id, { kind: "pty", process: child, shell: shellInfo.label });
        startedPty = true;
      } catch (error: any) {
        logEvent("warn", "PTY spawn failed; using pipe fallback", error?.message || String(error));
      }
    }
    if (!startedPty) {
      const args = shellInfo.args.concat(["-NoLogo"]);
      try {
        const child = spawn(shellInfo.command, args, { cwd, env: process.env, windowsHide: true });
        child.stdout?.on("data", (data: Buffer) => {
          if (!sender.isDestroyed()) sender.send("terminal:data", { id, data: data.toString("utf8").replace(/\n/g, "\r\n") });
        });
        child.stderr?.on("data", (data: Buffer) => {
          if (!sender.isDestroyed()) sender.send("terminal:data", { id, data: data.toString("utf8").replace(/\n/g, "\r\n") });
        });
        child.on("error", (error: any) => {
          logEvent("error", "terminal shell failed", error?.message || String(error));
          if (!sender.isDestroyed()) sender.send("terminal:data", { id, data: "\r\n[terminal error] " + String(error?.message || error) + "\r\n" });
          terminals.delete(id);
          if (!sender.isDestroyed()) sender.send("terminal:exit", { id });
        });
        child.on("exit", () => {
          terminals.delete(id);
          if (!sender.isDestroyed()) sender.send("terminal:exit", { id });
        });
        terminals.set(id, { kind: "pipe", process: child, shell: shellInfo.label });
      } catch (error: any) {
        logEvent("error", "terminal spawn threw", error?.message || String(error));
        if (!sender.isDestroyed()) sender.send("terminal:data", { id, data: "\r\n[terminal error] " + String(error?.message || error) + "\r\n" });
      }
    }
    return { id, shell: shellInfo.label, cwd };
  });

  ipcMain.handle("terminal:input", (_event, payload: { id: string; data: string }) => {
    const record = terminals.get(payload.id);
    if (!record) return { ok: false };
    try {
      if (record.kind === "pty") record.process.write(String(payload.data ?? ""));
      else record.process.stdin.write(String(payload.data ?? ""));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.handle("terminal:resize", (_event, payload: { id: string; cols: number; rows: number }) => {
    const record = terminals.get(payload.id);
    if (record?.kind === "pty") {
      try { record.process.resize(Math.max(20, payload.cols || 100), Math.max(5, payload.rows || 24)); } catch { /* ignore */ }
    }
    return { ok: true };
  });

  ipcMain.handle("terminal:dispose", (_event, payload: { id: string }) => {
    const record = terminals.get(payload.id);
    if (!record) return { ok: false };
    try { record.process.kill(); } catch { /* ignore */ }
    terminals.delete(payload.id);
    return { ok: true };
  });

  ipcMain.handle("shell:openExternal", (_event, payload: { url: string }) => {
    const url = String(payload.url || "");
    if (/^https?:\/\//i.test(url)) return shell.openExternal(url);
    return false;
  });

  ipcMain.handle("app:copyText", (_event, payload: { text: string }) => {
    clipboard.writeText(String(payload?.text ?? ""));
    return true;
  });

  ipcMain.handle("shell:showItem", (_event, payload: { path: string }) => {
    const target = withinWorkspace(String(payload?.path || ""));
    shell.showItemInFolder(target);
    return true;
  });

  ipcMain.handle("workspace:pickFile", async () => {
    requireIdleWorkspace();
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Open File",
      defaultPath: workspaceRoot || os.homedir(),
      properties: ["openFile"],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const target = withinWorkspace(result.filePaths[0]);
    return { path: target, root: rootForPath(target)?.path || workspaceRoot };
  });

  ipcMain.handle("window:action", async (_event, payload: { action: string }) => {
    if (!mainWindow) return false;
    const win = mainWindow;
    switch (payload?.action) {
      case "minimize": win.minimize(); break;
      case "maximize": if (win.isMaximized()) win.unmaximize(); else win.maximize(); break;
      case "restore": win.unmaximize(); break;
      case "close": win.close(); break;
      case "reload": win.reload(); break;
      case "fullscreen": win.setFullScreen(!win.isFullScreen()); break;
      case "zoomIn": win.webContents.setZoomFactor(Math.min(2, win.webContents.getZoomFactor() + 0.1)); break;
      case "zoomOut": win.webContents.setZoomFactor(Math.max(0.5, win.webContents.getZoomFactor() - 0.1)); break;
      case "zoomReset": win.webContents.setZoomFactor(1); break;
      case "devtools": win.webContents.toggleDevTools(); break;
      default: return false;
    }
    return true;
  });

  ipcMain.handle("app:newWindow", () => {
    createWindow();
    return true;
  });

  ipcMain.handle("app:log", (_event, payload: { level?: string; message?: string; detail?: string }) => {
    logEvent(String(payload?.level || "renderer"), String(payload?.message || "client log"), String(payload?.detail || ""));
    return true;
  });

  ipcMain.handle("run:script", async (_event, payload: { kind: "file" | "tests"; path?: string }) => {
    if (!workspaceRoot) throw new Error("Open a workspace folder first.");
    const kind = payload?.kind;
    let command = "";
    let args: string[] = [];
    if (kind === "file") {
      const target = withinWorkspace(String(payload?.path || ""));
      const ext = path.extname(target).toLowerCase();
      const quoted = "'" + target.replace(/'/g, "''") + "'";
      if (ext === ".ps1") {
        const shell = resolvePowerShell();
        command = shell.command;
        args = shell.args.filter((arg) => arg !== "-NoExit").concat(["-NoProfile", "-NonInteractive", "-File", target]);
      } else if ([".js", ".mjs", ".cjs"].includes(ext)) {
        command = "node"; args = [target];
      } else if (ext === ".py") {
        command = "python"; args = [target];
      } else if (ext === ".sh") {
        command = "bash"; args = [target];
      } else if (ext === ".cmd" || ext === ".bat") {
        command = "cmd.exe"; args = ["/c", target];
      } else if (ext === ".psm1") {
        const shell = resolvePowerShell();
        command = shell.command;
        args = shell.args.filter((arg) => arg !== "-NoExit").concat(["-NoProfile", "-NonInteractive", "-Command", "& " + quoted]);
      } else {
        throw new Error("Run Current File supports .ps1, .js, .mjs, .cjs, .py, .sh, .cmd and .bat files.");
      }
    } else if (kind === "tests") {
      const pkgPath = path.join(workspaceRoot, "package.json");
      let hasNpmTest = false;
      try {
        const pkg = JSON.parse(await fsp.readFile(pkgPath, "utf8"));
        hasNpmTest = Boolean(pkg?.scripts?.test);
      } catch { hasNpmTest = false; }
      if (hasNpmTest) {
        command = process.platform === "win32" ? "npm.cmd" : "npm";
        args = ["test", "--", "--runInBand"];
      } else {
        command = "python"; args = ["-m", "pytest", "-q"];
      }
    } else {
      throw new Error("Unknown run request.");
    }
    const result = await runProcess(command, args, workspaceRoot, 120000);
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    return { ok: result.code === 0, code: result.code, output: output || "(no output)" };
  });

  ipcMain.handle("git:run", async (_event, payload: { action: string; value?: string }) => {
    if (!workspaceRoot) throw new Error("Open a workspace folder first.");
    const action = String(payload?.action || "");
    const value = String(payload?.value || "").trim();
    const map: Record<string, string[]> = {
      init: ["init"],
      stageAll: ["add", "-A"],
      unstageAll: ["reset"],
      push: ["push"],
      pull: ["pull"],
      fetch: ["fetch"],
      stash: ["stash", "push", "-u"],
      applyStash: ["stash", "pop"],
      history: ["log", "--oneline", "--decorate", "-n", "30"],
    };
    let args = map[action];
    if (action === "commit") {
      if (!value) throw new Error("Enter a commit message.");
      args = ["commit", "-m", value];
    } else if (action === "amend") {
      args = value ? ["commit", "--amend", "-m", value] : ["commit", "--amend", "--no-edit"];
    } else if (action === "createBranch") {
      if (!value) throw new Error("Enter a branch name.");
      args = ["switch", "-c", value];
    } else if (action === "switchBranch") {
      if (!value) throw new Error("Enter a branch name.");
      args = ["switch", value];
    } else if (action === "merge") {
      if (!value) throw new Error("Enter a branch name.");
      args = ["merge", value];
    } else if (action === "rebase") {
      if (!value) throw new Error("Enter a branch name.");
      args = ["rebase", value];
    } else if (action === "remotes") {
      args = ["remote", "-v"];
    }
    if (!args) throw new Error("Unknown Git command.");
    const result = await runProcess("git", args, workspaceRoot, action === "push" || action === "pull" ? 120000 : 30000);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout || "Git command failed.").trim());
    return { output: (result.stdout || result.stderr || "").trim() };
  });
}

function sendCommand(id: string) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app:command", id);
}

function buildAppMenu() {
  const cmd = (label: string, id: string, accelerator?: string, enabled = true): Electron.MenuItemConstructorOptions => ({
    label,
    accelerator,
    enabled,
    click: () => sendCommand(id),
  });
  const pending = (label: string): Electron.MenuItemConstructorOptions => ({ label: label + " (pending)", enabled: false });
  return Menu.buildFromTemplate([
    {
      label: "File",
      submenu: [
        cmd("New Text File", "file.newTextFile", "Ctrl+N"),
        cmd("New File", "file.new", "Ctrl+Alt+N"),
        cmd("New Folder", "file.newFolder"),
        cmd("New Window", "file.newWindow", "Ctrl+Shift+N"),
        { type: "separator" },
        cmd("Open File...", "file.openFile", "Ctrl+O"),
        cmd("Open Folder...", "file.openFolder", "Ctrl+K Ctrl+O"),
        cmd("Open Workspace from File...", "workspace.openFile"),
        pending("Open Recent"),
        { type: "separator" },
        cmd("Add Folder to Workspace...", "workspace.addFolder"),
        cmd("Remove Folder from Workspace...", "workspace.removeFolder"),
        cmd("Save Workspace", "workspace.save", "Ctrl+Shift+S"),
        cmd("Save Workspace As...", "workspace.saveAs"),
        pending("Duplicate Workspace"),
        { type: "separator" },
        cmd("Save", "file.save", "Ctrl+S"),
        cmd("Save As...", "file.saveAs", "Ctrl+Shift+S"),
        cmd("Save All", "file.saveAll"),
        cmd("Auto Save", "file.autoSave"),
        cmd("Revert File", "file.revert"),
        { type: "separator" },
        cmd("Close Editor", "file.closeEditor", "Ctrl+W"),
        cmd("Close All Editors", "file.closeAll"),
        cmd("Close Folder", "workspace.closeFolder"),
        cmd("Close Workspace", "workspace.close"),
        { type: "separator" },
        cmd("Preferences...", "app.preferences", "Ctrl+,"),
        { type: "separator" },
        { label: "Exit", role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { label: "Undo", role: "undo", accelerator: "Ctrl+Z" },
        { label: "Redo", role: "redo", accelerator: "Ctrl+Y" },
        { type: "separator" },
        { label: "Cut", role: "cut", accelerator: "Ctrl+X" },
        { label: "Copy", role: "copy", accelerator: "Ctrl+C" },
        { label: "Paste", role: "paste", accelerator: "Ctrl+V" },
        { label: "Select All", role: "selectAll", accelerator: "Ctrl+A" },
        { type: "separator" },
        cmd("Find", "edit.find", "Ctrl+F"),
        cmd("Replace", "edit.replace", "Ctrl+H"),
        cmd("Find in Files", "edit.findInFiles", "Ctrl+Shift+F"),
        cmd("Replace in Files", "edit.replaceInFiles", "Ctrl+Shift+H"),
        { type: "separator" },
        cmd("Toggle Line Comment", "edit.lineComment", "Ctrl+/"),
        cmd("Toggle Block Comment", "edit.blockComment", "Shift+Alt+A"),
        cmd("Emmet: Expand Abbreviation", "edit.emmet", "Tab"),
        { type: "separator" },
        cmd("Format Document", "edit.formatDocument", "Shift+Alt+F"),
        cmd("Format Selection", "edit.formatSelection", "Ctrl+K Ctrl+F"),
      ],
    },
    {
      label: "Selection",
      submenu: [
        { label: "Select All", role: "selectAll", accelerator: "Ctrl+A" },
        cmd("Expand Selection", "selection.expand", "Shift+Alt+Right"),
        cmd("Shrink Selection", "selection.shrink", "Shift+Alt+Left"),
        cmd("Copy Line Up", "selection.copyLineUp", "Shift+Alt+Up"),
        cmd("Copy Line Down", "selection.copyLineDown", "Shift+Alt+Down"),
        cmd("Move Line Up", "selection.moveLineUp", "Alt+Up"),
        cmd("Move Line Down", "selection.moveLineDown", "Alt+Down"),
        cmd("Duplicate Selection", "selection.duplicate"),
        { type: "separator" },
        cmd("Add Cursor Above", "selection.cursorAbove", "Ctrl+Alt+Up"),
        cmd("Add Cursor Below", "selection.cursorBelow", "Ctrl+Alt+Down"),
        cmd("Select All Occurrences", "selection.allOccurrences", "Ctrl+Shift+L"),
        cmd("Column Selection Mode", "selection.columnSelection"),
      ],
    },
    {
      label: "View",
      submenu: [
        cmd("Command Palette...", "view.commandPalette", "Ctrl+Shift+P"),
        cmd("Quick Open File...", "go.file", "Ctrl+P"),
        { type: "separator" },
        cmd("Explorer", "view.explorer", "Ctrl+Shift+E"),
        cmd("Search", "view.search", "Ctrl+Shift+F"),
        cmd("Source Control", "view.git", "Ctrl+Shift+G"),
        pending("Run and Debug"),
        pending("Extensions"),
        cmd("AI Chat", "view.chat"),
        pending("AI Agent Manager"),
        pending("Problems"),
        pending("Output"),
        pending("Debug Console"),
        cmd("Terminal", "view.terminal", "Ctrl+`"),
        pending("Timeline"),
        pending("Testing"),
        pending("Notifications"),
        { type: "separator" },
        cmd("Toggle Primary Sidebar", "view.toggleSidebar", "Ctrl+B"),
        cmd("Toggle Secondary Sidebar", "view.toggleChat", "Ctrl+Alt+B"),
        cmd("Toggle Panel", "view.terminal", "Ctrl+J"),
        pending("Editor Layout"),
        cmd("Full Screen", "view.fullscreen", "F11"),
        cmd("Zen Mode", "view.zen", "Ctrl+K Z"),
        { type: "separator" },
        cmd("Zoom In", "view.zoomIn", "Ctrl+="),
        cmd("Zoom Out", "view.zoomOut", "Ctrl+-"),
        cmd("Reset Zoom", "view.zoomReset", "Ctrl+0"),
      ],
    },
    {
      label: "Go",
      submenu: [
        cmd("Back", "go.back", "Alt+Left"),
        cmd("Forward", "go.forward", "Alt+Right"),
        pending("Last Edit Location"),
        { type: "separator" },
        cmd("Go to File...", "go.file", "Ctrl+P"),
        pending("Go to Symbol in Workspace"),
        cmd("Go to Symbol in Editor...", "go.symbol", "Ctrl+Shift+O"),
        cmd("Go to Definition", "go.definition", "F12"),
        pending("Go to Declaration"),
        pending("Go to Implementation"),
        cmd("Go to References", "go.references", "Shift+F12"),
        pending("Go to Type Definition"),
        cmd("Go to Line/Column...", "go.line", "Ctrl+G"),
        { type: "separator" },
        cmd("Next Problem", "go.nextProblem", "F8"),
        cmd("Previous Problem", "go.prevProblem", "Shift+F8"),
      ],
    },
    {
      label: "Run",
      submenu: [
        pending("Start Debugging"),
        pending("Run Without Debugging"),
        pending("Stop Debugging"),
        pending("Restart Debugging"),
        pending("Step Over"),
        pending("Step Into"),
        pending("Step Out"),
        pending("Continue"),
        pending("Toggle Breakpoint"),
        pending("Enable All Breakpoints"),
        pending("Disable All Breakpoints"),
        pending("Remove All Breakpoints"),
        pending("Add Debug Configuration"),
        { type: "separator" },
        cmd("Run Project", "run.project"),
        cmd("Run Tests", "run.tests"),
        cmd("Run Current File", "run.currentFile"),
      ],
    },
    {
      label: "Terminal",
      submenu: [
        cmd("New Terminal", "terminal.new", "Ctrl+Shift+`"),
        cmd("New Terminal in Workspace Folder", "terminal.newWorkspace"),
        pending("New Terminal with Profile"),
        pending("Split Terminal"),
        pending("Rename Terminal"),
        pending("Switch Terminal"),
        pending("Move Terminal to Editor"),
        cmd("Clear Terminal", "terminal.clear"),
        cmd("Kill Terminal", "terminal.kill"),
        pending("Kill All Terminals"),
        pending("Select Default Profile"),
        pending("Configure Terminal Settings"),
        pending("Run Task"),
        pending("Run Build Task"),
        pending("Run Test Task"),
        pending("Configure Tasks"),
        pending("Show Running Tasks"),
        pending("Restart Running Task"),
        pending("Terminate Task"),
      ],
    },
    {
      label: "AI",
      submenu: [
        cmd("New Chat", "ai.newChat"),
        pending("New Agent Session"),
        pending("Open Agent Manager"),
        { type: "separator" },
        cmd("Ask AI", "ai.ask"),
        cmd("Edit with AI", "ai.edit"),
        cmd("Plan with AI", "ai.plan"),
        cmd("Build with AI", "ai.agent"),
        cmd("Explain Code", "ai.explain"),
        cmd("Fix Code", "ai.fix"),
        cmd("Refactor Code", "ai.refactor"),
        cmd("Generate Tests", "ai.tests"),
        cmd("Generate Documentation", "ai.document"),
        cmd("Review Code", "ai.review"),
        cmd("Analyze Workspace", "ai.analyze"),
        pending("Index Workspace"),
        { type: "separator" },
        pending("Manage Models"),
        pending("Manage Providers"),
        cmd("Manage API Keys", "ai.keys"),
        pending("Manage MCP Servers"),
        pending("Manage Agent Permissions"),
        pending("Agent Rules"),
        pending("Agent Skills"),
        pending("Prompt Library"),
        cmd("Conversation History / Clear", "ai.history"),
        pending("Usage and Billing"),
        cmd("AI Settings", "app.preferences"),
      ],
    },
    {
      label: "Git",
      submenu: [
        cmd("Initialize Repository", "git.init"),
        pending("Clone Repository"),
        pending("Open Repository"),
        { type: "separator" },
        cmd("Stage Changes", "git.stageAll"),
        cmd("Unstage Changes", "git.unstageAll"),
        cmd("Commit...", "git.commit"),
        cmd("Amend Commit...", "git.amend"),
        { type: "separator" },
        cmd("Push", "git.push"),
        cmd("Pull", "git.pull"),
        cmd("Fetch", "git.fetch"),
        pending("Sync Changes"),
        { type: "separator" },
        cmd("Create Branch...", "git.createBranch"),
        cmd("Switch Branch...", "git.switchBranch"),
        cmd("Merge Branch...", "git.merge"),
        cmd("Rebase...", "git.rebase"),
        { type: "separator" },
        cmd("Stash Changes", "git.stash"),
        cmd("Apply Stash", "git.applyStash"),
        cmd("View History", "git.history"),
        pending("Compare Branches"),
        pending("Resolve Conflicts"),
        cmd("Manage Remotes", "git.remotes"),
      ],
    },
    {
      label: "Window",
      submenu: [
        cmd("New Window", "file.newWindow"),
        pending("Switch Window"),
        cmd("Reload Window", "window.reload"),
        { type: "separator" },
        cmd("Minimize", "window.minimize"),
        cmd("Maximize", "window.maximize"),
        cmd("Restore Window", "window.restore"),
        cmd("Close Window", "window.close"),
        { type: "separator" },
        cmd("Developer Tools", "window.devtools", "Ctrl+Shift+I"),
      ],
    },
    {
      label: "Help",
      submenu: [
        cmd("Welcome", "help.welcome"),
        pending("Getting Started"),
        cmd("Documentation", "help.docs"),
        cmd("Keyboard Shortcuts", "help.shortcuts"),
        pending("Release Notes"),
        pending("Check for Updates"),
        cmd("Report Issue", "help.issue"),
        pending("Export Diagnostic Logs"),
        cmd("Contact Support", "help.support"),
        cmd("About Bf16Tech Studio", "help.about"),
      ],
    },
  ]);
}

let rendererRecoveryAt = 0;
let rendererRecoveryCount = 0;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: "#0b0f14",
    title: "Bf16Tech Studio",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    logEvent("error", "renderer process gone", JSON.stringify(details));
    denyAllApprovals();
    if (details.reason === "clean-exit") return;
    const now = Date.now();
    if (now - rendererRecoveryAt > 60000) rendererRecoveryCount = 0;
    rendererRecoveryAt = now;
    rendererRecoveryCount += 1;
    if (rendererRecoveryCount <= 2 && mainWindow && !mainWindow.isDestroyed()) {
      setTimeout(() => { try { mainWindow?.webContents.reload(); } catch { /* ignore */ } }, 700);
    }
  });
  mainWindow.on("unresponsive", () => logEvent("warn", "window became unresponsive"));
  mainWindow.on("closed", () => { denyAllApprovals(); mainWindow = null; });
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
  mainWindow.on("closed", () => { mainWindow = null; });
}

app.on("child-process-gone", (_event, details) => {
  logEvent("error", "child process gone", JSON.stringify(details));
});

function workspacesFromArgs() {
  const args = process.argv.slice(1);
  const found: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    let value = "";
    if (arg.startsWith("--workspace=")) value = arg.slice("--workspace=".length);
    else if (arg === "--workspace" && args[index + 1]) value = args[index + 1];
    if (!value) continue;
    try {
      const resolved = path.resolve(value.replace(/^"|"$/g, ""));
      if (fs.statSync(resolved).isDirectory() && !found.some((item) => item.toLowerCase() === resolved.toLowerCase())) found.push(resolved);
    } catch { /* ignore invalid CLI workspace */ }
  }
  return found;
}

app.whenReady().then(() => {
  loadSession();
  const cliWorkspaces = workspacesFromArgs();
  if (cliWorkspaces.length) {
    workspaceRoots = cliWorkspaces.map((item) => ({ path: item, name: path.basename(item) }));
    workspaceRoot = workspaceRoots[0].path;
    persistWorkspace();
  }
  registerIpc();
  createWindow();
  Menu.setApplicationMenu(buildAppMenu());
  logEvent("info", "app started", "version=" + app.getVersion());
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  for (const record of terminals.values()) {
    try { record.process.kill(); } catch { /* ignore */ }
  }
  terminals.clear();
  if (process.platform !== "darwin") app.quit();
});
