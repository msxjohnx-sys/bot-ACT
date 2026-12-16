import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  type Guild,
  type Interaction,
} from "discord.js";
import { Redis } from "ioredis";
import {
  createGuildExecutionAuthorizer,
  createGuildAuthorizer,
  GuildAuthorizationError,
} from "@act/authorization";
import {
  disconnectDatabase,
  getPrismaClient,
  prismaGuildExecutionStore,
} from "@act/database";
import { loadBotConfig } from "./config.js";
import { createAuthorizedGuildWorker } from "./jobs.js";

async function main(): Promise<void> {
  const config = loadBotConfig();
  const prisma = getPrismaClient();
  const logger = {
    info: (message: string, context?: Record<string, unknown>) => console.info(message, context),
    warn: (message: string, context?: Record<string, unknown>) => console.warn(message, context),
    error: (message: string, context?: Record<string, unknown>) => console.error(message, context),
  };
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const discordRest = new REST({ version: "10" }).setToken(config.botToken);
  const commands = [
    new SlashCommandBuilder()
      .setName("ping")
      .setDescription("Check that ACT is responding")
      .toJSON(),
  ];
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const authorizeGuild = createGuildAuthorizer({
    async isEnabled(guildId) {
      const entry = await prisma.guildAllowlist.findUnique({
        where: { guildId },
        select: { enabled: true },
      });
      return entry?.enabled === true;
    },
  });
  const executeAuthorizedGuild = createGuildExecutionAuthorizer(prismaGuildExecutionStore);

  const leaveIfUnauthorized = async (guild: Guild): Promise<boolean> => {
    try {
      await authorizeGuild(guild.id);
      return true;
    } catch (error) {
      if (!(error instanceof GuildAuthorizationError)) throw error;

      logger.warn("Leaving unauthorized guild", { guildId: guild.id });
      await guild.leave();
      return false;
    }
  };

  const authorizeGuildAndRegisterCommands = async (guild: Guild): Promise<void> => {
    if (!(await leaveIfUnauthorized(guild))) return;
    const applicationId = client.application?.id;
    if (!applicationId) throw new Error("Discord application is unavailable for command registration");

    await discordRest.put(Routes.applicationGuildCommands(applicationId, guild.id), {
      body: commands,
    });
  };

  const reconcileGuilds = async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        await leaveIfUnauthorized(guild);
      } catch (error) {
        logger.error("Guild authorization check failed", {
          guildId: guild.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };

  client.once("ready", () => {
    logger.info("Discord bot connected", { botUserId: client.user?.id });
    void reconcileGuilds();
    for (const guild of client.guilds.cache.values()) {
      void authorizeGuildAndRegisterCommands(guild).catch((error: unknown) => {
        logger.error("Guild command registration failed", {
          guildId: guild.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  });

  client.on("guildCreate", (guild) => {
    void authorizeGuildAndRegisterCommands(guild).catch((error: unknown) => {
      logger.error("Guild join authorization check failed", {
        guildId: guild.id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });

  client.on("interactionCreate", (interaction: Interaction) => {
    void (async () => {
      if (!interaction.inGuild()) return;

      try {
        await authorizeGuild(interaction.guildId);
      } catch (error) {
        if (!(error instanceof GuildAuthorizationError)) throw error;
        logger.warn("Blocked interaction from unauthorized guild", {
          guildId: interaction.guildId,
        });
        const guild = client.guilds.cache.get(interaction.guildId);
        if (guild) await guild.leave();
        return;
      }

      if (interaction.isChatInputCommand() && interaction.commandName === "ping") {
        await interaction.reply({ content: "Pong", ephemeral: true });
      }
    })().catch((error: unknown) => {
      logger.error("Interaction processing failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });

  const worker = createAuthorizedGuildWorker(
    config.queueName,
    redis,
    executeAuthorizedGuild,
    async (_job, payload) => {
      logger.info("Authorized guild job processed", {
        guildId: payload.guildId,
        action: payload.action,
        requestId: payload.requestId,
      });
    },
    (error, job) => {
      logger.warn("Skipped queued work for revoked or unauthorized guild", {
        guildId: error.guildId,
        jobId: job.id,
      });
    },
  );
  const reconciliationTimer = setInterval(() => void reconcileGuilds(), 60_000);

  worker.on("failed", (job, error) => {
    logger.error("Guild worker job failed", {
      jobId: job?.id,
      error: error.message,
    });
  });

  client.on("error", (error) => logger.error("Discord client error", { error: error.message }));

  const close = async () => {
    clearInterval(reconciliationTimer);
    await worker.close();
    await client.destroy();
    await redis.quit();
    await disconnectDatabase();
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());

  await client.login(config.botToken);
}

void main().catch((error: unknown) => {
  console.error("Bot startup failed", error);
  process.exitCode = 1;
});
