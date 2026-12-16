import {
  hashSessionToken,
  type AllowlistEntry,
  type AllowlistStore,
  type AllowlistTransaction,
  type OwnerSession,
} from "@act/authorization";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiDependencies } from "../src/server.js";
import type { ApiConfig } from "../src/config.js";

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
      async findByTokenHash(tokenHash) {
        return sessions.get(tokenHash) ?? null;
      },
    },
    guildAllowlist: {
      async isEnabled(id) {
        return entries.get(id)?.enabled === true;
      },
    },
    allowlist,
  };
  return { dependencies, entries, audits };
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
});
