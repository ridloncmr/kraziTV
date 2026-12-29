# Break Finder

Break Finder, which the desktop, Start, and its status bar describe as
**Find places for commercials in your shows**, shows how far kraziTV has
got with looking inside your shows and movies for the moments where a
commercial can go. A good moment is one where the picture goes black and the
sound goes quiet together, as it does where a show was made to pause.

You can close Break Finder, or your browser, at any time. The work is done by
kraziTV itself and goes on without them.

## This is not a scan

Scanning your media and finding breaks are two different jobs, and you never
have to repeat one for the other.

|                 | Scanning media                             | Finding breaks                    |
| --------------- | ------------------------------------------ | --------------------------------- |
| What it answers | What files do I have?                      | Where can commercials go in them? |
| How long        | Minutes to an hour or so                   | Hours to days                     |
| Where it shows  | A dialog in [Media Library](Media-Library) | Break Finder                      |

The two never run together. While a media scan runs, finding breaks waits for
it and then goes on by itself.

## What the top says

| It says                                | What it means                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Looking for breaks**                 | kraziTV is checking files. The bar shows how many are done                                        |
| **Waiting for a media scan to finish** | It goes on once the scan is done                                                                  |
| **Paused**                             | You paused it. Nothing more is checked until you press **Resume**                                 |
| **All caught up**                      | Nothing is left to check. A file that failed twice is not tried again by itself unless it changes |
| **Nothing can be checked right now**   | The only files left are waiting for something, which the lines below it say                       |
| **Nothing to check yet.**              | No file needs checking                                                                            |

Some files wait for something other than their turn, and Break Finder says how
many:

- **Files that couldn't be checked the first time** are tried once more, at
  least an hour later. You don't need to do anything.
- **Files that can't be found or read right now** have been moved or deleted,
  or are on a drive that is unplugged. Plug the drive back in, and kraziTV
  checks them.

While finding breaks is paused, both also wait until you press **Resume**.

## How long it takes

Looking through a whole library can take days, because kraziTV has to go
through each file's sound and parts of its picture. A faster computer finishes
sooner.

Once ten files are done, Break Finder shows how long is left: for everything,
and for the shows that air in the next 24 hours when any of those are still to
be checked. These are rough estimates, not promises. They change as kraziTV
gets through your files, and the work often finishes somewhat sooner than they
say.

Your processor will be busy the whole time. kraziTV checks several files at
once but gives way to everything else on the computer, so your channels keep
playing.

## Pausing

Press **Pause** if you need the computer for something else, and **Resume** to
go on. A pause lasts until you press **Resume**, even if kraziTV restarts.
Files that were partway through when you paused start over; finished ones are
kept.

---

**Next:** [Account Settings](Account-Settings).
