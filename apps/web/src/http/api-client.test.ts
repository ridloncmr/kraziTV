import { afterEach, expect, it, vi } from "vitest";
import { BrowserApi } from "../testing/browser-api.js";
import {
  UNREACHABLE_SENTENCE,
  apiRequest,
  onUnauthorized,
} from "./api-client.js";
import { ApiError } from "./api-error.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("asks the browser to send the session cookie on reads and writes", async () => {
  const api = new BrowserApi();
  api.reply("/channels", []);
  api.reply("/auth/login", {}, "POST");
  vi.stubGlobal("fetch", api.fetch);

  await apiRequest("/channels");
  await apiRequest("/auth/login", { method: "POST", body: { password: "x" } });

  expect(api.requests.map((request) => request.credentials)).toEqual([
    "include",
    "include",
  ]);
});

it("keeps the HTTP status and the envelope's details on an API error", async () => {
  const api = new BrowserApi();
  api.reply(
    "/auth/login",
    {
      error: {
        code: "too_many_attempts",
        message: "Wait",
        retryAfterSeconds: 7,
      },
    },
    "POST",
    429,
  );
  vi.stubGlobal("fetch", api.fetch);

  const failure = await apiRequest("/auth/login", {
    method: "POST",
    body: { password: "x" },
  }).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(ApiError);
  expect(failure).toMatchObject({
    code: "too_many_attempts",
    message: "Wait",
    status: 429,
    details: { retryAfterSeconds: 7 },
  });
});

it("keeps the HTTP status when the error body is not an API envelope", async () => {
  const api = new BrowserApi();
  api.handle(
    "/health",
    () => new Response("<html>Bad gateway</html>", { status: 502 }),
  );
  vi.stubGlobal("fetch", api.fetch);

  await expect(apiRequest("/health")).rejects.toMatchObject({
    code: "request_failed",
    status: 502,
    message: UNREACHABLE_SENTENCE,
  });
});

it("reports each 401 to the registered listener and still throws it", async () => {
  const api = new BrowserApi();
  const unauthenticated = {
    error: { code: "unauthenticated", message: "Log in first" },
  };
  api.reply("/channels", unauthenticated, "GET", 401);
  api.reply(
    "/media-roots",
    { error: { code: "forbidden_origin" } },
    "GET",
    403,
  );
  vi.stubGlobal("fetch", api.fetch);
  const listener = vi.fn();
  const unregister = onUnauthorized(listener);

  await expect(apiRequest("/channels")).rejects.toMatchObject({
    code: "unauthenticated",
    status: 401,
  });
  await expect(apiRequest("/media-roots")).rejects.toMatchObject({
    status: 403,
  });
  expect(listener).toHaveBeenCalledTimes(1);

  unregister();
  await expect(apiRequest("/channels")).rejects.toMatchObject({ status: 401 });
  expect(listener).toHaveBeenCalledTimes(1);
});

it("never reports a 401 its caller already aborted", async () => {
  const api = new BrowserApi();
  api.hold("/channels");
  vi.stubGlobal("fetch", api.fetch);
  const listener = vi.fn();
  const unregister = onUnauthorized(listener);
  const controller = new AbortController();

  const request = apiRequest("/channels", { signal: controller.signal });
  await vi.waitFor(() => expect(api.requests).toHaveLength(1));
  controller.abort();
  // The held transport ignores abort, like a reply already on its way.
  api.release("/channels", { error: { code: "unauthenticated" } }, "GET", 401);

  await expect(request).rejects.toMatchObject({ status: 401 });
  expect(listener).not.toHaveBeenCalled();
  unregister();
});

it("keeps a newer listener when an older one unregisters", async () => {
  const api = new BrowserApi();
  api.reply("/channels", { error: { code: "unauthenticated" } }, "GET", 401);
  vi.stubGlobal("fetch", api.fetch);
  const older = vi.fn();
  const newer = vi.fn();
  const unregisterOlder = onUnauthorized(older);
  const unregisterNewer = onUnauthorized(newer);
  unregisterOlder();

  await expect(apiRequest("/channels")).rejects.toMatchObject({ status: 401 });
  expect(older).not.toHaveBeenCalled();
  expect(newer).toHaveBeenCalledTimes(1);
  unregisterNewer();
});

it("says kraziTV can't be reached when the connection is refused or the request times out", async () => {
  const api = new BrowserApi();
  api.handle("/channels", () => {
    throw new TypeError("Failed to fetch");
  });
  api.handle("/media-roots", () => {
    throw new DOMException("signal timed out", "TimeoutError");
  });
  vi.stubGlobal("fetch", api.fetch);

  for (const path of ["/channels", "/media-roots"]) {
    await expect(apiRequest(path)).rejects.toMatchObject({
      code: "unreachable",
      message: UNREACHABLE_SENTENCE,
    });
  }
});

it("keeps the caller's own abort as thrown, so an abandoned request shows no error", async () => {
  const api = new BrowserApi();
  api.handle("/channels", ({ signal }) => {
    throw signal?.reason ?? new Error("not aborted");
  });
  vi.stubGlobal("fetch", api.fetch);
  const controller = new AbortController();
  controller.abort();

  const failure = await apiRequest("/channels", {
    signal: controller.signal,
  }).catch((error: unknown) => error);

  expect(failure).toBe(controller.signal.reason);
});

it.each([202, 204])("gives nothing for a %i with no body", async (status) => {
  const api = new BrowserApi();
  api.reply("/media-items/a/breaks/check", undefined, "POST", status);
  vi.stubGlobal("fetch", api.fetch);

  await expect(
    apiRequest("/media-items/a/breaks/check", { method: "POST" }),
  ).resolves.toBeUndefined();
});

it("fails on a 200 with no body, so a window never waits on it in silence", async () => {
  const api = new BrowserApi();
  api.reply("/channels", undefined);
  vi.stubGlobal("fetch", api.fetch);

  await expect(apiRequest("/channels")).rejects.toThrow(SyntaxError);
});
