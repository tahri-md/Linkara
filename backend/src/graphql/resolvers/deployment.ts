import { deploymentService } from '../../services/DeploymentService.js';
import { query } from '../../db/connection.js';

interface Ctx { userId?: string; }
async function canAccess(userId: string, orgId: string) {
  const r = await query(`SELECT 1 FROM org_members WHERE user_id=$1 AND org_id=$2 LIMIT 1`, [userId, orgId]);
  return r.rows.length > 0;
}

const asString = (v: any) => v == null ? null : typeof v === 'string' ? v : JSON.stringify(v);

export const deploymentResolvers: any = {
  Query: {
    environments: async (_: any, { orgId }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      return (await deploymentService.listEnvironments(orgId)).map((e: any) => ({ ...e, target_config: asString(e.target_config) }));
    },
    releases: async (_: any, { orgId, workflowId }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      return (await deploymentService.listReleases(orgId, workflowId || undefined)).map((r: any) => ({ ...r, metadata: asString(r.metadata) }));
    },
    deployments: async (_: any, { orgId, environmentId }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      return (await deploymentService.listDeployments(orgId, environmentId || undefined)).map((d: any) => ({ ...d, details: asString(d.details) }));
    },
    deployment: async (_: any, { id }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      const d = await deploymentService.getDeployment(id);
      if (!d) return null;
      if (!await canAccess(ctx.userId, d.org_id)) throw new Error('Forbidden');
      return { ...d, details: asString(d.details) };
    },
  },
  Mutation: {
    createEnvironment: async (_: any, { orgId, input }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      const e = await deploymentService.createEnvironment(orgId, input);
      return { ...e, target_config: asString(e.target_config) };
    },
    createRelease: async (_: any, { orgId, input }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      const r = await deploymentService.createRelease(orgId, ctx.userId, input);
      return { ...r, metadata: asString(r.metadata) };
    },
    deployRelease: async (_: any, { orgId, input }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      const d = await deploymentService.deployRelease(orgId, ctx.userId, input);
      return { ...d, details: asString(d.details) };
    },
    approveDeployment: async (_: any, { orgId, deploymentId }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      const d = await deploymentService.approveDeployment(orgId, ctx.userId, deploymentId);
      return { ...d, details: asString(d.details) };
    },
    rollbackDeployment: async (_: any, { orgId, deploymentId }: any, ctx: Ctx) => {
      if (!ctx.userId) throw new Error('Authentication required');
      if (!await canAccess(ctx.userId, orgId)) throw new Error('Forbidden');
      const d = await deploymentService.rollbackDeployment(orgId, ctx.userId, deploymentId);
      return { ...d, details: asString(d.details) };
    },
  },
  Deployment: {
    status: (d: any) => String(d.status).toUpperCase(),
    approval_status: (d: any) => String(d.approval_status).toUpperCase(),
  },
};
