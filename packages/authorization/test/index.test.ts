import { describe, expect, it, vi } from "vitest";
import {
  addGuildToAllowlist,
  AllowlistGuildNotFoundError,
  createGuildAuthorizer,
  createOwnerAuthorizer,
  GuildAuthorizationError,
  hashSessionToken,
  OwnerAuthorizationError,
  removeGuildFromAllowlist,
  setGuildAllowlistStatus,
  type AllowlistEntry,
  type AllowlistStore,
  type AllowlistTransaction,
} from "../src/index.js";

const ownerId = "12345678901234567";
const guildId = "23456789012345678";
const sessionToken = "session-token-with-at-least-thirty-two-characters";

describe("owner authorization", () => {
  it("accepts only a valid, unexpired session for the configured owner", async () => {
    const sessions = {
      findByTokenHash: vi.fn(async () => ({
        ownerDiscordId: ownerId,
        expiresAt: new Date("2026-12-17T00:00:00.000Z"),
      })),
    };
    const authorize = createOwnerAuthorizer(ownerId, sessions, () => new Date("2026-12-16T00:00:00.000Z"));

    await expect(authorize(sessionToken)).resolves.toBe(ownerId);
    expect(sessions.findByTokenHash).toHaveBeenCalledWith(hashSessionToken(sessionToken));
  });

  it("rejects absent, expired, or non-owner sessions", async () => {
    const sessions = {
      findByTokenHash: vi.fn(async () => ({
        ownerDiscordId: "34567890123456789",
        expiresAt: new Date("2026-12-16T00:00:00.000Z"),
      })),
    };
    const authorize = createOwnerAuthorizer(ownerId, sessions, () => new Date("2026-12-16T00:00:00.000Z"));

    await expect(authorize(undefined)).rejects.toBeInstanceOf(OwnerAuthorizationError);
    await expect(authorize(sessionToken)).rejects.toBeInstanceOf(OwnerAuthorizationError);
    expect(sessions.findByTokenHash).toHaveBeenCalledTimes(1);
  });
});

describe("guild authorization and allowlist auditing", () => {
  it("denies guilds not enabled in the allowlist", async () => {
    const allowlist = { isEnabled: vi.fn(async () => false) };
    const authorize = createGuildAuthorizer(allowlist);

    await expect(authorize(guildId)).rejects.toBeInstanceOf(GuildAuthorizationError);
    expect(allowlist.isEnabled).toHaveBeenCalledWith(guildId);
  });

  it("reads allowlist state on each authorization check so revocation takes effect", async () => {
    let enabled = true;
    const allowlist = { isEnabled: vi.fn(async () => enabled) };
    const authorize = createGuildAuthorizer(allowlist);

    await expect(authorize(guildId)).resolves.toBeUndefined();
    enabled = false;
    await expect(authorize(guildId)).rejects.toBeInstanceOf(GuildAuthorizationError);
    expect(allowlist.isEnabled).toHaveBeenCalledTimes(2);
  });

  it("audits additions, status changes, and removals transactionally", async () => {
    let entry: AllowlistEntry | null = null;
    const audits: Array<{
      action: string;
      details: Record<string, string | number | boolean | null>;
    }> = [];
    const store: AllowlistStore = {
      async transaction<T>(operation: (tx: AllowlistTransaction) => Promise<T>): Promise<T> {
        const previousEntry = entry;
        const previousAuditCount = audits.length;
        const tx: AllowlistTransaction = {
          async lockGuild() {},
          async findGuild() {
            return entry;
          },
          async createGuild(nextEntry) {
            entry = nextEntry;
            return nextEntry;
          },
          async updateGuild(_guildId, update) {
            if (!entry) throw new Error("Missing test allowlist entry");
            entry = { ...entry, ...update };
            return entry;
          },
          async removeGuild() {
            entry = null;
          },
          async writeAudit(audit) {
            audits.push({ action: audit.action, details: audit.details });
          },
        };

        try {
          return await operation(tx);
        } catch (error) {
          entry = previousEntry;
          audits.length = previousAuditCount;
          throw error;
        }
      },
    };

    await addGuildToAllowlist(store, { guildId, actorDiscordId: ownerId, reason: "approved" });
    await addGuildToAllowlist(store, { guildId, actorDiscordId: ownerId });
    await setGuildAllowlistStatus(store, { guildId, actorDiscordId: ownerId, enabled: false });
    await removeGuildFromAllowlist(store, { guildId, actorDiscordId: ownerId });

    expect(audits.map((audit) => audit.action)).toEqual([
      "guild.allowlist.added",
      "guild.allowlist.status_changed",
      "guild.allowlist.removed",
    ]);
    expect(audits[1]?.details).toEqual({ previousEnabled: true, enabled: false });
    expect(entry).toBeNull();
  });

  it("does not mutate or audit nonexistent guilds", async () => {
    const store: AllowlistStore = {
      transaction: async (operation) =>
        operation({
          lockGuild: async () => undefined,
          findGuild: async () => null,
          createGuild: async (nextEntry) => nextEntry,
          updateGuild: async (_guildId, update) => ({ guildId, ...update }),
          removeGuild: async () => undefined,
          writeAudit: async () => undefined,
        }),
    };

    await expect(
      setGuildAllowlistStatus(store, { guildId, actorDiscordId: ownerId, enabled: false }),
    ).rejects.toBeInstanceOf(AllowlistGuildNotFoundError);
    await expect(removeGuildFromAllowlist(store, { guildId, actorDiscordId: ownerId })).rejects.toBeInstanceOf(
      AllowlistGuildNotFoundError,
    );
  });
});
