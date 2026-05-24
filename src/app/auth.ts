import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const SESSION_COOKIE = "export_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type AuthConfig = {
  password: string;
  sessionSecret: string;
};

export function loadAuthConfig(): AuthConfig {
  const password = process.env.EXPORT_APP_PASSWORD?.trim();
  const sessionSecret = process.env.EXPORT_APP_SESSION_SECRET?.trim();

  if (!password) {
    throw new Error("EXPORT_APP_PASSWORD is required to run the export web app.");
  }

  if (!sessionSecret) {
    throw new Error("EXPORT_APP_SESSION_SECRET is required to run the export web app.");
  }

  return { password, sessionSecret };
}

export function registerAuthRoutes(app: import("express").Express, config: AuthConfig): void {
  app.get("/api/auth/status", (request, response) => {
    response.json({ authenticated: isAuthenticated(request, config) });
  });

  app.post("/api/auth/login", (request, response) => {
    const password = typeof request.body?.password === "string" ? request.body.password : "";
    if (!safeEqual(password, config.password)) {
      response.status(401).json({ error: "Invalid password." });
      return;
    }

    const token = createSessionToken(config.sessionSecret);
    setSessionCookie(response, token);
    response.json({ authenticated: true });
  });

  app.post("/api/auth/logout", (_request, response) => {
    clearSessionCookie(response);
    response.json({ authenticated: false });
  });
}

export function requireAdminAuth(config: AuthConfig) {
  return (request: Request, response: Response, next: NextFunction): void => {
    if (isAuthenticated(request, config)) {
      next();
      return;
    }

    response.status(401).json({ error: "Authentication required." });
  };
}

function isAuthenticated(request: Request, config: AuthConfig): boolean {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) {
    return false;
  }

  const token = parseCookie(cookieHeader, SESSION_COOKIE);
  if (!token) {
    return false;
  }

  return verifySessionToken(token, config.sessionSecret);
}

function createSessionToken(sessionSecret: string): string {
  const issuedAt = Date.now().toString();
  const nonce = randomBytes(16).toString("hex");
  const payload = `${issuedAt}.${nonce}`;
  const signature = sign(payload, sessionSecret);
  return `${payload}.${signature}`;
}

function verifySessionToken(token: string, sessionSecret: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return false;
  }

  const [issuedAt, nonce, signature] = parts;
  if (!issuedAt || !nonce || !signature) {
    return false;
  }

  const issuedAtMs = Number(issuedAt);
  if (!Number.isFinite(issuedAtMs) || Date.now() - issuedAtMs > SESSION_TTL_MS) {
    return false;
  }

  const payload = `${issuedAt}.${nonce}`;
  const expected = sign(payload, sessionSecret);
  return safeEqual(signature, expected);
}

function sign(payload: string, sessionSecret: string): string {
  return createHmac("sha256", sessionSecret).update(payload).digest("hex");
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }
  return timingSafeEqual(leftBuffer, rightBuffer);
}

function parseCookie(cookieHeader: string, name: string): string | null {
  for (const part of cookieHeader.split(";")) {
    const [rawName, ...rawValue] = part.trim().split("=");
    if (rawName === name) {
      return decodeURIComponent(rawValue.join("="));
    }
  }
  return null;
}

function setSessionCookie(response: Response, token: string): void {
  response.setHeader(
    "Set-Cookie",
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  );
}

function clearSessionCookie(response: Response): void {
  response.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
  );
}
