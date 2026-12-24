import { AppsV1Api, CoreV1Api, KubeConfig } from '@kubernetes/client-node';

export interface K8sDeployInput {
  kubeconfig: string;
  namespace: string;
  deployment: string;
  container?: string;
  image: string;
  timeoutMs?: number;
}

export interface K8sDeployResult {
  previousImage?: string;
  currentImage: string;
  deployment: string;
  namespace: string;
  rollout: string;
}

export class KubernetesDeployer {
  private loadApis(kubeconfigContent: string) {
    const kc = new KubeConfig();
    kc.loadFromString(kubeconfigContent);
    return { apps: kc.makeApiClient(AppsV1Api), core: kc.makeApiClient(CoreV1Api), kc };
  }

  async deploy(input: K8sDeployInput): Promise<K8sDeployResult> {
    const { apps } = this.loadApis(input.kubeconfig);
    const ns = input.namespace || 'default';
    const dep = await apps.readNamespacedDeployment({ name: input.deployment, namespace: ns });
    const containers = dep.spec?.template?.spec?.containers || [];
    if (containers.length === 0) throw new Error(`Deployment ${input.deployment} has no containers`);
    const idx = input.container ? containers.findIndex((c) => c.name === input.container) : 0;
    if (idx < 0) throw new Error(`Container ${input.container} not found in deployment ${input.deployment}`);
    const previousImage = containers[idx].image || undefined;
    const patch = {
      spec: { template: { spec: { containers: [{ name: containers[idx].name, image: input.image }] } } },
    };
    await apps.patchNamespacedDeployment({
      name: input.deployment,
      namespace: ns,
      body: patch,
      // strategic merge patch
    } as any);
    await this.waitForRollout(apps, ns, input.deployment, dep.metadata?.generation || 0, input.timeoutMs || 300000);
    return { previousImage, currentImage: input.image, deployment: input.deployment, namespace: ns, rollout: 'success' };
  }

  async rollback(input: K8sDeployInput & { previousImage: string }): Promise<K8sDeployResult> {
    return this.deploy({ ...input, image: input.previousImage });
  }

  private async waitForRollout(apps: AppsV1Api, namespace: string, name: string, oldGeneration: number, timeoutMs: number) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const d = await apps.readNamespacedDeployment({ name, namespace });
      const gen = d.metadata?.generation || 0;
      const desired = d.spec?.replicas ?? 1;
      const updated = d.status?.updatedReplicas ?? 0;
      const available = d.status?.availableReplicas ?? 0;
      const ready = d.status?.readyReplicas ?? 0;
      const observed = d.status?.observedGeneration ?? 0;
      if (observed >= gen && gen > oldGeneration && updated >= desired && available >= desired && ready >= desired) return;
      // also accept if generation didn't change but replicas are healthy (idempotent image same?)
      if (observed >= gen && updated >= desired && available >= desired && ready >= desired) return;
      await new Promise((r) => setTimeout(r, 3000));
    }
    throw new Error(`Timed out waiting for rollout of ${namespace}/${name}`);
  }
}

export const kubernetesDeployer = new KubernetesDeployer();
