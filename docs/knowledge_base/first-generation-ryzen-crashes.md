# Crashes On First-Generation Ryzen

Checked on 2026-12-30 for FIX-038, at commit `05e13a48`.

## Question

A channel's FFmpeg crashed three times in one day at the same x264
instruction, twice on one episode. Is that a fault in x264, in kraziTV's
encoder settings, or in the machine?

## Answer

Most likely the machine: its processor, a Ryzen 5 1600X, loses its place in the
program, as some first-generation Ryzens are known to. Nothing found points at
kraziTV's x264 settings, so kraziTV changes none of them. One question stays
open: why every x264 crash is at the same instruction.

## Evidence

"The four cores" are the three crashes above (01:14, 09:09 and 09:26 on
2026-12-30) and one at 10:10 the same day, from the runs below.

- **The crash address is not an instruction.** All four are at
  `libx264.so.164 + 0x15103e` (Ubuntu's 0.164.3108). The instruction there
  starts at `0x15103d`. No direct jump or call in the library targets the byte
  after it, and read from that byte it is `in`, which an ordinary program may
  not run. Hence the "general protection fault".
- **The registers fit a processor that was 64 bytes behind the address it
  reported.** `0x15103e` less `0x40` is `0x150ffe`, a real instruction in the
  same function. Replaying the function on the pixels saved in a core gives the
  registers that belong at each step. In all four cores, all six working
  registers (`ymm0` to `ymm5`) and both data pointers match exactly one history:
  1. The code runs normally up to `0x150ffe`.
  2. The 64 bytes before it, `0x150fbe` to `0x150ffd`, run a second time, while
     the reported address counts on to `0x15103e`.
  3. The processor fetches from `0x15103e` and faults.

  With those 64 bytes run once, or three times, `ymm0` and `ymm1` do not match.

- **No software cause was found that fits.** The code is a straight line, with
  no branch. A wrong jump back would leave the reported address correct, so the
  code would carry on, and bad data cannot repeat instructions.
- **That is the known signature.** A
  [2017 report to the Linux kernel list](https://lkml.iu.edu/1707.3/02309.html)
  puts at least part of the random crashes on Ryzen down to running instructions
  at the instruction pointer less `0x40`. AMD
  [acknowledged](https://linux.slashdot.org/story/17/08/07/2056245/amd-confirms-linux-performance-marginality-problem-on-ryzen)
  that some Ryzens crash under heavy parallel compiling on Linux.
- **FFmpeg's decoder crashed the same way.** On 2026-12-25 an HEVC decode
  crashed at `libavcodec.so.60 + 0x48f6ff`, also inside an instruction. Less
  `0x40` is `0x48f6bf`, a real one, and the state is exactly that point: the
  loads just before it are done, and the stores from it on are not. So the fault
  is not tied to x264.
- **The library on disk is intact**: `dpkg -V` finds the package unchanged. The
  core files leave out library code, so they cannot show whether the copy in
  memory was.
- **The same work usually succeeds.** The same command on the same file mostly
  finishes, with the same bytes each time, and crashes at a different moment
  when it does not. See the runs below.
- **It is not one core.** The first three crashes were on three physical cores.

### Not explained

The fault is known for random crashes, yet all four x264 crashes are at one
instruction. The replay shows what happened there, not why there. Crashes
repeating at one address have been seen before: one 2017 reporter's
[kernel log](https://gist.github.com/fujii/ede7cf7e125db2165c0d687652103fed) has
three bash crashes at one address, the address in his
[write-up of the Ryzen fault](https://fujii.github.io/2017/06/23/how-to-reproduce-the-segmentation-faluts-on-ryzen).
That was a related slip, not the `0x40` one: the processor ran an instruction
from the function that had just returned. He gives no reason for the repeat, and
no source read for this note does.

### Not trellis

It is not trellis. The library has no name for most of its functions, so
a debugger prints the nearest one it knows, `x264_8_trellis_coefn`. The code is
`pixel_satd_16x8_internal_avx2`, x264's block comparison. Every preset kraziTV
uses calls it, `veryfast` included. Its source has not changed between that
version and x264's newest commit (`0480cb05`), so a newer x264 would run the
same code.

## Runs

The crashing process's own arguments on its own episode, from the start.
"Load" is two break-scan decodes and one preview encode, both at low priority.

| FFmpeg                                                | Load | Runs       | Crashes                                 |
| ----------------------------------------------------- | ---- | ---------- | --------------------------------------- |
| Ubuntu 6.1.1                                          | No   | 2 of 130 s | 0                                       |
| Ubuntu 6.1.1                                          | Yes  | 2 of 130 s | 1, after 126 s, at the same instruction |
| Ubuntu 6.1.1, `-trellis 0`                            | Yes  | 1 of 264 s | 0                                       |
| The image `v0.9.0-rc.5`: 7.1.5, the same x264 version | Yes  | 1 of 251 s | 0                                       |

- The three finished runs of the unchanged command wrote identical bytes. The
  earlier two crashes on this episode, at 09:09 and 09:26, came 80 s and 53 s
  into it, beside a break scan with previews being made. Those figures are from
  [#339](https://github.com/ridloncmr/kraziTV/pull/339), whose tests they
  stopped.
- **The last two rows prove nothing on their own.** At about one crash in four
  minutes under load, a clean run of that length is quite likely by chance.
  That trellis is not the cause rests on the registers, not on that row.
  Another thread count and x264 without its assembly were not run.
- All crashes on this episode came beside a load, and the 260 s without one
  were clean. That fits the known fault, but is too little to prove the load is
  needed.
- After a crash the system took 32 s to write the core file, and FFmpeg did not
  exit until then. A channel's FFmpeg now leaves none.

## Implications For kraziTV

- Keep the encoder settings. Avoiding one instruction hides one place where
  this processor fails, and the decoder crash shows there are others.
- Before counting a crash as this fault, check who sent the signal. In a core,
  `$_siginfo.si_code` 0 means a program sent it on purpose, as throwaway test
  scripts did on this machine. Node crashed once for real on this machine, on
  2026-12-28,
  at an address this pattern does not simply explain. Three older cores, from
  2026-12-21 to 2026-12-23, could be a processor fault or bad memory.
- Treat a crash report from a Ryzen 1000 as a suspected hardware fault first,
  though the Gentoo wiki says only the "very few early Ryzen batches" of 2017
  should be affected:
  compare the address with the nearest instruction, then with the address less
  `0x40`.
- `coredumpctl` naming `trellis_coefn` means only "somewhere in x264's
  assembly".

- An item that crashes is started again, unless it keeps crashing at one spot, and a channel's FFmpeg
  leaves no core file
  ([ADR 0020](../adrs/0020-failed-item-stand-in.md#amendment-2026-12-30-a-process-that-keeps-crashing)).
  To study such a crash, run the logged item's file through FFmpeg by hand, where
  `coredumpctl` still sees it.

## Remedies

None was tested here.

- Some people reported help from turning off SMT, the Opcache, or address
  randomization. Changing the BIOS version is also suggested. With SMT off, one
  reporter still saw a crash every 3 to 4 hours, and the 2017 kernel log above
  is titled as from a Ryzen without the Opcache.
- A firmware or microcode fix that reliably ends the crashes was looked for in
  the sources below and a web search, and not found. This machine's BIOS is from
  July 2020, and it still crashes.
- AMD replaced affected processors under warranty. A replacement of the same
  generation is not certain to be good: Takeuchi needed two.
- Whether later Ryzens are free of the fault was not established. The Gentoo
  wiki names only early batches.

## Sources

- [Report to the Linux kernel list, July 2017](https://lkml.iu.edu/1707.3/02309.html):
  the `RIP - 0x40` signature, and that turning off SMT makes crashes rarer
  without ending them
- [AMD's acknowledgment, August 2017](https://linux.slashdot.org/story/17/08/07/2056245/amd-confirms-linux-performance-marginality-problem-on-ryzen),
  as reported by Slashdot from Phoronix
- [Gentoo wiki, Ryzen](https://wiki.gentoo.org/wiki/Ryzen): Opcache, address
  randomization and BIOS workarounds, and replacement under warranty
- [How to reproduce the faults, Fujii Hironori](https://fujii.github.io/2017/06/23/how-to-reproduce-the-segmentation-faluts-on-ryzen):
  a bash core where the reported address was also wrong, but not by `0x40`
- [Ryzen SEGV Battle, Satoru Takeuchi](https://speakerdeck.com/sat/ryzen-segv-battle):
  the same analysis from registers, the workarounds people tried, and mixed
  results from replacement processors
- [x264 source](https://code.videolan.org/videolan/x264), `common/x86/pixel-a.asm`
