import {
  hashSessionToken,
  type AllowlistEntry,
  type AllowlistStore,
  type AllowlistTransaction,
  type ListedGuildAllowlistEntry,
  type NewOwnerSession,
  type OwnerSession,
} from "@act/authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiDependencies } from "../src/dependencies.js";
import type { ApiConfig } from "../src/config.js";
import type { FeatureConfigRecord, GuildSettingsRecord } from "../src/dependencies.js";
import { createApiServer } from "../src/server.js";

const ownerId = "12345678901234567";
const guildId = "23456789012345678";
const sessionToken = "test-owner-session-token-longer-than-thirty-two";
const csrfToken = "test-csrf-token-longer-than-thirty-two-characters";
const config: ApiConfig = {
  nodeEnv: "test",
  ownerDiscordId: ownerId,
  discordClientId: "34567890123456789",
  discordClientSecret: "test-client-secret",
  discordRedirectUri: "http://localhost:3000/auth/discord/callback",
  dashboardOrigin: "http://localhost:3000",
  databaseUrl: "postgresql://act:act@localhost:5432/act?schema=public",
  apiPort: 4000,
  sessionTtlSeconds: 3600,
};

function createTestDependencies() {
  const entries = new Map<string, AllowlistEntry>();
  const audits: Array<{ guildId: string; actorDiscordId: string; action: string }> = [];
  const sessions = new Map<string, OwnerSession>([
    [hashSessionToken(sessionToken), { ownerDiscordId: ownerId, expiresAt: new Date(Date.now() + 60_000) }],
  ]);
  const sessionCreates: NewOwnerSession[] = [];
  const sessionRevocations: string[] = [];
  const allowlistReads = vi.fn(async (): Promise<ListedGuildAllowlistEntry[]> =>
    [...entries.values()].map((entry) => ({ ...entry, createdAt: new Date("2026-01-01T00:00:00.000Z") })),
  );
  const settings = new Map<string, GuildSettingsRecord>();
  const features = new Map<string, FeatureConfigRecord[]>();
  const allowlist: AllowlistStore = {
    async transaction<T>(operation: (tx: AllowlistTransaction) => Promise<T>): Promise<T> {
      const previousEntries = new Map(entries);
      const previousAudits = audits.length;
      const tx: AllowlistTransaction = {
        async lockGuild() {},
        async findGuild(id) {
          return entries.get(id) ?? null;
        },
        async createGuild(entry) {
          entries.set(entry.guildId, entry);
          return entry;
        },
        async updateGuild(id, update) {
          const existing = entries.get(id);
          if (!existing) throw new Error("Missing test allowlist entry");
          const next = { ...existing, ...update };
          entries.set(id, next);
          return next;
        },
        async removeGuild(id) {
          entries.delete(id);
        },
        async writeAudit(entry) {
          audits.push({
            guildId: entry.guildId,
            actorDiscordId: entry.actorDiscordId,
            action: entry.action,
          });
        },
      };

      try {
        return await operation(tx);
      } catch (error) {
        entries.clear();
        for (const [id, entry] of previousEntries) entries.set(id, entry);
        audits.length = previousAudits;
        throw error;
      }
    },
  };

  const dependencies: ApiDependencies = {
    ownerSessions: {
      findByTokenHash: vi.fn(async (tokenHash) => sessions.get(tokenHash) ?? null),
      create: vi.fn(async (session) => {
        sessionCreates.push(session);
        sessions.set(session.tokenHash, {
          ownerDiscordId: session.ownerDiscordId,
          expiresAt: session.expiresAt,
        });
      }),
      revokeByTokenHash: vi.fn(async (tokenHash) => {
        sessionRevocations.push(tokenHash);
        sessions.delete(tokenHash);
      }),
    },
    guildAllowlist: {
      async isEnabled(id) {
        return entries.get(id)?.enabled === true;
      },
      list: allowlistReads,
    },
    guildSettings: {
      async findSettings(id) {
        return settings.get(id) ?? null;
      },
      async listFeatureConfigs(id) {
        return features.get(id) ?? [];
      },
    },
    allowlist,
  };
  return {
    dependencies,
    entries,
    audits,
    sessions,
    sessionCreates,
    sessionRevocations,
    allowlistReads,
    settings,
    features,
  };
}

