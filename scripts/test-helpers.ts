import { execFileSync, spawn, type SpawnOptions } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

export const REPO_ROOT = process.cwd();

export function repoPath(...segments: string[]) {
  return path.resolve(REPO_ROOT, ...segments);
}

export function readRepoText(...segments: string[]) {
  return readFileSync(repoPath(...segments), "utf8");
}

export function readRepoJson<T = unknown>(...segments: string[]): T {
  return JSON.parse(readRepoText(...segments)) as T;
}

export async function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function withTempDirSync<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type MockServerHandle = {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
};

export async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
): Promise<MockServerHandle> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((error) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : String(error));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const close = () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return { server, port, url: `http://127.0.0.1:${port}`, close };
}

export async function withMockServer<T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
  fn: (handle: MockServerHandle) => Promise<T>
): Promise<T> {
  const handle = await startMockServer(handler);
  try {
    return await fn(handle);
  } finally {
    await handle.close();
  }
}

export async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

export function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function runNodeSync(scriptPath: string, args: string[] = [], env?: NodeJS.ProcessEnv) {
  const fullArgs = /\.(?:ts|tsx)$/.test(scriptPath) ? ["--import", "tsx", scriptPath, ...args] : [scriptPath, ...args];
  return execFileSync(process.execPath, fullArgs, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env
  });
}

export function runNodeAsync(
  scriptPath: string,
  args: string[] = [],
  options: SpawnOptions = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const fullArgs = /\.(?:ts|tsx)$/.test(scriptPath) ? ["--import", "tsx", scriptPath, ...args] : [scriptPath, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, fullArgs, {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
      ...options
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}
