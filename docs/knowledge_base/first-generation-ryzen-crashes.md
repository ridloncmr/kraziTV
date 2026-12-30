# Crashes On First-Generation Ryzen

Checked on 2026-12-30 for FIX-038, at commit `05e13a48`.

## Question

A channel's FFmpeg crashed three times in one day at the same x264
instruction, twice on one episode. Is that a fault in x264, in kraziTV's
encoder settings, or in the machine?

## Answer

Almost certainly the machine: its processor, a Ryzen 5 1600X, loses its place
in the program. Nothing in kraziTV's x264 settings causes it, so kraziTV changes
none of them.

## Evidence

- **The crash address is not an instruction.** All crashes are at
  `libx264.so.164 + 0x15103e` (Ubuntu's 0.164.3108). The instruction there
  starts at `0x15103d`. Nothing in the library jumps to the byte after it, and
  read from that byte it is `in`, which only the kernel may run. Hence the
  "general protection fault".
- **The processor was 64 bytes behind the address it reported.** `0x15103e`
  less `0x40` is `0x150ffe`, a real instruction in the same function. Replaying
  the function on the pixels saved in each of the three core files gives the
  registers that belong at each step. In all three, `ymm2` to `ymm5` and both
  data pointers are exactly those of `0x150ffe`, and no later step fits. `ymm0`
  and `ymm1` fit no step, and that is not explained.
- **That is the known signature.** Reports from 2017 of random crashes on
  first-generation Ryzen describe instructions run at the instruction pointer
  less `0x40`.
- **The library on disk is intact**: `dpkg -V` finds the package unchanged. The
  core files leave out library code, so they cannot show whether the copy in
  memory was.
- **The same work usually succeeds.** The same command on the same file mostly
  finishes, with the same bytes each time, and crashes at a different moment
  when it does not. See the runs below.
- **It is not one core.** The three crashes were on three physical cores.

It is not trellis either. The library has no name for most of its functions, so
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
  earlier two crashes on this episode came after 53 s and 80 s.
- **The last two rows prove nothing on their own.** At about one crash in four
  minutes under load, a clean run of that length is quite likely by chance.
  That trellis is not the cause rests on the registers, not on that row.
  Another thread count and x264 without its assembly were not run.
- All crashes on this episode came beside a load, and the 260 s without one
  were clean. That fits the known fault, but is too little to prove the load is
  needed.
- After a crash the system took 32 s to write the core file, and FFmpeg did not
  exit until then.

## Implications For kraziTV

- Keep the encoder settings. Avoiding one instruction hides one place where
  this processor fails; the same machine has also crashed in FFmpeg's decoder,
  Node, and bash. Those crashes were not examined.
- Treat a crash report from a Ryzen 1000 as a suspected hardware fault first:
  compare the address with the nearest instruction, then with the address less
  `0x40`.
- `coredumpctl` naming `trellis_coefn` means only "somewhere in x264's
  assembly".

## Sources

- [Report to the Linux kernel list, July 2017](https://lkml.iu.edu/1707.3/02309.html):
  the `RIP - 0x40` signature, and that turning off SMT makes crashes rarer
  without ending them
- [Ryzen SEGV Battle, Satoru Takeuchi](https://speakerdeck.com/sat/ryzen-segv-battle):
  the same analysis from registers, the workarounds people tried, and mixed
  results from replacement processors
- [x264 source](https://code.videolan.org/videolan/x264), `common/x86/pixel-a.asm`
