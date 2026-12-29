// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaRoot } from "../http/contracts/media.js";
import { idleRoot, mediaRoot, scanStatus } from "../testing/scan-fixtures.js";
import { useJobsEnded } from "./use-jobs-ended.js";

afterEach(cleanup);

/** A root whose latest job is `job`, still running or ended. */
const rootWith = (id: string, job: string, isRunning: boolean): MediaRoot =>
  mediaRoot({
    id,
    scan: scanStatus({ id: job, phase: isRunning ? "probing" : "completed" }),
  });

/** Follows roots as the shell reads them; `ended` counts the calls so far. */
function follow(first: readonly MediaRoot[] | undefined) {
  const onEnded = vi.fn();
  const { rerender } = renderHook(
    ({ roots }: { roots: readonly MediaRoot[] | undefined }) =>
      useJobsEnded(roots, onEnded),
    { initialProps: { roots: first } },
  );
  return {
    read: (...roots: MediaRoot[]) => rerender({ roots }),
    ended: () => onEnded.mock.calls.length,
  };
}

it("says nothing of jobs that had ended before the first read", () => {
  const { read, ended } = follow(undefined);
  read(idleRoot("a"));
  read(idleRoot("a"));
  expect(ended()).toBe(0);
});

it("tells of a job that started and ended between two reads", () => {
  const { read, ended } = follow([rootWith("a", "one", false)]);
  read(rootWith("a", "two", false));
  expect(ended()).toBe(1);
});

it("waits for the last running job, then tells once", () => {
  const { read, ended } = follow([
    rootWith("a", "one", true),
    rootWith("b", "two", true),
  ]);
  read(rootWith("a", "one", false), rootWith("b", "two", true));
  expect(ended()).toBe(0);
  read(rootWith("a", "one", false), rootWith("b", "two", false));
  expect(ended()).toBe(1);
});

it("says nothing when a root is deleted", () => {
  const { read, ended } = follow([
    rootWith("a", "one", false),
    rootWith("b", "two", false),
  ]);
  read(rootWith("b", "two", false));
  expect(ended()).toBe(0);
});
