// HTTP request helpers for route and acceptance tests only; production code must never import this module.
import { join } from "node:path";

import type { ClipType } from "@krazitv/media";
import type { FastifyInstance, InjectOptions } from "fastify";

import { rootFixture } from "./catalog-fixtures.js";

/**
 * Sends one JSON request and returns the status with the parsed body, if any.
 * Pass headers such as a session `cookie` when the server gates with real auth.
 */
export async function send(
  server: FastifyInstance,
  method: InjectOptions["method"],
  url: string,
  payload?: InjectOptions["payload"],
  headers: InjectOptions["headers"] = {},
) {
  const response = await server.inject({ method, url, payload, headers });
  return {
    status: response.statusCode,
    body: response.body === "" ? undefined : response.json(),
  };
}

/** Gives cataloged files their own clip type through the route. */
export async function typeFiles(
  server: FastifyInstance,
  mediaItemIds: string[],
  clipType: ClipType,
): Promise<void> {
  const { status } = await send(
    server,
    "POST",
    "/media-items/clip-types/batch",
    { mediaItemIds, clipType },
  );
  if (status !== 200) throw new Error(`Typing files answered ${status}`);
}

/**
 * Types a folder of the fixture root through the route. `folder` is its path
 * below the root; an empty one is the root itself.
 */
export async function typeFolder(
  server: FastifyInstance,
  folder: string,
  clipType: ClipType,
): Promise<void> {
  const { status } = await send(
    server,
    "PUT",
    "/media-items/folder/clip-type",
    {
      mediaRootId: rootFixture.id,
      path: join(rootFixture.path, folder),
      clipType,
    },
  );
  if (status !== 200) throw new Error(`Typing a folder answered ${status}`);
}

/**
 * Polls a root's scan job until it reaches a terminal phase and returns that
 * status, failing on a 404 or when the job is still running after `timeoutMs`.
 */
export async function waitForScan(
  server: FastifyInstance,
  rootId: string,
  timeoutMs = 5_000,
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { status, body } = await send(
      server,
      "GET",
      `/media-roots/${rootId}/scan`,
    );
    if (status !== 200) {
      throw new Error(
        `Scan of ${rootId} read ${status}: ${JSON.stringify(body)}`,
      );
    }
    const { phase } = body as { phase: string };
    if (["completed", "failed", "cancelled"].includes(phase)) return body;
    if (Date.now() > deadline) {
      throw new Error(`Scan of ${rootId} still ${phase} after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/**
 * Polls a collection's members until their IDs equal `expected` in order,
 * failing with the last membership read after `timeoutMs`. Lets a test
 * wait for maintenance a writer asked for without asking for a pass itself.
 */
export async function waitForMembers(
  server: FastifyInstance,
  collectionId: string,
  expected: readonly string[],
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await send(
      server,
      "GET",
      `/media-collections/${collectionId}/items`,
    );
    const ids = (body as { mediaItemId: string }[]).map(
      (member) => member.mediaItemId,
    );
    if (JSON.stringify(ids) === JSON.stringify(expected)) return;
    if (Date.now() > deadline) {
      throw new Error(
        `Collection ${collectionId} still holds ${JSON.stringify(ids)} after ${timeoutMs} ms`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** Creates a channel and returns Fastify's raw response, for tests asserting headers or exact JSON. */
export function createChannel(
  server: FastifyInstance,
  payload: InjectOptions["payload"],
  headers: InjectOptions["headers"] = {},
) {
  return server.inject({ method: "POST", url: "/channels", payload, headers });
}

/**
 * The password `signIn` sets up the account with, exported so tests that log in
 * again or change the password use the same value instead of copying it.
 */
export const SIGN_IN_PASSWORD = "correct horse";

/**
 * Sets up the account on a server gated with real auth and returns the
 * `cookie` header its session cookie becomes, for admin requests.
 */
export async function signIn(
  server: FastifyInstance,
): Promise<{ cookie: string }> {
  const response = await server.inject({
    method: "POST",
    url: "/auth/setup",
    payload: { displayName: "Owner", password: SIGN_IN_PASSWORD },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Setup answered ${response.statusCode}: ${response.body}`);
  }
  return { cookie: cookieOf(response) };
}

/** Logs in with `password` and returns the raw response, for header and cookie assertions. */
export function logIn(server: FastifyInstance, password: unknown) {
  return server.inject({
    method: "POST",
    url: "/auth/login",
    payload: { password } as object,
  });
}

/** Returns the `name=value` pair a browser would send back from a `Set-Cookie` response. */
export function cookieOf(response: {
  headers: Record<string, unknown>;
}): string {
  return String(response.headers["set-cookie"]).split(";")[0];
}

/** Patches a channel and returns Fastify's raw response; pending calls let tests race lifecycle changes. */
export function updateChannel(
  server: FastifyInstance,
  id: string,
  payload: InjectOptions["payload"],
) {
  return server.inject({ method: "PATCH", url: `/channels/${id}`, payload });
}

/** Formats an epoch millisecond as the UTC instant the API accepts. */
export function iso(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/** Builds a `[start, end)` window URL for a route such as `/schedule` or `/playout`. */
export function windowUrl(url: string, start: number, end: number): string {
  return `${url}?start=${iso(start)}&end=${iso(end)}`;
}
