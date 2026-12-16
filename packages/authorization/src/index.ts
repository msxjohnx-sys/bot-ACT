import { createHash } from "node:crypto";
import { discordIdSchema } from "@act/contracts";
export {
  addGuildToAllowlist,
  AllowlistGuildNotFoundError,
  removeGuildFromAllowlist,
  setGuildAllowlistStatus,
} from "./allowlist.js";
export type {
  AllowlistAuditEntry,
  AllowlistEntry,
  AllowlistStore,
  AllowlistTransaction,
} from "./allowlist.js";

export interface GuildExecutionStore {
  withGuildLock<T>(guildId: string, operation: (enabled: boolean) => Promise<T>): Promise<T>;
}

export type AuthorizedGuildExecution = <T>(
  guildId: string,
  operation: () => Promise<T>,
) => Promise<T>;

export function createGuildExecutionAuthorizer(
  store: GuildExecutionStore,
): AuthorizedGuildExecution {
  return async (guildId, operation) => {
    if (!discordIdSchema.safeParse(guildId).success) {
      throw new GuildAuthorizationError(guildId);
    }

    return store.withGuildLock(guildId, async (enabled) => {
      if (!enabled) throw new GuildAuthorizationError(guildId);
      return operation();
    });
  };
}

export interface OwnerSession {
  ownerDiscordId: string;
  expiresAt: Date;
}

export interface OwnerSessionStore {
  findByTokenHash(tokenHash: string): Promise<OwnerSession | null>;
}

export interface GuildAllowlistStore {
  isEnabled(guildId: string): Promise<boolean>;
}

export class OwnerAuthorizationError extends Error {
  constructor() {
    super("Owner authorization is required");
    this.name = "OwnerAuthorizationError";
  }
}

export class GuildAuthorizationError extends Error {
  readonly guildId: string;

  constructor(guildId: string) {
    super(`Guild ${guildId} is not authorized`);
    this.name = "GuildAuthorizationError";
    this.guildId = guildId;
  }
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createOwnerAuthorizer(
  configuredOwnerId: string,
  sessions: OwnerSessionStore,
  now: () => Date = () => new Date(),
): (token: string | undefined) => Promise<string> {
  if (!discordIdSchema.safeParse(configuredOwnerId).success) {
    throw new Error("ACT_OWNER_DISCORD_ID must be a valid Discord snowflake");
  }

  return async (token) => {
    if (!token || token.length < 32) {
      throw new OwnerAuthorizationError();
    }

    const session = await sessions.findByTokenHash(hashSessionToken(token));
    if (
      !session ||
      session.ownerDiscordId !== configuredOwnerId ||
      session.expiresAt.getTime() <= now().getTime()
    ) {
      throw new OwnerAuthorizationError();
    }

    return configuredOwnerId;
  };
}

export function createGuildAuthorizer(
  allowlist: GuildAllowlistStore,
): (guildId: string) => Promise<void> {
  return async (guildId) => {
    if (!discordIdSchema.safeParse(guildId).success || !(await allowlist.isEnabled(guildId))) {
      throw new GuildAuthorizationError(guildId);
    }
  };
}
