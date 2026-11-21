import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import jwt, { type JwtPayload, type SignOptions } from "jsonwebtoken";
import type { Request, Response } from "express";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  clearAuthCookies,
  readRefreshCookie,
  REFRESH_TOKEN_TTL_MS,
  setAccessCookie,
  setRefreshCookie,
} from "../auth/session-cookie.js";
import { getClient, query } from "../db/connection.js";
import type { User, UserInput, UserPublic } from "../models/User.js";

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const REFRESH_REUSE_GRACE_MS = 10 * 1000;
const BCRYPT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 100;

type AuthSession = { userId: string; sessionId: string };
type RefreshRecord = {
  id: string;
  session_id: string;
  user_id: string;
  refresh_expires_at: Date;
  consumed_at: Date | null;
  refresh_revoked_at: Date | null;
  session_expires_at: Date;
  session_revoked_at: Date | null;
};

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error(
      "JWT_SECRET environment variable is not set. " +
      "Set a strong random value before starting the server.",
    );
  }
  return secret;
}

function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function normalizeEmail(email: string): string {
  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > MAX_EMAIL_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new Error("A valid email address is required");
  }
  return normalizedEmail;
}

function validatePassword(password: string): void {
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
  ) {
    throw new Error("Password must be at least 8 characters and at most 72 bytes");
  }
}

function createRefreshSecret(): string {
  return randomBytes(48).toString("base64url");
}

export class AuthService {
  static async register(
    input: UserInput,
    req: Request,
    res: Response,
  ): Promise<UserPublic> {
    const email = normalizeEmail(input.email);
    validatePassword(input.password);
    const name = input.name?.trim() || null;
    if (name && name.length > MAX_NAME_LENGTH) {
      throw new Error(`Name must be ${MAX_NAME_LENGTH} characters or fewer`);
    }

    const existing = await query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    if (existing.rows.length > 0) throw new Error("Email already registered");

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
    const result = await query(
      `INSERT INTO users (email, password_hash, name, created_at, updated_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       RETURNING id, email, name, avatar_url, created_at`,
      [email, passwordHash, name],
    );

    const user = result.rows[0] as UserPublic;
    await this.createSession(user.id, req, res);
    return user;
  }

  static async login(
    email: string,
    password: string,
    req: Request,
    res: Response,
  ): Promise<UserPublic> {
    const normalizedEmail = normalizeEmail(email);
    if (!password || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
      throw new Error("Invalid email or password");
    }

    const result = await query(
      "SELECT id, email, password_hash, name, avatar_url, created_at FROM users WHERE LOWER(email) = $1",
      [normalizedEmail],
    );
    if (result.rows.length === 0) throw new Error("Invalid email or password");

    const user = result.rows[0] as User;
    if (!(await bcrypt.compare(password, user.password_hash))) {
      throw new Error("Invalid email or password");
    }

    const publicUser: UserPublic = {
      id: user.id,
      email: user.email,
      name: user.name,
      avatar_url: user.avatar_url,
      created_at: user.created_at,
    };
    await this.createSession(user.id, req, res);
    return publicUser;
  }

