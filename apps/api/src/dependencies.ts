import type {
  AllowlistStore,
  GuildAllowlistStore,
  OwnerSessionStore,
} from "@act/authorization";

export interface GuildSettingsRecord {
  guildId: string;
  settings: unknown;
  updatedAt: Date;
}

export interface FeatureConfigRecord {
  id: string;
  guildId: string;
  featureKey: string;
  enabled: boolean;
  config: unknown;
  limits: unknown;
  updatedAt: Date;
}

export interface GuildSettingsStore {
  findSettings(guildId: string): Promise<GuildSettingsRecord | null>;
  listFeatureConfigs(guildId: string): Promise<FeatureConfigRecord[]>;
}

export interface ApiDependencies {
  ownerSessions: OwnerSessionStore;
  guildAllowlist: GuildAllowlistStore;
  guildSettings: GuildSettingsStore;
  allowlist: AllowlistStore;
}
