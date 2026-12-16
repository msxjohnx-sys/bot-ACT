import { z } from "zod";

export const discordIdSchema = z.string().regex(/^\d{17,20}$/, "Expected a Discord snowflake");

export const guildActionJobSchema = z.object({
  guildId: discordIdSchema,
  action: z.string().min(1).max(100),
  requestId: z.string().uuid(),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export type GuildActionJob = z.infer<typeof guildActionJobSchema>;
