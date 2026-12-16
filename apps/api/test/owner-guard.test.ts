import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { OwnerAuthorizationError } from "@act/authorization";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOwnerGuard } from "../src/owner-guard.js";

const ownerId = "12345678901234567";

describe("owner API authorization", () => {
  let app: ReturnType<typeof Fastify> | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("verifies the owner session again on every protected API request", async () => {
    const authorizeOwner = vi.fn(async (token: string | undefined) => {
      if (token !== "session-token") throw new OwnerAuthorizationError();
      return ownerId;
    });
    app = Fastify();
    app.decorateRequest("ownerDiscordId", null);
    app.register(cookie);
    app.get("/protected", { preHandler: createOwnerGuard(authorizeOwner) }, async (request) => ({
      ownerDiscordId: request.ownerDiscordId,
    }));

    const first = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { cookie: "act_session=session-token" },
    });
    const second = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { cookie: "act_session=session-token" },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(authorizeOwner).toHaveBeenCalledTimes(2);
  });

  it("rejects requests without a verified owner session", async () => {
    const authorizeOwner = vi.fn(async () => {
      throw new OwnerAuthorizationError();
    });
    app = Fastify();
    app.decorateRequest("ownerDiscordId", null);
    app.register(cookie);
    app.get("/protected", { preHandler: createOwnerGuard(authorizeOwner) }, async () => ({ ok: true }));

    const response = await app.inject({ method: "GET", url: "/protected" });

    expect(response.statusCode).toBe(401);
    expect(authorizeOwner).toHaveBeenCalledTimes(1);
  });
});
