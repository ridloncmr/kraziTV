// Bucket request helpers for route and acceptance tests only; production code must never import this module.
import type { FastifyInstance } from "fastify";

import { send } from "./api-requests.js";

/**
 * Replaces the bucket at `url` as a screen that has just read it does: the
 * write carries the fingerprint of what the bucket holds now.
 */
export async function putBucket(
  server: FastifyInstance,
  url: string,
  members: unknown[],
) {
  return send(server, "PUT", url, {
    fingerprint: await readBucketFingerprint(server, url),
    members,
  });
}

/** Reads the fingerprint a write to the bucket at `url` must carry now. */
export async function readBucketFingerprint(
  server: FastifyInstance,
  url: string,
): Promise<string> {
  const split = url.lastIndexOf("/");
  const { status, body } = await send(server, "GET", url.slice(0, split));
  if (status !== 200) throw new Error(`Reading buckets answered ${status}`);
  const found = (body as { bucket: string; fingerprint: string }[]).find(
    ({ bucket }) => bucket === url.slice(split + 1),
  );
  if (found === undefined) throw new Error(`No bucket at ${url}`);
  return found.fingerprint;
}
