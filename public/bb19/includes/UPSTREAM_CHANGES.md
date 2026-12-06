# Changes from stock batari Basic 1.9

This directory is vendored from the real bB 1.9 distribution (see the top
comment in `src/hooks/bb-compiler.js`). Everything here should match stock
bB byte-for-byte *except* the changes tracked below - keeping this list
accurate is what lets any of them be proposed back upstream later without
having to re-diff the whole tree by hand.

## Binary includes (`custom2.bin`, `DPCplus.arm`) were silently corrupted

DPC+ needs two binary (non-ASCII) includes: `DPCplusheader.asm` has an
unconditional `incbin "DPCplus.arm"` followed by an unconditional `incbin
"custom/bin/custom2.bin"` - neither is gated by `ifconst`/`ifnconst`
(confirmed by grepping the whole file), so every `set kernel DPC+` project
pulls both in. `custom2.bin` is a stock placeholder ARM binary that has
shipped with bB since its first commit (see
[batari-Basic/includes/custom/bin](https://github.com/batari-Basic/batari-Basic/tree/master/includes/custom/bin))
and reserves a fixed slot in the DPC+ ROM layout regardless of whether a
project uses custom ARM driver code - it isn't something a project can opt
out of. Getting a real DPC+ build working surfaced two separate,
independent bugs in how this app's whole toolchain handles binary content -
neither had ever been exercised before, since every other kernel this app
supports only includes plain ASCII `.asm`/`.h` files.

**Bug 1 - `includes-manifest.json` excluded `custom/` entirely.**
`public/bb19/includes-manifest.json` (see `src/hooks/bb-compiler.js`) is a
flat `{"includes/<file>": content}` snapshot every WASI compile stage
actually reads from instead of the live files in this directory - it does
not regenerate itself. It previously had zero keys under `custom/`, even
though the real files were on disk at `includes/custom/bin/custom2.bin`
etc., so `custom2.bin`'s `incbin` failed outright with `Unable to open
file`. Fixed by adding all 11 files under `includes/custom/`
(`ARMCOMPILE.txt`, `Makefile`, `bin/custom2.bin`, `bin/main.lst`, `main.c`,
`main.c.last`, `main.i`, `main.s`, `src/custom.S`, `src/custom.boot.lds`,
`src/custom.h`) to the manifest. `UPSTREAM_CHANGES.md` itself is still
excluded from the manifest, as before.

**Bug 2 - binary content was silently mangled by two separate UTF-8
round-trips, both assuming text.** Once `custom2.bin` could be found at
all, the build still failed with DASM reporting `Origin Reverse-indexed` on
the very next `incbin` line - reproducing on every single bank-relocation
attempt (confirmed via a real build reaching "Attempt 64" and giving up),
which was the first clue this had nothing to do with bank assignment. The
manifest's existing `includes/DPCplus.arm` entry turned out to be 5559
characters, when the real file (both this fork's disk copy and the real
upstream
[batari-Basic/includes/DPCplus.arm](https://github.com/batari-Basic/batari-Basic/blob/master/includes/DPCplus.arm))
is 3072 bytes - `DPCplusheader.asm` reserves exactly `$400`-`$1000` (3072
bytes) for this `incbin` before forcing `ORG $1000` right after for
`custom2.bin`, so the oversized entry pushed `ORG` backward, which is
exactly what DASM's `Origin Reverse-indexed` means.

The real cause was two independent, stacked UTF-8 round-trips, each lossy
for the arbitrary (non-UTF-8-valid) bytes a compiled ARM binary contains:
1. This project's compiler hook (`src/hooks/bb-compiler.js`) fetches
   `includes-manifest.json` via `fetch(...).then(r => r.json())` - the
   browser always decodes an HTTP JSON response body as UTF-8, regardless
   of how the file was actually written to disk.
2. `buildTree()` (same file) mounted every include into the in-browser WASI
   filesystem via `new TextEncoder().encode(content)` - re-encoding as
   UTF-8 a second time before DASM/2600basic.wasm ever see the bytes.

Both steps are lossless for plain ASCII (the only kind of include content
that existed before DPC+), which is exactly why this was never caught.
Fixed on both ends: `includes-manifest.json` is now written to disk with
`fs.writeFileSync(path, JSON.stringify(manifest), 'utf8')`, where each
value is a "byte string" (`fs.readFileSync(file, 'latin1')` - one JS char
code 0-255 per original file byte) - so the browser's UTF-8 `fetch().json()`
decode recovers the exact original byte codes. And `buildTree()` now uses a
new `toBytes()` helper (`charCodeAt(i) & 0xFF` per character) instead of
`TextEncoder`, so mounting a file into the WASI filesystem reproduces the
original bytes exactly instead of re-encoding them as UTF-8. Also fixed the
`DPCplus.arm` manifest entry itself to the correct 3072-byte content.

**Not yet addressed:** `isOverflowError` in `src/hooks/rom.js` treats
`origin reverse-indexed` as a retriable bank-overflow shape (true for the
*standard*-kernel bank-1-RORG-overflow case it was written for) - it can't
tell that shape apart from a genuine DPC+-header failure like this one, so
either would burn through every retry attempt identically before surfacing
the real error. Worth revisiting if a DPC+ build ever exhausts retries
again.

## `score_graphics.asm`: DPC+ (`bankswitch == 28`) case added

With the two binary-corruption bugs above fixed, a real DPC+ build got much
further but still failed with `Origin Reverse-indexed`, now inside the
normal bank-1 bankswitch-trampoline code (`start_bank1`), not the header.
Root cause: `score_graphics.asm` forces the score-font table to a hardcoded
address, selected by `if bankswitch == 8/16/32/64` (each a different literal
`ORG`/`RORG` pair) - with no case for DPC+'s `bankswitch = 28` (set by
`statements.c`'s `set kernel DPC+` handler - confirmed in the real upstream
[batari-Basic/statements.c](https://github.com/batari-Basic/batari-Basic/blob/master/statements.c)),
it always fell through to the `else` branch's `ORG $FF9C` - a fixed address
with no relationship to a DPC+ ROM's actual layout, corrupting DASM's
position tracking for everything placed after it (which is why the error
surfaced later, at `start_bank1`, not at this line itself). This matches
real upstream bB 1.9 byte-for-byte, so stock bB likely has this same gap for
any DPC+ project that doesn't override `score_graphics.asm` itself.

Confirmed via `DPCplus_kernel.asm` (`.byte <scoretable` / `.byte
((>scoretable) & $0f) | (((>scoretable) / 2) & $70)`, around line 710) that
DPC+'s score routine reads `scoretable`'s address as a normal assembler
*symbol*, unlike the fixed-address trick 8/16/32/64k bankswitching rely on -
so DPC+ doesn't need a forced address here at all. Fixed by wrapping the
whole `if bankswitch == 8/16/32/64 ... else ORG $FF9C endif` chain in `if
bankswitch != 28 ... endif`, so DPC+ just skips it and lets `scoretable`
land wherever it naturally falls.

Verified end-to-end against a real (minimal) DPC+ project through all four
WASI compile stages: bank 1 now reports a plain, small overflow (concrete
bytes over capacity, not a corrupted/nonsensical address) - the same kind of
"your project doesn't fit yet" signal a Standard-kernel project would give,
not a toolchain bug. Whatever's left at that point is real content-budget
tuning, not an infrastructure fix.

## `std_kernel.asm`: `ball_blank_lines` kernel option

Added in 1195d1f and taken out again in edf910a: see the list by file below.

## Note: `includes-manifest.json` must be regenerated after any edit here

`public/bb19/includes-manifest.json` (one level up from this directory) is
a flat `{"includes/<file>": content}` snapshot that every WASI compile
stage (`preprocess`/`2600basic`/`postprocess`/`dasm.wasm`, see
`src/hooks/bb-compiler.js`) actually reads instead of the live files in
this directory. It does not regenerate itself - it was generated once, in
commit f64a033, and any edit made directly to a file under
`public/bb19/includes/` since then has had no effect on a real build until
the manifest is regenerated to match. To regenerate it, write out every
file directly under this directory (excluding the `custom/` subdirectory
and this file) as `{"includes/<filename>": "<utf8 content>"}`, sorted by
filename, minified (no indentation, matching the existing format).

## `pf_scrolling.asm`: a direction can be left out

The standard kernel's `pfscroll` routine holds the code of all four directions (left, right, up, down; about 400 bytes). Each direction is now wrapped in
`ifnconst pfscroll_noleft` / `pfscroll_noright` / `pfscroll_noup` / `pfscroll_nodown`, so a program that defines the constant leaves that direction out. The
shift of the direction code in A (`lsr` at each step) is kept, so the directions still in the routine decode as before. Without the constants the routine
assembles to the same bytes as stock. The app sets them from the `pfscroll` statements of the generated program (`standardPfscrollFlags` in
`src/generators/bbasic.js`); the manifest was updated to match (only the `includes/pf_scrolling.asm` entry changed).

## Every change to these files, by file (from the git history)

The list below is every change the app made to the include files since they were added (commit f64a033), by file and date, with the commit. Keep it
current: each new change to a file here gets an entry in this list, and its section above when it needs more explanation. Not counted: `includes-manifest.json`, which follows the files.

### `DPCplus_kernel.asm`

- **0de2369** (2026-10-09): Adds the "Show remaining CPU cycles as the score" option (`debugscore`) in `drawscreen`, just before `fufu`. It reads `INTIM`: a value above 128 is time left and sets `scorecolor` to 14, a value below 128 means the code ran over and sets it to 64 (red), as the other kernels do. The count, with bit 7 cleared, is turned into cycles (64 per timer step, added in decimal) and put in `score+1` and `score+2`.

- **65b1e19** (2026-10-11): Adds the Score tab's "5 score digits" switch (`score5digits`) to the score setup after `noscoreloop`. `HMP0` gets `$e0` in place of `$f0`, and `HMP1` gets `$f0` after the `RESP0`/`RESP1` strobes, to move the digits 1 color clock to the right so they look centered. The fetcher pointers `DF0`-`DF5` now use the symbols `SCOREPLACE0`-`SCOREPLACE5`; with the switch on, each place reads the digit to its right and one place reads `SCOREBLANK` (`scoredata+80`, 8 bytes of zeros set at startup), so the leftmost digit is dropped. The comment notes that `LDA #0` can not be used for the blank, because with fast fetch on it reads a data fetcher.

- **8d6adbf** (2026-10-11): Reworks the 5-digit score offsets from 65b1e19. `HMP0` is now `$d0` with the switch on, and `HMP1` is set to `$e0` right after `HMP0`; the later `HMP1` write after the `RESP` strobes is removed. The comment says that the later write would delay the `HMOVE`.

- **f7a557d** (2026-10-18): Changes the start of `scorekernel`. The picture is left partway into its last line, and clearing `PF1`/`PF2` during the score setup cut that line short and drew the rest of it in the score colors. Now, when a score is drawn (no `dpchidescore`, no `noscore`), the code waits for the next line with `WSYNC`, then writes the score row background color from Y to `COLUBK` (only with a minikernel) and clears `PF1` and `PF2` there. With `dpchidescore` or `noscore` set, `PF1`/`PF2` are cleared at the old place, without the extra `WSYNC`.

- **da448db** (2026-10-28): Adds the Score tab's "Add score padding" (`scorepaddinglines`, 0 to 2). At the end of the score loop, before the `rts`, one or two `WSYNC` lines are added, which show the score row background color. To keep the frame length, the overscan timer set at `exit` is lowered by `scorepaddinglines*76/64`.

- **fc0b53f** (2026-11-06): Makes the score bars (`pfscore`) take the color of each score line in `scoreloop`, unless `scorebarflat` is set (then the bars keep `pfscorecolor`). The line color from `DF6DATA`, also written to `COLUP0`/`COLUP1`, is kept in `temp2` and written to `COLUPF` near the end of the line, in place of a `sleep 6`. A `sleep 5` becomes `sleep 2` to pay for the `sta temp2`, so the loop keeps its timing.

- **115a766** (2026-11-06): Adds padding before `scorekernel` so the score loop does not cross a page. A branch that crosses a page takes one cycle more, which draws every score line one cycle late and scrambles the digits. The symbols `SCOREKERNELSTART`, `SCOREKERNELLOOP` and `SCOREKERNELEND` (from `scoreloop` to the new label `scoreloopbpl`) are checked, and when the loop would cross a page, `ds` fills up to the next page before the routine.

- **115a766** (2026-11-06): Reworks the per-line bar color from fc0b53f. The line color is now written straight to `COLUPF` with the digit colors, after the last bar pixels of the line that is ending, so the bars of the next line get that line's color. The `temp2` copy and the end-of-line `lda temp2`/`sta COLUPF` are removed.

- **115a766** (2026-11-06): With score bars, the left bar value (`pfscore1`) is now also written to `PF1` at the end of each line in `scoreloop`, after the right bar's last pixel, in place of the `sleep 6`. This fixes the bar dots (bits 7 and 6, the 4 lives) that lit the first pixels of the left bar on the next line. The `dec temp1` is moved before the `sta PF1`, since the `bpl scoreloop` needs its flags and a store changes none.

- **bd6a92c** (2026-11-09): Adds padding before `kernel_setup` so the sprite positioning loop (`HorPosLoop`, `DivideLoop`) does not cross a page. Its branches take one cycle more across a page, and every sprite was then placed 3 color clocks to the right for each time round. The symbols `KSETUPSTART`, `KSETUPLOOP` and `KSETUPLOOPEND` (the new label `HorPosLoopEnd`, after `bpl HorPosLoop`) are checked, and `ds` fills up to the next page after the `Hmval74` tables when needed.

- **bd6a92c** (2026-11-09): With score bars, `pfscore1` is now written to `PF1` at the end of the line before the first score line. Before, the first line of the left bar lost its first two pixels when the bars use the score line colors, because that moves the loop's write 3 cycles later. To make time, the `DF5` fetcher setup and `temp1 = 7` are done before the `WSYNC` when `pfscore` is set, and a `sleep 9`, `lda pfscore1`, `sta PF1` take their old place before the `HMOVE`; the `RESP` strobes and the `HMOVE` stay at the same cycle.

- **0634f8c** (2026-11-12): Adds PAL timing. When `vblank_time` is above 50 ("set tv pal" sets 58, NTSC 43), `DPC_TV_VBLANK` is 30 and `DPC_TV_OVERSCAN` is 29 (30 with the Text Minikernel, `TextIndex`), and both are 0 otherwise. They are added to the vertical blank timer after `VERTICAL_SYNC` and to the overscan timer at `exit` (also when `scorepaddinglines` is set). The comment says a PAL frame is 50 lines longer, and this keeps the picture in the middle of the screen.

- **688d394** (2026-11-12): Adds `dpccolorprime` to `setloopfrac`, after the priming reads. With color rows of 2 scanlines, the color lists are read every 2 scanlines, and the fraction step held in a byte (255 for 256) made every color come a row late. An extra read before the picture starts the fraction at 255: bit 0 of `dpccolorprime` reads `DF4FRACDATA` (playfield colors) and bit 1 reads `DF6FRACDATA` (background colors).

- **(2026-11-21, the commit after 4021d50)**: Fixes the picture running about 95 lines long now and then (the screen rolls). The kernel loop ended with `ldx INTIM` / `beq exitkernel` on a line that does not reposition a sprite; a line that does (`repo`) does not read the timer. When the timer's 0 fell on a `repo` line the test missed it, and the next read of `INTIM` (the timer was then counting down a cycle at a time from 255) set the timer back to counting by 64, so the loop went on until it reached 0 again. Without `DPC_kernel_options` the test is now `bit TIMINT` / `bmi exitkernel` (the same cycles and bytes): the flag stays set once the timer has passed 0, so the next line that looks ends the loop. The flag is set one count after the timer reads 0, so the kernel timer is started with `KERNEL_LINES-1` there, which keeps the picture the same height. With `DPC_kernel_options` (the collision option, which keeps the timer in X for `temp4`) both stay as they were. Found with Bricks of Olympus: 7 to 20 frames of 3000 were about 357 lines; none after, and the pictures are the same as before frame for frame otherwise.

### `DPCstartup.asm`

- **98efda7** (2026-10-19): In `clearmem`, the `inityloop` that sets `player1y` and up to 224 (hidden) now starts from `dpcspritemax-1` when `dpcspritemax` is set, in place of 8. Only the sprites the kernel draws start hidden. The memory of the other sprites is left free for variables, which start at 0.

### `PXEbB.h`

- **02f1a2a** (2026-11-04): Changes the zero page layout of the sprite positions. `player0x` moves from the start of the variables (`$30`) to just before `player1x`, after `player0xcoll`. The aliases `NewSpriteX` and `NewSpriteY` are removed; `player1x` and `player1y` are now plain `ds 1` bytes. So `player0x` to `player16x` sit in one run of bytes, as do `player0y` to `player16y`.

- **02f1a2a** (2026-11-04): Adds variables for a "Sprites mode". The labels `CEL_BOT_OFFSET_0` and `CEL_BOT_OFFSET_1` now mark `player0height` and `player1height`. The 10-byte `stack_reserved` at the end of zero page is replaced by `SIMPLE_48_START` and `SIMPLE_48_END`, and a new segment `stack_vars` at `$0100` holds `SPRITE_0`/`SPRITE_1`, `CEL_0`/`CEL_1`, `INK_0`/`INK_1` and `CEL_TOP_OFFSET_0`/`CEL_TOP_OFFSET_1` (1 + 16 bytes each). Two `echo` lines print the free zero page and stack RAM. The diff does not show how these are used, apart from the addresses passed in `PXEheader.asm`.

### `PXEfooter.asm`

- **02f1a2a** (2026-11-04): The paddle block moves from `$000a` to `$0008`, and `Paddle2` and `Paddle3` are added after `Paddle0` and `Paddle1`.

- **02f1a2a** (2026-11-04): Adds `write_savedata_0` and `write_savedata_1` after `pfscroll_up`, and ends the file with a newline.

### `PXEheader.asm`

- **02f1a2a** (2026-11-04): Adds entries to the header table after `miniKernelCount`: `save_data0_size`, `save_data1_size`, the addresses of `save_data0_var` and `save_data1_var`, the address of `SPRITE_0`, the address of `___SPRITE_DATA` (or 0, 0 when it is not defined), and the address of `SIMPLE_48_START`.

- **02f1a2a** (2026-11-04): Comment change only in the `PF_MODE` notes: width mode 2 is now described as 8 columns, 256 pixels (64 PF pixels) wide, where it said 10 columns, 320 pixels.

- **02f1a2a** (2026-11-04): The `simple48` byte gets a new label `GFX_MODE`, and its heading reads "Graphics modes". Its comment adds mode 2: no score at the bottom, and the top kernel fills all 188 lines. The note "Only 0 and 1 currently supported" above `PaddleRange0` is removed.

### `pf_scrolling.asm`

- **2ada4d2** (2026-11-08): each direction of `pfscroll` can be left out with `pfscroll_noleft` / `pfscroll_noright` / `pfscroll_noup` / `pfscroll_nodown`. See its section above.

### `startup.asm`

- **2395705** (2026-10-08): After `initscore`, when `scorefonts` is set, `scorefontlow` is set to `<scoretable`. The comment says the primary score font is the one at `scoretable` and the secondary sits right below it.

### `std_kernel.asm`

- **1195d1f** (2026-09-21): Adds the `ball_blank_lines` option in the `no_blank_lines` path after `noreadpaddle`, ahead of the `ifnconst playercolors` branch. In that slot, which stock `no_blank_lines` takes from missile 0, it draws the ball each line (`lda ballheight`, `dcp bally`, `sbc temp4`, `sta ENABL`, the same code as the `lastkernelline` tail) and jumps to `continuekernel2` to skip the `sleep 2`, which pays for the 14 cycles against 12. It is meant to be used with `no_blank_lines` and pfcolors off; missile 0 is still drawn, once per row.

- **1195d1f** (2026-09-21): Whitespace only: a trailing space after `ifnconst playercolors` and a line of spaces after `lastkernelline` are removed.

- **edf910a** (2026-09-24): Removes the `ball_blank_lines` block added in 1195d1f, with its comment and the extra `endif`. This undoes that change; the code is back to the stock `no_blank_lines` slot. The whitespace cleanup from 1195d1f stays.

- **65b1e19** (2026-10-11): Adds the "5 score digits" switch (`score5digits`) to the score setup after `noshakescreen2` and in `beginscore`. `HMP0` gets `$D0` in place of `$E0` and `HMP1` gets `$E0` in place of `$F0`, to move the digits 1 color clock to the right so they look centered. In `beginscore`, the sixth place read `lda (scorepointers+$A),y` is replaced by `lda #0` and `sleep 3` (the same 5 cycles), so that place is blank.

- **bd6a92c** (2026-11-09): With score bars (`pfscore`), the score setup after `noshakescreen2` gets a separate version that writes `pfscore1` to `PF1` at the end of the line before the first score line. Before, the first line of the left bar was not drawn at all, since the setup jumps into that line and the loop writes `PF1` only for the line that follows. To make time, the pointer setup (`temp5` and the high bytes of `scorepointers`) is done before the `WSYNC`, and the `NUSIZ0`/`NUSIZ1`, `VDELP1` and `HMP1` setup is done before the `RESP` strobes; the `RESP` strobes and the `HMOVE` stay at the same cycle. The old setup is kept for games without score bars.

### `std_kernel_vertical_reflect.asm`

- **65b1e19** (2026-10-11): The same "5 score digits" change as in `std_kernel.asm`: `HMP0` `$D0` in place of `$E0` and `HMP1` `$E0` in place of `$F0` after `noshakescreen2`, and in `beginscore` the sixth place read is replaced by `lda #0` and `sleep 3`.

- **bd6a92c** (2026-11-09): The same score bar change as in `std_kernel.asm`: with `pfscore`, a separate score setup after `noshakescreen2` writes `pfscore1` to `PF1` at the end of the line before the first score line, so the first line of the left bar is drawn. The `RESP` strobes and the `HMOVE` stay at the same cycle.

### `std_overscan.asm`

- **2395705** (2026-10-08): In `scorepointerset`, when `scorefonts` is set, both digit pointers add `scorefontlow` in place of `#<scoretable`. This lets the score use the font that `scorefontlow` points to (set in `startup.asm`).

- **65b1e19** (2026-10-11): Adds the "5 score digits" switch (`score5digits`) where the score pointers are set, before `vblk`. Each digit moves one place to the left: `score+2` fills `scorepointers+2` and `+4`, `score+1` fills `+1` and `+3`, and only the low digit of `score` is used, for `scorepointers`. The leftmost digit is dropped and the kernel leaves the sixth place blank, so the five digits sit centered.


## Changes the build makes to the kernel text

Besides the files above, the build changes some kernel and include text in memory before it compiles (the files on disk stay as they are). Each
change is made by the module named, only for the projects that need it:

- `DPCplus_kernel.asm`: the DPC+ sound engine reads the mixed voices into `AUDV0` in the kernel loop's spare 5 cycles (the `sleep 5` after
  `ifnconst DPC_kernel_options`) and quiets it at `exitkernel` (`withDpcPlusAudioHook`, `src/generators/bbasic/dpcplus-audio.js`); the Squish
  score font's shorter score loop (`src/utils/dpc-squish.js`); the score's colors and shading (`src/utils/dpc-score-colors.js`).
- `DPCplusbB.h`: `KERNEL_LINES` (the picture's timer) for no score (`src/utils/dpc-noscore.js`), the Squish score font (`src/utils/dpc-squish.js`) and
  the Text Minikernel's rows (`src/generators/bbasic/text-minikernel-files.js`).
- `score_graphics.asm`: the score fonts (`src/generators/score-fonts.js`, `src/utils/score-font.js`).
- The Text Minikernel's files (`text12a.asm`, `text12b.asm` and the DPC+ text kernel): fonts, line colors, the scroll cursor, the title text color
  (`src/utils/text-font.js`, `src/hooks/rom.js` around `siblingFiles`).

## Score minikernels (added files, no kernel file changed)

`public/bb19/score-minikernel/score33.asm`, `score42.asm` and `score51.asm` are batari's score minikernels (two scores: 3 + 3, 4 + 2 and 5 + 1 digits), from his post
"A few new score kernels" (2008-04-20, https://forums.atariage.com/topic/124520-a-few-new-score-kernels/, `scoreformats.zip`). The files are kept byte for byte as
posted. The standard kernel calls a routine named `minikernel` at the start of the score row when `noscore` is set (`ifconst minikernel` in `std_kernel.asm`, no
change to it); the files define that routine, and are inlined in the kernel's bank for a project that picks a two score layout on the Score tab (`score-layout.js`,
`generateTextMinikernel` in `text-minikernel.js`, `siblingFiles` in `src/hooks/rom.js`). Two things are done to the text in memory, as for the text kernel: the lines that
set the background color of the score row (`sta WSYNC`, `lda backgroundrealcolor` or the chosen color, `sta COLUBK`) are put after the `minikernel` label, because the files
do not set it, and the project's `minikernel` routine for the score row color is not written (the label would be defined twice). The files keep working with the
standard kernel only (DPC+ and PXE draw the score another way, so the setting is off there). `includes-manifest.json` is not affected: no file of `includes/` changed.

## Several score layouts and the one score layout in the minikernels (no file of `includes/` changed)

With more than one score layout in a project (a Set score layout block) the build gives each fetched minikernel file its labels with the layout's name added and puts a
dispatcher named `minikernel` in front of them (`withScoreLayoutLabels`, `scoreLayoutDispatcherAsm` in `src/generators/bbasic/score-layout.js`; `addScoreLayoutFiles` in
`src/hooks/rom.js`). The one score layout is made from `std_kernel.asm` in memory: the lines between `ifnconst noscore` and its `endif`, as a routine named
`minikernel` that ends with `rts` (`scoreNormalMinikernelFrom`). No kernel file is edited.

## `custom/armprog.c`: the Generate terrain function (113) and the set k

`public/bb19/includes/custom/armprog.c` has a new function for the DPC+ coprocessor, number 113, the Generate terrain block drawn in one call (`terrain`, `tplot` and
`tslope`, under `#ifndef NOTERRAIN`). It is the 6502 engine's terrain (`generators/bbasic/pf-draw.js`) written in C step for step, with the engine's names, and makes
the same pixels (checked on the twelve DPC+ terrain projects of `tests/projects/mkterrain.cjs`: the pictures are the same from the frame the 6502 engine is done).
`tools/armprog/build.sh` has a new letter, k, for the set (`-DNOTERRAIN` when it is left out) and a `FROM` setting; the programs with k (`public/bb19/includes/custom/prog`,
512 new files: k, kg, ok, ... ) were built with it (`FROM=512 sh tools/armprog/build.sh`), and the 510 programs without k are the same bytes as before (a build of
them with `-DNOTERRAIN` is identical to the files that were there). `src/generators/bbasic/offset-arm.js` knows the letter (`armProgramKey`, `ensureArmProgram`) and builds the
call (`buildTerrainArmCall`). `includes-manifest.json` is not affected: `armprog.c` and the programs are not in it.

The set k also has function 114, the Playfield gravity block (`pfgravity`: the pixels of an area fall, column by column from the lowest row up; the first and last column and row are in `C_function[1..4]`), called by `buildGravityArmCall` in `generators/bbasic/offset-arm.js`. The set k also has function 115 (`pfgravstep`: one step of the pixels falling over time, a pass of the rows from the bottom up that moves each pixel with a free place under it down one row; it gives back 1 in `C_function[1]` when a pixel moved), called by `buildGravityStepCall`. The 512 programs of the sets with k were built again with them; the others are as they were.

Overhangs of the terrain (function 113, and the same in pf-draw.js for the 6502): where an overhang starts the ground drops under the ledge by the ledge's thickness plus a quarter of the height (held inside the least height), so a void shows under it; where the range has no room it is left out. The set k programs were rebuilt (FROM=512).

Circle (function 96, armprog.c): a radius with bit 7 set is kept round on short rows: C_function[9] is the scale q and a row of distance d is as wide as the circle's row of distance d * q / 256 (called by buildCircleArmCall in offset-arm.js with the tenth byte only when a block asks for it). The padding of the top and bottom (C_function[6], [7]) is a byte each, no longer held to 15 (a high pfres has up to 191 rows); the left and right stay at 15. The 512 programs with c were rebuilt (NEED=4 sh tools/armprog/build.sh; build.sh got the NEED mask).

Terrain overhangs to the left (function 113): where the ground is rising an overhang goes to the left (the ground stays low under a ledge at the height it rises to, which is thicker toward the hill, and rises at the end); the high nibble of over is then its length less 1 (2 or more). The 512 programs with k were rebuilt (NEED=512).

Title kernel: a new file public/bb19/titlescreen/48x2_T_kernel.asm, the two-tone 48x2 graphic on DPC+ (the AtariAge logo way: inverted columns over the playfield and the background, the missiles and the ball as masks; fast fetch from fractional fetchers, the lists copied into the display memory from P1GFX by the DPC+ driver's copy and fill functions). The other title kernel files are unchanged; the standard kernel version is generated (twoToneStdLines in generators/bbasic/titlescreen.js).

Bounce and Find pixel in one call (function 101, armprog.c, added in 6f60872 and logged here now): a Bounce block followed by a Find playfield pixel collided with block of the same object, by its Fire angle, is one coprocessor call: C_function[1..10] as function 100 (bouncepix), then the finder's top line, height and size bits in [11..13]; it gives back the direction, the stage byte, the column and the row in [1..4] (generators/bbasic/sprites.js and background.js, bounceFindArgs). (2026-11-22) Functions 99, 100 and 101 are one function, `pixops`, with one call of findpixel and one of bouncepix: findpixel takes its numbers as arguments (not written to C_function again), bouncepix is not put inline and the size bits give the width by a shift. With function 101 added the program ocpk was 4040 bytes, more than an empty DPC+ bank holds (3915), and Blammo did not build; it is 3896 now. The 512 programs with p were rebuilt (`NEED=8 sh tools/armprog/build.sh`). Bricks played the same for 3000 frames (three joystick seeds) and the fire bounce and wall tests drew the same pictures. `includes-manifest.json` is not affected.

Title kernel 48x2_T_kernel.asm (2026-11-23): the page check before its loop looked at $50 bytes, but the loop is $6D bytes; a loop that started at a page offset of $93 to $AF had its bne cross a page, every row started a cycle later than the one before and the two-tone graphic smeared into noise on its right (the user's report of 2026-11-21; reproduced with a title page of six more space cards). The check is $6D now, and an assembly error stops a build whose loop crosses a page. `includes-manifest.json` is not affected (titlescreen files are not in it).

Terrain overhangs (function 113, armprog.c, 2026-11-23): the top of an overhang's ledge is not flat: it sinks toward the tip, half a pixel for each position from the tip under 6, a pixel more half the time (bit 5 of the terrain's random number), where the ledge stays more than a pixel over the ground under it with its thickness; the same rule as the 6502 steps (_pfd_u3x in generators/bbasic/pf-draw.js). To keep the programs from growing (ocpk is 3896 bytes, the bank holds 3900), byte masks (B) were taken off sums in terrain() that can not pass 255, the two overhang starts share their code, and the ledge's lowest pixel is worked out in one line: the 512 programs with k were rebuilt (`FROM=512 sh tools/armprog/build.sh`), none that fitted before is over 3900 now. DPC+ built with the 6502 terrain steps draws the same pictures as the coprocessor (terrain_dpc_bottom, _over4, _left, _seed7). `includes-manifest.json` is not affected.

Title kernels 48x2_1 to 48x2_8 (2026-11-23), the ball loop (pf48x2_N_ball_loop): the ball can move before every row, not every other one, and change color every row (a single color graphic) or every two rows (a graphic with row colors). The loop is laid out again: the line before the next pass's first row (pf48x2_N_ball_next, the second line of the pass's second row and that line) comes after the pass's second row and ends with a jmp back to the loop, where it was before the loop with a jmp to it from the second row's first line; the cycles of that jmp go to the second row's first line (bmp_48x2_N_ballhm2 into HMBL, with bmp_48x2_N_ballmoves) and to the line before the next pass (bmp_48x2_N_ballc into COLUPF on a graphic with row colors, with bmp_48x2_N_ballcolors). With ballmoves that line ends with an HMOVE (cycle 76) and its ENABL is written on the row's first line in the blank. On a single color graphic with ballcolors bmp_48x2_N_ballc goes into COLUPF on the line before each row (its 10 free cycles there). The top row's color is put in aux4 by the card's setup. The last-row copies are pf48x2_N_ball_lastA before the loop and pf48x2_N_ball_lastB after it, in range of their branches. Without the two constants the lines draw the same as before (sleeps in place of the stores). Checked: ballrows_moves, ballrows_colors and ballrows_rowcolors (a move of 6 before every row; a color a row; the same on a graphic with row colors, a color every two rows) on the standard kernel and DPC+, every ball pixel where and in the color titleFrameBallLines says; ball2, p6_ball2 and the Attract page of Bricks_of_Olympus_0-0-26 draw the same pictures as the build before the new layout (300 to 600 frames). `includes-manifest.json` is not affected.

Title kernels 48x2_1 to 48x2_8 and 48x2_X (2026-11-23, later), more free cycles in the ball loop: a row's third column is no longer read on the line before into scorepointers+2 / +3 (7 cycles a row): both rows of a pass start at cycle 9, not 10, which leaves the time to read it from its table (its fourth column, in Y, is still read on the line before: LDY has no abs,Y). For that the loop's jmp is back at the end of the first line of the pass's second row (to pf48x2_N_ball_next, now before the loop, which falls into it), the copies that end the loop (lastA, lastB) are both after it, the card's setup no longer reads the top row's third column, and draw_bmp_48x2_XB (48x2_X_kernel.asm) sleeps 14, not 15, before its jmp (aux5), so the loop starts at cycle 9. Free cycles: the first line of a pass's first row 9 (was 2), the first line of its second row 6 (was 2; 13 without the moves, was 9); one less at the end of the two lines before a row. Checked: ballrows_moves, _colors, _rowcolors, ball2, p6_ball2, the Attract page of Bricks_of_Olympus_0-0-26 and ballrows_rowcolors built for DPC+ draw the same pictures as the build before (300 to 600 frames), ballrows 0 wrong ball pixels. `includes-manifest.json` is not affected.

Terrain overhangs (function 113, armprog.c, 2026-11-25): no ledge pixel floats away from the ground (found by the new rules of tests/emulator/terraincmp.cjs and tests/emulator/terrarm.cjs: 122 to 192 of the 255 seeds had one with overhangs). (1) A ledge top that the ground under it leaves no room to sink by all of its sink now sinks as far as there is room (to a pixel over the ground with its thickness), where it stayed at the full height before, 2 pixels or more over the sunk ledge next to it. (2) No overhang to the left whose end (where the ground goes up to the ledge) is past the last position: it hung from nothing on the screen. The same in the 6502 steps (_pfd_u3x and _pfd_u3lo in generators/bbasic/pf-draw.js). A test made twice in the "mv" step (t1 of 0 made 1, which the end of the step does too) is taken out, so the program ocpk is 3892 bytes (3896 before; a program alone in a bank has 3899). Terrain without overhangs draws the same pictures as before for every seed (caves too). The 512 programs with k were rebuilt (`NEED=512 sh tools/armprog/build.sh`). `includes-manifest.json` is not affected.

Text Minikernel in pages (text-minikernel/text12a.asm, text12b.asm, text12DPCplus.asm, 2026-11-29 and 30): more than the 256 bytes of messages one byte (TextIndex) reaches. With `textpaged` (and `textfillat`, the place of the fill in a page) the generator writes text_strings as pages of 256 bytes after the kernel files: each page has a blank row at its start, its messages (no message crosses into the next page or the fill) and, at textfillat (193), the fill of row 1 from that page, the new macro TEXTFILLPAGE (63 bytes, an assembly error if it does not end the page). TextDataPtr's high byte is the page of the message shown, written by the generator where the message is chosen (the Show text blocks, the startup, a title text card), and its low byte is textfillat when row 1 starts: row 1 jumps through it (`jmp (TextDataPtr)` in showtextrowfastx), 5 cycles for every page, and TextIndex is the offset in the page. The low byte is put back to textfillat every frame: by the setup in text12a.asm (and the title text kernel) in the standard kernel, at textrowsdone on DPC+; the second row sets it to the start of the page before it reads (text12b.asm, a ldx / stx at gotrow2base; DPC+ already did). The score fade (scorefade) counted in TextDataPtr+1; it counts in TextFadeByte, the low byte in pages (the high byte otherwise, as before). textkernel no longer sets COLUP0 / COLUP1 before the fill (the row's first line sets them before anything shows) and loads X with TextIndex itself (entry showtextrowfastx; on DPC+ showtextrowfast and its tax are gone). On DPC+ (and PXE, the same file), with or without pages, also no `ldy #0` (only the extendedtxt math reads Y), no write of TextDataPtr's low byte before row 1, and COLUBK is set at the start of showtextrowfastx (after the jsr, so the line under the picture keeps its color to its end). This fixes the text of a Title Screen page with a second row there: titletextkernel enters textkernel at cycle 4 of a line, and the fill ended 6 cycles into the row's first line (firstbreak at cycle 6 of the next line), so that text was a line lower than without a second row; it is now where it is without one (the frames keep their 261.7 lines). In the game textkernel starts later in its line and the fill has room (no change there). Checked: firstbreak is reached at the same cycle for every page (standard kernel 58, DPC+ 39 in the game, 64 under a title page); textpage_ tests (mktextpage.cjs: pages 0 to 4, a wrapped second row, Show text with ID, title text cards, the standard kernel and DPC+) draw the same pictures as controls with the same message and no pages; the 24 text projects without pages build the same bytes on the standard kernel and PXE and the same pictures on DPC+ (300 frames); a DPC+ title text card with a second row is a line higher than before and nothing else changes (textpage_dpc_title28_ctl, a copy of Blammo_0-0-1: every frame that differs is the old one moved up a line). `includes-manifest.json` is not affected.

Two score layouts on DPC+ (DPCplus_kernel.asm, 2026-11-30): the 3+3, 4+2 and 5+1 layouts of batari's score minikernels for the standard kernel (score-minikernel/score33.asm, score42.asm, score51.asm, his 2008 AtariAge post "A few new score kernels") drawn by the DPC+ kernel, which has no minikernel slot for the score. With `dpcscorelayout`, before the line of the RESP strobes, fetcher 5 is set up and the layout showing is picked: the one whose mask (`dpcscoremask33`, `dpcscoremask42`, `dpcscoremask51`, `dpcscoremasknormal`) is set in the byte `dpcscoreflags`, else the first (`dpcscorefirst33` ...; none: the one score). Each layout is a separate routine after the score routine's rts (`dpcscore33`, `dpcscore42`, `dpcscore51`, assembled with `dpcscoreuse33` ...), with a guard that keeps its loop in one page as the one score loop has. Each makes the same writes to RESP0/1, HMP0/1, NUSIZ0/1, VDELP0/1 and GRP0/1 as batari's routine, at the same cycles, with the digits from the fetchers (the six places left to right are fetchers 1, 0, 3, 2, 5 and 4) and the numbers loaded with LDX (fast fetch is on); on 4+2 and 5+1 fetcher 4 is set up before the WSYNC too, the line of the strobes having no cycle to spare. The 4+2 and 5+1 routines end at the new label `scorekernelpad` (the score padding lines and the rts); 3+3 starts its clearing on cycle 41 of the last line of digits, and has its padding lines and rts after it, as ending at `scorekernelpad` there made the frame a line longer (263.7 lines). The waits are short in bytes, the kernel's bank having little room: a DEX/BNE loop, JSR to an rts (`dpcsrts`, 12 cycles in 3 bytes) and PHP with PLP (7 cycles in 2 bytes; the flags come back). Without the one score among the layouts (`dpcscorenonormal`) its setup, loop and clearing are left out, and its page guard too (it measures labels that are then not there; with it the ROM came out 6667 bytes long). Checked with tests/emulator/linewrites.cjs (now with MORE=1 and VALUES=1 for the RESP, HMP, NUSIZ, VDEL and PF1 writes and the values): from the line of the strobes to the clearing, the writes of each layout on DPC+ are those of batari's on the standard kernel (register, value and color clock; the strobes' values and the GRP0 write that only moves the delayed graphics aside), and tests/emulator/scorerows.cjs gives the same score pixels on both kernels for every two score project of mkscore.cjs (score_layout_, _bars_, _blocks_, _multi_, _font_ and _value_; the frames 262.7 lines with tests/emulator/rollcheck.cjs), and the ones that switch to the one score draw what the DPC+ one score draws (mkscore.cjs, which now makes each score project also for DPC+, _dpc). `includes-manifest.json` updated (its entry for DPCplus_kernel.asm, with CRLF line ends as the others).

