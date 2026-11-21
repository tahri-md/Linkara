import type { Request, Response } from "express";

export const AUTH_COOKIE_NAME = "linkara_token";

function getSessionMaxAgeMs(): number {
  const expiration = process.env.JWT_EXPIRATION || "24h";
  if (typeof expiration === "number") return expiration * 1000;

  const match = /^(\d+)\s*(ms|s|m|h|d|w|y)?$/i.exec(expiration.trim());
  if (!match) return 24 * 60 * 60 * 1000;

  const value = Number(match[1]);
  const unit = (match[2] || "ms").toLowerCase();
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
    y: 365 * 24 * 60 * 60 * 1000,
  };
  return value * multipliers[unit];
}

function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: getSessionMaxAgeMs(),
  };
}

export function setSessionCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, sessionCookieOptions());
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, sessionCookieOptions());
}

export function readSessionCookie(req: Request): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;

  for (const item of cookieHeader.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0 || item.slice(0, separator).trim() !== AUTH_COOKIE_NAME) continue;
    return decodeURIComponent(item.slice(separator + 1).trim());
  }

  return undefined;
}