describe("owner-only allowlist routes", () => {
  let app: ReturnType<typeof createApiServer> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("audits add, disable, re-enable, and removal through protected API routes", async () => {
    const { dependencies, entries, audits } = createTestDependencies();
    app = createApiServer(config, dependencies);
    const headers = {
      cookie: `act_session=${sessionToken}; act_csrf=${csrfToken}`,
      origin: config.dashboardOrigin,
      "x-act-csrf": csrfToken,
    };

    const added = await app.inject({
      method: "POST",
      url: "/api/guilds/allowlist",
      headers,
      payload: { guildId, reason: "Approved for ACT" },
    });
    expect(added.statusCode).toBe(201);
    expect(entries.get(guildId)?.enabled).toBe(true);

    const disabled = await app.inject({
      method: "PATCH",
      url: `/api/guilds/allowlist/${guildId}`,
      headers,
      payload: { enabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(entries.get(guildId)?.enabled).toBe(false);

    const reenabled = await app.inject({
      method: "PATCH",
      url: `/api/guilds/allowlist/${guildId}`,
      headers,
      payload: { enabled: true },
    });
    expect(reenabled.statusCode).toBe(200);

    const removed = await app.inject({
      method: "DELETE",
      url: `/api/guilds/allowlist/${guildId}`,
      headers,
    });
    expect(removed.statusCode).toBe(204);
    expect(entries.has(guildId)).toBe(false);
    expect(audits.map((audit) => audit.action)).toEqual([
      "guild.allowlist.added",
      "guild.allowlist.status_changed",
      "guild.allowlist.status_changed",
      "guild.allowlist.removed",
    ]);
    expect(audits.every((audit) => audit.actorDiscordId === ownerId)).toBe(true);
  });

  it("rejects a session belonging to a different Discord user", async () => {
    const { dependencies } = createTestDependencies();
    dependencies.ownerSessions.findByTokenHash = async () => ({
      ownerDiscordId: "34567890123456789",
      expiresAt: new Date(Date.now() + 60_000),
    });
    app = createApiServer(config, dependencies);

    const response = await app.inject({
      method: "GET",
      url: "/api/guilds/allowlist",
      headers: { cookie: `act_session=${sessionToken}` },
    });

    expect(response.statusCode).toBe(401);
  });

  it("rejects state-changing requests without matching same-origin CSRF proof", async () => {
    const { dependencies } = createTestDependencies();
    app = createApiServer(config, dependencies);

    const response = await app.inject({
      method: "POST",
      url: "/api/guilds/allowlist",
      headers: { cookie: `act_session=${sessionToken}` },
      payload: { guildId },
    });

    expect(response.statusCode).toBe(403);
  });

  it("creates an owner session through the injected store using only a token hash", async () => {
    const { dependencies, sessionCreates } = createTestDependencies();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "mock-discord-access-token" }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: ownerId }), { status: 200 }));
    app = createApiServer(config, dependencies, fetchMock);

    const authorize = await app.inject({ method: "GET", url: "/auth/discord" });
    expect(authorize.statusCode).toBe(302);
    const stateCookie = authorize.headers["set-cookie"];
    const cookieHeader = Array.isArray(stateCookie) ? stateCookie[0] : stateCookie;
    const state = cookieHeader?.match(/act_oauth_state=([^;]+)/)?.[1];
    expect(state).toBeTruthy();

    const callback = await app.inject({
      method: "GET",
      url: `/auth/discord/callback?code=mock-code&state=${state}`,
      headers: { cookie: `act_oauth_state=${state}` },
    });

    expect(callback.statusCode).toBe(302);
    expect(sessionCreates).toHaveLength(1);
    expect(sessionCreates[0]?.ownerDiscordId).toBe(ownerId);
    expect(sessionCreates[0]?.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    const issuedToken = callback.headers["set-cookie"]
      ?.toString()
      .match(/act_session=([^;]+)/)?.[1];
    expect(issuedToken).toBeTruthy();
    expect(sessionCreates[0]?.tokenHash).toBe(hashSessionToken(decodeURIComponent(issuedToken ?? "")));
    expect(sessionCreates[0]?.tokenHash).not.toBe(issuedToken);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not create sessions for a Discord user who is not the configured owner", async () => {
    const { dependencies, sessionCreates } = createTestDependencies();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "34567890123456789" }), { status: 200 }));
    app = createApiServer(config, dependencies, fetchMock);

    const authorize = await app.inject({ method: "GET", url: "/auth/discord" });
    const setCookie = authorize.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    const state = cookieHeader?.match(/act_oauth_state=([^;]+)/)?.[1];
    const callback = await app.inject({
      method: "GET",
      url: `/auth/discord/callback?code=mock-code&state=${state}`,
      headers: { cookie: `act_oauth_state=${state}` },
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${config.dashboardOrigin}/#access-denied`);
    expect(sessionCreates).toHaveLength(0);
  });

  it("revokes the hashed owner session through the injected store on logout", async () => {
    const { dependencies, sessionRevocations } = createTestDependencies();
    app = createApiServer(config, dependencies);
    const response = await app.inject({
      method: "POST",
      url: "/auth/logout",
      headers: {
        cookie: `act_session=${sessionToken}; act_csrf=${csrfToken}`,
        origin: config.dashboardOrigin,
        "x-act-csrf": csrfToken,
      },
    });

    expect(response.statusCode).toBe(204);
    expect(sessionRevocations).toEqual([hashSessionToken(sessionToken)]);
    expect(sessionRevocations).not.toContain(sessionToken);

    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/guilds/allowlist",
      headers: { cookie: `act_session=${sessionToken}` },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("uses injected dependencies to retrieve guild settings and feature configurations", async () => {
    const { dependencies, entries, settings, features } = createTestDependencies();
    entries.set(guildId, { guildId, enabled: true, reason: null });
    const guildSettings: GuildSettingsRecord = {
      guildId,
      settings: { timezone: "UTC" },
      updatedAt: new Date("2026-02-01T00:00:00.000Z"),
    };
    const featureConfig: FeatureConfigRecord = {
      id: "feature-1",
      guildId,
      featureKey: "moderation",
      enabled: true,
      config: { logChannel: "12345678901234567" },
      limits: { retentionDays: 30 },
      updatedAt: new Date("2026-02-02T00:00:00.000Z"),
    };
    settings.set(guildId, guildSettings);
    features.set(guildId, [featureConfig]);
    app = createApiServer(config, dependencies);

    const response = await app.inject({
      method: "GET",
      url: `/api/guilds/${guildId}/settings`,
      headers: { cookie: `act_session=${sessionToken}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      guildId,
      settings: guildSettings.settings,
      features: [{ ...featureConfig, updatedAt: featureConfig.updatedAt.toISOString() }],
    });
  });

  it("lists guild allowlist entries through the injected store", async () => {
    const { dependencies, entries, allowlistReads } = createTestDependencies();
    entries.set(guildId, { guildId, enabled: true, reason: "Approved" });
    app = createApiServer(config, dependencies);

    const response = await app.inject({
      method: "GET",
      url: "/api/guilds/allowlist",
      headers: { cookie: `act_session=${sessionToken}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      { guildId, enabled: true, reason: "Approved", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
    expect(allowlistReads).toHaveBeenCalledOnce();
  });

  it("returns a generic error when an injected database operation fails", async () => {
    const { dependencies } = createTestDependencies();
    dependencies.ownerSessions.findByTokenHash = async () => {
      throw new Error("DATABASE_URL=postgresql://act:do-not-leak@db/act");
    };
    app = createApiServer(config, dependencies);

    const response = await app.inject({
      method: "GET",
      url: "/api/guilds/allowlist",
      headers: { cookie: `act_session=${sessionToken}` },
    });

    expect(response.statusCode).toBe(500);
    expect(response.body).toBe('{"error":"Internal server error"}');
    expect(response.body).not.toContain("do-not-leak");
    expect(response.body).not.toContain("DATABASE_URL");
  });

  it("does not expose database failures while creating an OAuth owner session", async () => {
    const { dependencies } = createTestDependencies();
    dependencies.ownerSessions.create = async () => {
      throw new Error("DATABASE_URL=postgresql://act:do-not-leak@db/act");
    };
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "mock-access-token" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: ownerId }), { status: 200 }));
    app = createApiServer(config, dependencies, fetchMock);

    const authorize = await app.inject({ method: "GET", url: "/auth/discord" });
    const setCookie = authorize.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    const state = cookieHeader?.match(/act_oauth_state=([^;]+)/)?.[1];
    const callback = await app.inject({
      method: "GET",
      url: `/auth/discord/callback?code=mock-code&state=${state}`,
      headers: { cookie: `act_oauth_state=${state}` },
    });

    expect(callback.statusCode).toBe(500);
    expect(callback.body).toBe('{"error":"Internal server error"}');
    expect(callback.body).not.toContain("do-not-leak");
  });
});
