// What a scan's listing and a look's do with every kind of entry and failure.
// The two differ on purpose: a scan reads types with the names, so it knows
// what an entry was even when the drive then refuses or loses it.
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MediaDiscoveryError } from "../media-discovery-error.js";
import { discoverMediaFiles } from "./discover-media-files.js";

/** Runs once a folder has been listed, before anything in it is looked into. */
const drive = vi.hoisted(() => ({
  afterListing: undefined as ((path: string) => Promise<void>) | undefined,
}));

// A look lists folders by name through this.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    readdir: async (path: string, options?: { withFileTypes: true }) => {
      const entries = options
        ? await real.readdir(path, options)
        : await real.readdir(path);
      await drive.afterListing?.(path);
      return entries;
    },
  };
});

// A scan lists them with types through this.
vi.mock("./typed-folder-reader.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("./typed-folder-reader.js")>();
  return {
    TypedFolderReader: class extends real.TypedFolderReader {
      override async read(path: string) {
        const entries = await super.read(path);
        await drive.afterListing?.(path);
        return entries;
      }
    },
  };
});

let sandbox: string;
let root: string;
/** The folder each case troubles. Its neighbour, `Kept/ok.mkv`, is fine. */
let folder: string;

beforeEach(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "krazitv-discovery-"));
  root = join(sandbox, "root");
  folder = join(root, "Folder");
  await mkdir(join(root, "Kept"), { recursive: true });
  await writeFile(join(root, "Kept", "ok.mkv"), "");
  await mkdir(folder);
});

afterEach(async () => {
  drive.afterListing = undefined;
  await chmod(folder, 0o755).catch(() => {});
  await rm(sandbox, { recursive: true, force: true });
});

const file = (name: string) => () => writeFile(join(folder, name), "");
const subfolder = (name: string) => async () => {
  await mkdir(join(folder, name));
  await writeFile(join(folder, name, "episode.mkv"), "");
};
const link = (name: string, target: string) => () =>
  symlink(target, join(folder, name));
const mode = (bits: number) => () => chmod(folder, bits);
/** Bytes that are no UTF-8, so the name Node reports finds nothing. */
const unnameable = (ending: string) =>
  Buffer.concat([
    Buffer.from(`${folder}/bad`),
    Buffer.from([0xff]),
    Buffer.from(ending),
  ]);
/** Does something just after the folder's names were read. */
const onceListed = (act: () => Promise<unknown>) => () => {
  drive.afterListing = async (path) => {
    if (path !== folder) return;
    drive.afterListing = undefined;
    await act();
  };
};
/** Leaves an empty mount folder behind, as unmounting usually does. */
const unmount = onceListed(async () => {
  await rename(folder, join(sandbox, "unmounted"));
  await mkdir(folder);
});
const unplug = onceListed(() => rename(folder, join(sandbox, "unplugged")));

/** Files found besides the neighbour's, or the path that failed the listing. */
async function outcome(oneCallAtATime: boolean) {
  try {
    const files = await discoverMediaFiles(root, { oneCallAtATime });
    const found = files.map(({ path }) => relative(root, path));
    expect(found).toContain("Kept/ok.mkv");
    return found.filter((path) => path !== "Kept/ok.mkv");
  } catch (error) {
    if (!(error instanceof MediaDiscoveryError)) throw error;
    expect(error.code).toBe("traversal_failed");
    return `fails at ${relative(root, error.path)}`;
  }
}

interface Case {
  name: string;
  make: (() => unknown)[];
  /** What a scan's listing finds, or the path it fails at. */
  scan: string[] | string;
  /** The same for a look. */
  look: string[] | string;
}

const MEDIA = ["Folder/a.mkv"];

