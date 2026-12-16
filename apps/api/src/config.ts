import { z } from "zod";
import { discordIdSchema } from "@act/contracts";

const configSchema = z.object({
  nodeEnv: z.enum(["development", "test", "production"]).default("development"),
  ownerDiscordId: discordIdSchema,
  discordClientId: discordIdSchema,
  discordClientSecret: z.string().min(1),
  discordRedirectUri: z.string().url(),
  dashboardOrigin: z.string().url().refine(
    (value) => {
      const url = new URL(value);
      return url.origin === value && url.pathname === "/" && !url.search && !url.hash;
    },
    "DASHBOARD_ORIGIN must be an origin without a path",
  ),
  databaseUrl: z.string().url(),
  apiPort: z.coerce.number().int().min(1).max(65535).default(4000),
  sessionTtlSeconds: z.coerce.number().int().min(300).max(2_592_000).default(604_800),
}).superRefine((config, context) => {
  if (config.nodeEnv !== "production") return;

  for (const [key, value] of [
    ["DASHBOARD_ORIGIN", config.dashboardOrigin],
    ["DISCORD_REDIRECT_URI", config.discordRedirectUri],
  ] as const) {
    if (new URL(value).protocol !== "https:") {
      context.addIssue({
        code: "custom",
        path: [key],
        message: `${key} must use HTTPS in production`,
      });
    }
  }
});

export type ApiConfig = z.infer<typeof configSchema>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = configSchema.safeParse({
    nodeEnv: env.NODE_ENV,
    ownerDiscordId: env.ACT_OWNER_DISCORD_ID,
    discordClientId: env.DISCORD_CLIENT_ID,
    discordClientSecret: env.DISCORD_CLIENT_SECRET,
    discordRedirectUri: env.DISCORD_REDIRECT_URI,
    dashboardOrigin: env.DASHBOARD_ORIGIN,
    databaseUrl: env.DATABASE_URL,
    apiPort: env.API_PORT,
    sessionTtlSeconds: env.SESSION_TTL_SECONDS,
  });

  if (!parsed.success) {
    throw new Error(`Invalid API configuration: ${parsed.error.message}`);
  }

  return parsed.data;
}
