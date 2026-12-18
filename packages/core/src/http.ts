import type { Express, NextFunction, Request, RequestHandler, Response } from "express";
import express from "express";
import pinoHttp from "pino-http";
import { ZodError } from "zod";
import { getLogger } from "./logger";
import { newId } from "./ids";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function badRequest(message: string, details?: unknown): ApiError {
  return new ApiError(400, "BAD_REQUEST", message, details);
}
export function notFound(message = "Not found"): ApiError {
  return new ApiError(404, "NOT_FOUND", message);
}
export function conflict(message: string, details?: unknown): ApiError {
  return new ApiError(409, "CONFLICT", message, details);
}
export function forbidden(message = "Forbidden"): ApiError {
  return new ApiError(403, "FORBIDDEN", message);
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function createApp(service: string, mount?: (app: Express) => void): Express {
  const app = express();
  const logger = getLogger(service);
  app.disable("x-powered-by");
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req.headers["x-correlation-id"] as string) || newId(),
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
      serializers: {
        req: (req) => ({ method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use((req: Request, res: Response, next: NextFunction) => {
    req.correlationId =
      (req.headers["x-correlation-id"] as string) || (req.id as string) || newId();
    res.setHeader("x-correlation-id", req.correlationId);
    next();
  });
  app.use(express.json({ limit: "2mb" }));
  app.get("/health", (_req, res) => {
    res.json({ ok: true, service, at: new Date().toISOString() });
  });
  if (mount) {
    mount(app);
    app.use((_req, res) => {
      res.status(404).json({ error: "NOT_FOUND", message: "Unknown route" });
    });
    app.use(errorHandler(logger));
  }
  return app;
}

function errorHandler(logger: ReturnType<typeof getLogger>) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;
    if (err instanceof ApiError) {
      res.status(err.status).json({
        error: err.code,
        message: err.message,
        details: err.details,
        correlationId: req.correlationId,
      });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Some fields are invalid",
        details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        correlationId: req.correlationId,
      });
      return;
    }
    logger.error({ err, correlationId: req.correlationId }, "unhandled request error");
    res.status(500).json({
      error: "INTERNAL_ERROR",
      message: "Something went wrong. Quote the correlation id.",
      correlationId: req.correlationId,
    });
  };
}

export function pageParams(req: Request, defaultLimit = 50, maxLimit = 500) {
  const limit = Math.min(Math.max(Number(req.query.limit) || defaultLimit, 1), maxLimit);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  return { limit, offset };
}

export async function serviceFetch(
  baseUrl: string,
  path: string,
  init: RequestInit & { correlationId?: string } = {},
): Promise<globalThis.Response> {
  const headers = new Headers(init.headers);
  headers.set("x-service-token", process.env.SERVICE_TOKEN || "dev-internal-service-token");
  if (init.correlationId) headers.set("x-correlation-id", init.correlationId);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${path}`, { ...init, headers });
}