Score bars line for the two score layouts on DPC+ (DPCplus_kernel.asm, 2026-12-01): the layouts' loops have no time for the PF1 writes of the score bars and lives (pfscore1, pfscore2), so with `scorebarlines` (set by the generator only with score bar blocks and a two score layout in the ROM: the Score tab's "Score bars line", 2, 4 or 8) a new routine, `dpcscorebars`, draws them on separate lines below the scores: a blank line, then `scorebarlines` lines with pfscore1 in PF1 by cycle 6 (9 after the first line) and pfscore2 at cycle 52 (55), where the one score's loop writes them; its 40 cycle wait is a Y loop and two NOPs (7 bytes, not the 20 of SLEEP, as the kernel bank is full with several layouts; Y is free after the score). The 3+3 routine ends its last line of digits and calls it; the 4+2 and 5+1 call it on the line after (where they clear) and end one more blank line after it (the 3+3's digits end a line later), so every layout adds `scorebarlines`+2 lines; the one score layout, in a ROM with these, draws as many blank lines (`scorebarblank`), so the frame is as long whatever layout shows. The overscan timer at `exit` is lowered by those lines with the padding lines (`SCOREBARCYCLES`), in counts of 64 cycles, so the timer runs out a little earlier or later in its line than before: NTSC rounds down (up to 60 cycles later keeps the frame's length, 16 earlier does not); PAL, whose longer timer runs out at another point of the line, keeps it within 32 cycles either way (48 does not), so it rounds up when rounding down is more than 32 cycles late. Measured with every height and padding (4 to 12 lines added): 262.7 lines (NTSC) and 311.6 (PAL) every frame, as the one score. Without `scorebarlines` the kernel assembles to the same bytes as before (score_layout_33, score_layout_33_dpc, score_layout_42_dpc, score_one_a_dpc, score_dpc checked). Checked on score_bars_33/42/51_dpc and score_one_d_dpc: 262.7 lines every frame (as the one score), the bars one blank line under the digits. The standard kernel's layouts get the same line from the generator (withScoreBarLines in generators/bbasic/score-layout.js, the right bar at cycle 44 / 47 as std_kernel.asm's loop2 writes it), put into batari's files when they are read, so score-minikernel/*.asm are unchanged; on standard the overscan timer is set before the minikernel and the lines come out of the game's time.

Title kernels 48x2_1 to 48x2_8 and 48x2_X (2026-12-06), the ball's code smaller, measured and shared: the copies that end the ball loop (pf48x2_N_ball_lastA and _lastB) drew the same line but for the byte of the fourth column (scorepointers, scorepointers+1); lastA now copies scorepointers into scorepointers+1 and jumps to lastB's line (pf48x2_N_ball_lastline) in the 13 cycles lastB sleeps after its WSYNC, so the line is drawn at the same cycles (about 29 bytes less). pf48x2_N_ball_end's jmp, which nothing jumped to, is out (3 bytes); the label marks the end of the loop. The card's ball setup works out the top row's index once, into aux2 before draw_bmp_48x2_XB_place (position48 and that routine leave aux2 as it is), and reads it back with ldy aux2 (1 byte less, 6 with a frame index); it is between the labels pf48x2_N_ball_setup and pf48x2_N_ball_setup_end. The app reads the setup and the loop (pf48x2_N_ball_next to _ball_end) from the symbol table for the bytes beside the graphic's ID. A graphic whose pictures, row colors and ball tables are those of an earlier graphic with the ball has bmp_48x2_N_ballshared and bmp_48x2_N_ballloop (that graphic's pf48x2_M_ball_loop): its setup puts that address in aux5 and its copy has no loop (the generator makes its tables other names for the earlier ones). The ball's code of a graphic is now 302 to 312 bytes (it was about 339), 45 to 51 for a graphic that shares a loop. 48x2_X_kernel.asm: a comment only. Checked: ball2 to ball5, ballrows_colors, _moves and _rowcolors (standard and DPC+), p6_ball2 and p6_ball3 (DPC+) draw the same 600 frames as the build before (framecmp, NORNG=1); the PXE builds are the same bytes (PXE has no title kernel); Bricks_of_Olympus_0-0-27 builds the same bytes with the old kernels. A page with the ball logo twice (ballshare, standard and DPC+, the copy using the first's loop): every ball pixel of both where titleFrameBallLines puts it (ballrows.cjs), 261.7 lines a frame. `includes-manifest.json` is not affected (titlescreen files are not in it).
