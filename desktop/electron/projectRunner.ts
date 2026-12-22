import { spawn, type ChildProcess } from "node:child_process";
import { constants, createReadStream } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Child = { name: string; process: ChildProcess; details: string; exit?: string };
export type ProjectRun = { phase: "starting" | "ready" | "error" | "stopped"; url?: string; message: string };
type Update = (status: ProjectRun) => void;
type Running = {
  controller: AbortController;
  children: Child[];
  cleanup: Array<() => void>;
  result: Promise<ProjectRun>;
  state: ProjectRun;
};

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function exists(file: string) {
  try { await access(file, constants.R_OK); return true; } catch { return false; }
}

export function nodeCommand() {
  if (process.versions.electron) {
    return { command: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } };
  }
  return { command: "node", env: process.env };
}

export async function phpProgram() {
  if (process.platform === "win32") {
    for (const directory of (process.env.Path || process.env.PATH || "").split(path.delimiter)) {
      if (directory && await exists(path.join(directory, "php.exe"))) return path.join(directory, "php.exe");
    }
    const xampp = path.join(process.env.SystemDrive || "C:", "xampp", "php", "php.exe");
    if (await exists(xampp)) return xampp;
  }
  return "php";
}

async function localResponse(url: string, requestSignal?: AbortSignal) {
  try {
    const deadline = AbortSignal.timeout(1600);
    const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
    return await fetch(url, { signal, redirect: "manual" });
  } catch { return undefined; }
}

async function hasStatus(url: string, requestSignal?: AbortSignal, json = false) {
  const response = await localResponse(url, requestSignal);
  if (!response) return false;
  void response.body?.cancel().catch(() => undefined);
  return response.ok && (!json || (response.headers.get("content-type") || "").includes("json"));
}

async function servedTitle(url: string, signal?: AbortSignal) {
  const response = await localResponse(url, signal);
  if (!response?.ok || !response.body) return "";
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let html = "";
    while (html.length < 16_000) {
      const next = await reader.read();
      if (next.done) break;
      html += decoder.decode(next.value, { stream: true });
      const found = html.match(/<title>([^<]{1,200})<\/title>/i)?.[1];
      if (found) return found.trim();
    }
    return "";
  } catch {
    return "";
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function waitFor(check: () => Promise<boolean>, child: Child, signal: AbortSignal) {
  for (let attempt = 0; attempt < 48; attempt++) {
    signal.throwIfAborted();
    if (child.exit) throw new Error(child.name + " " + child.exit + ".");
    if (await check()) return;
    await delay(350, undefined, { signal });
  }
  throw new Error(child.name + " started but did not pass its localhost health check. Recent output is available in the run activity.");
}

function start(name: string, command: string, args: string[], cwd: string, report: (output: string) => void, env: NodeJS.ProcessEnv = process.env): Child {
  const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const result: Child = { name, process: child, details: "" };
  const output = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    result.details = (result.details + text).slice(-4500);
    report(name + " | " + text);
  };
  child.stdout?.on("data", output);
  child.stderr?.on("data", output);
  child.on("exit", (code) => { result.exit = "exited with code " + String(code); });
  child.on("error", (error: NodeJS.ErrnoException) => {
    result.exit = error.code === "ENOENT" ? "could not find its runtime" : "could not start";
  });
  return result;
}

function killChild(child: ChildProcess) {
  if (child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  if (process.platform === "win32" && child.pid) {
    try {
      const killerPath = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      const killer = spawn(killerPath, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.once("error", () => undefined);
    } catch { /* ignore */ }
  }
}

function close(run: Running) {
  run.controller.abort();
  for (const cleanup of run.cleanup.splice(0)) {
    try { cleanup(); } catch { /* ignore */ }
  }
  for (const child of run.children) killChild(child.process);
}

function portFree(port: number, host = "127.0.0.1") {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, host);
  });
}

async function findPort(preferred: number) {
  for (let port = preferred; port < preferred + 30; port++) {
    if (await portFree(port)) return port;
  }
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : preferred;
      server.close(() => resolve(port));
    });
  });
}

