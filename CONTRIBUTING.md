# Contributing To kraziTV

Thanks for helping. Bug reports, ideas, and pull requests are all welcome.
For anything larger than a small fix, open an issue first so we can agree on
the approach.

## Set Up

You need Node.js 22.13 or newer, npm 10 or newer, and FFmpeg 6.1 or newer,
with `ffprobe`, on your `PATH`.

```bash
npm install
npm run build:node
npm run dev
```

`npm run build:node` compiles the workspace packages into their `dist/`
folders. The server, `npm test`, and the browser suite import the packages
from there, so run it once after installing and again after you
change a package under `packages/`; `npm run typecheck` rebuilds them too.

`npm run dev` starts the server at `http://127.0.0.1:3000` and the web app at
`http://127.0.0.1:5173` together, labeling each line `api` or `web`, and stops
both when either stops. `npm run dev:server` or `npm run dev:web` starts one
alone. During development the web app calls the server across origins. To
point it somewhere else, set `VITE_API_BASE_URL` in your shell or in
`apps/web/.env` (Vite does not read the repo-root `.env`), and add the web
app's origin to the server's `CORS_ORIGINS`.

Settings come from environment variables or a repo-root `.env`; see
[`.env.example`](.env.example) and the wiki's
[Settings](https://github.com/ridloncmr/kraziTV/wiki/Settings) page.

## Before You Open A Pull Request

CI runs all of these, and fails on any of them:

```bash
npm run plan:status   # regenerate plan progress and run orders
npm run format:write  # Prettier
npm run typecheck     # also rebuilds the packages' dist/
npm run lint
npm test              # every unit suite
npm run audit:strict  # source layout and composition rules
npm run agents:check  # Claude skill adapters match .agents/skills/
npm run build         # the packages and the production web app
```

CI checks rather than rewrites: it runs `npm run format` and
`npm run plan:status:check`, which fail when the two rewriting commands above
would change a file. When your change completes a plan ticket, add the
ticket's `**Status**` block before running `npm run plan:status`; the
[`AGENTS.md` documentation rules](AGENTS.md#documentation-rules) give its
wording.

The browser suite runs in CI too. It drives Chromium against a real server
and SQLite, and imports the server's source, so run `npm run build:node`
first. Install Chromium and the system libraries it needs once with
`npx playwright install --with-deps chromium`, as CI does, then run
`npm run test:browser --workspace @krazitv/web`.

These suites run only on request, and fail rather than skip when what they
need is missing:

| Command                | Run it when you change                                                             | Needs                                           |
| ---------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| `npm run test:ffprobe` | media probing                                                                      | `ffmpeg` and `ffprobe`                          |
| `npm run test:ffmpeg`  | FFmpeg arguments, break detection, stream packaging, or the channel stream runtime | `ffmpeg`                                        |
| `npm run test:vaapi`   | hardware encoder detection or arguments                                            | `ffmpeg` and the reference machine's AMD RX 480 |

`npm run test:break-scan --workspace @krazitv/server` checks that a break scan
and break previews leave a channel on the air alone. Run it when you change how
fast the scan works. It takes about 25 minutes, in two tests that `-t` can run
apart, and needs `ffmpeg`, `ffprobe`, and
`BREAK_SCAN_LIBRARY` set to a folder with at least 160 shows of 15 minutes or
more, which it only reads. Put it on the slowest drive you have.

`test:vaapi` measures encoding speed and expects that graphics card's results,
so run it with nothing else loading the machine. It cannot run in CI.
`test:ffmpeg` checks real broadcasts against the wall clock, so run it on an
idle machine too: work that holds every core can delay FFmpeg past its limits.
The reference machine is described in the
[measurements note](docs/knowledge_base/broadcast-profile-measurements.md).

### Running One Test

Each workspace runs Vitest with its own configuration, so run a single file
from its workspace, with the path relative to that workspace. `-t` narrows it
to tests whose name contains the text:

```bash
npm exec --workspace @krazitv/server -- vitest run src/channels/channel-number.test.ts
npm exec --workspace @krazitv/web -- vitest run src/http -t "401"
```

### Other Root Scripts

| Command                     | What it does                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `npm run dev:server`        | Starts only the server, rebuilding the packages first                                      |
| `npm run dev:web`           | Starts only the web app                                                                    |
| `npm run clean`             | Deletes every workspace's `dist/`                                                          |
| `npm run format`            | Checks formatting without writing                                                          |
| `npm run plan:status:check` | Fails when a generated plan table is stale or a run order cannot work                      |
| `npm run agents:sync`       | Regenerates `.claude/skills/` from `.agents/skills/`; never edit those by hand             |
| `npm run audit`             | Reports audit findings without failing, for a quick look                                   |
| `npm run test:audit`        | Runs the tests under `scripts/`; `npm test` includes them                                  |
| `npm run reset-password`    | Resets the account's password from a shell on the server host                              |
| `npm run live:screenshot`   | Screenshots the running app; see [live app access](docs/knowledge_base/live-app-access.md) |

## How The Code Is Organized

kraziTV keeps four responsibilities apart:

- **kraziBrain** decides what plays, when, and why. `packages/krazi-brain` is
  its pure generator: it reads no files, database, or network, and the
  server calls it with the rows it has read and stores what it returns.
- **Channel stream workers** (`packages/signal`) run one shared broadcast
  per watched channel.
- **SignalPackager** (`packages/signal`) owns every FFmpeg command and turns
  scheduled files into one continuous MPEG-TS stream.
- **Provider adapters** (`packages/plex`) present channels, the guide, and
  stream addresses to Plex, which sees an HDHomeRun tuner and an XMLTV guide.

Scheduling never depends on Plex, FFmpeg commands never live in kraziBrain,
and viewers of one channel always share one stream.

```text
apps/
  server/       Fastify API: owns the SQLite database, calls the packages,
                and hosts the built web app
  web/          React web app
packages/
  krazi-brain/  pure scheduling and playout decisions
  media/        file discovery, ffprobe, break detection, and TMDB lookups
  signal/       channel stream workers and FFmpeg packaging
  plex/         HDHomeRun and XMLTV formatting
  process/      child-process handling shared by media and signal
```

The server keeps one folder per domain under `apps/server/src/`:

| Domain                                                            | What it owns                                                                                              |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `auth/`                                                           | The account, sessions, and the auth gate                                                                  |
| `media-roots/`, `media-items/`                                    | The catalog's roots and items                                                                             |
| `catalog-scan/`, `catalog-removal/`                               | Scan jobs and lookup retries; removal and purge                                                           |
| `quick-look/`                                                     | The daily look for new files and its setting                                                              |
| `clip-types/`                                                     | Folder and file types, and the suggestions the owner reviews                                              |
| `path-hints/`                                                     | Each file's path hints, parsed once and shared by lookups and suggestions                                 |
| `content-metadata/`                                               | TMDB matches, corrections, tags, refreshes, and the stored TMDB key                                       |
| `source-hints/`                                                   | The owner's source hints for each file                                                                    |
| `media-collections/`                                              | Collections, automatic membership, exclusions, and recommendations                                        |
| `channels/`                                                       | Channels and their channel stream workers                                                                 |
| `broadcast-profiles/`, `video-encoder/`                           | Each channel's broadcast profile; the server-wide video encoder setting                                   |
| `programming-assignments/`, `programming-rules/`, `reservations/` | Programming source assignments, programming rules, and reservations                                       |
| `channel-buckets/`, `break-settings/`                             | What each channel's buckets hold and which clips they can air; its break settings                         |
| `break-scan/`                                                     | The break scan, its requests and pause, each file's break points and previews, and how loud clips are     |
| `schedules/`                                                      | Schedule entries: generation, coverage, regeneration, and the guide                                       |
| `playout/`                                                        | What a channel transmits now and next                                                                     |
| `plex/`                                                           | The HDHomeRun and XMLTV routes Plex calls                                                                 |
| `web-app/`                                                        | Serving the built web app                                                                                 |
| `database/`                                                       | The schema, migrations, and write authority                                                               |
| `config/`, `http/`, `runtime/`, `terminal/`                       | Settings, shared HTTP error and request shapes, shared timer and waiting helpers, and the password prompt |

The web app keeps one folder per desktop program under `apps/web/src/`,
beside the shell and the pieces programs share. `app.tsx` chooses between
setup, the logon screen, the wrong-address screen, and the desktop (its tests
sit beside it), and `main.tsx` mounts it.

| Folder                                     | What it owns                                                                                                                                                                  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `desktop/`                                 | The desktop shell and its chrome: windows, the taskbar, Start, and the program list                                                                                           |
| `channels/`                                | My Channels and each channel's Properties window                                                                                                                              |
| `collections/`                             | Collections and each collection's Properties window                                                                                                                           |
| `media-library/`                           | Media Library: media roots, scans, removal, and its TMDB matching dialogs                                                                                                     |
| `program-guide/`, `tv/`, `live-monitor/`   | Program Guide, TV, and Live Monitor                                                                                                                                           |
| `break-finder/`                            | Break Finder: how far finding breaks is, its pause, and its lists; the **Breaks** window and the **Find breaks** question other programs also open                            |
| `plex-setup/`, `account-settings/`         | Plex Setup and Account Settings                                                                                                                                               |
| `logon/`                                   | The logon screen and first-run setup                                                                                                                                          |
| `program-host/`                            | Puts each program in its window; the one way a program opens another                                                                                                          |
| `controls/`                                | Shared controls: dialogs, menus, tabs, pagers, arrow-key navigation, search fields that hold Enter, and time and number formatting                                            |
| `http/`                                    | The API client, request and response shapes, and the words for server refusals                                                                                                |
| `channel-observation/`                     | Now-and-next and off-air words shared by My Channels, Live Monitor, and TV                                                                                                    |
| `channel-tuning/`                          | The channel TV and Live Monitor open on, the channel up and down steps, and the channels this browser remembers                                                               |
| `catalog-filter/`, `catalog-options/`      | The catalog Filter dialog, and the series, franchise, tag, and genre options it lists                                                                                         |
| `collection-types/`, `media-availability/` | Collection type and media status labels shared across programs                                                                                                                |
| `clip-types/`                              | The words for each clip type, shared across programs                                                                                                                          |
| `media-search/`                            | The media and collection pickers                                                                                                                                              |
| `media-folders/`                           | Browsing the catalog by folder, shared by Media Library and the picker for a channel's buckets                                                                                |
| `source-facts/`, `video-encoder/`          | Words for what a scan learned about a file, and the video encoder setting, shared by the programs that show them                                                              |
| `programming-timezone/`                    | Reads the programming timezone, for the screens that ask for hours or dates                                                                                                   |
| `account-fields/`, `password-check/`       | Name and password checks shared by setup, the logon screen, and Account Settings                                                                                              |
| `tray-reminders/`                          | The tray's reminder list, its one icon and balloon, the owner's stored choices, and Gregg's drawings                                                                          |
| `scan-jobs/`                               | Whether a scan or lookup job still runs, the scan route and the start of a new-files scan, and the lookup of every root's outstanding files, shared by the shell and programs |
| `quick-look/`                              | The words for files waiting to be scanned, and when the shell and every open window read their counts again                                                                   |
| `branding/`                                | Program icons, account pictures, and attributions                                                                                                                             |
| `testing/`                                 | Test doubles and fixtures                                                                                                                                                     |

Every package and app lays out `src/` the same way; the
[`AGENTS.md` principles](AGENTS.md#governing-engineering-principles) give the
rules, and `npm run audit:strict` checks them.

## Where Things Are Written Down

- [`AGENTS.md`](AGENTS.md): the engineering rules, for people and AI agents
  alike, including the file layout and the checklist before you finish.
- [`GLOSSARY.md`](GLOSSARY.md): the project's vocabulary. Use its terms in
  code and docs.
- [`docs/specs/`](docs/specs/README.md): what each feature should do.
- [`docs/adrs/`](docs/adrs/README.md): architecture decisions and why.
- [`docs/implementation_plan/`](docs/implementation_plan/README.md): build
  order and ticket status.
- [`docs/knowledge_base/`](docs/knowledge_base/README.md): setup, research,
  and operating notes.
- [`wiki/`](wiki/Home.md): how owners install and use kraziTV, published to
  the GitHub wiki from `main`. A change an owner would see on screen updates
  its page in the same PR; screenshots come from
  `scripts/live-app/wiki-screenshots.mjs` against the demo library.

## License

By contributing, you agree that your contribution is licensed under the
project's [AGPL-3.0-or-later](LICENSE) license.
