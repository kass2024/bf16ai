import { spawn, type ChildProcess } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

type Child = { name: string; process: ChildProcess; details: string; exit?: string };
export type ProjectRun = { phase: "starting" | "ready" | "error" | "stopped"; url?: string; message: string };
type Update = (status: ProjectRun) => void;
type Running = { controller: AbortController; children: Child[]; result: Promise<ProjectRun>; state: ProjectRun };

async function exists(file: string) {
  try { await access(file, constants.R_OK); return true; } catch { return false; }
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
  for (let attempt = 0; attempt < 42; attempt++) {
    signal.throwIfAborted();
    if (child.exit) throw new Error(child.name + " " + child.exit + ".");
    if (await check()) return;
    await delay(350, undefined, { signal });
  }
  throw new Error(child.name + " started but did not pass its localhost health check. Recent output is available in the run activity.");
}

function start(name: string, command: string, args: string[], cwd: string, report: (output: string) => void): Child {
  const child = spawn(command, args, { cwd, env: process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const result: Child = { name, process: child, details: "" };
  const output = (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    result.details = (result.details + text).slice(-4500);
    report(name + " · " + text);
  };
  child.stdout?.on("data", output);
  child.stderr?.on("data", output);
  child.on("exit", (code) => { result.exit = "exited with code " + String(code); });
  child.on("error", (error: NodeJS.ErrnoException) => {
    result.exit = error.code === "ENOENT" ? "could not find its runtime" : "could not start";
  });
  return result;
}

function close(run: Running) {
  run.controller.abort();
  for (const child of run.children) if (child.process.exitCode === null) child.process.kill();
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

  async run(root: string, update: Update, output: (text: string) => void, requestSignal?: AbortSignal): Promise<ProjectRun> {
    const previous = this.runs.get(root);
    if (previous && this.status(root).phase !== "error") return previous.result;
    const backendUrl = "http://127.0.0.1:" + this.backendPort;
    const frontendIpv4 = "http://127.0.0.1:" + this.frontendPort;
    const frontendIpv6 = "http://[::1]:" + this.frontendPort;
    const controller = new AbortController();
    const run: Running = {
      controller, children: [], state: { phase: "starting", message: "Checking project files…" },
      result: Promise.resolve({ phase: "stopped", message: "" }),
    };
    this.runs.set(root, run);
    const publish = (state: ProjectRun) => {
      run.state = state;
      if (this.runs.get(root) === run) update(state);
      return state;
    };
    const stage = (message: string) => publish({ phase: "starting", message });
    const signal = controller.signal;
    const cancel = () => controller.abort();
    if (requestSignal?.aborted) cancel();
    else requestSignal?.addEventListener("abort", cancel, { once: true });
    run.result = (async () => {
      try {
        stage("Checking project files…");
        const backend = await exists(path.join(root, "backend", "artisan")) ? path.join(root, "backend") :
          await exists(path.join(root, "artisan")) ? root : undefined;
        const frontend = await exists(path.join(root, "frontend", "package.json")) ? path.join(root, "frontend") : root;
        const index = await readFile(path.join(frontend, "index.html"), "utf8").catch(() => "");
        const module = await readFile(path.join(frontend, "package.json"), "utf8").then((json) => JSON.parse(json)).catch(() => ({}));
        const vite = Boolean(module.devDependencies?.vite || module.dependencies?.vite);
        const viteScript = path.join(frontend, "node_modules", "vite", "bin", "vite.js");
        if (!backend && !vite) throw new Error("Run Project can launch Laravel or Vite. This workspace uses a different setup.");
        if (vite && !await exists(viteScript)) throw new Error("Vite dependencies are missing. Install the frontend dependencies before starting.");
        const started: string[] = [];
        const reused: string[] = [];

        const routes = backend ? await readFile(path.join(backend, "routes", "api.php"), "utf8").catch(() => "") : "";
        const hasProgramRoutes = /Route::get\(['"]meta['"]/.test(routes) && /Route::get\(['"]programs['"]/.test(routes);
        if (backend) {
          signal.throwIfAborted();
          stage("Checking the backend on port " + this.backendPort + "…");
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
        let frontendUrl = frontendIpv4;
        if (vite) {
          signal.throwIfAborted();
          stage("Checking the frontend on port " + this.frontendPort + "…");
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
            const child = start("Vite", "node", [viteScript, "--host", "127.0.0.1", "--port", String(this.frontendPort), "--strictPort"], frontend, output);
            run.children.push(child);
            await waitFor(() => hasStatus(frontendIpv4, signal), child, signal);
            started.push("Vite frontend");
          }
          if (hasProgramRoutes && !await hasStatus(frontendUrl + "/api/programs", signal, true)) {
            throw new Error("The frontend is running but its programs API proxy failed. Check its configured backend URL.");
          }
        }
        signal.throwIfAborted();
        const facts = [];
        if (started.length) facts.push("Started " + started.join(" and ") + ".");
        if (reused.length) facts.push("Verified " + reused.join(" and ") + ".");
        if (vite && hasProgramRoutes) facts.push("API proxy responds successfully.");
        return publish({ phase: "ready", url: vite ? frontendUrl : backendUrl, message: facts.join(" ") });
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
