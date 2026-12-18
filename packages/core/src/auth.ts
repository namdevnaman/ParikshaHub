import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "./env";
import type { Role } from "./constants";

export interface AuthContext {
  sub: string;
  role: Role;
  name: string;
  email: string;
  candidateId?: string;
  departmentId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
      correlationId: string;
    }
  }
}

export const AUTH_COOKIE = "ph_token";

export function signToken(auth: AuthContext): string {
  return jwt.sign(auth, env().AUTH_SECRET, { expiresIn: "12h" });
}

export function verifyToken(token: string): AuthContext {
  const payload = jwt.verify(token, env().AUTH_SECRET) as jwt.JwtPayload &
    AuthContext;
  return {
    sub: payload.sub,
    role: payload.role,
    name: payload.name,
    email: payload.email,
    candidateId: payload.candidateId,
    departmentId: payload.departmentId,
  };
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().NODE_ENV === "production" && env().PUBLIC_ORIGIN.startsWith("https"),
    maxAge: 12 * 60 * 60 * 1000,
    path: "/",
  });
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE, { path: "/" });
}

function tokenFromRequest(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  const cookie = req.headers.cookie;
  if (cookie) {
    for (const part of cookie.split(";")) {
      const [key, ...rest] = part.trim().split("=");
      if (key === AUTH_COOKIE) return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}

export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const token = tokenFromRequest(req);
  if (!token) {
    res.status(401).json({ error: "UNAUTHENTICATED", message: "Sign in required" });
    return;
  }
  try {
    req.auth = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: "INVALID_SESSION", message: "Session expired" });
  }
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = tokenFromRequest(req);
  if (token) {
    try {
      req.auth = verifyToken(token);
    } catch {
      // public route: ignore an expired token
    }
  }
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: "UNAUTHENTICATED", message: "Sign in required" });
      return;
    }
    if (!roles.includes(req.auth.role)) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "This account does not have access to that resource",
      });
      return;
    }
    next();
  };
}

export function requireService(req: Request, res: Response, next: NextFunction): void {
  const token = req.headers["x-service-token"];
  if (typeof token !== "string" || !safeCompare(token, env().SERVICE_TOKEN)) {
    res.status(401).json({ error: "UNAUTHENTICATED", message: "Service token required" });
    return;
  }
  next();
}

function safeCompare(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function signWebhook(secret: string, body: string, timestamp: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifyWebhook(
  secret: string,
  body: string,
  timestamp: string,
  signature: string,
): boolean {
  return safeCompare(signWebhook(secret, body, timestamp), signature);
}

/** Deterministic demo webhook secret per department code (seed + simulator agree). */
export function webhookSecretFor(code: string): string {
  return createHash("sha256").update(`${env().WEBHOOK_BASE_SECRET}:${code}`).digest("hex");
}
