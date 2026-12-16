import Fastify from "fastify";
import { GuildAuthorizationError } from "@act/authorization";
import { describe, expect, it, vi } from "vitest";
import { createGuildGuard } from "../src/guild-guard.js";

describe("API guild authorization", () => {
  it("blocks guild-scoped operations before the handler when the guild is unauthorized", async () => {
    const authorizeGuild = vi.fn(async (guildId: string) => {
      throw new GuildAuthorizationError(guildId);
    });
    const handler = vi.fn(async () => ({ settings: {} }));
    const app = Fastify({ logger: false });
    app.get(
      "/api/guilds/:guildId/settings",
      { preHandler: createGuildGuard(authorizeGuild) },
      handler,
    );

    const response = await app.inject({
      method: "GET",
      url: "/api/guilds/12345678901234567/settings",
    });

    expect(response.statusCode).toBe(403);
    expect(authorizeGuild).toHaveBeenCalledWith("12345678901234567");
    expect(handler).not.toHaveBeenCalled();
    await app.close();
  });
});
