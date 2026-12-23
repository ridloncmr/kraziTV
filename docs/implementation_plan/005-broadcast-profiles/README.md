# Broadcast Profiles Run Order

Read this first when running the six plans in this folder together. It owns
what crosses plans: ticket order, migration numbers, and files several tickets
edit. Each ticket's scope lives in its own plan, and its status only there.

| Plan                                                        | Tickets | Spec                                                                                         |
| ----------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| [0001 Source Facts](0001-source-facts.md)                   | FACT    | [spec 0001](../../specs/features/005-broadcast-profiles/specs/0001-source-facts.md)          |
| [0002 Broadcast Profile](0002-broadcast-profile.md)         | MORPH   | [spec 0002](../../specs/features/005-broadcast-profiles/specs/0002-broadcast-profile.md)     |
| [0003 Source Hints](0003-source-hints.md)                   | HINT    | [spec 0003](../../specs/features/005-broadcast-profiles/specs/0003-source-hints.md)          |
| [0004 Hardware Encoding](0004-hardware-encoding.md)         | HWE     | [spec 0004](../../specs/features/005-broadcast-profiles/specs/0004-hardware-encoding.md)     |
| [0005 Broadcast Diagnostics](0005-broadcast-diagnostics.md) | DIAG    | [spec 0005](../../specs/features/005-broadcast-profiles/specs/0005-broadcast-diagnostics.md) |
| [0006 Surround Sound](0006-surround-sound.md)               | SUR     | [spec 0006](../../specs/features/005-broadcast-profiles/specs/0006-surround-sound.md)        |

Subtitles, spec 0007, is planned for 1.2 and has no plan.

## Waves

Tickets in one wave have no dependency on each other. A ticket may start as
soon as every ticket in its **Blocking dependencies** has merged; the waves
are the simplest order that satisfies them all.

| Wave | Tickets                                 |
| ---- | --------------------------------------- |
| 1    | FACT-001, HWE-001, HWE-002              |
| 2    | FACT-002                                |
| 3    | FACT-003, FACT-004, FACT-005, MORPH-001 |
| 4    | FACT-006, MORPH-002, HINT-001           |
| 5    | MORPH-003, HINT-003, FACT-007           |
| 6    | MORPH-004, HINT-002                     |
| 7    | MORPH-005, MORPH-006, HWE-003           |
| 8    | HWE-004, HWE-005, MORPH-007, HINT-004   |
| 9    | HWE-006, HWE-007, DIAG-001, SUR-001     |
| 10   | HWE-008, DIAG-002, SUR-002              |
| 11   | DIAG-003, SUR-003                       |

FACT-007, MORPH-007, HINT-004, HWE-008, DIAG-003, and SUR-003 each finish
their spec: they check its acceptance list and set its `Status:` to
`Implemented`.

## Migration Numbers

Kysely refuses to run a migration numbered below one a database has already
applied. Migrations must therefore merge in number order, and the ticket
dependencies enforce that within this feature.

| Number  | Ticket or spec                                    | Change                               |
| ------- | ------------------------------------------------- | ------------------------------------ |
| 038     | FACT-002                                          | Source fact columns on `media_items` |
| 039     | MORPH-001                                         | `channel_broadcast_profiles`         |
| 040     | HINT-001                                          | `media_item_source_hints`            |
| 041     | HWE-005                                           | `server_settings.video_encoder`      |
| 042     | SUR-001                                           | `channel_broadcast_profiles.sound`   |
| 043–048 | Programming specs 0010 to 0015, one each in order | Reserved for the rest of 1.1         |

If programming work merges a migration first, renumber the unmerged ones here
and in their tickets before continuing.

Migrations run on server start and the owner's dev server runs from the main
checkout, so never move that checkout to a commit with a new migration. Work
in worktrees and leave the pull to the owner.

## Files Several Tickets Edit

| File                                                                                          | Who edits it                          | Rule                                                                           |
| --------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| `apps/server/src/database/migrations/migrate-database.ts` and the count in `database.test.ts` | Every migration ticket                | Append only, in number order.                                                  |
| `packages/signal/src/krazi-morph/`                                                            | MORPH-002, HINT-002, HWE-003, SUR-001 | One at a time; the dependencies already order them.                            |
| `packages/signal/src/ffmpeg/packaging/session/ffmpeg-signal-session.ts`                       | MORPH-003, HWE-004, DIAG-001          | One at a time. It is at 493 lines, so apply the 500-line check in `AGENTS.md`. |
| `apps/web/src/channels/broadcast/`                                                            | MORPH-006, HWE-006, SUR-003           | One at a time.                                                                 |
| `wiki/Media-Library.md`, `wiki/My-Channels.md`, `wiki/Install.md`                             | Web tickets and HWE-007               | Edit only the section the ticket names.                                        |
| Generated plan tables                                                                         | Every ticket that records its status  | Never resolve by hand: take either side, then run `npm run plan:status`.       |

## Rules For Every Ticket

- Read the spec first. When a ticket and its spec disagree, the spec wins;
  report the difference.
- Run `npm ci --prefer-offline` in a new worktree before anything else, or it
  tests the main checkout's packages.
- Meet **Before You Finish** in `AGENTS.md`. Tickets name only checks beyond
  it.
- Run at most four agents that execute the full checks at once on the
  reference machine.
- `test:vaapi` and any speed measurement need the machine otherwise idle, so
  run them alone.
- Stop and ask the owner rather than change what a spec promises on screen.
