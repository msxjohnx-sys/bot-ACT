import { discordIdSchema } from "@act/contracts";

export interface AllowlistEntry {
  guildId: string;
  enabled: boolean;
  reason: string | null;
}

export interface AllowlistAuditEntry {
  guildId: string;
  actorDiscordId: string;
  action: "guild.allowlist.added" | "guild.allowlist.status_changed" | "guild.allowlist.removed";
  details: Record<string, string | number | boolean | null>;
}

export interface AllowlistTransaction {
  lockGuild(guildId: string): Promise<void>;
  findGuild(guildId: string): Promise<AllowlistEntry | null>;
  createGuild(entry: AllowlistEntry): Promise<AllowlistEntry>;
  updateGuild(guildId: string, entry: Pick<AllowlistEntry, "enabled" | "reason">): Promise<AllowlistEntry>;
  removeGuild(guildId: string): Promise<void>;
  writeAudit(entry: AllowlistAuditEntry): Promise<void>;
}

export interface AllowlistStore {
  transaction<T>(operation: (tx: AllowlistTransaction) => Promise<T>): Promise<T>;
}

export class AllowlistGuildNotFoundError extends Error {
  constructor(guildId: string) {
    super(`Guild ${guildId} is not in the allowlist`);
    this.name = "AllowlistGuildNotFoundError";
  }
}

function assertGuildId(guildId: string): void {
  if (!discordIdSchema.safeParse(guildId).success) {
    throw new Error("Invalid Discord guild ID");
  }
}

export function addGuildToAllowlist(
  store: AllowlistStore,
  input: { guildId: string; actorDiscordId: string; reason?: string },
): Promise<{ entry: AllowlistEntry; changed: boolean }> {
  assertGuildId(input.guildId);

  return store.transaction(async (tx) => {
    await tx.lockGuild(input.guildId);
    const existing = await tx.findGuild(input.guildId);
    if (existing?.enabled) return { entry: existing, changed: false };

    const entry = existing
      ? await tx.updateGuild(input.guildId, {
          enabled: true,
          reason: input.reason ?? existing.reason,
        })
      : await tx.createGuild({
          guildId: input.guildId,
          enabled: true,
          reason: input.reason ?? null,
        });

    await tx.writeAudit({
      guildId: input.guildId,
      actorDiscordId: input.actorDiscordId,
      action: existing ? "guild.allowlist.status_changed" : "guild.allowlist.added",
      details: {
        previousEnabled: existing?.enabled ?? null,
        enabled: true,
        reason: input.reason ?? existing?.reason ?? null,
      },
    });
    return { entry, changed: true };
  });
}

export function setGuildAllowlistStatus(
  store: AllowlistStore,
  input: { guildId: string; actorDiscordId: string; enabled: boolean },
): Promise<{ entry: AllowlistEntry; changed: boolean }> {
  assertGuildId(input.guildId);

  return store.transaction(async (tx) => {
    await tx.lockGuild(input.guildId);
    const existing = await tx.findGuild(input.guildId);
    if (!existing) throw new AllowlistGuildNotFoundError(input.guildId);
    if (existing.enabled === input.enabled) return { entry: existing, changed: false };

    const entry = await tx.updateGuild(input.guildId, {
      enabled: input.enabled,
      reason: existing.reason,
    });
    await tx.writeAudit({
      guildId: input.guildId,
      actorDiscordId: input.actorDiscordId,
      action: "guild.allowlist.status_changed",
      details: { previousEnabled: existing.enabled, enabled: input.enabled },
    });
    return { entry, changed: true };
  });
}

export function removeGuildFromAllowlist(
  store: AllowlistStore,
  input: { guildId: string; actorDiscordId: string },
): Promise<void> {
  assertGuildId(input.guildId);

  return store.transaction(async (tx) => {
    await tx.lockGuild(input.guildId);
    const existing = await tx.findGuild(input.guildId);
    if (!existing) throw new AllowlistGuildNotFoundError(input.guildId);

    await tx.writeAudit({
      guildId: input.guildId,
      actorDiscordId: input.actorDiscordId,
      action: "guild.allowlist.removed",
      details: { previousEnabled: existing.enabled },
    });
    await tx.removeGuild(input.guildId);
  });
}
