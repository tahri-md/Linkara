import bcrypt from "bcryptjs";
import jwt, { SignOptions } from "jsonwebtoken";
import type { Response } from "express";
import { clearSessionCookie, setSessionCookie } from "../auth/session-cookie.js";
import { query } from "../db/connection.js";
import type { User, UserInput, UserPublic } from "../models/User.js";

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

const JWT_EXPIRATION = "24h" as const;
const BCRYPT_ROUNDS = 10;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;
const MAX_EMAIL_LENGTH = 254;
const MAX_NAME_LENGTH = 100;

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

function validateRegistrationPassword(password: string): void {
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES
  ) {
    throw new Error("Password must be at least 8 characters and at most 72 bytes");
  }
}

function validateLoginPassword(password: string): void {
  if (!password || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw new Error("Invalid email or password");
  }
}

export class AuthService {
  static async register(input: UserInput, res: Response): Promise<UserPublic> {
    const email = normalizeEmail(input.email);
    const { password } = input;
    validateRegistrationPassword(password);

    const name = input.name?.trim() || null;
    if (name && name.length > MAX_NAME_LENGTH) {
      throw new Error(`Name must be ${MAX_NAME_LENGTH} characters or fewer`);
    }

    const existing = await query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    if (existing.rows.length > 0) {
      throw new Error("Email already registered");
    }

    const password_hash = await bcrypt.hash(password, BCRYPT_ROUNDS);

    const result = await query(
      `INSERT INTO users (email, password_hash, name, created_at, updated_at)
       VALUES ($1, $2, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       RETURNING id, email, name, avatar_url, created_at`,
      [email, password_hash, name],
    );

    const user = result.rows[0] as UserPublic;
    setSessionCookie(res, this.signToken(user.id));

    return user;
  }

  static async login(email: string, password: string, res: Response): Promise<UserPublic> {
    const normalizedEmail = normalizeEmail(email);
    validateLoginPassword(password);

    const result = await query(
      "SELECT id, email, password_hash, name, avatar_url, created_at FROM users WHERE LOWER(email) = $1",
      [normalizedEmail],
    );

    if (result.rows.length === 0) {
      throw new Error("Invalid email or password");
    }

    const user = result.rows[0] as User;
    const passwordMatch = await bcrypt.compare(password, user.password_hash);

    if (!passwordMatch) {
      throw new Error("Invalid email or password");
    }

    const publicUser: UserPublic = {
      id: user.id,
      email: user.email,
      name: user.name,
      avatar_url: user.avatar_url,
      created_at: user.created_at,
    };

    setSessionCookie(res, this.signToken(user.id));
    return publicUser;
  }

  static logout(res: Response): void {
    clearSessionCookie(res);
  }

  static async verifyToken(token: string): Promise<string> {
    try {
      const decoded = jwt.verify(token, getJwtSecret());
      if (
        typeof decoded !== "object" ||
        decoded === null ||
        typeof decoded.userId !== "string"
      ) {
        throw new Error("Token is missing a user ID");
      }
      return decoded.userId;
    } catch {
      throw new Error("Invalid or expired token");
    }
  }

  static signToken(userId: string): string {
    const options: SignOptions = { expiresIn: JWT_EXPIRATION };
    return jwt.sign({ userId }, getJwtSecret(), options);
  }

  static async getUserById(userId: string): Promise<UserPublic | null> {
    const result = await query(
      "SELECT id, email, name, avatar_url, created_at FROM users WHERE id = $1",
      [userId],
    );

    if (result.rows.length === 0) {
      return null;
    }

    return result.rows[0] as UserPublic;
  }
}