// Windows denies access and names files by other rules, and root is denied nothing.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "discoverMediaFiles over troubled entries",
  () => {
    const CASES: Case[] = [
      {
        name: "links to nothing",
        make: [
          link("gone.mkv", "nowhere"),
          link("gone.srt", "nowhere"),
          link("gone", "nowhere"),
        ],
        scan: [],
        look: [],
      },
      {
        name: "a link to itself",
        make: [link("loop.mkv", "loop.mkv")],
        scan: [],
        look: [],
      },
      {
        name: "links to a file and to a folder",
        make: [link("a.mkv", "../Kept/ok.mkv"), link("b.mkv", "../Kept")],
        scan: MEDIA,
        look: MEDIA,
      },
      {
        name: "a pipe named like media",
        make: [() => execFileSync("mkfifo", [join(folder, "pipe.mkv")])],
        scan: [],
        look: [],
      },
      {
        name: "a folder named like media",
        make: [subfolder("Show.mkv")],
        scan: ["Folder/Show.mkv/episode.mkv"],
        look: ["Folder/Show.mkv/episode.mkv"],
      },
      {
        name: "a folder that can be neither listed nor entered",
        make: [file("a.mkv"), mode(0o000)],
        scan: "fails at Folder",
        look: "fails at Folder",
      },
      {
        name: "a folder that can be entered but not listed",
        make: [file("a.mkv"), mode(0o311)],
        scan: "fails at Folder",
        look: "fails at Folder",
      },
      {
        name: "a listed folder that cannot be entered, with media",
        make: [file("a.mkv"), mode(0o444)],
        scan: MEDIA,
        look: [],
      },
      {
        name: "a listed folder that cannot be entered, with media and subtitles",
        make: [file("a.mkv"), file("a.srt"), mode(0o444)],
        scan: MEDIA,
        look: [],
      },
      {
        name: "a listed folder that cannot be entered, with no media",
        make: [file("a.nfo"), link("gone.srt", "nowhere"), mode(0o444)],
        scan: [],
        look: [],
      },
      {
        name: "a listed folder that cannot be entered, with a media link",
        make: [link("a.mkv", "../Kept/ok.mkv"), mode(0o444)],
        scan: "fails at Folder/a.mkv",
        look: [],
      },
      {
        name: "a listed folder that cannot be entered, with a folder",
        make: [subfolder("Season 1"), mode(0o444)],
        scan: "fails at Folder/Season 1",
        look: [],
      },
      {
        name: "media whose name is not valid UTF-8",
        make: [() => writeFile(unnameable(".mkv"), "")],
        scan: ["Folder/bad\uFFFD.mkv"],
        look: [],
      },
      {
        name: "subtitles whose name is not valid UTF-8",
        make: [file("a.mkv"), () => writeFile(unnameable(".srt"), "")],
        scan: MEDIA,
        look: MEDIA,
      },
      {
        name: "a folder whose name is not valid UTF-8",
        make: [() => mkdir(unnameable(""))],
        scan: "fails at Folder/bad\uFFFD",
        look: [],
      },
      {
        name: "files deleted once listed",
        make: [
          file("a.mkv"),
          file("a.srt"),
          onceListed(async () => {
            await rm(join(folder, "a.mkv"));
            await rm(join(folder, "a.srt"));
          }),
        ],
        scan: MEDIA,
        look: [],
      },
      {
        name: "a folder deleted once listed",
        make: [
          subfolder("Season 1"),
          onceListed(() => rm(join(folder, "Season 1"), { recursive: true })),
        ],
        scan: "fails at Folder/Season 1",
        look: [],
      },
      {
        name: "a disk of show folders unmounted once listed",
        make: [subfolder("Show"), unmount],
        scan: "fails at Folder/Show",
        look: [],
      },
      {
        name: "a disk of show folders unplugged once listed, mount folder and all",
        make: [subfolder("Show"), unplug],
        scan: "fails at Folder/Show",
        look: [],
      },
      {
        name: "a disk of loose files unmounted once listed",
        make: [file("a.mkv"), unmount],
        // Listed, so each fails its probe instead of turning missing.
        scan: MEDIA,
        look: [],
      },
    ];

    it.each(CASES)("scans $name", async ({ make, scan }) => {
      for (const step of make) await step();
      expect(await outcome(false)).toEqual(scan);
    });

    it.each(CASES)("looks at $name", async ({ make, look }) => {
      for (const step of make) await step();
      expect(await outcome(true)).toEqual(look);
    });
  },
);
