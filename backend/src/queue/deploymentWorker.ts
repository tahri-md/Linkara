import { Worker, Job as BullJob } from 'bullmq';
import { bullmqConnectionOptions, queueNames } from '../config/queue.js';
import { deploymentService } from '../services/DeploymentService.js';

export function createDeploymentWorker(): Worker {
  const worker = new Worker(
    queueNames.deployment,
    async (job: BullJob<{ deploymentId: string; isRollback?: boolean }>) => {
      await deploymentService.executeDeployment(job.data.deploymentId, !!job.data.isRollback);
      return { ok: true };
    },
    { connection: bullmqConnectionOptions, concurrency: 2, removeOnComplete: { count: 500 }, removeOnFail: { count: 500 } },
  );
  worker.on('completed', (job) => console.log(`[deployment-worker] completed ${job.data.deploymentId}`));
  worker.on('failed', (job, err) => console.error(`[deployment-worker] failed ${job?.data?.deploymentId}: ${err.message}`));
  console.log('[deployment-worker] started');
  return worker;
}
