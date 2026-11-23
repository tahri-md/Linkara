"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { toast } from "@/components/ui/use-toast";
import { useApp } from "@/lib/store";
import { createWorkflow, fetchOrganizations, fetchWorkflows, type GqlOrganization, type GqlWorkflow } from "@/lib/graphql-client";
import { ChevronDown, Plus, X } from "lucide-react";

const jobSchema = z.object({
  key: z.string(), // client-side stable key for react, never sent to the server
  id: z
    .string()
    .min(1, "Job ID is required")
    .regex(/^[a-z0-9_-]+$/, "lowercase letters, numbers, - or _ only"),
  name: z.string().min(1, "Job name is required"),
  image: z.string().min(1, "Job image is required"),
  run: z.string().min(1, "Run command is required"),
  dependsOn: z.array(z.string()).default([]),
  retryCount: z.coerce.number().int().min(0, "Min 0").max(10, "Max 10").default(0),
  timeoutMinutes: z.coerce.number().int().min(1, "Min 1 minute").max(360, "Max 6 hours").default(60),
});

const createWorkflowSchema = z
  .object({
    name: z.string().min(2, "Workflow name is required"),
    description: z.string().optional(),
    repoUrl: z.string().min(1, "Repository URL is required"),
    repoRef: z.string().optional(),
    jobs: z.array(jobSchema).min(1, "At least one job is required"),
    triggerType: z.enum(["MANUAL", "SCHEDULED", "WEBHOOK", "API"]),
    triggerConfig: z.string().optional(),
    cdEnabled: z.boolean().default(false),
    cdEnvironment: z.string().optional(),
    cdTargetType: z.enum(["custom", "kubernetes", "aws", "ssh", "heroku"]).default("custom"),
    cdStrategy: z.enum(["rolling", "canary", "blue-green"]).default("rolling"),
    cdRequiresApproval: z.boolean().default(false),
    cdImage: z.string().optional(),
    cdDeployCommand: z.string().optional(),
    cdHealthCheckUrl: z.string().optional(),
    cdSecretEnv: z.string().optional(),
    cdKubeconfigSecret: z.string().optional(),
    cdK8sNamespace: z.string().optional(),
    cdK8sDeployment: z.string().optional(),
    cdK8sContainer: z.string().optional(),
  })
  .superRefine((values, ctx) => {
    const ids = values.jobs.map((j) => j.id);
    const idSet = new Set(ids);

    if (idSet.size !== ids.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Job IDs must be unique",
        path: ["jobs"],
      });
    }

    values.jobs.forEach((job, i) => {
      job.dependsOn.forEach((dep) => {
        if (dep === job.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `"${job.id}" cannot depend on itself`,
            path: ["jobs", i, "dependsOn"],
          });
        } else if (!idSet.has(dep)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Unknown dependency "${dep}"`,
            path: ["jobs", i, "dependsOn"],
          });
        }
      });
    });

    // cycle detection (DFS)
    const graph = new Map(values.jobs.map((j) => [j.id, j.dependsOn]));
    const visiting = new Set<string>();
    const visited = new Set<string>();

    function hasCycle(node: string): boolean {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        if (graph.has(dep) && hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    }

    if (ids.some((id) => hasCycle(id))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Circular dependency detected between jobs",
        path: ["jobs"],
      });
    }
  });

// The schema uses `.default(...)` on several job fields, so the pre-parse
// (input) shape react-hook-form works with has those fields optional, while
// the post-parse (output) shape passed to onSubmit has them filled in and
// required. Track both so useForm's generics line up with zodResolver.
type CreateWorkflowFormInput = z.input<typeof createWorkflowSchema>;
type CreateWorkflowValues = z.output<typeof createWorkflowSchema>;

const DEFAULT_JOBS: CreateWorkflowFormInput["jobs"] = [
  {
    key: "job-0",
    id: "build",
    name: "Build",
    image: "node:20-alpine",
    run: "npm install\nnpm run build",
    dependsOn: [],
    retryCount: 0,
    timeoutMinutes: 60,
  },
];

export default function WorkflowsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { loading } = useApp();
  const [organizations, setOrganizations] = useState<GqlOrganization[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(searchParams.get("orgId"));
  const [workflows, setWorkflows] = useState<GqlWorkflow[]>([]);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  const form = useForm<CreateWorkflowFormInput, unknown, CreateWorkflowValues>({
    resolver: zodResolver(createWorkflowSchema),
    defaultValues: {
      name: "",
      description: "",
      repoUrl: "",
      repoRef: "main",
      jobs: DEFAULT_JOBS,
      triggerType: "MANUAL",
      triggerConfig: "",
      cdEnabled: false,
      cdEnvironment: "production",
      cdTargetType: "custom",
      cdStrategy: "rolling",
      cdRequiresApproval: false,
      cdImage: "alpine:3.20",
      cdDeployCommand: "echo Deploying {{version}}",
      cdHealthCheckUrl: "",
      cdSecretEnv: "",
      cdKubeconfigSecret: "",
      cdK8sNamespace: "default",
      cdK8sDeployment: "",
      cdK8sContainer: "",
    },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "jobs",
  });
  const watchedJobs = useWatch({ control: form.control, name: "jobs" });

  useEffect(() => {
    if (loading) {
      return;
    }

    void fetchOrganizations().then((response) => {
      setOrganizations(response.organizations);
      setSelectedOrgId((current) => current ?? response.organizations[0]?.id ?? null);
    });
  }, [loading]);

  useEffect(() => {
    if (!selectedOrgId || loading) {
      return;
    }

    router.replace(`/workflows?orgId=${selectedOrgId}`);
    void fetchWorkflows(selectedOrgId, false, 50, 0)
      .then((response) => {
        setWorkflows(response.workflows.data);
      })
      .catch((error) => {
        console.error("[workflows] fetch failed:", error);
        toast({
          variant: "destructive",
          title: "Couldn't load workflows",
          description: error instanceof Error ? error.message : "Unknown error",
        });
      });
  }, [loading, router, selectedOrgId]);

  const selectedOrg = useMemo(
    () => organizations.find((organization) => organization.id === selectedOrgId) ?? null,
    [organizations, selectedOrgId],
  );

  async function onCreateWorkflow(values: CreateWorkflowValues) {
    if (!selectedOrgId) {
      toast({ variant: "destructive", title: "Select an organization", description: "Choose an organization before creating a workflow." });
      return;
    }

    try {
      let secretEnv: Record<string, string> | undefined;
      if (values.cdSecretEnv?.trim()) {
        try { secretEnv = JSON.parse(values.cdSecretEnv); } catch { throw new Error('CD secret env must be valid JSON (e.g. {"AWS_KEY":"MY_SECRET"})'); }
      }
      const cdFiles = values.cdKubeconfigSecret?.trim() && values.cdTargetType !== "kubernetes" ? [{ path: "/root/.kube/config", secret: values.cdKubeconfigSecret.trim(), mode: "600" }] : undefined;
      const k8s = values.cdTargetType === "kubernetes" ? {
        kubeconfig_secret: values.cdKubeconfigSecret?.trim() || undefined,
        namespace: values.cdK8sNamespace?.trim() || "default",
        deployment: values.cdK8sDeployment?.trim() || undefined,
        container: values.cdK8sContainer?.trim() || undefined,
      } : undefined;
      const cdTargetConfig = {
        ...(values.cdDeployCommand ? { deploy_command: values.cdDeployCommand } : {}),
        ...(values.cdHealthCheckUrl ? { health_check_url: values.cdHealthCheckUrl } : {}),
        ...(secretEnv && Object.keys(secretEnv).length ? { secret_env: secretEnv } : {}),
        ...(cdFiles ? { files: cdFiles } : {}),
        ...(k8s ? { k8s } : {}),
      };
      const response = await createWorkflow(selectedOrgId, {
        name: values.name,
        description: values.description || undefined,
        definition: {
          repository: {
            url: values.repoUrl,
            ref: values.repoRef || "main",
          },
          jobs: values.jobs.map((job) => ({
            id: job.id,
            name: job.name,
            image: job.image,
            steps: job.run
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .map((run) => ({ run })),
            depends_on: job.dependsOn.length ? job.dependsOn : undefined,
            retry_count: job.retryCount,
            timeout: job.timeoutMinutes * 60 * 1000,
          })),
          ...(values.cdEnabled ? {
            cd: {
              enabled: true,
              environment: values.cdEnvironment || "production",
              target_type: values.cdTargetType,
              strategy: values.cdStrategy,
              requires_approval: values.cdRequiresApproval,
              image: values.cdImage || undefined,
              target_config: JSON.stringify(cdTargetConfig),
            },
          } : {}),
        },
        triggers: [
          {
            type: values.triggerType,
            config: values.triggerConfig ? values.triggerConfig : null,
          },
        ],
        is_active: true,
      });

      setWorkflows((current) => [response.createWorkflow, ...current]);
      setIsCreateOpen(false);
      form.reset({
        name: "",
        description: "",
        repoUrl: "",
        repoRef: "main",
        jobs: DEFAULT_JOBS,
        triggerType: "MANUAL",
        triggerConfig: "",
        cdEnabled: false,
        cdEnvironment: "production",
        cdTargetType: "custom",
        cdStrategy: "rolling",
        cdRequiresApproval: false,
        cdImage: "alpine:3.20",
        cdDeployCommand: "echo Deploying {{version}}",
        cdHealthCheckUrl: "",
        cdSecretEnv: "",
        cdKubeconfigSecret: "",
      });
      toast({ title: "Workflow created", description: `${response.createWorkflow.name} is ready.` });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to create workflow";
      toast({ variant: "destructive", title: "Create failed", description: message });
    }
  }

  return (
    <Card className="border-ink-700 bg-ink-900/90">
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <Badge className="border-mint-500/30 bg-mint-500/10 text-mint-400">Workflows</Badge>
          <CardTitle className="mt-3 text-2xl">Workflow inventory</CardTitle>
          <CardDescription>
            {selectedOrg ? `Showing workflows for ${selectedOrg.name}` : "Select an organization to view workflows."}
          </CardDescription>
        </div>
        <div className="flex items-center gap-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" className="min-w-68 justify-between">
                {selectedOrg ? selectedOrg.name : "Select organization"}
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-68">
              {organizations.map((org) => (
                <DropdownMenuItem key={org.id} onSelect={() => setSelectedOrgId(org.id)}>
                  <div className="flex flex-col">
                    <span className="font-medium text-ink-100">{org.name}</span>
                    <span className="text-xs text-ink-500">{org.slug}</span>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
            <DialogTrigger asChild>
              <Button disabled={!selectedOrgId}>
                <Plus className="mr-2 h-4 w-4" />
                New workflow
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>Create workflow</DialogTitle>
                <DialogDescription>Define your repository, jobs, and a trigger.</DialogDescription>
              </DialogHeader>
              <Form {...form}>
                <form className="space-y-4" onSubmit={form.handleSubmit(onCreateWorkflow)}>
                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Name</FormLabel>
                        <FormControl>
                          <Input {...field} placeholder="Deploy API" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="description"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Description</FormLabel>
                        <FormControl>
                          <Textarea {...field} placeholder="Optional workflow summary" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <div className="grid gap-4 md:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="repoUrl"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Repository URL</FormLabel>
                          <FormControl>
                            <Input {...field} placeholder="https://github.com/org/repo.git" />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="repoRef"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Branch / ref</FormLabel>
                          <FormControl>
                            <Input {...field} placeholder="main" />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <FormLabel>Jobs</FormLabel>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          append({
                            key: `job-${fields.length}-${Date.now()}`,
                            id: "",
                            name: "",
                            image: "node:20-alpine",
                            run: "",
                            dependsOn: [],
                            retryCount: 0,
                            timeoutMinutes: 60,
                          })
                        }
                      >
                        <Plus className="mr-1 h-3 w-3" />
                        Add job
                      </Button>
                    </div>

                    {fields.map((field, index) => {
                      const otherJobs = watchedJobs?.filter((_, i) => i !== index) ?? [];
                      return (
                        <div key={field.id} className="space-y-3 rounded-md border border-ink-800 p-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-ink-500">Job {index + 1}</span>
                            {fields.length > 1 && (
                              <Button type="button" variant="ghost" size="sm" onClick={() => remove(index)}>
                                <X className="h-3 w-3" />
                              </Button>
                            )}
                          </div>

                          <div className="grid gap-3 md:grid-cols-3">
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.id`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Job ID</FormLabel>
                                  <FormControl>
                                    <Input {...field} placeholder="build" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.name`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Job name</FormLabel>
                                  <FormControl>
                                    <Input {...field} placeholder="Build" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.image`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Image</FormLabel>
                                  <FormControl>
                                    <Input {...field} placeholder="node:20-alpine" />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>

                          <FormField
                            control={form.control}
                            name={`jobs.${index}.run`}
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Run commands (one per line)</FormLabel>
                                <FormControl>
                                  <Textarea {...field} placeholder={"npm install\nnpm run build"} rows={3} />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          <div className="grid gap-3 md:grid-cols-2">
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.retryCount`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Retry count</FormLabel>
                                  <FormControl>
                                    <Input type="number" min={0} max={10} {...field} value={(field.value as number | undefined) ?? 0} />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.timeoutMinutes`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Timeout (minutes)</FormLabel>
                                  <FormControl>
                                    <Input type="number" min={1} max={360} {...field} value={(field.value as number | undefined) ?? 60} />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>

                          {otherJobs.length > 0 && (
                            <FormField
                              control={form.control}
                              name={`jobs.${index}.dependsOn`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Depends on</FormLabel>
                                  <div className="flex flex-wrap gap-3">
                                    {otherJobs.map((other) => (
                                      <label
                                        key={other.id || other.key}
                                        className="flex items-center gap-1.5 text-sm text-ink-300"
                                      >
                                        <input
                                          type="checkbox"
                                          className="accent-mint-500"
                                          checked={field.value?.includes(other.id)}
                                          onChange={(e) => {
                                            const next = e.target.checked
                                              ? [...(field.value ?? []), other.id]
                                              : (field.value ?? []).filter((id) => id !== other.id);
                                            field.onChange(next);
                                          }}
                                        />
                                        {other.id || "(unnamed job)"}
                                      </label>
                                    ))}
                                  </div>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          )}
                        </div>
                      );
                    })}
                    {form.formState.errors.jobs?.root?.message && (
                      <p className="text-sm text-red-400">{form.formState.errors.jobs.root.message}</p>
                    )}
                  </div>

                  <div className="space-y-4 rounded-md border border-ink-700 bg-ink-950/50 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="text-sm font-semibold text-ink-100">CD / Deployment</h3>
                        <p className="text-xs text-ink-500">Auto-deploy after a successful pipeline run.</p>
                      </div>
                      <FormField control={form.control} name="cdEnabled" render={({ field }) => (
                        <FormItem className="flex items-center gap-2 space-y-0">
                          <FormLabel className="text-xs text-ink-400">Enable</FormLabel>
                          <FormControl><input type="checkbox" checked={!!field.value} onChange={(e) => field.onChange(e.target.checked)} /></FormControl>
                        </FormItem>
                      )} />
                    </div>
                    {form.watch("cdEnabled") ? (
                      <div className="grid gap-3 md:grid-cols-2">
                        <FormField control={form.control} name="cdEnvironment" render={({ field }) => (
                          <FormItem><FormLabel>Environment</FormLabel><FormControl><Input placeholder="production" {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdTargetType" render={({ field }) => (
                          <FormItem><FormLabel>Target type</FormLabel><FormControl><select className="flex h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100" {...field}><option value="custom">custom</option><option value="kubernetes">kubernetes</option><option value="aws">aws</option><option value="ssh">ssh</option><option value="heroku">heroku</option></select></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdStrategy" render={({ field }) => (
                          <FormItem><FormLabel>Strategy</FormLabel><FormControl><select className="flex h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100" {...field}><option value="rolling">rolling</option><option value="canary">canary</option><option value="blue-green">blue-green</option></select></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdImage" render={({ field }) => (
                          <FormItem><FormLabel>Deploy image</FormLabel><FormControl><Input placeholder="alpine:3.20" {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdDeployCommand" render={({ field }) => (
                          <FormItem className="md:col-span-2"><FormLabel>Deploy command ({"{{version}}"}, {"{{image}}"})</FormLabel><FormControl><Textarea rows={3} placeholder="echo Deploy {{version}}" {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdHealthCheckUrl" render={({ field }) => (
                          <FormItem><FormLabel>Health check URL</FormLabel><FormControl><Input placeholder="https://app/health" {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdKubeconfigSecret" render={({ field }) => (
                          <FormItem><FormLabel>Kubeconfig secret name</FormLabel><FormControl><Input placeholder="K8S_KUBECONFIG" {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        {form.watch("cdTargetType") === "kubernetes" ? (
                          <>
                            <FormField control={form.control} name="cdK8sNamespace" render={({ field }) => (
                              <FormItem><FormLabel>K8s namespace</FormLabel><FormControl><Input placeholder="default" {...field} /></FormControl><FormMessage /></FormItem>
                            )} />
                            <FormField control={form.control} name="cdK8sDeployment" render={({ field }) => (
                              <FormItem><FormLabel>K8s deployment name</FormLabel><FormControl><Input placeholder="my-app" {...field} /></FormControl><FormMessage /></FormItem>
                            )} />
                            <FormField control={form.control} name="cdK8sContainer" render={({ field }) => (
                              <FormItem><FormLabel>K8s container (optional)</FormLabel><FormControl><Input placeholder="app" {...field} /></FormControl><FormMessage /></FormItem>
                            )} />
                          </>
                        ) : null}
                        <FormField control={form.control} name="cdSecretEnv" render={({ field }) => (
                          <FormItem className="md:col-span-2"><FormLabel>Secret env JSON (env var → secret name)</FormLabel><FormControl><Textarea rows={2} placeholder='{"AWS_ACCESS_KEY_ID":"AWS_KEY"}' {...field} /></FormControl><FormMessage /></FormItem>
                        )} />
                        <FormField control={form.control} name="cdRequiresApproval" render={({ field }) => (
                          <FormItem className="flex items-center gap-2 space-y-0 md:col-span-2"><FormControl><input type="checkbox" checked={!!field.value} onChange={(e) => field.onChange(e.target.checked)} /></FormControl><FormLabel>Require approval before deploy</FormLabel></FormItem>
                        )} />
                      </div>
                    ) : null}
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="triggerType"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Trigger type</FormLabel>
                          <FormControl>
                            <Input {...field} placeholder="MANUAL" />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="triggerConfig"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Trigger config</FormLabel>
                          <FormControl>
                            <Input {...field} placeholder='{"branch":"main"}' />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <DialogFooter>
                    <Button type="button" variant="secondary" onClick={() => setIsCreateOpen(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={form.formState.isSubmitting}>
                      {form.formState.isSubmitting ? "Creating..." : "Create workflow"}
                    </Button>
                  </DialogFooter>
                </form>
              </Form>
            </DialogContent>
          </Dialog>
        </div>
      </CardHeader>
      <CardContent>
        <div className="mb-4 flex items-center justify-between gap-4">
          <p className="text-sm text-ink-500">{workflows.length} workflows loaded from the live API.</p>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Jobs</TableHead>
              <TableHead>Triggers</TableHead>
              <TableHead>Created</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {workflows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-12 text-center text-ink-500">
                  No workflows found.
                </TableCell>
              </TableRow>
            ) : (
              workflows.map((workflow) => (
                <TableRow key={workflow.id}>
                  <TableCell>
                    <div className="space-y-1">
                      <p className="font-medium text-ink-100">{workflow.name}</p>
                      <p className="max-w-xl text-sm text-ink-500">{workflow.description ?? "No description"}</p>
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={workflow.is_active ? "success" : "pending"} />
                  </TableCell>
                  <TableCell>{workflow.definition.jobs.length}</TableCell>
                  <TableCell>{workflow.triggers.length}</TableCell>
                  <TableCell>Created : {new Date(Number(workflow.created_at)).toLocaleString()}</TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link href={`/workflows/${workflow.id}`}>Open</Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
