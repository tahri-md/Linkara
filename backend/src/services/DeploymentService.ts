import { query } from '../db/connection.js';
import { deploymentQueue } from '../queue/queues.js';
import type { Deployment, Environment, Release } from '../models/Deployment.js';

const parseJson = (v: any, fallback: any) => {
  if (v == null) return fallback;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return fallback; } }
  return v;
};

const mapEnv = (r: any): Environment => ({
  ...r,
  target_config: parseJson(r.target_config, {}),
  created_at: new Date(r.created_at),
  updated_at: new Date(r.updated_at),
});

const mapRelease = (r: any): Release => ({
  ...r,
  metadata: parseJson(r.metadata, {}),
  created_at: new Date(r.created_at),
});

const mapDeployment = (r: any): Deployment => ({
  ...r,
  details: parseJson(r.details, {}),
  created_at: new Date(r.created_at),
  updated_at: r.updated_at ? new Date(r.updated_at) : null,
  deployed_at: r.deployed_at ? new Date(r.deployed_at) : null,
  approved_at: r.approved_at ? new Date(r.approved_at) : null,
});

export class DeploymentService {
  async createEnvironment(orgId: string, input: { name: string; target_type: string; target_config?: string; requires_approval?: boolean }) {
    const res = await query(
      `INSERT INTO environments (org_id, name, target_type, target_config, requires_approval)
       VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
      [orgId, input.name, input.target_type, input.target_config || '{}', !!input.requires_approval],
    );
    return mapEnv(res.rows[0]);
  }

  async listEnvironments(orgId: string) {
    const res = await query(`SELECT * FROM environments WHERE org_id=$1 ORDER BY created_at DESC`, [orgId]);
    return res.rows.map(mapEnv);
  }

  async createRelease(orgId: string, userId: string, input: { workflowId: string; pipelineRunId: string; version: string; commitSha?: string; image?: string; artifactUrl?: string; metadata?: string }) {
    const run = await query(`SELECT id, status FROM pipeline_runs WHERE id=$1 AND org_id=$2`, [input.pipelineRunId, orgId]);
    if (!run.rows[0]) throw new Error('Pipeline run not found');
    if (run.rows[0].status !== 'success') throw new Error('Release can only be created from successful pipeline run');
    const res = await query(
      `INSERT INTO releases (org_id, workflow_id, pipeline_run_id, version, commit_sha, image, artifact_url, metadata, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING *`,
      [orgId, input.workflowId, input.pipelineRunId, input.version, input.commitSha || null, input.image || null, input.artifactUrl || null, input.metadata || '{}', userId],
    );
    return mapRelease(res.rows[0]);
  }

  async listReleases(orgId: string, workflowId?: string) {
    const params: any[] = [orgId];
    let where = 'WHERE org_id=$1';
    if (workflowId) { params.push(workflowId); where += ` AND workflow_id=$${params.length}`; }
    const res = await query(`SELECT * FROM releases ${where} ORDER BY created_at DESC`, params);
    return res.rows.map(mapRelease);
  }

  async getDeployment(id: string) {
    const res = await query(`SELECT * FROM deployments WHERE id=$1`, [id]);
    return res.rows[0] ? mapDeployment(res.rows[0]) : null;
  }

  async listDeployments(orgId: string, environmentId?: string) {
    const params: any[] = [orgId];
    let where = 'WHERE org_id=$1';
    if (environmentId) { params.push(environmentId); where += ` AND environment_id=$${params.length}`; }
    const res = await query(`SELECT * FROM deployments ${where} ORDER BY created_at DESC`, params);
    return res.rows.map(mapDeployment);
  }

  async deployRelease(orgId: string, userId: string, input: { releaseId: string; environmentId: string; strategy?: string }) {
    const [relR, envR] = await Promise.all([
      query(`SELECT * FROM releases WHERE id=$1 AND org_id=$2`, [input.releaseId, orgId]),
      query(`SELECT * FROM environments WHERE id=$1 AND org_id=$2`, [input.environmentId, orgId]),
    ]);
    const release = relR.rows[0];
    const env = envR.rows[0];
    if (!release) throw new Error('Release not found');
    if (!env) throw new Error('Environment not found');

    const active = await query(
      `SELECT id FROM deployments WHERE environment_id=$1 AND status IN ('pending','waiting_approval','deploying') LIMIT 1`,
      [env.id],
    );
    if (active.rows[0]) throw new Error('Environment has an active deployment; wait or finish it first');

    const prev = await query(
      `SELECT id FROM deployments WHERE environment_id=$1 AND status='success' ORDER BY deployed_at DESC NULLS LAST, created_at DESC LIMIT 1`,
      [env.id],
    );
    const approvalStatus = env.requires_approval ? 'pending' : 'not_required';
    const status = env.requires_approval ? 'waiting_approval' : 'pending';
    const res = await query(
      `INSERT INTO deployments (org_id, pipeline_run_id, environment_id, release_id, target_type, target_name, environment, status, strategy, approval_status, deployed_by, previous_deployment_id, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb) RETURNING *`,
      [orgId, release.pipeline_run_id, env.id, release.id, env.target_type, env.name, env.name, status, input.strategy || 'rolling', approvalStatus, userId, prev.rows[0]?.id || null, JSON.stringify({ release_version: release.version, image: release.image, target_config: parseJson(env.target_config, {}) })],
    );
    const deployment = mapDeployment(res.rows[0]);
    if (!env.requires_approval) await deploymentQueue.add('deploy', { deploymentId: deployment.id });
    return deployment;
  }

  async approveDeployment(orgId: string, userId: string, deploymentId: string) {
    const res = await query(`SELECT * FROM deployments WHERE id=$1 AND org_id=$2`, [deploymentId, orgId]);
    const d = res.rows[0];
    if (!d) throw new Error('Deployment not found');
    if (d.status !== 'waiting_approval') throw new Error('Deployment is not waiting for approval');
    const upd = await query(
      `UPDATE deployments SET approval_status='approved', approved_by=$2, approved_at=NOW(), status='pending', updated_at=NOW() WHERE id=$1 RETURNING *`,
      [deploymentId, userId],
    );
    await deploymentQueue.add('deploy', { deploymentId });
    return mapDeployment(upd.rows[0]);
  }

  async rollbackDeployment(orgId: string, userId: string, deploymentId: string) {
    const res = await query(`SELECT * FROM deployments WHERE id=$1 AND org_id=$2`, [deploymentId, orgId]);
    const d = res.rows[0];
    if (!d) throw new Error('Deployment not found');

    const details = parseJson(d.details, {});
    if (d.target_type === 'kubernetes' && details.previous_image) {
      const cfgRes = await query(`SELECT e.target_config, r.image FROM deployments dep LEFT JOIN environments e ON e.id=dep.environment_id LEFT JOIN releases r ON r.id=dep.release_id WHERE dep.id=$1`, [deploymentId]);
      const cfg = parseJson(cfgRes.rows[0]?.target_config, {});
      const k8s = cfg.k8s || {};
      if (k8s.kubeconfig_secret && k8s.deployment) {
        const { secretsService } = await import('./SecretsService.js');
        const { kubernetesDeployer } = await import('./KubernetesDeployer.js');
        const secrets = await secretsService.getSecretsMap(orgId, [String(k8s.kubeconfig_secret)]);
        await query(`UPDATE deployments SET status='deploying', updated_at=NOW() WHERE id=$1`, [deploymentId]);
        try {
          const out = await kubernetesDeployer.rollback({
            kubeconfig: secrets[String(k8s.kubeconfig_secret)],
            namespace: k8s.namespace || 'default',
            deployment: String(k8s.deployment),
            container: k8s.container ? String(k8s.container) : undefined,
            image: String(details.previous_image),
            previousImage: String(details.previous_image),
            timeoutMs: cfg.timeout_ms || 300000,
          });
          await query(`UPDATE deployments SET status='rolled_back', health_status='healthy', details = details || $2::jsonb, updated_at=NOW() WHERE id=$1`, [deploymentId, JSON.stringify({ rollback: out })]);
          return mapDeployment((await query(`SELECT * FROM deployments WHERE id=$1`, [deploymentId])).rows[0]);
        } catch (e: any) {
          await query(`UPDATE deployments SET status='failure', health_status='unhealthy', details = details || $2::jsonb, updated_at=NOW() WHERE id=$1`, [deploymentId, JSON.stringify({ rollback_error: e?.message || String(e) })]);
          throw e;
        }
      }
    }

    if (!d.previous_deployment_id) throw new Error('No previous deployment to rollback to');
    const prev = await query(`SELECT * FROM deployments WHERE id=$1`, [d.previous_deployment_id]);
    if (!prev.rows[0]) throw new Error('Previous deployment not found');
    const p = prev.rows[0];
    const rb = await query(
      `INSERT INTO deployments (org_id, pipeline_run_id, environment_id, release_id, target_type, target_name, environment, status, strategy, approval_status, deployed_by, previous_deployment_id, rollback_of, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending','rollback','not_required',$8,$9,$10,$11::jsonb) RETURNING *`,
      [orgId, p.pipeline_run_id, p.environment_id, p.release_id, p.target_type, p.target_name, p.environment, userId, p.previous_deployment_id, d.id, JSON.stringify({ rollback_from: d.id })],
    );
    const deployment = mapDeployment(rb.rows[0]);
    await deploymentQueue.add('deploy', { deploymentId: deployment.id, isRollback: true });
    await query(`UPDATE deployments SET status='rolled_back', updated_at=NOW() WHERE id=$1`, [d.id]);
    return deployment;
  }

  async executeDeployment(deploymentId: string, isRollback = false) {
    const res = await query(`SELECT d.*, r.version, r.image, r.commit_sha, e.target_config, e.name as env_name
      FROM deployments d
      LEFT JOIN releases r ON r.id=d.release_id
      LEFT JOIN environments e ON e.id=d.environment_id
      WHERE d.id=$1`, [deploymentId]);
    const d = res.rows[0];
    if (!d) throw new Error('Deployment not found');
    await query(`UPDATE deployments SET status='deploying', deployed_at=NOW(), updated_at=NOW() WHERE id=$1`, [deploymentId]);
    try {
      const cfg = parseJson(d.target_config, {});
      let detail: any = { simulated: true, message: 'No deploy_command configured; marked as deployed.' };

      const isNativeK8s = d.target_type === 'kubernetes' && cfg.k8s && !cfg.deploy_command;
      if (isNativeK8s) {
        const { secretsService } = await import('./SecretsService.js');
        const { kubernetesDeployer } = await import('./KubernetesDeployer.js');
        const k8s = cfg.k8s as any;
        const secretName = k8s.kubeconfig_secret || cfg.kubeconfig_secret;
        if (!secretName) throw new Error('Kubernetes deploy requires k8s.kubeconfig_secret');
        if (!k8s.deployment) throw new Error('Kubernetes deploy requires k8s.deployment');
        const secrets = await secretsService.getSecretsMap(d.org_id, [String(secretName)]);
        const kubeconfig = secrets[String(secretName)];
        const image = d.image || cfg.image;
        if (!image) throw new Error('Kubernetes deploy requires release image or cd.image');
        const out = await kubernetesDeployer.deploy({
          kubeconfig,
          namespace: k8s.namespace || 'default',
          deployment: String(k8s.deployment),
          container: k8s.container ? String(k8s.container) : undefined,
          image,
          timeoutMs: cfg.timeout_ms || 300000,
        });
        detail = { simulated: false, provider: 'kubernetes', ...out };
        await query(`UPDATE deployments SET details = details || $2::jsonb WHERE id=$1`, [deploymentId, JSON.stringify({ previous_image: out.previousImage })]);
      } else if (cfg.deploy_command) {
        const { dockerService } = await import('./DockerService.js');
        const { secretsService } = await import('./SecretsService.js');
        const secretEnv = (cfg.secret_env && typeof cfg.secret_env === 'object') ? cfg.secret_env as Record<string, string> : {};
        const filesCfg = Array.isArray(cfg.files) ? cfg.files : [];
        const needed = Array.from(new Set([...Object.values(secretEnv), ...filesCfg.map((f: any) => f?.secret).filter(Boolean)]));
        const secrets = needed.length > 0 ? await secretsService.getSecretsMap(d.org_id, needed) : {};
        const env: Record<string, string> = { ...(cfg.env || {}) };
        for (const [k, secretName] of Object.entries(secretEnv)) env[k] = secrets[secretName];
        const files = filesCfg.map((f: any) => ({ path: String(f.path), content: secrets[String(f.secret)], mode: f.mode ? String(f.mode) : '600' }));
        const image = d.image || cfg.image || 'alpine:3.20';
        const cmd = String(cfg.deploy_command).replaceAll('{{version}}', d.version || '').replaceAll('{{image}}', d.image || '');
        const out = await dockerService.runCommand({ jobId: `deploy-${deploymentId}`, image, cmd: ['/bin/sh','-c', cmd], env, files, timeout: cfg.timeout_ms || 300000 });
        detail = { simulated: false, exitCode: out.exitCode, stdout: out.stdout.slice(-4000), stderr: out.stderr.slice(-4000) };
        if (out.exitCode !== 0) throw new Error(out.stderr || `Deploy command failed with exit ${out.exitCode}`);
      }
      await this.healthCheckAndFinalize(deploymentId, detail, isRollback);
    } catch (err: any) {
      await query(`UPDATE deployments SET status='failure', health_status='unhealthy', details = details || $2::jsonb, updated_at=NOW() WHERE id=$1`,
        [deploymentId, JSON.stringify({ error: err?.message || String(err) })]);
      if (!isRollback) {
        // auto-rollback on failure if there is previous
        const cur = await query(`SELECT previous_deployment_id, org_id, deployed_by FROM deployments WHERE id=$1`, [deploymentId]);
        const row = cur.rows[0];
        if (row?.previous_deployment_id) await this.rollbackDeployment(row.org_id, row.deployed_by || row.deployed_by, deploymentId).catch((e)=>console.error('[deploy] auto-rollback failed', e));
      }
    }
  }

  private async healthCheckAndFinalize(deploymentId: string, detail: any, isRollback: boolean) {
    const res = await query(`SELECT d.*, e.target_config FROM deployments d LEFT JOIN environments e ON e.id=d.environment_id WHERE d.id=$1`, [deploymentId]);
    const d = res.rows[0];
    const cfg = parseJson(d.target_config, {});
    let health: any = { healthy: true, simulated: true };
    if (cfg.health_check_url) {
      const url = String(cfg.health_check_url);
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
        health = { healthy: r.ok, status: r.status, url };
      } catch (e: any) { health = { healthy: false, error: e?.message || String(e), url }; }
    }
    if (!health.healthy) {
      await query(`UPDATE deployments SET status='failure', health_status='unhealthy', details = details || $2::jsonb, updated_at=NOW() WHERE id=$1`,
        [deploymentId, JSON.stringify({ deploy: detail, health })]);
      if (!isRollback && d.previous_deployment_id) {
        await this.rollbackDeployment(d.org_id, d.deployed_by, deploymentId).catch((e)=>console.error('[deploy] auto-rollback failed', e));
      }
      return;
    }
    await query(`UPDATE deployments SET status='success', health_status='healthy', details = details || $2::jsonb, updated_at=NOW() WHERE id=$1`,
      [deploymentId, JSON.stringify({ deploy: detail, health, completed_at: new Date().toISOString() })]);
  }
}

export const deploymentService = new DeploymentService();
