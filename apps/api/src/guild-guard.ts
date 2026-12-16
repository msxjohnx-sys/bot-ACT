import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { GuildAuthorizationError } from "@act/authorization";
import { discordIdSchema } from "@act/contracts";

type GuildAuthorizer = (guildId: string) => Promise<void>;

export function createGuildGuard(authorizeGuild: GuildAuthorizer): preHandlerHookHandler {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const params = request.params as Record<string, unknown>;
    const parsed = discordIdSchema.safeParse(params.guildId);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid guild ID" });
    }

    try {
      await authorizeGuild(parsed.data);
    } catch (error) {
      if (error instanceof GuildAuthorizationError) {
        request.log.warn({ guildId: parsed.data }, "Denied API request for unauthorized guild");
        return reply.code(403).send({ error: "Guild is not authorized" });
      }

      throw error;
    }
  };
}
