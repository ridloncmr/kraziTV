import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { discoverMediaFiles } from "./discover-media-files.js";

/** File calls discovery has made, and what the next `lstat` of a path does. */
const calls = vi.hoisted(() => ({
  active: 0,
  maxActive: 0,
  beforeLstat: undefined as ((path: string) => Promise<void>) | undefined,
  /** Paths whose listing fails, and with what code. */
  failReaddir: new Map<string, string>(),
}));

// The real file system, with every call counted.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const counted = async <T>(call: () => Promise<T>): Promise<T> => {
    calls.active += 1;
    calls.maxActive = Math.max(calls.maxActive, calls.active);
    try {
      return await call();
    } finally {
      calls.active -= 1;
    }
  };
  const lstat = (path: string) =>
    counted(async () => {
      await calls.beforeLstat?.(path);
      return real.lstat(path);
    });
  return {
    ...real,
    lstat,
    stat: (path: string) => counted(() => real.stat(path)),
    readdir: (path: string) =>
      counted(async () => {
        const code = calls.failReaddir.get(path);
        if (code) throw Object.assign(new Error(code), { code });
        return real.readdir(path);
      }),
  };
});

const isWindows = process.platform === "win32";

let sandbox: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "krazitv-discovery-"));
  await mkdir(join(sandbox, "Show"));
  for (const name of ["a.mkv", "b.mp4", "notes.txt", ".hidden.mkv"]) {
    await writeFile(join(sandbox, name), "");
    await writeFile(join(sandbox, "Show", name), "");
  }
  calls.maxActive = 0;
  calls.beforeLstat = undefined;
  calls.failReaddir.clear();
});

afterEach(() => rm(sandbox, { recursive: true, force: true }));

/** Fails the `lstat` of one name as the file system would. */
function failLstat(name: string, code: string) {
  calls.beforeLstat = (path) =>
    path.endsWith(name)
      ? Promise.reject(Object.assign(new Error(code), { code }))
      : Promise.resolve();
}

describe("discoverMediaFiles over a troubled drive", () => {
  it("finds what a scan's listing finds, one file call at a time", async () => {
    if (!isWindows) {
      await symlink(join(sandbox, "a.mkv"), join(sandbox, "link.mkv"));
      await symlink(join(sandbox, "gone.mkv"), join(sandbox, "dangling.mkv"));
      await symlink(join(sandbox, "Show"), join(sandbox, "Linked"));
    }
    const scanned = await discoverMediaFiles(sandbox);
    expect(calls.maxActive).toBe(3);
    calls.maxActive = 0;

    const looked = await discoverMediaFiles(sandbox, { oneCallAtATime: true });

    expect(looked).toEqual(scanned);
    expect(looked).toHaveLength(isWindows ? 4 : 5);
    expect(calls.maxActive).toBe(1);
  });

  it("settles after a stop only once the call under way has, and makes no other", async () => {
    const controller = new AbortController();
    let asked = 0;
    let answer = () => {};
    const reached = new Promise<void>((markReached) => {
      calls.beforeLstat = () => {
        asked += 1;
        markReached();
        return new Promise((resolve) => (answer = resolve));
      };
    });
    let settled = false;
    const listing = discoverMediaFiles(sandbox, {
      signal: controller.signal,
      oneCallAtATime: true,
    }).finally(() => (settled = true));
    const rejection = expect(listing).rejects.toMatchObject({
      code: "cancelled",
    });
    await reached;
    controller.abort();
    // Long enough for any other call to have been made and answered.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect({ asked, settled, active: calls.active }).toEqual({
      asked: 1,
      settled: false,
      active: 1,
    });

    answer();
    await rejection;
    expect(asked).toBe(1);
  });

  it.each(["ENOENT", "EACCES", "EPERM", "EBUSY"])(
    "leaves out an entry that alone fails with %s",
    async (code) => {
      failLstat("notes.txt", code);

      await expect(
        discoverMediaFiles(sandbox, { oneCallAtATime: true }),
      ).resolves.toHaveLength(4);
    },
  );

  it.each([
    ["nothing", []],
    ["its empty mount folder", [""]],
    ["a mount folder with only hidden entries", ["", ".unmounted"]],
  ])(
    "fails when the drive is unmounted while listed, leaving %s",
    async (_name, left) => {
      const drive = join(sandbox, "drive");
      await mkdir(join(drive, "A"), { recursive: true });
      await writeFile(join(drive, "A", "e.mkv"), "");
      await writeFile(join(drive, "A", "f.mkv"), "");
      let unmounted = false;
      calls.beforeLstat = async (path) => {
        if (unmounted || !path.endsWith("e.mkv")) return;
        unmounted = true;
        await rename(drive, join(sandbox, "unmounted"));
        for (const folder of left) await mkdir(join(drive, folder));
      };
      calls.maxActive = 0;

      await expect(
        discoverMediaFiles(drive, { oneCallAtATime: true }),
      ).rejects.toMatchObject({ code: "traversal_failed", path: drive });
      expect(calls.maxActive).toBe(1);
    },
  );

  it("lists a media file the drive will not describe, so its probe says why", async () => {
    failLstat("b.mp4", "EIO");

    await expect(discoverMediaFiles(sandbox)).resolves.toHaveLength(4);
  });

  it("fails rather than pass over a folder it can neither describe nor list", async () => {
    failLstat("Show", "EACCES");
    calls.failReaddir.set(join(sandbox, "Show"), "EACCES");

    await expect(discoverMediaFiles(sandbox)).rejects.toMatchObject({
      code: "traversal_failed",
      path: join(sandbox, "Show"),
    });
  });

  it("fails the whole listing when the drive does", async () => {
    calls.beforeLstat = (path) => {
      calls.failReaddir.set(sandbox, "EIO");
      return Promise.reject(Object.assign(new Error(path), { code: "EIO" }));
    };

    await expect(
      discoverMediaFiles(sandbox, { oneCallAtATime: true }),
    ).rejects.toMatchObject({ code: "traversal_failed" });
  });
});