function startStaticServer(root: string, port: number) {
  const rootResolved = path.resolve(root);
  const server = http.createServer(async (request, response) => {
    try {
      const method = (request.method || "GET").toUpperCase();
      if (method !== "GET" && method !== "HEAD") {
        response.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Method not allowed");
        return;
      }
      const rawPath = decodeURIComponent(new URL(request.url || "/", "http://127.0.0.1").pathname);
      let target = path.resolve(rootResolved, "." + rawPath);
      const relative = path.relative(rootResolved, target);
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Forbidden");
        return;
      }
      let info = await stat(target).catch(() => null);
      if (info?.isDirectory()) {
        target = path.join(target, "index.html");
        info = await stat(target).catch(() => null);
      }
      if (!info?.isFile()) {
        const fallback = path.join(rootResolved, "index.html");
        const fallbackInfo = await stat(fallback).catch(() => null);
        const acceptsHtml = (request.headers.accept || "").includes("text/html");
        if (fallbackInfo?.isFile() && acceptsHtml) {
          target = fallback;
          info = fallbackInfo;
        } else {
          response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Not found");
          return;
        }
      }
      const headers: Record<string, string | number> = {
        "Content-Type": MIME_TYPES[path.extname(target).toLowerCase()] || "application/octet-stream",
        "Content-Length": info.size,
        "Cache-Control": "no-store",
      };
      response.writeHead(200, headers);
      if (method === "HEAD") { response.end(); return; }
      createReadStream(target).on("error", () => response.destroy()).pipe(response);
    } catch {
      response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Static server error");
    }
  });
  return new Promise<{ url: string; close: () => void }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve({
        url: "http://127.0.0.1:" + port,
        close: () => { try { server.close(); } catch { /* ignore */ } },
      });
    });
  });
}

export class ProjectRunner {
  private runs = new Map<string, Running>();

  constructor(private readonly backendPort = 8000, private readonly frontendPort = 5173) {}

  status(root: string): ProjectRun {
    const run = this.runs.get(root);
    if (run?.state.phase === "ready" && run.children.some((child) => child.exit)) {
      this.stop(root);
      return { phase: "error", message: "A project process exited. Start the project again to see its health checks." };
    }
    return run?.state || { phase: "stopped", message: "Project services have not been started by Studio." };
  }

  stop(root: string) {
    const run = this.runs.get(root);
    if (run) close(run);
    this.runs.delete(root);
    return this.status(root);
  }

  stopAll() {
    for (const root of this.runs.keys()) this.stop(root);
  }