  private static async createSession(
    userId: string,
    req: Request,
    res: Response,
  ): Promise<AuthSession> {
    const client = await getClient();
    const refreshSecret = createRefreshSecret();
    try {
      await client.query("BEGIN");
      await client.query(
        `DELETE FROM sessions
         WHERE expires_at <= NOW()
            OR (revoked_at IS NOT NULL AND revoked_at <= NOW() - INTERVAL '90 days')`,
      );
      const sessionResult = await client.query(
        `INSERT INTO sessions (user_id, user_agent, ip_address, expires_at)
         VALUES ($1, $2, $3, NOW() + ($4 * INTERVAL '1 millisecond'))
         RETURNING id, expires_at`,
        [userId, req.get("user-agent") ?? null, req.ip ?? null, SESSION_TTL_MS],
      );
      const session = sessionResult.rows[0] as { id: string; expires_at: Date };
      const refreshResult = await client.query(
        `INSERT INTO refresh_tokens (session_id, token_hash, expires_at)
         VALUES ($1, $2, LEAST(NOW() + ($3 * INTERVAL '1 millisecond'), $4::timestamptz))
         RETURNING expires_at`,
        [session.id, hashRefreshToken(refreshSecret), REFRESH_TOKEN_TTL_MS, session.expires_at],
      );
      const refreshExpiresAt = refreshResult.rows[0].expires_at as Date;
      await client.query("COMMIT");

      setAccessCookie(res, this.signAccessToken(userId, session.id));
      setRefreshCookie(res, refreshSecret, refreshExpiresAt);
      return { userId, sessionId: session.id };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async logout(req: Request, res: Response, sessionId?: string): Promise<boolean> {
    clearAuthCookies(res);
    const refreshSecret = readRefreshCookie(req);
    const refreshHash = refreshSecret ? hashRefreshToken(refreshSecret) : null;
    const client = await getClient();
    try {
      await client.query("BEGIN");
      let effectiveSessionId = sessionId;
      if (!effectiveSessionId && refreshHash) {
        const result = await client.query(
          "SELECT session_id FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE",
          [refreshHash],
        );
        effectiveSessionId = result.rows[0]?.session_id;
      }
      if (effectiveSessionId) {
        await client.query(
          "UPDATE sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1",
          [effectiveSessionId],
        );
        await client.query(
          "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE session_id = $1",
          [effectiveSessionId],
        );
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  static async refreshSession(req: Request, res: Response): Promise<boolean> {
    const refreshSecret = readRefreshCookie(req);
    if (!refreshSecret) {
      clearAuthCookies(res);
      return false;
    }

    const refreshHash = hashRefreshToken(refreshSecret);
    const replacementSecret = createRefreshSecret();
    const client = await getClient();
    let userId: string | undefined;
    let sessionId: string | undefined;
    let replacementExpiresAt: Date | undefined;
    let valid = false;
    let rotated = false;

    try {
      await client.query("BEGIN");
      const result = await client.query(
        `SELECT rt.id, rt.session_id, s.user_id,
                rt.expires_at AS refresh_expires_at,
                rt.consumed_at, rt.revoked_at AS refresh_revoked_at,
                s.expires_at AS session_expires_at,
                s.revoked_at AS session_revoked_at
         FROM refresh_tokens rt
         JOIN sessions s ON s.id = rt.session_id
         WHERE rt.token_hash = $1
         FOR UPDATE OF rt, s`,
        [refreshHash],
      );
      const record = result.rows[0] as RefreshRecord | undefined;
      if (!record) {
        await client.query("COMMIT");
      } else if (record.refresh_revoked_at || record.session_revoked_at) {
        await client.query(
          "UPDATE sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1",
          [record.session_id],
        );
        await client.query(
          "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE session_id = $1",
          [record.session_id],
        );
        await client.query("COMMIT");
      } else if (record.consumed_at) {
        const consumedAt = new Date(record.consumed_at).getTime();
        const sessionIsActive = new Date(record.session_expires_at).getTime() > Date.now();
        if (sessionIsActive && Date.now() - consumedAt <= REFRESH_REUSE_GRACE_MS) {
          await client.query("COMMIT");
          userId = record.user_id;
          sessionId = record.session_id;
          valid = true;
        } else {
          await client.query(
            "UPDATE sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1",
            [record.session_id],
          );
          await client.query(
            "UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW()) WHERE session_id = $1",
            [record.session_id],
          );
          await client.query("COMMIT");
        }
      } else if (
        new Date(record.refresh_expires_at).getTime() <= Date.now() ||
        new Date(record.session_expires_at).getTime() <= Date.now()
      ) {
        await client.query(
          "UPDATE sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE id = $1",
          [record.session_id],
        );
        await client.query("COMMIT");
      } else {
        const newTokenResult = await client.query(
          `INSERT INTO refresh_tokens (session_id, token_hash, expires_at)
           VALUES ($1, $2, LEAST(NOW() + ($3 * INTERVAL '1 millisecond'), $4::timestamptz))
           RETURNING id, expires_at`,
          [record.session_id, hashRefreshToken(replacementSecret), REFRESH_TOKEN_TTL_MS, record.session_expires_at],
        );
        const replacement = newTokenResult.rows[0] as { id: string; expires_at: Date };
        await client.query(
          `UPDATE refresh_tokens
           SET consumed_at = NOW(), replaced_by_id = $2
           WHERE id = $1`,
          [record.id, replacement.id],
        );
        await client.query(
          "UPDATE sessions SET last_seen_at = NOW() WHERE id = $1",
          [record.session_id],
        );
        await client.query("COMMIT");
        userId = record.user_id;
        sessionId = record.session_id;
        replacementExpiresAt = replacement.expires_at;
        valid = true;
        rotated = true;
      }
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    if (!valid || !userId || !sessionId) {
      clearAuthCookies(res);
      return false;
    }
    setAccessCookie(res, this.signAccessToken(userId, sessionId));
    if (rotated && replacementExpiresAt) {
      setRefreshCookie(res, replacementSecret, replacementExpiresAt);
    }
    return true;
  }

  static async verifyAccessToken(token: string): Promise<AuthSession> {
    try {
      const decoded = jwt.verify(token, getJwtSecret(), { algorithms: ["HS256"] }) as JwtPayload;
      if (typeof decoded.userId !== "string" || typeof decoded.sessionId !== "string") {
        throw new Error("Token is missing session claims");
      }
      const session = await query(
        `SELECT id FROM sessions
         WHERE id = $1 AND user_id = $2
           AND revoked_at IS NULL AND expires_at > NOW()`,
        [decoded.sessionId, decoded.userId],
      );
      if (session.rows.length === 0) throw new Error("Session is no longer active");
      return { userId: decoded.userId, sessionId: decoded.sessionId };
    } catch {
      throw new Error("Invalid or expired access token");
    }
  }

  static async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    res: Response,
  ): Promise<boolean> {
    validatePassword(newPassword);
    if (!currentPassword || Buffer.byteLength(currentPassword, "utf8") > MAX_PASSWORD_BYTES) {
      throw new Error("Current password is incorrect");
    }
    const result = await query("SELECT password_hash FROM users WHERE id = $1", [userId]);
    const user = result.rows[0] as { password_hash: string } | undefined;
    if (!user || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      throw new Error("Current password is incorrect");
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    const client = await getClient();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE users SET password_hash = $2, updated_at = NOW() WHERE id = $1",
        [userId, passwordHash],
      );
      await client.query(
        "UPDATE sessions SET revoked_at = COALESCE(revoked_at, NOW()) WHERE user_id = $1",
        [userId],
      );
      await client.query(
        `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, NOW())
         WHERE session_id IN (SELECT id FROM sessions WHERE user_id = $1)`,
        [userId],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    clearAuthCookies(res);
    return true;
  }

  private static signAccessToken(userId: string, sessionId: string): string {
    const options: SignOptions = {
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      algorithm: "HS256",
    };
    return jwt.sign({ userId, sessionId }, getJwtSecret(), options);
  }

  static async getUserById(userId: string): Promise<UserPublic | null> {
    const result = await query(
      "SELECT id, email, name, avatar_url, created_at FROM users WHERE id = $1",
      [userId],
    );
    return result.rows.length > 0 ? (result.rows[0] as UserPublic) : null;
  }
}
