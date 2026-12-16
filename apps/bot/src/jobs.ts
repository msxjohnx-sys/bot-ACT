import { Queue, Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import { GuildAuthorizationError, type AuthorizedGuildExecution } from "@act/authorization";
import { guildActionJobSchema, type GuildActionJob } from "@act/contracts";

export async function executeAuthorizedGuildJob<T>(
  rawPayload: unknown,
  executeAuthorizedGuild: AuthorizedGuildExecution,
  processJob: (payload: GuildActionJob) => Promise<T>,
): Promise<T> {
  const parsed = guildActionJobSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new Error(`Invalid guild action job: ${parsed.error.message}`);
  }

  return executeAuthorizedGuild(parsed.data.guildId, () => processJob(parsed.data));
}

export function createGuildActionQueue(
  queueName: string,
  connection: Redis,
): Queue<GuildActionJob> {
  return new Queue<GuildActionJob>(queueName, { connection });
}

export function createAuthorizedGuildWorker(
  queueName: string,
  connection: Redis,
  executeAuthorizedGuild: AuthorizedGuildExecution,
  processJob: (job: Job<GuildActionJob>, payload: GuildActionJob) => Promise<unknown>,
  onUnauthorized?: (error: GuildAuthorizationError, job: Job<GuildActionJob>) => void,
): Worker<GuildActionJob> {
  return new Worker<GuildActionJob>(
    queueName,
    async (job) => {
      try {
        return await executeAuthorizedGuildJob(job.data, executeAuthorizedGuild, (payload) =>
          processJob(job, payload),
        );
      } catch (error) {
        if (error instanceof GuildAuthorizationError) {
          onUnauthorized?.(error, job);
        }
        throw error;
      }
    },
    { connection },
  );
}
