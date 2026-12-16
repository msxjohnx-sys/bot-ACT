import { randomBytes, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import {
  addGuildToAllowlist,
  AllowlistGuildNotFoundError,
  createOwnerAuthorizer,
  createGuildAuthorizer,
  hashSessionToken,
  removeGuildFromAllowlist,
  setGuildAllowlistStatus,
  type AllowlistStore,
  type GuildAllowlistStore,
  type OwnerSessionStore,
} from "@act/authorization";
import { getPrismaClient, prismaAllowlistStore } from "@act/database";
import { discordIdSchema } from "@act/contracts";
import { z } from "zod";
import { loadApiConfig, type ApiConfig } from "./config.js";
import { createCsrfGuard, createOwnerGuard } from "./owner-guard.js";
import { createGuildGuard } from "./guild-guard.js";

const oauthStateCookie = "act_oauth_state";
const sessionCookie = "act_session";
const csrfCookie = "act_csrf";

const guildIdParamsSchema = z.object({ guildId: discordIdSchema });
const addGuildBodySchema = z.object({
  guildId: discordIdSchema,
  reason: z.string().trim().max(500).optional(),
});
const statusBodySchema = z.object({ enabled: z.boolean() });
const oauthTokenSchema = z.object({ access_token: z.string().min(1) });
const discordUserSchema = z.object({ id: discordIdSchema });

export interface ApiDependencies {
  ownerSessions: OwnerSessionStore;
  guildAllowlist: GuildAllowlistStore;
  allowlist: AllowlistStore;
}

function createDefaultDependencies(): ApiDependencies {
  const prisma = getPrismaClient();
  return {
    ownerSessions: {
      async findByTokenHash(tokenHash) {
        return prisma.ownerSession.findUnique({
          where: { tokenHash },
          select: { ownerDiscordId: true, expiresAt: true },
        });
      },
    },
    guildAllowlist: {
      async isEnabled(guildId) {
        const entry = await prisma.guildAllowlist.findUnique({
          where: { guildId },
          select: { enabled: true },
        });
        return entry?.enabled === true;
      },
    },
    allowlist: prismaAllowlistStore,
  };
}

function ownerId(request: { ownerDiscordId: string | null }): string {
  if (!request.ownerDiscordId) throw new Error("Owner guard did not establish an owner identity");
  return request.ownerDiscordId;
}

function isEqualSecret(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function publicCookieOptions(config: ApiConfig) {
  return {
    path: "/",
    secure: config.nodeEnv === "production",
    sameSite: "lax" as const,
  };
}

export function createApiServer(
  config: ApiConfig = loadApiConfig(),
  dependencies?: ApiDependencies,
  httpFetch: typeof fetch = fetch,
): FastifyInstance {
  const services = dependencies ?? createDefaultDependencies();
  const app = Fastify({ logger: config.nodeEnv !== "test" });

  app.decorateRequest("ownerDiscordId", null);
  app.register(cookie);

  const ownerAuthorizer = createOwnerAuthorizer(config.ownerDiscordId, services.ownerSessions);
  const guildAuthorizer = createGuildAuthorizer(services.guildAllowlist);
  const requireOwner = createOwnerGuard(ownerAuthorizer);
  const requireAuthorizedGuild = createGuildGuard(guildAuthorizer);
  const requireCsrf = createCsrfGuard(config.dashboardOrigin);

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/auth/discord", async (_request, reply) => {
    const state = randomBytes(32).toString("base64url");
    reply.setCookie(oauthStateCookie, state, {
      ...publicCookieOptions(config),
      httpOnly: true,
      maxAge: 300,
    });

    const authorizeUrl = new URL("https://discord.com/oauth2/authorize");
    authorizeUrl.searchParams.set("client_id", config.discordClientId);
    authorizeUrl.searchParams.set("redirect_uri", config.discordRedirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("scope", "identify");
    authorizeUrl.searchParams.set("state", state);
    return reply.redirect(authorizeUrl.toString());
  });

  app.get<{ Querystring: { code?: string; state?: string } }>(
    "/auth/discord/callback",
    async (request, reply) => {
      const { code, state } = request.query;
      const cookieState = request.cookies[oauthStateCookie];
      reply.clearCookie(oauthStateCookie, publicCookieOptions(config));

      if (
        typeof code !== "string" ||
        typeof state !== "string" ||
        typeof cookieState !== "string" ||
        !isEqualSecret(state, cookieState)
      ) {
        return reply.code(400).send({ error: "Invalid OAuth state or callback parameters" });
      }

      const tokenResponse = await httpFetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.discordClientId,
          client_secret: config.discordClientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: config.discordRedirectUri,
        }),
      });

      if (!tokenResponse.ok) {
        request.log.warn({ statusCode: tokenResponse.status }, "Discord OAuth token exchange failed");
        return reply.code(502).send({ error: "Discord OAuth token exchange failed" });
      }

      const tokenData = oauthTokenSchema.safeParse(await tokenResponse.json());
      if (!tokenData.success) {
        request.log.error("Discord OAuth returned an invalid token response");
        return reply.code(502).send({ error: "Invalid Discord OAuth response" });
      }

      const userResponse = await httpFetch("https://discord.com/api/users/@me", {
        headers: { authorization: `Bearer ${tokenData.data.access_token}` },
      });
      if (!userResponse.ok) {
        request.log.warn({ statusCode: userResponse.status }, "Discord identity verification failed");
        return reply.code(502).send({ error: "Discord identity verification failed" });
      }

      const userData = discordUserSchema.safeParse(await userResponse.json());
      if (!userData.success) {
        request.log.error("Discord returned an invalid identity response");
        return reply.code(502).send({ error: "Invalid Discord identity response" });
      }

      if (userData.data.id !== config.ownerDiscordId) {
        request.log.warn({ discordUserId: userData.data.id }, "Rejected non-owner dashboard login");
        return reply.redirect(`${config.dashboardOrigin}/#access-denied`);
      }

      const sessionToken = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + config.sessionTtlSeconds * 1000);
      await getPrismaClient().ownerSession.create({
        data: {
          tokenHash: hashSessionToken(sessionToken),
          ownerDiscordId: config.ownerDiscordId,
          expiresAt,
        },
      });

      reply.setCookie(sessionCookie, sessionToken, {
        ...publicCookieOptions(config),
        httpOnly: true,
        maxAge: config.sessionTtlSeconds,
      });
      reply.setCookie(csrfCookie, csrfToken, {
        ...publicCookieOptions(config),
        httpOnly: false,
        sameSite: "strict",
        maxAge: config.sessionTtlSeconds,
      });
      return reply.redirect(config.dashboardOrigin);
    },
  );

  app.get("/api/owner", { preHandler: requireOwner }, async (request) => ({
    ownerDiscordId: request.ownerDiscordId,
  }));

  app.get<{ Params: { guildId: string } }>(
    "/api/guilds/:guildId/settings",
    { preHandler: [requireOwner, requireAuthorizedGuild] },
    async (request, reply) => {
      const settings = await getPrismaClient().guildSettings.findUnique({
        where: { guildId: request.params.guildId },
      });
      const features = await getPrismaClient().featureConfig.findMany({
        where: { guildId: request.params.guildId },
        orderBy: { featureKey: "asc" },
      });
      return reply.send({
        guildId: request.params.guildId,
        settings: settings?.settings ?? {},
        features,
      });
    },
  );

  app.get("/api/guilds/allowlist", { preHandler: requireOwner }, async () =>
    getPrismaClient().guildAllowlist.findMany({ orderBy: { createdAt: "asc" } }),
  );

  app.post(
    "/api/guilds/allowlist",
    { preHandler: [requireOwner, requireCsrf] },
    async (request, reply) => {
      const parsed = addGuildBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid allowlist entry", details: parsed.error.issues });
      }

      const { guildId, reason } = parsed.data;
      const result = await addGuildToAllowlist(services.allowlist, {
        guildId,
        actorDiscordId: ownerId(request),
        ...(reason === undefined ? {} : { reason }),
      });
      return reply.code(result.changed ? 201 : 200).send(result.entry);
    },
  );

  app.patch<{ Params: { guildId: string } }>(
    "/api/guilds/allowlist/:guildId",
    { preHandler: [requireOwner, requireCsrf] },
    async (request, reply) => {
      const params = guildIdParamsSchema.safeParse(request.params);
      const body = statusBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: "Invalid guild ID or allowlist status" });
      }

      const { guildId } = params.data;
      const { enabled } = body.data;
      try {
        const result = await setGuildAllowlistStatus(services.allowlist, {
          guildId,
          actorDiscordId: ownerId(request),
          enabled,
        });
        return result.entry;
      } catch (error) {
        if (error instanceof AllowlistGuildNotFoundError) {
          return reply.code(404).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.delete<{ Params: { guildId: string } }>(
    "/api/guilds/allowlist/:guildId",
    { preHandler: [requireOwner, requireCsrf] },
    async (request, reply) => {
      const params = guildIdParamsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ error: "Invalid guild ID" });
      const { guildId } = params.data;

      try {
        await removeGuildFromAllowlist(services.allowlist, {
          guildId,
          actorDiscordId: ownerId(request),
        });
        return reply.code(204).send();
      } catch (error) {
        if (error instanceof AllowlistGuildNotFoundError) {
          return reply.code(404).send({ error: error.message });
        }
        throw error;
      }
    },
  );

  app.post(
    "/auth/logout",
    { preHandler: [requireOwner, requireCsrf] },
    async (request, reply) => {
      const token = request.cookies[sessionCookie];
      if (token) {
        await getPrismaClient().ownerSession.deleteMany({ where: { tokenHash: hashSessionToken(token) } });
      }
      reply.clearCookie(sessionCookie, publicCookieOptions(config));
      reply.clearCookie(csrfCookie, publicCookieOptions(config));
      return reply.code(204).send();
    },
  );

  return app;
}

async function main(): Promise<void> {
  const config = loadApiConfig();
  const app = createApiServer(config);
  const close = async () => {
    await app.close();
    await getPrismaClient().$disconnect();
  };

  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  await app.listen({ port: config.apiPort, host: "0.0.0.0" });
}

if (process.env.NODE_ENV !== "test") {
  void main().catch((error: unknown) => {
    console.error("API startup failed", error);
    process.exitCode = 1;
  });
}
