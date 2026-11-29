# Music sequencer redesign: patterns on several channels

Draft, started 2026-11-28. Asked: "update music sequencer to allow multiple channels, in addition to setting channel per-instrument. For standard there
should only be 2 tia channels. for dpc+ include all channels, both arm and available tia channels. for pxe, tell me how many channels it can support."

Decided 2026-11-28 (the user's answers):
- Only the Sequencer section changes; the piano roll stays as it is.
- Patterns are placed in the sequencer as now, but on several channels at once instead of only one after another, like the Playlist in
  FL Studio.
- A note placed where its row's channel is busy is refused, as now.
- DPC+ with DPC+ sound off has 2 channels.
- One lane per channel (2 on standard and PXE, 4 on DPC+).
- A clip plays its rows on the lane's channel, except rows whose Channel dropdown is set to a fixed channel.
- A clip can start on any step.

## Channels per kernel

| Kernel | Lanes | Where they play |
| --- | --- | --- |
| Standard | 2 | TIA channels 0 and 1 |
| DPC+ (DPC+ sound on, the default) | 4 | the music chip's 3 voices (the app's channels 0, 2 and 3, mixed into the TIA's AUDV0 every scanline) and TIA channel 1 |
| DPC+ with DPC+ sound off (Options) | 2 | TIA channels 0 and 1 |
| PXE | 2 | TIA channels 0 and 1 (the PXE driver passes AUDC / AUDF / AUDV 0 and 1 to the TIA and has no music chip; more needs a driver change, which is a kernel change) |

The AtariVox is not a channel: a voice row is spoken by the AtariVox, and a music channel only keeps the time of its notes.

## How it works now

- A song has patterns and a sequence. A pattern has a length, a tempo and instrument rows (tracks) `{id, soundEffectId, channel, notes}`;
  each row's channel is set with its Channel dropdown.
- The sequence (`song.sequence`) is a list of groups `{id, patternId, count}`, shown as chips in one row in the Sequencer section
  (`src/views/MusicEditor.vue`): drag to reorder, drag the right edge to repeat a pattern up to 16 times, click to edit the pattern, x to remove.
  Patterns play one after another, every channel together.
- The group's `id` is its position, which the "When sequence chip [ID] has finished playing" block names (and "When any sequence chip has finished playing" runs for every group).
- In the ROM (`src/generators/bbasic/music.js`) each pattern is stored once per channel as pages, and the song is a table per channel of
  start pages and repeat counts (`sequenceStartPage[channel]`, `sequenceRepeatPacked`). Each channel already has a separate index, timer and
  sequence position (`musicCh<n>Index`, `musicCh<n>Timer`, `musicSeqPosVarName(channel)`); they stay in step only because every channel
  walks the same list.

## Proposed design

### The playlist

- The Sequencer section becomes a grid: one lane per channel the kernel has (2 or 4), labelled like the Channel dropdown (Ch0, Ch1; on DPC+
  Ch0 voice 1, 2, 3 and Ch1 (TIA)), and a time ruler in steps of the song's tempo.
- A pattern is placed as a clip on a lane, starting on any step; its width is how long it plays: its length, at the song's tempo or, with
  "Use this pattern's tempo" ticked, at its tempo (drawn wider or narrower to match). Clips on one lane do not overlap; clips on
  different lanes can play at the same time.
- As now: drag to move (along the lane or to another lane), drag the right edge to repeat, click to edit the pattern, x to remove, Add
  pattern. A gap on a lane is silence on that channel.
- The playhead runs across every lane; the clip playing on each lane is highlighted (as `isSequenceGroupPlaying` does now).
- The song ends when the last clip on any lane ends; the song's loop goes back to the start of every lane together.

### What a clip plays

Decided: a clip plays the pattern's rows on the channel of its lane, except rows whose Channel dropdown
is set to a fixed channel, which keep it. The row's Channel dropdown gets an "Any (lane)" choice, the default for new rows, so
"setting channel per-instrument" stays possible. A clip whose fixed channel rows clash with a clip on another lane at the same time is
marked, as the piano roll marks a busy channel.

### Saved projects

- `song.sequence` stays for old projects: on load it becomes clips on lane Ch0 one after another, with every row keeping its channel, so
  the song plays the same.
- New field: `song.clips` `[{id, lane, patternId, start, count}]` (start in steps). Sequence chip ids for the "When sequence chip [ID] has finished
  playing" block become clip ids, with the block's choices listing the clips by lane and start.

### ROM

- Each lane is a separate table: per channel, the pages of its clips in time order with a rest entry for each gap (a rest page of n steps, or
  the existing rest record with a long duration). The pattern pages are still stored once per channel and shared by every clip of the
  same pattern on that channel.
- A clip whose rows play on another channel (a fixed channel row) adds that row's notes to that channel's table at the clip's time.
- Repeat counts stay per entry (`sequenceRepeatPacked`). The song ends, and loops, when every channel has reached the end of its table:
  the end of each channel's table is padded with a rest to the song's length so they stay in step when the song loops.
- Tempo: the build already turns each pattern's steps into frames at the tempo it plays at (`framesPerUnit` in `flattenPatternEvents`), so a
  clip with its tempo ticked works on its lane. Clip starts and gaps are worked out in frames from the start of the song (song tempo steps
  times the song's frames per step), so rounding does not let the lanes drift apart.
- What does not change: the note stream format, the instruments, the sound effect blocks taking a channel and giving it back.
- One player for every channel (item 1 of the music code review, 2026-11-28, folded in here): today each channel has a copy of the player
  in `generateMusicChecks` (about 300 to 400 bytes a channel after the review's changes), because each channel's variables (index, timer,
  page, instrument, sequence position, repeat, arpeggio, envelope, sound effect hold, resume start; about 15) are placed one by one by the
  allocator. With the playlist each channel walks a table of its lane anyway, so the player is written once, indexed by the channel (X):
  - the channels' variables as arrays side by side (a block reserved for them, as the score or text variables are), so `lda index,x`;
  - the TIA's registers by `sta AUDV0,x` (AUDC0/1, AUDF0/1, AUDV0/1 are side by side); the DPC+ chip's voices through their
    variables (dpcAudc/dpcAudv side by side too) and the NOTE registers by a small table or a branch;
  - each channel's tables (pages, lane table) through a pointer in zero page set from a table of addresses by the channel and the page
    (`lda (ptr),y`), in place of a table name in the code;
  - the per-frame test (nothing to do until the timer runs out) stays short for each channel; the fetch is the shared code.
  Saves about 350 bytes on standard (2 channels) and about 1000 on DPC+ (4). To check: the cycles of a fetch with the indexing and the
  pointer (a few more a byte read), Superchip (read and write names of the arrays), DPC+ variables in the display memory (the arrays
  must stay in RAM), and PXE.

#### The block of variables (asked 2026-11-29: "do the allocator change ... each channel should use as few variables as possible. bitpack them.")

- The allocator (init in `src/generators/bbasic.js`) places each variable by itself: a letter (`a` to `z`, side by side at $D4 to $ED on
  standard), a byte of the var pool (`var0` to `var47` on DPC+ and PXE; with Superchip `var12` to `var47` on standard, side by side too), a
  freed sprite byte (DPC+, not side by side), or the display memory (DPC+). After it has placed them, several steps move some: the first
  letter variables to the freed sprite bytes, variables that do not fit to the display memory (swapping pool entries), title variables onto
  gameplay ones. With the Text Minikernel `b` is not given out, so the letters have a gap.
- A block: `reserveDevVarBlock(name, size)` reserves `name0` to `name<size-1>`, kept out of the display memory. As the last step of the
  placing, the block is taken out of wherever its names went and put at the start of the var pool (DPC+, PXE, Superchip) or in the
  letters where there is no gap; what it pushes out of the pool goes to the letters, so the counts stay the same. A check after it: the
  names' addresses are side by side, or the build stops with an error naming the block.
- The channels' bytes, as few as the songs need: for each channel its index (a byte: a page has up to 255), its timer (a byte: up to 223
  frames) and its instrument (a byte: up to 222 lines), and one or two bytes of fields packed by the bits they need in this project (the
  page: up to 16; the list position: up to the longest list; the repeats left: up to 15), worked out from the songs when the ROM is made.
  The player reads a packed field with the same mask and shift for every channel (`lda block+n,x`, `and #mask`, `lsr`s).

### Preview

- `src/utils/music-playback.js` plays the clips by time across lanes (today it plays the sequence one pattern after another).
- Mute / solo per lane.

### Kernel switch

Lanes the new kernel does not have (DPC+ voices 2 and 3 when leaving DPC+, or DPC+ sound turned off) are listed, with a choice of a lane
to move their clips to, instead of their notes folding into channel 0.

## Phases

1. Data: `song.clips`, the conversion of `song.sequence`, the "Any (lane)" row channel. Generator: a table per channel with rests, the song
   end and loop by the longest lane, and the one player for every channel (see ROM). Tests: old songs build the same ROM as before; a song with clips on two lanes at once builds on standard
   and DPC+ (4 lanes) and plays both channels together (emulator audio registers); the two When sequence chip has finished playing blocks;
   tests/projects/music_std, music_dpc, music_pxe (tests/projects/mkmusic.cjs) sound the same as before (tests/emulator/audiotrace.cjs and
   audiocmp.cjs), with the player's size and cycles (musicranges.cjs, RANGES) against the figures in PLAN.txt.
2. Sequencer grid: lanes, ruler, clips, move between lanes, repeat, remove, add, playhead.
3. Preview by clips, mute / solo, the kernel switch check.
4. Wiki: the Music page and its images.

## Open questions

None for now.
