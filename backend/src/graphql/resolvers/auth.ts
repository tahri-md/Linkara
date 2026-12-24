import type { UserPublic } from '../../models/User.js';
import { AuthService } from '../../services/AuthService.js';

export interface Context {
  userId?: string;
  sessionId?: string;
  req: import("express").Request;
  res: import("express").Response;
}

export interface RegisterArgs {
  email: string;
  password: string;
  name?: string;
}

export interface LoginArgs {
  email: string;
  password: string;
}
export const authResolvers: any = {
  Query: {
    async me(_: any, __: any, context: Context): Promise<UserPublic | null> {
      if (!context.userId) {
        throw new Error('Authentication required');
      }
      return await AuthService.getUserById(context.userId);
    },
  },

  Mutation: {
    async register(
      _: unknown,
      args: RegisterArgs,
      context: Context,
    ): Promise<{ user: UserPublic }> {
      const user = await AuthService.register({
        email: args.email,
        password: args.password,
        name: args.name,
      }, context.req, context.res);
      return { user };
    },

    async login(
      _: unknown,
      args: LoginArgs,
      context: Context,
    ): Promise<{ user: UserPublic }> {
      const user = await AuthService.login(args.email, args.password, context.req, context.res);
      return { user };
    },

    async logout(_: unknown, __: unknown, context: Context): Promise<boolean> {
      return AuthService.logout(context.req, context.res, context.sessionId);
    },

    async refreshSession(_: unknown, __: unknown, context: Context): Promise<boolean> {
      return AuthService.refreshSession(context.req, context.res);
    },

    async changePassword(
      _: unknown,
      args: { currentPassword: string; newPassword: string },
      context: Context,
    ): Promise<boolean> {
      if (!context.userId) throw new Error("Authentication required");
      return AuthService.changePassword(
        context.userId,
        args.currentPassword,
        args.newPassword,
        context.res,
      );
    },
  },

  // Map snake_case DB columns → camelCase GraphQL fields
  User: {
    createdAt: (parent: any) => parent.created_at,
    avatarUrl: (parent: any) => parent.avatar_url,
  },
};
