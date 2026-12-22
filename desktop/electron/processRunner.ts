import { spawn } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

type ProcessResult = { code: number | null; stdout: string; stderr: string };
type RunOptions = { signal?: AbortSignal; onOutput?: (output: string) => void; env?: NodeJS.ProcessEnv };

export function runProcess(command: string, args: string[], cwd: string, timeoutMs = 30_000, options: RunOptions = {}) {
  return new Promise<ProcessResult>((resolve) => {
    const { signal, onOutput } = options;
    if (signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "Command stopped." });
      return;
    }
    const child = spawn(command, args, { cwd, env: options.env || process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");

    function finish(code: number | null, error = "") {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({ code, stdout: stdout + outDecoder.end(), stderr: stderr + errDecoder.end() + error });
    }

    function stop(message: string) {
      if (settled) return;
      if (process.platform === "win32" && child.pid && child.exitCode === null) {
        const systemDirectory = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
        const killer = spawn(path.join(systemDirectory, "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true, stdio: "ignore",
        });
        killer.once("error", () => child.kill());
        killer.once("exit", (code) => { if (code !== 0 && child.exitCode === null) child.kill(); });
      } else {
        child.kill();
      }
      finish(null, (stderr ? "\n" : "") + message);
    }

    function abort() { stop("Command stopped."); }
    const timer = setTimeout(() => stop("Command timed out after " + Math.ceil(timeoutMs / 1000) + " seconds. Use the Workspace Terminal for a long-running server."), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout?.on("data", (data: Buffer) => {
      const text = outDecoder.write(data).slice(0, Math.max(0, 400_000 - stdout.length));
      stdout += text;
      if (text) onOutput?.(text);
    });
    child.stderr?.on("data", (data: Buffer) => {
      const text = errDecoder.write(data).slice(0, Math.max(0, 120_000 - stderr.length));
      stderr += text;
      if (text) onOutput?.(text);
    });
    child.once("close", (code) => finish(code));
    // Portable launcher descendants may keep the parent's stdio pipes open after it exits.
    child.once("exit", (code) => {
      setTimeout(() => finish(code), 250).unref();
    });
    child.once("error", (error) => finish(-1, error.message));
  });
}
