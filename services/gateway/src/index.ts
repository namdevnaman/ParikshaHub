import { existsSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import express, { type Express } from "express";
import { env, getLogger, newId } from "@ph/core";

/**
 * Public gateway (port 8080).
 *
 * - /api/app|pay|exam|assess|result|notify/*  -> the six services (path kept)
 * - /sim/pay|vendor|hub|departments/<rest>    -> simulator /sim/<rest>
 * - /health, /api/system/status               -> aggregate health of everything
 * - everything else                           -> the built React SPA (apps/web/dist)
 */
const logger = getLogger("gateway");
const port = Number(process.env.PORT || 8080);
const webDist = resolve(__dirname, "../../../apps/web/dist");

interface ProxyTarget {
  prefix: string;
  base: () => string;
  rewrite: (url: string) => string;
}

const apiTargets: ProxyTarget[] = [
  { prefix: "/api/app", base: () => env().APPLICATION_URL, rewrite: (u) => u },
  { prefix: "/api/pay", base: () => env().PAYMENT_URL, rewrite: (u) => u },
  { prefix: "/api/exam", base: () => env().EXAMINATION_URL, rewrite: (u) => u },
  { prefix: "/api/assess", base: () => env().ASSESSMENT_URL, rewrite: (u) => u },
  { prefix: "/api/result", base: () => env().RESULT_URL, rewrite: (u) => u },
  { prefix: "/api/notify", base: () => env().NOTIFICATION_URL, rewrite: (u) => u },
];

const simTargets: ProxyTarget[] = [
  {
    prefix: "/sim/pay",
    base: () => env().PAYMENT_SIM_URL,
    rewrite: (u) => `/sim${u.slice("/sim/pay".length)}`,
  },
  {
    prefix: "/sim/vendor",
    base: () => env().VENDOR_SIM_URL,
    rewrite: (u) => `/sim${u.slice("/sim/vendor".length)}`,
  },
  {
    prefix: "/sim/hub",
    base: () => env().HUB_SIM_URL,
    rewrite: (u) => `/sim${u.slice("/sim/hub".length)}`,
  },
  {
    prefix: "/sim/departments",
    base: () => env().DEPARTMENT_SIM_URL,
    rewrite: (u) => `/sim${u.slice("/sim/departments".length)}`,
  },
];

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function resolveTarget(rawUrl: string): { target: ProxyTarget; path: string } | null {
  const q = rawUrl.indexOf("?");
  const pathname = q === -1 ? rawUrl : rawUrl.slice(0, q);
  for (const target of [...simTargets, ...apiTargets]) {
    if (matches(pathname, target.prefix)) {
      return { target, path: target.rewrite(rawUrl) };
    }
  }
  return null;
}

function proxy(req: IncomingMessage, res: ServerResponse, target: ProxyTarget, path: string): void {
  let base: URL;
  try {
    base = new URL(target.base());
  } catch {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "UPSTREAM_MISCONFIGURED", message: `Bad upstream URL for ${target.prefix}` }));
    return;
  }
  const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: base.host };
  if (!headers["x-correlation-id"]) headers["x-correlation-id"] = newId();
  res.setHeader("x-correlation-id", String(headers["x-correlation-id"]));

  const upstreamReq = httpRequest(
    {
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || (base.protocol === "https:" ? 443 : 80),
      method: req.method,
      path,
      headers: headers as Record<string, string>,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstreamReq.on("error", (err) => {
    logger.warn({ err, prefix: target.prefix, path }, "upstream request failed");
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: "UPSTREAM_UNAVAILABLE",
          message: `The ${target.prefix} service did not respond. Try again shortly.`,
        }),
      );
    } else {
      res.destroy();
    }
  });
  req.on("aborted", () => upstreamReq.destroy());
  req.pipe(upstreamReq);
}

interface HealthEntry {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  url: string;
  error?: string;
}

async function checkHealth(name: string, baseUrl: string, path = "/health"): Promise<[string, HealthEntry]> {
  const started = Date.now();
  const url = `${baseUrl}${path}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return [name, { ok: res.ok, status: res.status, latencyMs: Date.now() - started, url }];
  } catch (err) {
    return [
      name,
      {
        ok: false,
        status: null,
        latencyMs: Date.now() - started,
        url,
        error: err instanceof Error ? err.message : String(err),
      },
    ];
  }
}

async function healthPayload() {
  const e = env();
  const targets: Array<[string, string]> = [
    ["application", e.APPLICATION_URL],
    ["payment", e.PAYMENT_URL],
    ["examination", e.EXAMINATION_URL],
    ["assessment", e.ASSESSMENT_URL],
    ["result", e.RESULT_URL],
    ["notification", e.NOTIFICATION_URL],
    ["workers", e.WORKERS_URL],
    ["payment-sim", e.PAYMENT_SIM_URL],
    ["vendor-sim", e.VENDOR_SIM_URL],
    ["hub-sim", e.HUB_SIM_URL],
    ["department-sim", e.DEPARTMENT_SIM_URL],
  ];
  const entries = await Promise.all(targets.map(([name, url]) => checkHealth(name, url)));
  const services = Object.fromEntries(entries);
  const core = ["application", "payment", "examination", "assessment", "result", "notification", "workers"];
  return {
    ok: core.every((name) => services[name]?.ok),
    service: "gateway",
    at: new Date().toISOString(),
    webBuilt: existsSync(resolve(webDist, "index.html")),
    services,
  };
}

const app: Express = express();
app.disable("x-powered-by");

app.get(["/health", "/api/system/status"], async (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const payload = await healthPayload();
  const readyFile = process.env.DEMO_READY_FILE;
  if (readyFile && (!existsSync(readyFile) || !payload.ok)) {
    res.status(503).json({ ...payload, ok: false, message: "Initialising the demonstration environment" });
    return;
  }
  res.status(200).json(payload);
});

// Proxy API + simulator routes. Must run before static/SPA fallback.
app.use((req, res, next) => {
  const hit = resolveTarget(req.originalUrl || req.url);
  if (!hit) {
    next();
    return;
  }
  proxy(req, res, hit.target, hit.path);
});

// Built SPA (when present) with client-side routing fallback.
if (existsSync(resolve(webDist, "index.html"))) {
  app.use(express.static(webDist, { index: false, maxAge: "1h" }));
  app.get("*", (_req, res) => {
    res.sendFile(resolve(webDist, "index.html"));
  });
} else {
  app.get("/", (_req, res) => {
    res.status(200).type("text/plain").send(
      "ParikshaHub gateway is running. The web app is not built yet: run `pnpm --filter @ph/web build` or use the Docker image.",
    );
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: "NOT_FOUND", message: "Unknown route" });
});

const server = createServer(app);
server.listen(port, () => {
  logger.info({ port, webBuilt: existsSync(resolve(webDist, "index.html")) }, "gateway listening");
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2_000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
