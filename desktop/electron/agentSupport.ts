import fs from "node:fs";
import path from "node:path";

export type WorkspaceFolder = { path: string; name: string };

function isWithinRoot(root: string, candidate: string) {
  const resolved = path.resolve(candidate);
  const relative = path.relative(path.resolve(root), resolved);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function existingPath(candidate: string, roots: WorkspaceFolder[]) {
  try {
    if (!fs.existsSync(candidate)) return false;
  } catch {
    return false;
  }
  return roots.some((root) => isWithinRoot(root.path, candidate));
}

function parentExists(candidate: string, roots: WorkspaceFolder[]) {
  return existingPath(path.dirname(candidate), roots);
}

function stripRootPrefix(raw: string, root: WorkspaceFolder) {
  const normalized = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  const names = [root.name, path.basename(root.path)].filter(Boolean);
  for (const name of names) {
    if (normalized.toLowerCase() === name.toLowerCase()) return "";
    const prefix = name.toLowerCase() + "/";
    if (normalized.toLowerCase().startsWith(prefix)) return normalized.slice(name.length + 1);
  }
  return null;
}

function remapMissingAbsolute(raw: string, roots: WorkspaceFolder[]) {
  const normalized = raw.replace(/\\/g, "/");
  for (const root of roots) {
    const marker = "/" + root.name.replace(/\\/g, "/");
    const index = normalized.toLowerCase().lastIndexOf(marker.toLowerCase());
    if (index < 0) continue;
    const rest = normalized.slice(index + marker.length).replace(/^\//, "");
    const candidate = rest ? path.resolve(root.path, rest) : path.resolve(root.path);
    if (isWithinRoot(root.path, candidate) && (existingPath(candidate, roots) || parentExists(candidate, roots))) return candidate;
  }
  return null;
}

export function workspaceSummary(roots: WorkspaceFolder[]) {
  return roots.map((root) => root.name + " (" + root.path + ")").join("; ");
}

export function resolveWorkspacePath(value: unknown, roots: WorkspaceFolder[], primary: string | null) {
  if (!roots.length || !primary) throw new Error("Open a workspace folder first so the agent can access files.");
  if (typeof value !== "string" || !value.trim()) throw new Error("A path is required.");
  const raw = value.trim().replace(/^["']|["']$/g, "");
  if (path.isAbsolute(raw)) {
    const resolved = path.resolve(raw);
    const inside = roots.some((root) => isWithinRoot(root.path, resolved));
    if (inside && (existingPath(resolved, roots) || parentExists(resolved, roots))) return resolved;
    const remapped = remapMissingAbsolute(resolved, roots);
    if (remapped) return remapped;
    if (inside) return resolved;
    throw new Error("Path is outside the open workspace. Open folders: " + workspaceSummary(roots) + ".");
  }

  const ordered = [roots.find((root) => root.path === primary), ...roots.filter((root) => root.path !== primary)].filter(Boolean) as WorkspaceFolder[];
  const candidates: string[] = [];
  for (const root of ordered) {
    const stripped = stripRootPrefix(raw, root);
    if (stripped !== null) candidates.push(stripped ? path.resolve(root.path, stripped) : path.resolve(root.path));
    candidates.push(path.resolve(root.path, raw));
  }
  const unique = [...new Set(candidates.map((candidate) => path.resolve(candidate)))];
  const existing = unique.filter((candidate) => existingPath(candidate, roots));
  if (existing.length) return existing[0];
  const creatable = unique.filter((candidate) => parentExists(candidate, roots));
  if (creatable.length) return creatable[0];
  const fallback = unique.find((candidate) => roots.some((root) => isWithinRoot(root.path, candidate)));
  if (fallback) return fallback;
  throw new Error("Path is outside the open workspace. Open folders: " + workspaceSummary(roots) + ".");
}

export function displayWorkspacePath(target: string, roots: WorkspaceFolder[], primary: string | null) {
  const owner = roots.find((root) => isWithinRoot(root.path, target));
  if (!owner || !primary || owner.path === primary) return path.relative(primary || target, target) || ".";
  return target;
}

export function missingWorkspacePath(requested: string, resolved: string, roots: WorkspaceFolder[]) {
  return "Path not found: " + requested + ". Looked in " + resolved + ". Open folders: " + workspaceSummary(roots) + ". Use a path inside one of these folders.";
}

function closeTruncatedJson(text: string) {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
      continue;
    }
    if (char === "\"") inString = true;
    else if (char === "{") stack.push("}");
    else if (char === "[") stack.push("]");
    else if (char === "}" || char === "]") stack.pop();
  }
  let next = text;
  if (escaped) next = next.slice(0, -1);
  if (inString) next += "\"";
  while (stack.length) next += stack.pop();
  return next;
}

export function parseToolArguments(raw: string) {
  const text = String(raw || "").trim() || "{}";
  const attempts = [text, text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim()];
  for (const attempt of attempts) {
    try {
      let parsed = JSON.parse(attempt);
      if (typeof parsed === "string") parsed = JSON.parse(parsed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { value: parsed, truncated: false };
    } catch {
      // Try the repaired form below.
    }
  }
  const repaired = closeTruncatedJson(attempts[1] || text);
  try {
    const parsed = JSON.parse(repaired);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { value: parsed, truncated: true };
  } catch {
    // Fall through to the explicit error.
  }
  throw new Error("The tool arguments were incomplete or invalid JSON. Send the full JSON object again.");
}
