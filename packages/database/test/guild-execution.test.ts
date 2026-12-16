import {
  addGuildToAllowlist,
  createGuildExecutionAuthorizer,
  GuildAuthorizationError,
  removeGuildFromAllowlist,
  setGuildAllowlistStatus,
} from "@act/authorization";
import { afterEach, describe, expect, it } from "vitest";
import { getPrismaClient, prismaAllowlistStore, prismaGuildExecutionStore } from "../src/index.js";

const ownerId = "12345678901234567";
const guildId = "88888888888888888";
const runAuthorized = createGuildExecutionAuthorizer(prismaGuildExecutionStore);
const databaseAvailable = Boolean(process.env.DATABASE_URL);

describe.skipIf(!databaseAvailable)("PostgreSQL guild execution lock", () => {
  afterEach(async () => {
    const prisma = getPrismaClient();
    await prisma.auditLog.deleteMany({ where: { guildId } });
    await prisma.guildAllowlist.deleteMany({ where: { guildId } });
    await prisma.$disconnect();
  });

  it.each(["disable", "remove"] as const)(
    "prevents pending work from starting after %s revocation commits",
    async (revocation) => {
      await addGuildToAllowlist(prismaAllowlistStore, { guildId, actorDiscordId: ownerId });

      let markStarted = () => {};
      let finishWork = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const processing = new Promise<void>((resolve) => {
        finishWork = resolve;
      });
      let processCount = 0;
      const inFlightJob = runAuthorized(guildId, async () => {
        processCount += 1;
        markStarted();
        await processing;
      });
      await started;

      let revocationCommitted = false;
      const revoke =
        revocation === "disable"
          ? setGuildAllowlistStatus(prismaAllowlistStore, {
              guildId,
              actorDiscordId: ownerId,
              enabled: false,
            })
          : removeGuildFromAllowlist(prismaAllowlistStore, { guildId, actorDiscordId: ownerId });
      const trackedRevoke = revoke.then((result) => {
        revocationCommitted = true;
        return result;
      });

      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(revocationCommitted).toBe(false);

      finishWork();
      await inFlightJob;
      await trackedRevoke;
      expect(revocationCommitted).toBe(true);

      await expect(runAuthorized(guildId, async () => {
        processCount += 1;
      })).rejects.toBeInstanceOf(GuildAuthorizationError);
      expect(processCount).toBe(1);
    },
  );
});
