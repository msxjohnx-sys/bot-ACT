import { z } from "zod";

const configSchema = z.object({
  botToken: z.string().min(1),
  databaseUrl: z.string().url(),
  redisUrl: z.string().url(),
  queueName: z.string().min(1).default("act-guild-actions"),
});

export function loadBotConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = configSchema.safeParse({
    botToken: env.BOT_TOKEN,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    queueName: env.QUEUE_NAME,
  });

  if (!parsed.success) {
    throw new Error(`Invalid bot configuration: ${parsed.error.message}`);
  }

  return parsed.data;
}