  async run(root: string, update: Update, output: (text: string) => void, requestSignal?: AbortSignal, key = root): Promise<ProjectRun> {
    const previous = this.runs.get(key);
    if (previous && this.status(key).phase !== "error") return previous.result;
    if (previous) this.stop(key);
    const backendUrl = "http://127.0.0.1:" + this.backendPort;
    const frontendIpv4Base = "http://127.0.0.1:";
    const controller = new AbortController();
    const run: Running = {
      controller, children: [], cleanup: [],
      state: { phase: "starting", message: "Checking project files..." },
      result: Promise.resolve({ phase: "stopped", message: "" }),
    };
    this.runs.set(key, run);
    const publish = (state: ProjectRun) => {
      run.state = state;
      if (this.runs.get(key) === run) update(state);
      return state;
    };
    const stage = (message: string) => publish({ phase: "starting", message });
    const signal = controller.signal;
    const cancel = () => controller.abort();
    if (requestSignal?.aborted) cancel();
    else requestSignal?.addEventListener("abort", cancel, { once: true });
    run.result = (async () => {
      try {
        stage("Checking project files...");
        const backend = await exists(path.join(root, "backend", "artisan")) ? path.join(root, "backend") :
          await exists(path.join(root, "artisan")) ? root : undefined;
        const frontend = await exists(path.join(root, "frontend", "package.json")) ? path.join(root, "frontend") : root;
        const index = await readFile(path.join(frontend, "index.html"), "utf8").catch(() => "");
        const module = await readFile(path.join(frontend, "package.json"), "utf8").then((json) => JSON.parse(json)).catch(() => ({}));
        const vite = Boolean(module.devDependencies?.vite || module.dependencies?.vite);
        const staticSite = !vite && Boolean(index);
        const viteScript = path.join(frontend, "node_modules", "vite", "bin", "vite.js");
        if (!backend && !vite && !staticSite) {
          throw new Error("Run Project can launch Laravel, Vite or a static HTML site with index.html. Add index.html, a Vite config or a Laravel backend first.");
        }
        if (vite && !await exists(viteScript)) throw new Error("Vite dependencies are missing. Install the frontend dependencies before starting.");
        const started: string[] = [];
        const reused: string[] = [];

        const routes = backend ? await readFile(path.join(backend, "routes", "api.php"), "utf8").catch(() => "") : "";
        const hasProgramRoutes = /Route::get\(['"]meta['"]/.test(routes) && /Route::get\(['"]programs['"]/.test(routes);
        if (backend) {
          signal.throwIfAborted();
          stage("Checking the backend on port " + this.backendPort + "...");
          const health = () => hasStatus(backendUrl + "/up", signal);
          const projectApi = () => hasStatus(backendUrl + "/api/programs", signal, true);
          const healthResponse = await localResponse(backendUrl + "/up", signal);
          if (healthResponse) {
            void healthResponse.body?.cancel().catch(() => undefined);
            if (!hasProgramRoutes || !healthResponse.ok ||
                !await hasStatus(backendUrl + "/api/meta", signal, true) || !await projectApi()) {
              throw new Error("Port " + this.backendPort + " is already in use and Studio could not verify it as this project's backend. The existing process was left running.");
            }
            reused.push("existing Laravel backend");
          } else {
            const router = path.join(backend, "vendor", "laravel", "framework", "src", "Illuminate", "Foundation", "resources", "server.php");
            if (!await exists(router)) throw new Error("Laravel dependencies are missing. Install the backend dependencies before starting.");
            const webroot = path.join(backend, "public");
            const runtime = await phpProgram();
            signal.throwIfAborted();
            const child = start("Laravel", runtime, ["-S", "127.0.0.1:" + this.backendPort, "-t", webroot, router], webroot, output);
            run.children.push(child);
            await waitFor(health, child, signal);
            if (hasProgramRoutes && !await projectApi()) {
              throw new Error("Laravel started, but its programs endpoint failed. Check the project's database configuration and migration status.");
            }
            started.push("Laravel backend");
          }
        }
        let frontendUrl = "";
        if (vite) {
          signal.throwIfAborted();
          stage("Checking the frontend on port " + this.frontendPort + "...");
          const frontendIpv4 = frontendIpv4Base + this.frontendPort;
          const frontendIpv6 = "http://[::1]:" + this.frontendPort;
          frontendUrl = frontendIpv4;
          const expectedTitle = index.match(/<title>([^<]{1,200})<\/title>/i)?.[1].trim();
          let frontendHealth = await localResponse(frontendIpv4, signal);
          if (!frontendHealth) {
            frontendHealth = await localResponse(frontendIpv6, signal);
            if (frontendHealth) frontendUrl = frontendIpv6;
          }
          if (frontendHealth) {
            void frontendHealth.body?.cancel().catch(() => undefined);
            if (!expectedTitle || await servedTitle(frontendUrl, signal) !== expectedTitle || !await hasStatus(frontendUrl + "/@vite/client", signal)) {
              throw new Error("Port " + this.frontendPort + " is already in use and Studio could not verify it as this project's frontend. The existing process was left running.");
            }
            reused.push("existing Vite frontend");
          } else {
            const node = nodeCommand();
            const child = start("Vite", node.command, [viteScript, "--host", "127.0.0.1", "--port", String(this.frontendPort), "--strictPort"], frontend, output, node.env);
            run.children.push(child);
            await waitFor(() => hasStatus(frontendIpv4, signal), child, signal);
            started.push("Vite frontend");
          }
          if (hasProgramRoutes && !await hasStatus(frontendUrl + "/api/programs", signal, true)) {
            throw new Error("The frontend is running but its programs API proxy failed. Check its configured backend URL.");
          }
        } else if (staticSite) {
          signal.throwIfAborted();
          stage("Starting the static web preview...");
          const port = await findPort(this.frontendPort);
          const server = await startStaticServer(frontend, port);
          run.cleanup.push(server.close);
          frontendUrl = server.url;
          await waitFor(() => hasStatus(server.url, signal), { name: "Static web server", process: { exitCode: null } as any, details: "" }, signal);
          started.push("Static web server on port " + port);
        }
        signal.throwIfAborted();
        const facts: string[] = [];
        if (started.length) facts.push("Started " + started.join(" and ") + ".");
        if (reused.length) facts.push("Verified " + reused.join(" and ") + ".");
        if (frontendUrl && (vite || staticSite)) {
          if (hasProgramRoutes) facts.push("API proxy responds successfully.");
          facts.push("Preview: " + frontendUrl);
        }
        const url = frontendUrl || backendUrl;
        return publish({ phase: "ready", url, message: facts.join(" ") });
      } catch (error) {
        const stopped = signal.aborted;
        close(run);
        return publish({ phase: stopped ? "stopped" : "error", message: stopped ? "Project start cancelled." :
          error instanceof Error ? error.message : "Project could not start." });
      } finally {
        requestSignal?.removeEventListener("abort", cancel);
      }
    })();
    return run.result;
  }
}
