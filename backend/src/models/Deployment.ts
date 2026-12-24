export type DeploymentStatus =
  | 'pending'
  | 'waiting_approval'
  | 'deploying'
  | 'success'
  | 'failure'
  | 'rolled_back'
  | 'rolled_back_pending';

export type ApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected';
export type HealthStatus = 'unknown' | 'healthy' | 'unhealthy';

export interface Environment {
  id: string;
  org_id: string;
  name: string;
  target_type: string;
  target_config: Record<string, unknown>;
  requires_approval: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface Release {
  id: string;
  org_id: string;
  workflow_id: string;
  pipeline_run_id: string;
  version: string;
  commit_sha: string | null;
  image: string | null;
  artifact_url: string | null;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: Date;
}

export interface Deployment {
  id: string;
  org_id: string;
  pipeline_run_id: string | null;
  environment_id: string | null;
  release_id: string | null;
  target_type: string;
  target_name: string | null;
  environment: string | null;
  status: DeploymentStatus;
  strategy: string;
  approval_status: ApprovalStatus;
  approved_by: string | null;
  approved_at: Date | null;
  health_status: HealthStatus;
  deployed_by: string | null;
  deployed_at: Date | null;
  previous_deployment_id: string | null;
  rollback_of: string | null;
  details: Record<string, unknown>;
  created_at: Date;
  updated_at: Date | null;
}
