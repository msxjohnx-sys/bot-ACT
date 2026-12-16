import type {
  AllowlistEntry,
  AllowlistStore,
  AllowlistTransaction,
  GuildExecutionStore,
} from "@act/authorization";
import { getPrismaClient } from "./index.js";
import type { Prisma } from "./generated/prisma/client.js";

type TransactionClient = Prisma.TransactionClient;

async function lockGuild(tx: TransactionClient, guildId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${`act:guild:${guildId}`}, 0))`;
}

export const prismaGuildExecutionStore: GuildExecutionStore = {
  withGuildLock<T>(guildId: string, operation: (enabled: boolean) => Promise<T>): Promise<T> {
    return getPrismaClient().$transaction(
      async (tx) => {
        await lockGuild(tx, guildId);
        const entry = await tx.guildAllowlist.findUnique({
          where: { guildId },
          select: { enabled: true },
        });
        return operation(entry?.enabled === true);
      },
      { timeout: 60_000 },
    );
  },
};

export const prismaAllowlistStore: AllowlistStore = {
  transaction<T>(operation: (tx: AllowlistTransaction) => Promise<T>): Promise<T> {
    return getPrismaClient().$transaction(
      async (tx) => {
        const lockedGuilds = new Set<string>();
        const lock = async (guildId: string) => {
          if (lockedGuilds.has(guildId)) return;
          await lockGuild(tx, guildId);
          lockedGuilds.add(guildId);
        };

        return operation({
          lockGuild: lock,
          async findGuild(guildId) {
            const entry = await tx.guildAllowlist.findUnique({ where: { guildId } });
            return entry
              ? { guildId: entry.guildId, enabled: entry.enabled, reason: entry.reason }
              : null;
          },
          async createGuild(entry: AllowlistEntry) {
            const created = await tx.guildAllowlist.create({ data: entry });
            return {
              guildId: created.guildId,
              enabled: created.enabled,
              reason: created.reason,
            };
          },
          async updateGuild(guildId, entry) {
            const updated = await tx.guildAllowlist.update({ where: { guildId }, data: entry });
            return {
              guildId: updated.guildId,
              enabled: updated.enabled,
              reason: updated.reason,
            };
          },
          async removeGuild(guildId) {
            await tx.guildAllowlist.delete({ where: { guildId } });
          },
          async writeAudit(entry) {
            await tx.auditLog.create({
              data: {
                guildId: entry.guildId,
                actorDiscordId: entry.actorDiscordId,
                action: entry.action,
                details: entry.details,
              },
            });
          },
        });
      },
      { timeout: 90_000 },
    );
  },
};
