import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { OwnerAuthorizationError } from "@act/authorization";

export type OwnerAuthorizer = (token: string | undefined) => Promise<string>;

declare module "fastify" {
  interface FastifyRequest {
    ownerDiscordId: string | null;
  }
}

export function createOwnerGuard(authorizeOwner: OwnerAuthorizer): preHandlerHookHandler {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      request.ownerDiscordId = await authorizeOwner(request.cookies.act_session);
    } catch (error) {
      if (error instanceof OwnerAuthorizationError) {
        return reply.code(401).send({ error: "Owner authorization required" });
      }

      throw error;
    }
  };
}

export function createCsrfGuard(dashboardOrigin: string): preHandlerHookHandler {
  return async (request, reply) => {
    const origin = request.headers.origin;
    const cookieToken = request.cookies.act_csrf;
    const headerToken = request.headers["x-act-csrf"];

    if (
      origin !== dashboardOrigin ||
      typeof cookieToken !== "string" ||
      typeof headerToken !== "string" ||
      cookieToken.length !== headerToken.length ||
      !timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))
    ) {
      return reply.code(403).send({ error: "Invalid request origin or CSRF token" });
    }
  };
}
