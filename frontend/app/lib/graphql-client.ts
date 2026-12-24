import { ClientError, GraphQLClient } from "graphql-request";

const DEFAULT_GRAPHQL_URL = "http://localhost:4000/graphql";
const GRAPHQL_URL = process.env.NEXT_PUBLIC_GRAPHQL_URL ?? DEFAULT_GRAPHQL_URL;
const API_ORIGIN = new URL(GRAPHQL_URL).origin;

export type GraphQLVariables = Record<string, unknown>;

export interface GqlUser {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

export interface AuthResponse {
  user: GqlUser;
}

export interface GqlOrganizationMember {
  id: string;
  organization_id: string;
  user_id: string;
  role: "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";
  joined_at: string;
  user: GqlUser;
}

export interface GqlOrganization {
  id: string;
  name: string;
  description: string | null;
  slug: string;
  owner_id: string;
  avatar_url: string | null;
  created_at: string;
  members: GqlOrganizationMember[];
}

export interface GqlWorkflowTrigger {
  type: "MANUAL" | "SCHEDULED" | "WEBHOOK" | "API";
  config: string | null;
}

export interface GqlWorkflowJobDefinition {
  id: string;
  name: string;
  image: string;
  depends_on: string[] | null;
  retry_count: number | null;
  timeout: number | null;
  steps: Array<{ run: string }>;
}
export interface GqlWorkflowRepository {
  url: string;
  ref: string | null;
}

export interface GqlWorkflowCDConfig {
  enabled: boolean;
  environment?: string | null;
  target_type?: string | null;
  target_config?: string | null;
  requires_approval?: boolean | null;
  strategy?: string | null;
  image?: string | null;
}

export interface GqlWorkflowDefinition {
  jobs: GqlWorkflowJobDefinition[];
  repository: GqlWorkflowRepository | null;
  cd?: GqlWorkflowCDConfig | null;
}

export interface GqlWorkflow {
  id: string;
  org_id: string;
  name: string;
  description: string | null;
  definition: GqlWorkflowDefinition;
  triggers: GqlWorkflowTrigger[];
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface GqlWorkflowListResponse {
  data: GqlWorkflow[];
  total: number;
}

export interface GqlJob {
  id: string;
  pipeline_run_id: string;
  workflow_job_id: string | null;
  job_name: string;
  status: string;
  docker_image: string | null;
  docker_container_id: string | null;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  exit_code: number | null;
  created_at: string;
}

export interface GqlPipelineRun {
  id: string;
  workflow_id: string;
  org_id: string;
  trigger_type: "MANUAL" | "SCHEDULED" | "WEBHOOK" | "API";
  triggered_by: string | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  created_at: string;
}

export interface GqlPipelineRunResponse extends GqlPipelineRun {
  jobs: GqlJob[];
}

export interface GqlPipelineRunListResponse {
  data: GqlPipelineRunResponse[];
  total: number;
}

export interface GqlCreateOrganizationInput {
  name: string;
  slug: string;
  description?: string;
  avatar_url?: string;
}

export interface GqlWorkflowStepInput {
  run: string;
}

export interface GqlWorkflowJobInput {
  id: string;
  name: string;
  image: string;
  depends_on?: string[];
  retry_count?: number;
  timeout?: number;
  steps: GqlWorkflowStepInput[];
}

export interface GqlWorkflowTriggerInput {
  type: "MANUAL" | "SCHEDULED" | "WEBHOOK" | "API";
  config?: string | null;
}

export interface GqlWorkflowCDInput {
  enabled: boolean;
  environment?: string;
  target_type?: string;
  target_config?: string;
  requires_approval?: boolean;
  strategy?: string;
  image?: string;
}

export interface GqlCreateWorkflowInput {
  name: string;
  description?: string;
  definition: {
    jobs: GqlWorkflowJobInput[];
    repository: {
      url: string;
      ref?: string;
    };
    cd?: GqlWorkflowCDInput;
  };
  triggers: GqlWorkflowTriggerInput[];
  is_active?: boolean;
}


export interface GraphQLResponse<TData> {
  data: TData;
}


export function createGraphQLClient(csrfToken: string | null = null) {
  const client = new GraphQLClient(GRAPHQL_URL, {
    credentials: "include",
    headers: csrfToken ? { "x-csrf-token": csrfToken } : {},
  });

  return client;
}

export async function requestGraphQL<TData, TVariables extends GraphQLVariables = GraphQLVariables>(
  query: string,
  variables?: TVariables,
): Promise<TData> {
  try {
    return await performGraphQL<TData, TVariables>(query, variables);
  } catch (error) {
    if (error instanceof ClientError && error.response.status === 403) {
      resetCsrfToken();
      return performGraphQL<TData, TVariables>(query, variables);
    }
    if (!isAuthenticationError(error)) throw error;
    try {
      await refreshCookieSession();
    } catch {
      throw error;
    }
    return performGraphQL<TData, TVariables>(query, variables);
  }
}

async function performGraphQL<TData, TVariables extends GraphQLVariables>(
  query: string,
  variables?: TVariables,
): Promise<TData> {
  const client = createGraphQLClient(await getCsrfToken());
  if (variables === undefined) {
    return (client.request as (document: string) => Promise<TData>)(query);
  }

  return (client.request as (document: string, variables: TVariables) => Promise<TData>)(query, variables);
}

let csrfTokenCache: string | null | undefined;
let csrfTokenPromise: Promise<string | null> | null = null;

async function getCsrfToken(): Promise<string | null> {
  if (csrfTokenCache !== undefined) return csrfTokenCache;
  if (!csrfTokenPromise) {
    csrfTokenPromise = (async () => {
      const baseUrl = GRAPHQL_URL.startsWith("http")
        ? GRAPHQL_URL
        : typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";
      const response = await fetch(new URL("/auth/csrf", baseUrl), {
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Unable to get a CSRF token");
      const payload = await response.json() as { csrfToken: string | null };
      csrfTokenCache = payload.csrfToken;
      return csrfTokenCache;
    })().finally(() => {
      csrfTokenPromise = null;
    });
  }
  return csrfTokenPromise;
}

function resetCsrfToken(): void {
  csrfTokenCache = undefined;
  csrfTokenPromise = null;
}

function isAuthenticationError(error: unknown): error is ClientError {
  return error instanceof ClientError && Boolean(
    error.response.errors?.some((item) => /authentication required|invalid or expired access token/i.test(item.message)),
  );
}

let refreshPromise: Promise<void> | null = null;

function refreshCookieSession(): Promise<void> {
  if (!refreshPromise) {
    resetCsrfToken();
    refreshPromise = performGraphQL<{ refreshSession: boolean }, GraphQLVariables>(
      `mutation RefreshSession { refreshSession }`,
    ).then(({ refreshSession }) => {
      if (!refreshSession) throw new Error("Session refresh failed");
    }).finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

export async function fetchMe(): Promise<{ me: GqlUser | null }> {
  return requestGraphQL<{ me: GqlUser | null }>(`
    query Me {
      me {
        id
        email
        name
        avatarUrl
        createdAt
      }
    }
  `, undefined);
}

export async function loginRequest(input: {
  email: string;
  password: string;
}): Promise<{ login: AuthResponse }> {
  const response = await requestGraphQL<{ login: AuthResponse }>(`
    mutation Login($email: String!, $password: String!) {
      login(email: $email, password: $password) {
        user {
          id
          email
          name
          avatarUrl
          createdAt
        }
      }
    }
  `, input);
  resetCsrfToken();
  return response;
}

export async function signupRequest(input: {
  email: string;
  password: string;
  name?: string;
}): Promise<{ register: AuthResponse }> {
  const response = await requestGraphQL<{ register: AuthResponse }>(`
    mutation Register($email: String!, $password: String!, $name: String) {
      register(email: $email, password: $password, name: $name) {
        user {
          id
          email
          name
          avatarUrl
          createdAt
        }
      }
    }
  `, input);
  resetCsrfToken();
  return response;
}

export async function logoutRequest(): Promise<{ logout: boolean }> {
  try {
    return await requestGraphQL<{ logout: boolean }>(`mutation Logout { logout }`);
  } finally {
    resetCsrfToken();
  }
}

export async function refreshSessionRequest(): Promise<void> {
  const result = await requestGraphQL<{ refreshSession: boolean }>(
    `mutation RefreshSession { refreshSession }`,
  );
  if (!result.refreshSession) throw new Error("Session refresh failed");
}

export async function changePasswordRequest(
  currentPassword: string,
  newPassword: string,
): Promise<{ changePassword: boolean }> {
  const response = await requestGraphQL<{ changePassword: boolean }>(
    `mutation ChangePassword($currentPassword: String!, $newPassword: String!) {
      changePassword(currentPassword: $currentPassword, newPassword: $newPassword)
    }`,
    { currentPassword, newPassword },
  );
  if (response.changePassword) resetCsrfToken();
  return response;
}

export async function fetchOrganizations(): Promise<{ organizations: GqlOrganization[] }> {
  return requestGraphQL<{ organizations: GqlOrganization[] }>(`
    query Organizations {
      organizations {
        id
        name
        description
        slug
        owner_id
        avatar_url
        created_at
        members {
          id
          organization_id
          user_id
          role
          joined_at
          user {
            id
            email
            name
            avatarUrl
            createdAt
          }
        }
      }
    }
  `, undefined);
}

export async function fetchOrganization(id: string): Promise<{ organization: GqlOrganization | null }> {
  return requestGraphQL<{ organization: GqlOrganization | null }>(`
    query Organization($id: ID!) {
      organization(id: $id) {
        id
        name
        description
        slug
        owner_id
        avatar_url
        created_at
        members {
          id
          organization_id
          user_id
          role
          joined_at
          user {
            id
            email
            name
            avatarUrl
            createdAt
          }
        }
      }
    }
  `, { id });
}

export async function createOrganization(
  input: GqlCreateOrganizationInput,
): Promise<{ createOrganization: GqlOrganization }> {
  return requestGraphQL<{ createOrganization: GqlOrganization }>(`
    mutation CreateOrganization($input: CreateOrganizationInput!) {
      createOrganization(input: $input) {
        id
        name
        description
        slug
        owner_id
        avatar_url
        created_at
        members {
          id
          organization_id
          user_id
          role
          joined_at
          user {
            id
            email
            name
            avatarUrl
            createdAt
          }
        }
      }
    }
  `, { input });
}

export async function addOrganizationMember(
  input: {
    organizationId: string;
    userId: string;
    role: GqlOrganizationMember["role"];
  },
): Promise<{ addOrgMember: GqlOrganizationMember }> {
  return requestGraphQL<{ addOrgMember: GqlOrganizationMember }>(`
    mutation AddOrgMember($input: AddOrgMemberInput!) {
      addOrgMember(input: $input) {
        id
        organization_id
        user_id
        role
        joined_at
        user {
          id
          email
          name
          avatarUrl
          createdAt
        }
      }
    }
  `, { input });
}

export async function updateOrganizationMemberRole(
  input: {
    organizationId: string;
    userId: string;
    role: GqlOrganizationMember["role"];
  },
): Promise<{ updateMemberRole: GqlOrganizationMember }> {
  return requestGraphQL<{ updateMemberRole: GqlOrganizationMember }>(`
    mutation UpdateMemberRole($input: UpdateMemberRoleInput!) {
      updateMemberRole(input: $input) {
        id
        organization_id
        user_id
        role
        joined_at
        user {
          id
          email
          name
          avatarUrl
          createdAt
        }
      }
    }
  `, { input });
}

export async function removeOrganizationMember(
  organizationId: string,
  userId: string,
): Promise<{ removeMember: boolean }> {
  return requestGraphQL<{ removeMember: boolean }>(`
    mutation RemoveMember($organizationId: ID!, $userId: ID!) {
      removeMember(organizationId: $organizationId, userId: $userId)
    }
  `, { organizationId, userId });
}

export async function fetchWorkflows(
  orgId: string,
  activeOnly = false,
  limit = 25,
  offset = 0,
): Promise<{ workflows: GqlWorkflowListResponse }> {
  return requestGraphQL<{ workflows: GqlWorkflowListResponse }>(`
    query Workflows($orgId: ID!, $activeOnly: Boolean, $limit: Int, $offset: Int) {
      workflows(orgId: $orgId, activeOnly: $activeOnly, limit: $limit, offset: $offset) {
        total
        data {
          id
          org_id
          name
          description
          definition {
            repository {
              url
              ref
            }
            jobs {
              id
              name
              image
              depends_on
              retry_count
              timeout
              steps {
                run
              }
            }
            cd {
              enabled
              environment
              target_type
              target_config
              requires_approval
              strategy
              image
            }
          }
          triggers {
            type
            config
          }
          is_active
          created_by
          created_at
          updated_at
        }
      }
    }
  `, { orgId, activeOnly, limit, offset });
}

export async function createWorkflow(
  orgId: string,
  input: GqlCreateWorkflowInput,
): Promise<{ createWorkflow: GqlWorkflow }> {
  return requestGraphQL<{ createWorkflow: GqlWorkflow }>(`
    mutation CreateWorkflow($orgId: ID!, $input: CreateWorkflowInput!) {
      createWorkflow(orgId: $orgId, input: $input) {
        id
        org_id
        name
        description
        definition {
         repository {
            url
            ref
          }
          jobs {
            id
            name
            image
            depends_on
            retry_count
            timeout
            steps {
              run
            }
          }
          cd {
            enabled
            environment
            target_type
            target_config
            requires_approval
            strategy
            image
          }
        }
        triggers {
          type
          config
        }
        is_active
        created_by
        created_at
        updated_at
      }
    }
  `, { orgId, input });
}

export async function fetchWorkflow(id: string): Promise<{ workflow: GqlWorkflow | null }> {
  return requestGraphQL<{ workflow: GqlWorkflow | null }>(`
    query Workflow($id: ID!) {
      workflow(id: $id) {
        id
        org_id
        name
        description
        definition {
         repository {
            url
            ref
          }
          jobs {
            id
            name
            image
            depends_on
            retry_count
            timeout
            steps {
              run
            }
          }
          cd {
            enabled
            environment
            target_type
            target_config
            requires_approval
            strategy
            image
          }
        }
        triggers {
          type
          config
        }
        is_active
        created_by
        created_at
        updated_at
      }
    }
  `, { id });
}

export async function fetchPipelineRuns(
  orgId: string,
  workflowId?: string,
  limit = 25,
  offset = 0,
): Promise<{ pipelineRuns: GqlPipelineRunListResponse }> {
  return requestGraphQL<{ pipelineRuns: GqlPipelineRunListResponse }>(`
    query PipelineRuns($orgId: ID!, $workflowId: ID, $limit: Int, $offset: Int) {
      pipelineRuns(orgId: $orgId, workflowId: $workflowId, limit: $limit, offset: $offset) {
        total
        data {
          id
          workflow_id
          org_id
          trigger_type
          triggered_by
          status
          started_at
          completed_at
          duration_seconds
          created_at
          jobs {
            id
            pipeline_run_id
            workflow_job_id
            job_name
            status
            docker_image
            docker_container_id
            started_at
            completed_at
            duration_seconds
            exit_code
            created_at
          }
        }
      }
    }
  `, { orgId, workflowId, limit, offset });
}

export async function fetchPipelineRun(id: string): Promise<{ pipelineRun: GqlPipelineRunResponse | null }> {
  return requestGraphQL<{ pipelineRun: GqlPipelineRunResponse | null }>(`
    query PipelineRun($id: ID!) {
      pipelineRun(id: $id) {
        id
        workflow_id
        org_id
        trigger_type
        triggered_by
        status
        started_at
        completed_at
        duration_seconds
        created_at
        jobs {
          id
          pipeline_run_id
          workflow_job_id
          job_name
          status
          docker_image
          docker_container_id
          started_at
          completed_at
          duration_seconds
          exit_code
          created_at
        }
      }
    }
  `, { id });
}

export async function fetchJobsByPipelineRun(
  pipelineRunId: string,
): Promise<{ jobsByPipelineRun: GqlJob[] }> {
  return requestGraphQL<{ jobsByPipelineRun: GqlJob[] }>(`
    query JobsByPipelineRun($pipelineRunId: ID!) {
      jobsByPipelineRun(pipelineRunId: $pipelineRunId) {
        id
        pipeline_run_id
        workflow_job_id
        job_name
        status
        docker_image
        docker_container_id
        started_at
        completed_at
        duration_seconds
        exit_code
        created_at
      }
    }
  `, { pipelineRunId });
}

export interface GqlTriggerPipelineRunInput {
  workflowId: string;
  trigger_type: "MANUAL" | "SCHEDULED" | "WEBHOOK" | "API";
  manual?: {
    user_id?: string;
  };
  webhook?: {
    repo: string;
    event: string;
    payload_id?: string;
  };
  scheduled?: {
    cron: string;
  };
  api?: {
    api_key?: string;
    source?: string;
  };
}

export async function triggerPipelineRun(
  orgId: string,
  input: GqlTriggerPipelineRunInput,
): Promise<{ triggerPipelineRun: GqlPipelineRunResponse }> {
  return requestGraphQL<{ triggerPipelineRun: GqlPipelineRunResponse }>(`
    mutation TriggerPipelineRun($orgId: ID!, $input: TriggerPipelineRunInput!) {
      triggerPipelineRun(orgId: $orgId, input: $input) {
        id
        workflow_id
        org_id
        trigger_type
        triggered_by
        status
        started_at
        completed_at
        duration_seconds
        created_at
        jobs {
          id
          pipeline_run_id
          workflow_job_id
          job_name
          status
          docker_image
          docker_container_id
          started_at
          completed_at
          duration_seconds
          exit_code
          created_at
        }
      }
    }
  `, { orgId, input });
}

export async function updateWorkflow(
  workflowId: string,
  orgId: string,
  input: Partial<GqlCreateWorkflowInput>,
): Promise<{ updateWorkflow: GqlWorkflow }> {
  return requestGraphQL<{ updateWorkflow: GqlWorkflow }>(`
    mutation UpdateWorkflow($id: ID!, $orgId: ID!, $input: UpdateWorkflowInput!) {
      updateWorkflow(id: $id, orgId: $orgId, input: $input) {
        id
        org_id
        name
        description
        definition {
          repository { url ref }
          jobs {
            id
            name
            image
            depends_on
            retry_count
            timeout
            steps { run }
          }
          cd { enabled environment target_type target_config requires_approval strategy image }
        }
        triggers {
          type
          config
        }
        is_active
        created_by
        created_at
        updated_at
      }
    }
  `, { id: workflowId, orgId, input });
}

export async function deleteWorkflow(
  workflowId: string,
  orgId: string,
  hardDelete = false,
): Promise<{ deleteWorkflow: boolean }> {
  return requestGraphQL<{ deleteWorkflow: boolean }>(`
    mutation DeleteWorkflow($id: ID!, $orgId: ID!, $hardDelete: Boolean) {
      deleteWorkflow(id: $id, orgId: $orgId, hardDelete: $hardDelete)
    }
  `, { id: workflowId, orgId, hardDelete });
}

export async function restoreWorkflow(
  workflowId: string,
  orgId: string,
): Promise<{ restoreWorkflow: GqlWorkflow }> {
  return requestGraphQL<{ restoreWorkflow: GqlWorkflow }>(`
    mutation RestoreWorkflow($id: ID!, $orgId: ID!) {
      restoreWorkflow(id: $id, orgId: $orgId) {
        id
        org_id
        name
        description
        definition {
          repository { url ref }
          jobs {
            id
            name
            image
            depends_on
            retry_count
            timeout
            steps { run }
          }
          cd { enabled environment target_type target_config requires_approval strategy image }
        }
        triggers {
          type
          config
        }
        is_active
        created_by
        created_at
        updated_at
      }
    }
  `, { id: workflowId, orgId });
}

export function isGraphQLError(error: unknown): error is ClientError {
  return error instanceof ClientError;
}

export type GqlLogLevel = "INFO" | "WARNING" | "ERROR" | "DEBUG";

export interface GqlJobLog {
  id: string;
  line_number: number | null;
  timestamp: string;
  level: GqlLogLevel;
  message: string;
}
export async function fetchJobLogs(
  jobId: string,
): Promise<{ jobLogs: GqlJobLog[] }> {
  return requestGraphQL<{ jobLogs: GqlJobLog[] }>(
    `
    query JobLogs($jobId: ID!) {
      jobLogs(jobId: $jobId) {
        id
        line_number
        timestamp
        level
        message
      }
    }
  `,
    { jobId }
  );
}

export async function streamJobLogs(
  token: string | null,
  jobId: string,
  signal: AbortSignal,
  onLog: (log: GqlJobLog) => void,
): Promise<void> {
  const response = await fetch(
    `${API_ORIGIN}/jobs/${encodeURIComponent(jobId)}/logs/stream`,
    {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal,
    },
  );

  if (!response.ok) {
    throw new Error(`Failed to connect to log stream (${response.status})`);
  }
  if (!response.body) throw new Error("Log stream response has no body");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? "";

    for (const event of events) {
      const eventName = event.match(/^event:\s*(.+)$/m)?.[1];
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (eventName !== "log" || !data) continue;
      onLog(JSON.parse(data) as GqlJobLog);
    }
  }
}

export interface GqlJobArtifact {
  id: string;
  job_id: string;
  name: string;
  file_size_bytes: number;
  s3_url: string | null;
  uploaded_at: string;
}

export async function fetchJobArtifacts(
  jobId: string,
): Promise<{ jobArtifacts: GqlJobArtifact[] }> {
  return requestGraphQL<{ jobArtifacts: GqlJobArtifact[] }>(
    `
    query JobArtifacts($jobId: ID!) {
      jobArtifacts(jobId: $jobId) {
        id
        name
        file_size_bytes
        s3_url
        uploaded_at
      }
    }
  `,
    { jobId }
  );
}

export type GqlWebhookProvider = "github" | "gitlab" | "bitbucket";

export interface GqlWebhook {
  id: string;
  org_id: string;
  workflow_id: string;
  provider: GqlWebhookProvider;
  url: string;
  secret: string;
  events: string[];
  active: boolean;
  createdAt: string;
}

export async function fetchWebhooks(
  orgId: string,
): Promise<{ webhooks: { data: GqlWebhook[]; total: number } }> {
  return requestGraphQL(
    `
    query Webhooks($orgId: ID!) {
      webhooks(orgId: $orgId) {
        data { id org_id workflow_id provider url secret events active createdAt }
        total
      }
    }
  `,
    { orgId }
  );
}

export async function createWebhook(
  input: { org_id: string; workflow_id: string; provider: GqlWebhookProvider; events: string[] },
): Promise<{ createWebhook: GqlWebhook }> {
  return requestGraphQL(
    `
    mutation CreateWebhook($input: CreateWebhookInput!) {
      createWebhook(input: $input) {
        id org_id workflow_id provider url secret events active createdAt
      }
    }
  `,
    { input }
  );
}

export async function deleteWebhook(
  id: string,
): Promise<{ deleteWebhook: boolean }> {
  return requestGraphQL(
    `mutation DeleteWebhook($id: ID!) { deleteWebhook(id: $id) }`,
    { id }
  );
}

export type GqlNotifyOn = "all" | "failure_only";

export interface GqlNotificationPreference {
  id: string;
  userId: string;
  orgId: string;
  emailOnSuccess: boolean;
  emailOnFailure: boolean;
  slackWebhookUrl: string | null;
  teamsWebhookUrl: string | null;
  notifyOn: GqlNotifyOn;
}

export async function fetchNotificationPreferences(
  orgId: string,
): Promise<{ notificationPreferences: GqlNotificationPreference | null }> {
  return requestGraphQL(
    `
    query NotificationPreferences($orgId: ID!) {
      notificationPreferences(orgId: $orgId) {
        id userId orgId emailOnSuccess emailOnFailure
        slackWebhookUrl teamsWebhookUrl notifyOn
      }
    }
  `,
    { orgId }
  );
}

export async function setNotificationPreferences(
  orgId: string,
  preferences: {
    emailOnSuccess: boolean;
    emailOnFailure: boolean;
    slackWebhookUrl?: string;
    teamsWebhookUrl?: string;
    notifyOn: GqlNotifyOn;
  },
): Promise<{ setNotificationPreferences: GqlNotificationPreference }> {
  return requestGraphQL(
    `
    mutation SetNotificationPreferences($orgId: ID!, $preferences: NotificationPreferenceInput!) {
      setNotificationPreferences(orgId: $orgId, preferences: $preferences) {
        id userId orgId emailOnSuccess emailOnFailure
        slackWebhookUrl teamsWebhookUrl notifyOn
      }
    }
  `,
    { orgId, preferences }
  );
}

export async function sendTestNotification(
  orgId: string,
  type: "email" | "slack" | "teams",
): Promise<{ sendTestNotification: boolean }> {
  return requestGraphQL(
    `
    mutation SendTestNotification($orgId: ID!, $type: NotificationType!) {
      sendTestNotification(orgId: $orgId, type: $type)
    }
  `,
    { orgId, type }
  );
}
export interface GqlSecret {
  id: string;
  org_id: string;
  name: string;
  created_at: string;
  updated_at: string;
  accessed_at: string | null;
}

export async function fetchSecrets(
  orgId: string,
): Promise<{ secrets: GqlSecret[] }> {
  return requestGraphQL(
    `
    query Secrets($orgId: ID!) {
      secrets(orgId: $orgId) {
        id org_id name created_at updated_at accessed_at
      }
    }
  `,
    { orgId }
  );
}

export async function createSecret(
  orgId: string,
  input: { name: string; value: string },
): Promise<{ createSecret: GqlSecret }> {
  return requestGraphQL(
    `
    mutation CreateSecret($orgId: ID!, $input: CreateSecretInput!) {
      createSecret(orgId: $orgId, input: $input) {
        id org_id name created_at updated_at accessed_at
      }
    }
  `,
    { orgId, input }
  );
}

export async function updateSecret(
  orgId: string,
  secretId: string,
  value: string,
): Promise<{ updateSecret: GqlSecret }> {
  return requestGraphQL(
    `
    mutation UpdateSecret($orgId: ID!, $secretId: ID!, $input: UpdateSecretInput!) {
      updateSecret(orgId: $orgId, secretId: $secretId, input: $input) {
        id org_id name created_at updated_at accessed_at
      }
    }
  `,
    { orgId, secretId, input: { value } }
  );
}

export async function deleteSecret(
  orgId: string,
  secretId: string,
): Promise<{ deleteSecret: { success: boolean; message: string } }> {
  return requestGraphQL(
    `
    mutation DeleteSecret($orgId: ID!, $secretId: ID!) {
      deleteSecret(orgId: $orgId, secretId: $secretId) { success message }
    }
  `,
    { orgId, secretId }
  );
}
export interface GqlOrgInvite {
  id: string;
  org_id: string;
  email: string;
  role: "OWNER" | "ADMIN" | "EDITOR" | "VIEWER";
  status: "pending" | "accepted" | "revoked" | "expired";
  expires_at: string;
  created_at: string;
}

export async function inviteMember(
  input: { organizationId: string; email: string; role: string },
): Promise<{ inviteMember: GqlOrgInvite }> {
  return requestGraphQL(
    `mutation InviteMember($input: InviteMemberInput!) {
      inviteMember(input: $input) { id email role status expires_at created_at }
    }`,
    { input }
  );
}

export async function fetchPendingInvites(
  organizationId: string,
): Promise<{ pendingInvites: GqlOrgInvite[] }> {
  return requestGraphQL(
    `query PendingInvites($organizationId: ID!) {
      pendingInvites(organizationId: $organizationId) { id email role status expires_at created_at }
    }`,
    { organizationId }
  );
}

export async function revokeInvite(
  organizationId: string,
  inviteId: string,
): Promise<{ revokeInvite: boolean }> {
  return requestGraphQL(
    `mutation RevokeInvite($organizationId: ID!, $inviteId: ID!) {
      revokeInvite(organizationId: $organizationId, inviteId: $inviteId)
    }`,
    { organizationId, inviteId }
  );
}

export async function acceptInvite(
  inviteToken: string,
): Promise<{ acceptInvite: { id: string; organization_id: string } }> {
  return requestGraphQL(
    `mutation AcceptInvite($token: String!) {
      acceptInvite(token: $token) { id organization_id }
    }`,
    { token: inviteToken }
  );
}
