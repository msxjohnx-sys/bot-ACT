import {
  createGuildExecutionAuthorizer,
  GuildAuthorizationError,
  type GuildExecutionStore,
} from "@act/authorization";
import { describe, expect, it, vi } from "vitest";
import { executeAuthorizedGuildJob } from "../src/jobs.js";

const payload = {
  guildId: "12345678901234567",
  action: "refresh-settings",
  requestId: "3a54d4b8-39dc-4a80-8c8d-fcfe752a675f",
  payload: {},
};

describe("guild background job authorization", () => {
  it("rechecks the allowlist when a queued job executes", async () => {
    let enabled = true;
    const executionStore: GuildExecutionStore = {
      async withGuildLock(_guildId, operation) {
        return operation(enabled);
      },
    };
    const executeAuthorized = createGuildExecutionAuthorizer(executionStore);
    const processJob = vi.fn(async () => "processed");

    await expect(executeAuthorizedGuildJob(payload, executeAuthorized, processJob)).resolves.toBe("processed");
    enabled = false;
    await expect(executeAuthorizedGuildJob(payload, executeAuthorized, processJob)).rejects.toBeInstanceOf(
      GuildAuthorizationError,
    );

    expect(processJob).toHaveBeenCalledTimes(1);
  });

  it.each(["disable", "remove"] as const)(
    "serializes a pending job against guild %s revocation",
    async (revocation) => {
      let enabled = true;
      let exists = true;
      let queue = Promise.resolve();
      const executionStore: GuildExecutionStore = {
        async withGuildLock(_guildId, operation) {
          const previous = queue;
          let release = () => {};
          queue = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          try {
            return await operation(enabled && exists);
          } finally {
            release();
          }
        },
      };
      const executeAuthorized = createGuildExecutionAuthorizer(executionStore);
      let markStarted = () => {};
      let finishWork = () => {};
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      const processing = new Promise<void>((resolve) => {
        finishWork = resolve;
      });
      const processJob = vi.fn(async () => {
        markStarted();
        await processing;
      });

      const inFlightJob = executeAuthorizedGuildJob(payload, executeAuthorized, processJob);
      await started;

      let revoked = false;
      const revoke = executionStore.withGuildLock(payload.guildId, async () => {
        if (revocation === "disable") enabled = false;
        else exists = false;
        revoked = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(revoked).toBe(false);

      finishWork();
      await inFlightJob;
      await revoke;
      expect(revoked).toBe(true);

      await expect(
        executeAuthorizedGuildJob(payload, executeAuthorized, processJob),
      ).rejects.toBeInstanceOf(GuildAuthorizationError);
      expect(processJob).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects unauthorized guild access before running work", async () => {
    const executeAuthorized = createGuildExecutionAuthorizer({
      async withGuildLock(_guildId, operation) {
        return operation(false);
      },
    });
    const processJob = vi.fn(async () => "processed");

    await expect(executeAuthorizedGuildJob(payload, executeAuthorized, processJob)).rejects.toBeInstanceOf(
      GuildAuthorizationError,
    );
    expect(processJob).not.toHaveBeenCalled();
  });

  it("rejects invalid job payloads before authorization or processing", async () => {
    const executeAuthorized = vi.fn(async () => "processed");
    const processJob = vi.fn(async () => "processed");

    await expect(executeAuthorizedGuildJob({ guildId: "not-a-snowflake" }, executeAuthorized, processJob)).rejects.toThrow(
      "Invalid guild action job",
    );
    expect(executeAuthorized).not.toHaveBeenCalled();
    expect(processJob).not.toHaveBeenCalled();
  });
});
