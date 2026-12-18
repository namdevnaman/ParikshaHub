import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Local development: starts every service, simulator, the worker and the Vite
 * dev server with prefixed logs. `pnpm dev` then `pnpm db:seed` in another
 * terminal (or use the Docker one-command setup, which seeds automatically).
 */

const root = resolve(__dirname, "..");
const children: Array<{ name: string; proc: ChildProcess }> = [];
let shuttingDown = false;

const COLORS: Record<string, string> = {
  application: "\x1b[36m",
  payment: "\x1b[35m",
  examination: "\x1b[34m",
  assessment: "\x1b[33m",
  result: "\x1b[32m",
  notification: "\x1b[31m",
  gateway: "\x1b[37m",
  workers: "\x1b[96m",
  web: "\x1b[95m",
  "payment-sim": "\x1b[90m",
  "vendor-sim": "\x1b[90m",
  "hub-sim": "\x1b[90m",
  "department-sim": "\x1b[90m",
};
const RESET = "\x1b[0m";

function start(name: string, args: string[], extraEnv: Record<string, string> = {}): void {
  const color = COLORS[name] || "\x1b[37m";
  const proc = spawn("pnpm", args, {
    cwd: root,
    env: { ...process.env, FORCE_COLOR: "0", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const prefix = `${color}[${name}]${RESET} `;
  const pipe = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) => {
    let buffer = "";
    stream.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) if (line.trim()) out.write(`${prefix}${line}\n`);
    });
    stream.on("end", () => {
      if (buffer.trim()) out.write(`${prefix}${buffer}\n`);
    });
  };
  pipe(proc.stdout!, process.stdout);
  pipe(proc.stderr!, process.stderr);
  proc.on("exit", (code, signal) => {
    if (shuttingDown) return;
    process.stdout.write(`${prefix}exited (code=${code ?? "null"}, signal=${signal ?? "null"})\n`);
  });
  children.push({ name, proc });
}

function migrate(): void {
  const res = spawnSync("pnpm", ["db:migrate"], { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    process.stderr.write("database migration failed; is PostgreSQL running?\n");
    process.exit(1);
  }
}

function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { proc } of children) {
    try {
      proc.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
  setTimeout(() => {
    for (const { proc } of children) {
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    }
    process.exit(0);
  }, 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

migrate();

const services = ["application", "payment", "examination", "assessment", "result", "notification"];
for (const name of services) start(name, ["--filter", `@ph/${name}-service`, "dev"]);
start("gateway", ["--filter", "@ph/gateway", "dev"]);
start("workers", ["--filter", "@ph/workers", "dev"]);

start("payment-sim", ["--filter", "@ph/payment-sim", "dev"]);
start("vendor-sim", ["--filter", "@ph/vendor-sim", "dev"]);
start("hub-sim", ["--filter", "@ph/hub-sim", "dev"]);
start("department-sim", ["--filter", "@ph/department-sim", "dev"]);

if (existsSync(resolve(root, "apps/web/package.json"))) {
  start("web", ["--filter", "@ph/web", "dev"]);
}

process.stdout.write(
  "\nParikshaHub dev stack starting.\n" +
    "  Gateway + web:  http://localhost:8080 (web via Vite: http://localhost:5173)\n" +
    "  Seed data:      pnpm db:seed   (in a second terminal, once services report listening)\n" +
    "  Demo logins:    candidate@pariksha.local / admin@pariksha.local / result@pariksha.local ...\n" +
    "                  password: Pariksha@2026\n\n",
);
