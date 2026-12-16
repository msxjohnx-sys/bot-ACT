import { prismaAllowlistStore, getPrismaClient } from "@act/database";
import type { ApiDependencies } from "./dependencies.js";

export function createPrismaApiDependencies(): ApiDependencies {
  const prisma = getPrismaClient();

  return {
    ownerSessions: {
      async findByTokenHash(tokenHash) {
        return prisma.ownerSession.findUnique({
          where: { tokenHash },
          select: { ownerDiscordId: true, expiresAt: true },
        });
      },
      async create(session) {
        await prisma.ownerSession.create({ data: session });
      },
      async revokeByTokenHash(tokenHash) {
        await prisma.ownerSession.deleteMany({ where: { tokenHash } });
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
      async list() {
        return prisma.guildAllowlist.findMany({
          orderBy: { createdAt: "asc" },
          select: { guildId: true, enabled: true, reason: true, createdAt: true },
        });
      },
    },
    guildSettings: {
      async findSettings(guildId) {
        return prisma.guildSettings.findUnique({ where: { guildId } });
      },
      async listFeatureConfigs(guildId) {
        return prisma.featureConfig.findMany({
          where: { guildId },
          orderBy: { featureKey: "asc" },
        });
      },
    },
    allowlist: prismaAllowlistStore,
  };
}
