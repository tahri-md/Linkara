import type { Request, Response, NextFunction } from "express";
import { readAccessCookie } from "../auth/session-cookie.js";
import { AuthService } from "../services/AuthService.js";

export interface AuthRequest extends Request {
  userId?: string;
  sessionId?: string;
}

export function authMiddleware() {
  return async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const token = readAccessCookie(req);
      if (!token) {
        next();
        return;
      }

      const session = await AuthService.verifyAccessToken(token);
      req.userId = session.userId;
      req.sessionId = session.sessionId;
      next();
    } catch {
      next();
    }
  };
}

export function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  if (!req.userId) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  next();
}
