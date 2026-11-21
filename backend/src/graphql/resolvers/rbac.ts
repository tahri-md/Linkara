import { rbacService } from '../../services/RbacService.js';
import type { Context } from '../schema.js';
import type { Permission } from '../../models/Role.js';
import { query } from '../../db/connection.js';

function requireUserId(context: Context): string {
  if (!context.userId) throw new Error('Authentication required');
  return context.userId;
}

export const rbacResolvers = {
  Query: {
    roles: async (_: any, { orgId }: { orgId: string }, context: Context) => {
      // Check if user has permission to read organization
      const hasPermission = await rbacService.checkPermission(requireUserId(context), orgId, 'org:read' as Permission);
      if (!hasPermission) {
        throw new Error('Unauthorized: No permission to read organization roles');
      }

      return rbacService.listRoles(orgId);
    },

    userRoles: async (_: any, { orgId }: { orgId: string }, context: Context) => {
      return rbacService.getUserRoles(requireUserId(context), orgId);
    },

    userPermissions: async (_: any, { orgId }: { orgId: string }, context: Context) => {
      return rbacService.getUserPermissions(requireUserId(context), orgId);
    },

    hasPermission: async (_: any, { orgId, permission }: { orgId: string; permission: Permission }, context: Context) => {
      return rbacService.checkPermission(requireUserId(context), orgId, permission);
    },

    rbacContext: async (_: any, { orgId }: { orgId: string }, context: Context) => {
      return rbacService.getRBACContext(requireUserId(context), orgId);
    },
  },

  Mutation: {
    createRole: async (
      _: any,
      { orgId, input }: { orgId: string; input: { name: string; description?: string; permissions: Permission[] } },
      context: Context
    ) => {
      // Check if user has permission to update organization
      const hasPermission = await rbacService.checkPermission(requireUserId(context), orgId, 'org:update' as Permission);
      if (!hasPermission) {
        throw new Error('Unauthorized: No permission to create roles');
      }

      // Validate input
      if (!input.name || input.name.trim().length === 0) {
        throw new Error('Role name is required');
      }

      if (!input.permissions || input.permissions.length === 0) {
        throw new Error('At least one permission is required');
      }

      return rbacService.createRole(orgId, input.name, input.description, input.permissions, false);
    },

    updateRolePermissions: async (
      _: any,
      { roleId, input }: { roleId: string; input: { permissions: Permission[] } },
      context: Context
    ) => {
      if (!input.permissions || input.permissions.length === 0) {
        throw new Error('At least one permission is required');
      }

      // Fetch the role to confirm it exists and get its orgId for the permission check
      const roleResult = await (await import('../../db/connection.js')).query(
        'SELECT id, org_id, is_predefined FROM roles WHERE id = $1',
        [roleId]
      );

      if (roleResult.rows.length === 0) {
        throw new Error('Role not found');
      }

      const role = roleResult.rows[0];

      if (role.is_predefined) {
        throw new Error('Cannot modify predefined roles');
      }

      const hasPermission = await rbacService.checkPermission(
        requireUserId(context),
        role.org_id,
        'org:update' as Permission
      );
      if (!hasPermission) {
        throw new Error('Unauthorized: No permission to update role permissions');
      }

      return rbacService.updateRolePermissions(roleId, input.permissions);
    },

    assignRole: async (
      _: any,
      { orgId, input }: { orgId: string; input: { userId: string; roleId: string } },
      context: Context
    ) => {
      // Check if user has permission to assign roles
      const hasPermission = await rbacService.checkPermission(requireUserId(context), orgId, 'member:assign_role' as Permission);
      if (!hasPermission) {
        throw new Error('Unauthorized: No permission to assign roles');
      }

      if (!input.userId || !input.roleId) {
        throw new Error('userId and roleId are required');
      }

      return rbacService.assignRoleToMember(orgId, input.userId, input.roleId);
    },

    removeRole: async (_: any, { orgId, userId, roleId }: { orgId: string; userId: string; roleId: string }, context: Context) => {
      // Check if user has permission to assign roles
      const hasPermission = await rbacService.checkPermission(requireUserId(context), orgId, 'member:assign_role' as Permission);
      if (!hasPermission) {
        throw new Error('Unauthorized: No permission to remove roles');
      }

      if (!userId || !roleId) {
        throw new Error('userId and roleId are required');
      }

      await rbacService.removeRoleFromMember(orgId, userId, roleId);

      return {
        success: true,
        message: 'Role removed successfully',
      };
    },

    deleteRole: async (_: any, { roleId }: { roleId: string }, context: Context) => {
      const userId = requireUserId(context);
      const roleResult = await query(
        'SELECT org_id, is_predefined FROM roles WHERE id = $1',
        [roleId],
      );
      if (roleResult.rows.length === 0) {
        throw new Error('Role not found');
      }
      if (roleResult.rows[0].is_predefined) {
        throw new Error('Cannot delete predefined roles');
      }
      const canUpdate = await rbacService.checkPermission(
        userId,
        roleResult.rows[0].org_id,
        'org:update' as Permission,
      );
      if (!canUpdate) throw new Error('Unauthorized: No permission to delete roles');

      try {
        await rbacService.deleteRole(roleId);
        return {
          success: true,
          message: 'Role deleted successfully',
        };
      } catch (error) {
        return {
          success: false,
          message: error instanceof Error ? error.message : 'Failed to delete role',
        };
      }
    },
  },
};
