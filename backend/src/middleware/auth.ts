import type { Request, Response, NextFunction } from "express";
import { readSessionCookie } from "../auth/session-cookie.js";
import { AuthService } from "../services/AuthService.js";

export interface AuthRequest extends Request {
  userId?: string;
}

export function authMiddleware() {
  return async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const token = readSessionCookie(req);
      if (!token) {
        next();
        return;
      }

      const userId = await AuthService.verifyToken(token);
      req.userId = userId;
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
