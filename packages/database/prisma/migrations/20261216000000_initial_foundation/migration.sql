CREATE TABLE "GuildAllowlist" (
    "guildId" VARCHAR(20) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GuildAllowlist_pkey" PRIMARY KEY ("guildId")
);

CREATE TABLE "GuildSettings" (
    "guildId" VARCHAR(20) NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GuildSettings_pkey" PRIMARY KEY ("guildId")
);

CREATE TABLE "FeatureConfig" (
    "id" TEXT NOT NULL,
    "guildId" VARCHAR(20) NOT NULL,
    "featureKey" VARCHAR(100) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "limits" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FeatureConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OwnerSession" (
    "tokenHash" CHAR(64) NOT NULL,
    "ownerDiscordId" VARCHAR(20) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OwnerSession_pkey" PRIMARY KEY ("tokenHash")
);

CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "guildId" VARCHAR(20),
    "actorDiscordId" VARCHAR(20),
    "action" VARCHAR(100) NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "GuildAllowlist_enabled_updatedAt_idx" ON "GuildAllowlist"("enabled", "updatedAt");
CREATE UNIQUE INDEX "FeatureConfig_guildId_featureKey_key" ON "FeatureConfig"("guildId", "featureKey");
CREATE INDEX "FeatureConfig_guildId_enabled_idx" ON "FeatureConfig"("guildId", "enabled");
CREATE INDEX "OwnerSession_expiresAt_idx" ON "OwnerSession"("expiresAt");
CREATE INDEX "AuditLog_guildId_createdAt_idx" ON "AuditLog"("guildId", "createdAt");
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");
