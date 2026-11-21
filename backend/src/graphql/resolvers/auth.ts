import type { UserPublic } from '../../models/User.js';
import { AuthService } from '../../services/AuthService.js';

export interface Context {
  userId?: string;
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
    async userByEmail(
      _: any,
      args: { email: string },
      context: Context,
    ): Promise<UserPublic | null> {
      if (!context.userId) {
        throw new Error('Authentication required');
      }
      return await AuthService.getUserByEmail(args.email);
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
      }, context.res);
      return { user };
    },

    async login(
      _: unknown,
      args: LoginArgs,
      context: Context,
    ): Promise<{ user: UserPublic }> {
      const user = await AuthService.login(args.email, args.password, context.res);
      return { user };
    },

    logout(_: unknown, __: unknown, context: Context): boolean {
      AuthService.logout(context.res);
      return true;
    },
  },

  // Map snake_case DB columns → camelCase GraphQL fields
  User: {
    createdAt: (parent: any) => parent.created_at,
    avatarUrl: (parent: any) => parent.avatar_url,
  },
};