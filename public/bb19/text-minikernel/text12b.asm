 ; vcs-game-maker: row 1 is filled straight from the message table (showtextrowfast below), which starts the text sooner, with the
 ; score hidden and with 5 score digits (whose sprites need a separate line to move back, see text12a.asm). Said here, before the
 ; first use: this file comes first in the program, and a symbol defined further on would make the assembler's passes disagree.
; vcs-game-maker: the fine horizontal motion (HMP0/HMP1) that puts the text, and the 5 score digits above it, in the middle of the
; playfield. With 5 score digits all of them are a further 6 clocks to the left (the middle of the playfield is x=79.5).
 ifconst score5digits
TEXTHMP0 = $30
TEXTHMP1 = $40
  ifconst scorefade
DIGITHMP0 = $B0
DIGITHMP1 = $C0
  else
DIGITHMP0 = $E0
DIGITHMP1 = $F0
  endif
 else
; vcs-game-maker: 5 clocks further left than the stock values ($D0/$E0 and $90/$A0), which drew the digits and the text from x 62 to 108 (center 85)
; instead of the middle of the picture (measured with a 12 letter message and 6 digits on the emulator).
TEXTHMP0 = $20
TEXTHMP1 = $30
DIGITHMP0 = $E0
DIGITHMP1 = $F0
 endif
textfastrow1 = 1

    ifconst bs_mask
        ifconst FASTFETCH ; using DPC+
KERNELBANK = 1
        else
KERNELBANK = (bs_mask + 1)
        endif
    endif


textkernel
    ; vcs-game-maker: with the text in pages (textpaged) the fill of row 1 picks the page (see showtextrowfast), which takes cycles the
    ; line before the row's first line does not have: the sprites' colors are not set here (the row's first line sets them before it
    ; shows anything) and X is loaded with the offset directly, 11 cycles fewer.
    ifconst textpaged
    ldx TextIndex
    jsr showtextrowfastx
    else
	lda TextColor
	sta COLUP0
	sta COLUP1
    ifconst extendedtxt
        lda temp1
    else
        lda TextIndex
    endif
    ; vcs-game-maker: with the score hidden row 1 starts without the pointer set up (see showtextrowfast); also with 5 score digits.
    ifconst textfastrow1
    jsr showtextrowfast
    else
    jsr showtextrow
    endif
    endif

    ; "textkernel2ndrow" is unrelated to the real bB "extendedtxt" const
    ; (text12a.asm's own pointer-math option, unused by this app - see
    ; generators/bbasic.js) - named apart from it on purpose so the two are
    ; never confused with each other.
    ifconst textkernel2ndrow
        ; drawtextrow's own last scanline (called from inside showtextrow
        ; below) ends with GRP0/GRP1 still holding row 1's final glyph
        ; columns (VDELP0/1 stay armed the whole time, and nothing clears
        ; them until "textrowsdone" below) - between showtextrow's own rts
        ; and its next jsr's first "sta WSYNC", that leftover shape rides
        ; along into the next scanline and shows as a sliver of row 1
        ; smeared into the top of row 2. Blanked the same 3-write way
        ; "textrowsdone" already does (the double GRP0 write flushes
        ; VDELP's old-value latch too, not just the top write) before row 2
        ; starts drawing.
        lda #0
        sta GRP0
        sta GRP1
        sta GRP0
        ; Row 2 is ALWAYS drawn here, every frame, regardless of whether the
        ; message currently shown actually wraps - deliberately NOT skipped
        ; at runtime. An earlier attempt skipped this whole jsr whenever
        ; TextRow2Active was clear (cheaper on paper - no extra scanlines
        ; for a project's many non-wrapping messages), but that made the
        ; TOTAL number of scanlines in the frame depend on a runtime flag -
        ; confirmed as a real, visible bug (rendered frame rolling/tearing,
        ; Javatari's own TV-format auto-detection failing outright). The
        ; standard kernel's NTSC timing has no way to be 13 scanlines
        ; shorter on some frames than others - it needs the exact same
        ; total every time, so row 2's own cost has to be unconditional
        ; whenever this feature is compiled in at all, even for a message
        ; that doesn't use it.
        ;
        ; Whether THIS message wraps to a second line is only known at
        ; runtime (a project can freely mix wrapping and non-wrapping
        ; messages) - TextRow2Active is written by every "Show text" code
        ; path (see generators/bbasic/text-minikernel.js), 0 unless the
        ; message just pointed at by TextIndex is one with "Wrap to line 2"
        ; on. When it's clear, row 2 reads from offset 0 instead of
        ; TextIndex+12 - the reserved blank guard row (see
        ; namedMessagePosition's own comment in generators/bbasic/
        ; text-minikernel.js), always valid and always 12 blank glyphs -
        ; rather than skipping the read entirely: same fill+draw code, same
        ; cost, just showing blank instead of a completely unrelated
        ; message's own opening bytes (whatever happens to sit at
        ; TextIndex+12 when that Index doesn't actually own a second row).
        lda TextRow2Active
        bne userealrow2
        lda #0
        jmp gotrow2base
userealrow2
        ifconst extendedtxt
            lda temp1
        else
            lda TextIndex
        endif
        clc
        adc #12
gotrow2base
        ; vcs-game-maker: with the text in pages (textpaged) the low byte of the pointer is the place of row 1's fill (see showtextrowfastx):
        ; row 2 reads through it from the start of the page.
        ifconst textpaged
        ldx #<text_strings
        stx TextDataPtr
        endif
        ; vcs-game-maker row2-color hook - utils/text-font.js's own
        ; buildTextRow2ColorOverride splices a "pha/lda <resolved var>/sta
        ; COLUP0/sta COLUP1/pla" sequence right after this comment when row
        ; 2 is actually used (never touched otherwise). Row 2's own color is
        ; a real dev var (settable via the "Text: set row 2 color" block),
        ; not a compile-time const like textbkcolor - its real resolved name
        ; isn't known when this vendored file is written, so it can't be
        ; hardcoded here the way TextColor/TextIndex/TextRow2Active are (see
        ; hooks/rom.js). A holds row 2's own base offset into text_strings
        ; on entry here (from either path above) - showtextrow needs it
        ; untouched, so the spliced code saves/restores it around the color
        ; set rather than clobbering it (an earlier version did just that,
        ; corrupting row 2's own offset and reading garbage bytes from
        ; wherever that clobbered value pointed instead - visibly, scrambled
        ; row 2 text).
        jsr showtextrow
    endif
    jmp textrowsdone

; Fills scorepointers from (TextDataPtr),y for 12 bytes, starting at this
; row's own base offset within text_strings (A, on entry - TextIndex for
; row 1, TextIndex+12 for row 2, or 0 for an inactive row 2 - see
; "textkernel2ndrow" above) and reading downward from base+11 to base, then
; draws the row. A tail call (not a nested jsr) into drawtextrow below -
; its own rts returns straight to showtextrow's caller.
;
; Unrolled (originally a dey/dex/bpl loop) - vcs-game-maker: this runs with
; no WSYNC of its own between row 1's own drawing and row 2's (see
; "textkernel2ndrow" in textkernel above), so its own cost IS the visible
; gap between the two text rows. The loop form cost ~192 cycles here every
; time a row is filled; this unrolled form costs ~118 - close enough to one
; scanline's worth (~76 cycles) less that row 2 now starts one scanline
; earlier. Row 1's own call site has slack before its first WSYNC (nothing
; upstream of it overflows a scanline boundary the loop form didn't already
; fit inside), so only row 2's start position actually moves - larger in
; ROM bytes than the loop form, but this file has no per-project runtime
; state to preserve here, so that's a fixed, one-time cost.
; vcs-game-maker: the same fill as showtextrow, from the message table itself (absolute indexed by X, 4 cycles a byte instead of
; the 10 of the pointer and Y it takes below, and no pointer to set up first). Row 1 uses it when the score is hidden, to start
; the text sooner. A is the row's base offset in text_strings, as for showtextrow.
    ifconst textfastrow1
showtextrowfast
    tax
showtextrowfastx
    ; vcs-game-maker: with the text in pages (textpaged: more than the 256 bytes of messages one byte reaches) the row is read by the fill at
    ; the end of the message's page (TEXTFILLPAGE below): TextDataPtr is the page's address (its high byte set where the message is chosen) with
    ; textfillat as its low byte at this point, so the jump takes 5 cycles for every page.
    ifconst textpaged
    jmp (TextDataPtr)
    else
    lda text_strings+11,x
    sta scorepointers+11
    lda text_strings+10,x
    sta scorepointers+10
    lda text_strings+9,x
    sta scorepointers+9
    lda text_strings+8,x
    sta scorepointers+8
    lda text_strings+7,x
    sta scorepointers+7
    lda text_strings+6,x
    sta scorepointers+6
    lda text_strings+5,x
    sta scorepointers+5
    lda text_strings+4,x
    sta scorepointers+4
    lda text_strings+3,x
    sta scorepointers+3
    lda text_strings+2,x
    sta scorepointers+2
    lda text_strings+1,x
    sta scorepointers+1
    lda text_strings+0,x
    sta scorepointers+0
    jmp drawtextrow
    endif
    ifconst textpaged
    ; vcs-game-maker: with the text in pages (textpaged) each page of text_strings ends with the fill of row 1 from that page, this macro, at
    ; textfillat (the generator writes the table, see generateTextMinikernel in generators/bbasic/text-minikernel.js); the fill is 63 bytes
    ; and ends the page.
    MAC TEXTFILLPAGE
    lda text_strings+256*[{1}]+11,x
    sta scorepointers+11
    lda text_strings+256*[{1}]+10,x
    sta scorepointers+10
    lda text_strings+256*[{1}]+9,x
    sta scorepointers+9
    lda text_strings+256*[{1}]+8,x
    sta scorepointers+8
    lda text_strings+256*[{1}]+7,x
    sta scorepointers+7
    lda text_strings+256*[{1}]+6,x
    sta scorepointers+6
    lda text_strings+256*[{1}]+5,x
    sta scorepointers+5
    lda text_strings+256*[{1}]+4,x
    sta scorepointers+4
    lda text_strings+256*[{1}]+3,x
    sta scorepointers+3
    lda text_strings+256*[{1}]+2,x
    sta scorepointers+2
    lda text_strings+256*[{1}]+1,x
    sta scorepointers+1
    lda text_strings+256*[{1}]+0,x
    sta scorepointers+0
    jmp drawtextrow
    if <. != 0
    echo "The fill of row 1 of text page", {1}, "does not end its page"
    err
    endif
    ENDM
    endif
    endif

showtextrow
    clc
    adc #11
    tay
    lda (TextDataPtr),y
    sta scorepointers+11
    dey
    lda (TextDataPtr),y
    sta scorepointers+10
    dey
    lda (TextDataPtr),y
    sta scorepointers+9
    dey
    lda (TextDataPtr),y
    sta scorepointers+8
    dey
    lda (TextDataPtr),y
    sta scorepointers+7
    dey
    lda (TextDataPtr),y
    sta scorepointers+6
    dey
    lda (TextDataPtr),y
    sta scorepointers+5
    dey
    lda (TextDataPtr),y
    sta scorepointers+4
    dey
    lda (TextDataPtr),y
    sta scorepointers+3
    dey
    lda (TextDataPtr),y
    sta scorepointers+2
    dey
    lda (TextDataPtr),y
    sta scorepointers+1
    dey
    lda (TextDataPtr),y
    sta scorepointers+0
    jmp drawtextrow

; One row's own cycle-exact 5-line (10-scanline) draw, reading whatever
; the 12 bytes in "scorepointers" currently hold - unchanged from its
; original inline form, just wrapped in a jsr/rts (reached via
; showtextrow's own tail call above) so a second row (see
; "textkernel2ndrow" above) can reuse it instead of duplicating it.
drawtextrow
    ldx scorepointers+0
    lda left_text,x
    ldx scorepointers+1
    ora right_text,x
	ldy #0

firstbreak
    ; Text line 1 / 5
 
    ;line 1
    sta WSYNC               ; 3     (0)
    ldy #textbkcolor        ; 2     (2)
    sty COLUP0              ; 3     (5)
    sty COLUP1              ; 3     (8)
    sta GRP0                ; 3     (11)

    ldx scorepointers+2     ; 3     (14)
    lda left_text,x         ; 4     (18)
    ldx scorepointers+3     ; 3     (21)
    ora right_text,x        ; 4     (25*)
    sta GRP1                ; 3     (28)
    
    ldx scorepointers+4     ; 3     (31)
    lda left_text,x         ; 4     (35)
    ldx scorepointers+5     ; 3     (38)
    ora right_text,x        ; 4     (42)
    sta GRP0                ; 3     (45)
    
    ldx scorepointers+6     ; 3     (48) 3 in A
    lda left_text,x         ; 4     (52)
    ldx scorepointers+7     ; 3     (55)
    ora right_text,x        ; 4     (59)
    
    ldy TextColor           ; 3     (62)
    sty COLUP1              ; 3     (65)
    
    ;line 2
    sta WSYNC               ; 3     (0)
    sty COLUP0              ; 3     (3)
    tay                     ; 2     (5) 3 in Y

    ldx scorepointers+8     ; 3     (8) 4
    lda left_text,x         ; 4     (12)
    ldx scorepointers+9     ; 3     (15)
    ora right_text,x        ; 4     (19)
    sta B                   ; 3     (22)

    ldx scorepointers+10    ; 3     (25*) 5 in A
    lda left_text,x         ; 4     (29)
    ldx scorepointers+11    ; 3     (32)
    ora right_text,x        ; 4     (36)

    ldx B                   ; 3     (39) 4 in X
    ; vcs-game-maker: was "ifnconst noscoretxt: sleep 5 else: sleep 2" -
    ; that asymmetry left this build 3 cycles short here relative to the
    ; score-shown build, with nothing anywhere else in this file compensating
    ; for it (unlike text12a.asm's own minikernel entry, which DOES need a
    ; matching correction - see its own "sleep 3" comment) - this shifted
    ; THIS scanline's own GRP0/GRP1 writes 9 color clocks earlier than
    ; intended, confirmed as the real cause of a reported "text looks
    ; garbled only when scrolling with the score hidden" bug (spacing was
    ; already correct - this corrupts the glyph BITS within an otherwise
    ; correctly positioned character cell, not its position, so it only
    ; became obvious once scrolling swept through enough different
    ; characters to make it visible). Unconditional now - both builds use
    ; the same cycle count here, same as every other non-noscoretxt-gated
    ; instruction in this file already does.
    ; vcs-game-maker: with 5 score digits the text stands 6 clocks (2 cycles) further to the left (see TEXTHMP0 above), so the
    ; four writes that draw it come 2 cycles sooner.
    ; (6 score digits as well: the text was moved 5 clocks to the left to center it, see TEXTHMP0 above, and the writes come
    ; 2 cycles sooner with it. With 5 cycles here the letters at places 5, 7, 9 and 11 were drawn wrong: HELLO WORLD! showed as
    ; HELLD UOOLW!)
    sleep 3                 ; 5     (44)
    sty GRP1                ; 3     (49) 3 -> [GRP1] ; 2 -> GRP0
    stx GRP0                ; 3     (52) 4 -> [GRP0] ; 3 -> GRP1
    sta GRP1                ; 3     (55) 5 -> [GRP1] ; 4 -> GRP0
    sta GRP0                ; 3     (58) 5 -> GRP1

    ldy #2                  ; 2     (60)
    ldx scorepointers+0     ; 3     (63)
    lda left_text+1,x       ; 4     (67)
    ldx scorepointers+1     ; 3     (70)
    ora right_text+1,x      ; 4     (74)
;    sleep 4
    
    ; Text line 2 / 5
endl1 
    ;line 1
    sta WSYNC               ; 3     (0)
    ldy #textbkcolor        ; 2     (2)
    sty COLUP0              ; 3     (5)
    sty COLUP1              ; 3     (8)
    sta GRP0                ; 3     (11)

    ldx scorepointers+2     ; 3     (9)
    lda left_text+1,x         ; 4     (13)
    ldx scorepointers+3     ; 3     (16)
    ora right_text+1,x        ; 4     (20)
    sta GRP1                ; 3     (23*)
    
    ldx scorepointers+4     ; 3     (26)
    lda left_text+1,x         ; 4     (30)
    ldx scorepointers+5     ; 3     (33)
    ora right_text+1,x        ; 4     (37)
    sta GRP0                ; 3     (40)
    
    ldx scorepointers+6     ; 3     (43) 3 in A
    lda left_text+1,x         ; 4     (47)
    ldx scorepointers+7     ; 3     (50)
    ora right_text+1,x        ; 4     (54)
    
    ldy TextColor           ; 2     (56)
    sty COLUP1              ; 3     (59)
    
    ;line 2
    sta WSYNC               ; 3     (0)
    sty COLUP0              ; 3     (3)
    tay                     ; 2     (5) 3 in Y

    ldx scorepointers+8     ; 3     (8) 4
    lda left_text+1,x         ; 4     (12)
    ldx scorepointers+9     ; 3     (15)
    ora right_text+1,x        ; 4     (19)
    sta B                   ; 3     (22)

    ldx scorepointers+10    ; 3     (25*) 5 in A
    lda left_text+1,x         ; 4     (29)
    ldx scorepointers+11    ; 3     (32)
    ora right_text+1,x        ; 4     (36)

    ldx B                   ; 3     (39) 4 in X
    ; vcs-game-maker: see the identical comment on this file's first
    ; occurrence of this pattern (right after "ora right_text,x").
    ; vcs-game-maker: with 5 score digits the text stands 6 clocks (2 cycles) further to the left (see TEXTHMP0 above), so the
    ; four writes that draw it come 2 cycles sooner.
    ; (6 score digits as well: the text was moved 5 clocks to the left to center it, see TEXTHMP0 above, and the writes come
    ; 2 cycles sooner with it. With 5 cycles here the letters at places 5, 7, 9 and 11 were drawn wrong: HELLO WORLD! showed as
    ; HELLD UOOLW!)
    sleep 3                 ; 5     (44)
    sty GRP1                ; 3     (49) 3 -> [GRP1] ; 2 -> GRP0
    stx GRP0                ; 3     (52) 4 -> [GRP0] ; 3 -> GRP1
    sta GRP1                ; 3     (55) 5 -> [GRP1] ; 4 -> GRP0
    sta GRP0                ; 3     (58) 5 -> GRP1

    ldy #2                  ; 2     (56)
    ldx scorepointers+0     ; 3     (59)
    lda left_text+2,x         ; 4     (63)
    ldx scorepointers+1     ; 3     (66)
    ora right_text+2,x        ; 4     (70)
;    sleep 4

    ; Text line 3 / 5
endl2 
    ;line 1
    sta WSYNC               ; 3     (0)
    ldy #textbkcolor        ; 2     (2)
    sty COLUP0              ; 3     (5)
    sty COLUP1              ; 3     (8)
    sta GRP0                ; 3     (11)

    ldx scorepointers+2     ; 3     (9)
    lda left_text+2,x         ; 4     (13)
    ldx scorepointers+3     ; 3     (16)
    ora right_text+2,x        ; 4     (20)
    sta GRP1                ; 3     (23*)
    
    ldx scorepointers+4     ; 3     (26)
    lda left_text+2,x         ; 4     (30)
    ldx scorepointers+5     ; 3     (33)
    ora right_text+2,x        ; 4     (37)
    sta GRP0                ; 3     (40)
    
    ldx scorepointers+6     ; 3     (43) 3 in A
    lda left_text+2,x         ; 4     (47)
    ldx scorepointers+7     ; 3     (50)
    ora right_text+2,x        ; 4     (54)
    
    ldy TextColor           ; 2     (56)
    sty COLUP1              ; 3     (59)
    
    ;line 2
    sta WSYNC               ; 3     (0)
    sty COLUP0              ; 3     (3)
    tay                     ; 2     (5) 3 in Y

    ldx scorepointers+8     ; 3     (8) 4
    lda left_text+2,x         ; 4     (12)
    ldx scorepointers+9     ; 3     (15)
    ora right_text+2,x        ; 4     (19)
    sta B                   ; 3     (22)

    ldx scorepointers+10    ; 3     (25*) 5 in A
    lda left_text+2,x         ; 4     (29)
    ldx scorepointers+11    ; 3     (32)
    ora right_text+2,x        ; 4     (36)

    ldx B                   ; 3     (39) 4 in X
    ; vcs-game-maker: see the identical comment on this file's first
    ; occurrence of this pattern (right after "ora right_text,x").
    ; vcs-game-maker: with 5 score digits the text stands 6 clocks (2 cycles) further to the left (see TEXTHMP0 above), so the
    ; four writes that draw it come 2 cycles sooner.
    ; (6 score digits as well: the text was moved 5 clocks to the left to center it, see TEXTHMP0 above, and the writes come
    ; 2 cycles sooner with it. With 5 cycles here the letters at places 5, 7, 9 and 11 were drawn wrong: HELLO WORLD! showed as
    ; HELLD UOOLW!)
    sleep 3                 ; 5     (44)
    sty GRP1                ; 3     (45) 3 -> [GRP1] ; 2 -> GRP0
    stx GRP0                ; 3     (48) 4 -> [GRP0] ; 3 -> GRP1
    sta GRP1                ; 3     (51) 5 -> [GRP1] ; 4 -> GRP0
    sta GRP0                ; 3     (54) 5 -> GRP1

    ldy #2                  ; 2     (56)
    ldx scorepointers+0     ; 3     (59)
    lda left_text+3,x         ; 4     (63)
    ldx scorepointers+1     ; 3     (66)
    ora right_text+3,x        ; 4     (70)
;    sleep 2

    ; Text line 4 / 5
 
    ;line 1
    sta WSYNC               ; 3     (0)
    ldy #textbkcolor        ; 2     (2)
    sty COLUP0              ; 3     (5)
    sty COLUP1              ; 3     (8)
    sta GRP0                ; 3     (11)

    ldx scorepointers+2     ; 3     (9)
    lda left_text+3,x         ; 4     (13)
    ldx scorepointers+3     ; 3     (16)
    ora right_text+3,x        ; 4     (20)
    sta GRP1                ; 3     (23*)
    
    ldx scorepointers+4     ; 3     (26)
    lda left_text+3,x         ; 4     (30)
    ldx scorepointers+5     ; 3     (33)
    ora right_text+3,x        ; 4     (37)
    sta GRP0                ; 3     (40)
    
    ldx scorepointers+6     ; 3     (43) 3 in A
    lda left_text+3,x         ; 4     (47)
    ldx scorepointers+7     ; 3     (50)
    ora right_text+3,x        ; 4     (54)
    
    ldy TextColor           ; 2     (56)
    sty COLUP1              ; 3     (59)
    
    ;line 2
    sta WSYNC               ; 3     (0)
    sty COLUP0              ; 3     (3)
    tay                     ; 2     (5) 3 in Y

    ldx scorepointers+8     ; 3     (8) 4
    lda left_text+3,x         ; 4     (12)
    ldx scorepointers+9     ; 3     (15)
    ora right_text+3,x        ; 4     (19)
    sta B                   ; 3     (22)

    ldx scorepointers+10    ; 3     (25*) 5 in A
    lda left_text+3,x         ; 4     (29)
    ldx scorepointers+11    ; 3     (32)
    ora right_text+3,x        ; 4     (36)

    ldx B                   ; 3     (39) 4 in X
    ; vcs-game-maker: see the identical comment on this file's first
    ; occurrence of this pattern (right after "ora right_text,x").
    ; vcs-game-maker: with 5 score digits the text stands 6 clocks (2 cycles) further to the left (see TEXTHMP0 above), so the
    ; four writes that draw it come 2 cycles sooner.
    ; (6 score digits as well: the text was moved 5 clocks to the left to center it, see TEXTHMP0 above, and the writes come
    ; 2 cycles sooner with it. With 5 cycles here the letters at places 5, 7, 9 and 11 were drawn wrong: HELLO WORLD! showed as
    ; HELLD UOOLW!)
    sleep 3                 ; 5     (44)
    sty GRP1                ; 3     (45) 3 -> [GRP1] ; 2 -> GRP0
    stx GRP0                ; 3     (48) 4 -> [GRP0] ; 3 -> GRP1
    sta GRP1                ; 3     (51) 5 -> [GRP1] ; 4 -> GRP0
    sta GRP0                ; 3     (54) 5 -> GRP1

    ldy #2                  ; 2     (56)
    ldx scorepointers+0     ; 3     (59)
    lda left_text+4,x         ; 4     (63)
    ldx scorepointers+1     ; 3     (66)
    ora right_text+4,x        ; 4     (70)
;    sleep 2

    ; Text line 5 / 5
 
    ;line 1
    sta WSYNC               ; 3     (0)
    ldy #textbkcolor        ; 2     (2)
    sty COLUP0              ; 3     (5)
    sty COLUP1              ; 3     (8)
    sta GRP0                ; 3     (11)

    ldx scorepointers+2     ; 3     (9)
    lda left_text+4,x         ; 4     (13)
    ldx scorepointers+3     ; 3     (16)
    ora right_text+4,x        ; 4     (20)
    sta GRP1                ; 3     (23*)
    
    ldx scorepointers+4     ; 3     (26)
    lda left_text+4,x         ; 4     (30)
    ldx scorepointers+5     ; 3     (33)
    ora right_text+4,x        ; 4     (37)
    sta GRP0                ; 3     (40)
    
    ldx scorepointers+6     ; 3     (43) 3 in A
    lda left_text+4,x         ; 4     (47)
    ldx scorepointers+7     ; 3     (50)
    ora right_text+4,x        ; 4     (54)
    
    ldy TextColor           ; 2     (56)
    sty COLUP1              ; 3     (59)
    
    ;line 2
    sta WSYNC               ; 3     (0)
    sty COLUP0              ; 3     (3)
    tay                     ; 2     (5) 3 in Y

    ldx scorepointers+8     ; 3     (8) 4
    lda left_text+4,x         ; 4     (12)
    ldx scorepointers+9     ; 3     (15)
    ora right_text+4,x        ; 4     (19)
    sta B                   ; 3     (22)

    ldx scorepointers+10    ; 3     (25*) 5 in A
    lda left_text+4,x         ; 4     (29)
    ldx scorepointers+11    ; 3     (32)
    ora right_text+4,x        ; 4     (36)

    ldx B                   ; 3     (39) 4 in X
    ; vcs-game-maker: see the identical comment on this file's first
    ; occurrence of this pattern (right after "ora right_text,x").
    ; vcs-game-maker: with 5 score digits the text stands 6 clocks (2 cycles) further to the left (see TEXTHMP0 above), so the
    ; four writes that draw it come 2 cycles sooner.
    ; (6 score digits as well: the text was moved 5 clocks to the left to center it, see TEXTHMP0 above, and the writes come
    ; 2 cycles sooner with it. With 5 cycles here the letters at places 5, 7, 9 and 11 were drawn wrong: HELLO WORLD! showed as
    ; HELLD UOOLW!)
    sleep 3                 ; 5     (44)
    sty GRP1                ; 3     (45) 3 -> [GRP1] ; 2 -> GRP0
    stx GRP0                ; 3     (48) 4 -> [GRP0] ; 3 -> GRP1
    sta GRP1                ; 3     (51) 5 -> [GRP1] ; 4 -> GRP0
    sta GRP0                ; 3     (54) 5 -> GRP1
    ; drawtextrow is reached via showtextrow's own tail jmp (see its
    ; comment above), so THIS rts is what actually returns to whichever
    ; "jsr showtextrow" call site is currently active (row 1's or row 2's) -
    ; without it, execution fell straight through into textrowsdone's own
    ; cleanup code below and out of the subroutine entirely, leaving row 1's
    ; own still-pending return address sitting unconsumed on the stack. That
    ; stale address later got popped by an unrelated "rts" elsewhere
    ; (posttextkernel's own, back in text12a.asm) and used to jump back into
    ; the middle of textkernel's row-2 logic at a completely wrong point in
    ; the frame - confirmed as the real cause of a reported bug ("characters
    ; are missing on line 2" / wrong glyphs / screen rolling, depending on
    ; exactly where in the frame that stray jump landed).
    rts

textrowsdone
    lda #0
    sta GRP0
    sta GRP1
    sta GRP0
    sta NUSIZ0
    sta NUSIZ1
    sta VDELP0
    sta VDELP1

    ; vcs-game-maker scroll-cursor hook - utils/text-font.js's own
    ; buildTextScrollCursorOverride splices a per-project "more below"
    ; indicator right after this comment when that feature is on (never
    ; touched at all otherwise). Player0/GRP0 (used there) is free here for
    ; the exact same reason the rest of this kernel already reuses it -
    ; nothing after this point needs it again before the return below.

    ifconst textbank
        sta temp7
        lda #>(posttextkernel-1)
        pha
        lda #<(posttextkernel-1)
        pha
        lda temp7
        pha ; *** save A
        txa
        pha ; *** save X
        ldx #KERNELBANK
        jmp BS_jsr
    else
        jmp posttextkernel
    endif

   if >. != >[.+text_data_height]
	align 256
   endif

text_data

left_text

__A = * - text_data ; baseline (0)
    .byte %00100000 
    .byte %01010000
    .byte %01110000
    .byte %01010000
    .byte %01010000
    
__B = * - text_data
    .byte %01100000
    .byte %01010000
    .byte %01100000
    .byte %01010000
    .byte %01100000    
    
__C = * - text_data
    .byte %00110000
    .byte %01000000
    .byte %01000000
    .byte %01000000
    .byte %00110000    
    
__D = * - text_data
    .byte %01100000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01100000
    
__E = * - text_data
    .byte %01110000
    .byte %01000000
    .byte %01100000
    .byte %01000000
    .byte %01110000
    
__F = * - text_data
    .byte %01110000
    .byte %01000000
    .byte %01100000
    .byte %01000000
    .byte %01000000

__G = * - text_data
    .byte %00110000
    .byte %01000000
    .byte %01010000
    .byte %01010000
    .byte %00100000

__H = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01110000
    .byte %01010000
    .byte %01010000
    
__I = * - text_data
    .byte %01110000
    .byte %00100000
    .byte %00100000
    .byte %00100000
    .byte %01110000
    
__J = * - text_data
    .byte %00010000
    .byte %00010000
    .byte %00010000
    .byte %01010000
    .byte %00100000

__K = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01100000
    .byte %01010000
    .byte %01010000

__L = * - text_data
    .byte %01000000
    .byte %01000000
    .byte %01000000
    .byte %01000000
    .byte %01110000
    
__M = * - text_data
    .byte %01010000
    .byte %01110000
    .byte %01110000
    .byte %01010000
    .byte %01010000
    
__N = * - text_data
    .byte %01100000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01010000

__O = * - text_data
    .byte %00100000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %00100000

__P = * - text_data
    .byte %01100000
    .byte %01010000
    .byte %01100000
    .byte %01000000
    .byte %01000000
    
__Q = * - text_data
    .byte %00100000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %00110000
    
__R = * - text_data
    .byte %01100000
    .byte %01010000
    .byte %01100000
    .byte %01010000
    .byte %01010000
    
__S = * - text_data
    .byte %00110000
    .byte %01000000
    .byte %00100000
    .byte %00010000
    .byte %01100000
    
__T = * - text_data
    .byte %01110000
    .byte %00100000
    .byte %00100000
    .byte %00100000
    .byte %00100000
    
__U = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01110000
    
__V = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %00100000

__W = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01110000
    .byte %01110000
    .byte %01010000

__X = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %00100000
    .byte %01010000
    .byte %01010000
    
__Y = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %00100000
    .byte %00100000
    .byte %00100000
    
__Z = * - text_data
    .byte %01110000
    .byte %00010000
    .byte %00100000
    .byte %01000000
    .byte %01110000

__0 = * - text_data
    .byte %01110000
    .byte %01010000
    .byte %01010000
    .byte %01010000
    .byte %01110000
    
__1 = * - text_data
    .byte %00100000
    .byte %01100000
    .byte %00100000
    .byte %00100000
    .byte %01110000
    
__2 = * - text_data
    .byte %01100000
    .byte %00010000
    .byte %00100000
    .byte %01000000
    .byte %01110000
    
__3 = * - text_data
    .byte %01100000
    .byte %00010000
    .byte %00100000
    .byte %00010000
    .byte %01100000
    
__4 = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %01110000
    .byte %00010000
    .byte %00010000
    
__5 = * - text_data
    .byte %01110000
    .byte %01000000
    .byte %01100000
    .byte %00010000
    .byte %01100000
    
__6 = * - text_data
    .byte %00110000
    .byte %01000000
    .byte %01100000
    .byte %01010000
    .byte %00100000

__7 = * - text_data
    .byte %01110000
    .byte %00010000
    .byte %00100000
    .byte %01000000
    .byte %01000000

__8 = * - text_data
    .byte %00100000
    .byte %01010000
    .byte %00100000
    .byte %01010000
    .byte %00100000
    
__9 = * - text_data
    .byte %00100000
    .byte %01010000
    .byte %00110000
    .byte %00010000
    .byte %01100000
    
_sp = * - text_data
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000

_pd = * - text_data
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00100000

_qu = * - text_data
    .byte %01100000
    .byte %00010000
    .byte %00100000
    .byte %00000000
    .byte %00100000
 
_ex = * - text_data
    .byte %00100000
    .byte %00100000
    .byte %00100000
    .byte %00000000
    .byte %00100000

_cm = * - text_data
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00100000
    .byte %01000000

_hy = * - text_data
    .byte %00000000
    .byte %00000000
    .byte %01110000
    .byte %00000000
    .byte %00000000

_pl = * - text_data
    .byte %00100000
    .byte %00100000
    .byte %01110000
    .byte %00100000
    .byte %00100000

_ap = * - text_data
    .byte %00100000
    .byte %01000000
    .byte %00000000
    .byte %00000000
    .byte %00000000

_lp = * - text_data
    .byte %00100000
    .byte %01000000
    .byte %01000000
    .byte %01000000
    .byte %00100000

_rp = * - text_data
    .byte %00100000
    .byte %00010000
    .byte %00010000
    .byte %00010000
    .byte %00100000

_co = * - text_data
    .byte %00000000
    .byte %01000000
    .byte %00000000
    .byte %01000000
    .byte %00000000

_sl = * - text_data
    .byte %00010000
    .byte %00010000
    .byte %00100000
    .byte %01000000
    .byte %01000000

_eq = * - text_data
    .byte %00000000
    .byte %01110000
    .byte %00000000
    .byte %01110000
    .byte %00000000

_qt = * - text_data
    .byte %01010000
    .byte %01010000
    .byte %00000000
    .byte %00000000
    .byte %00000000

_po = * - text_data
_ht
    .byte %01010000
    .byte %11110000
    .byte %01010000
    .byte %11110000
    .byte %01010000


text_data_height = * - text_data

   if >. != >[.+text_data_height]
	align 256
   endif

right_text

; A
    .byte %00000010 
    .byte %00000101
    .byte %00000111
    .byte %00000101
    .byte %00000101

    
; B
    .byte %00000110
    .byte %00000101
    .byte %00000110
    .byte %00000101
    .byte %00000110    
    
; C
    .byte %00000011
    .byte %00000100
    .byte %00000100
    .byte %00000100
    .byte %00000011    
    
; D
    .byte %00000110
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000110
    
; E
    .byte %00000111
    .byte %00000100
    .byte %00000110
    .byte %00000100
    .byte %00000111
    
; F
    .byte %00000111
    .byte %00000100
    .byte %00000110
    .byte %00000100
    .byte %00000100

; G
    .byte %00000011
    .byte %00000100
    .byte %00000101
    .byte %00000101
    .byte %00000010

; H
    .byte %00000101
    .byte %00000101
    .byte %00000111
    .byte %00000101
    .byte %00000101
    
; I
    .byte %00000111
    .byte %00000010
    .byte %00000010
    .byte %00000010
    .byte %00000111
    
; J
    .byte %00000001
    .byte %00000001
    .byte %00000001
    .byte %00000101
    .byte %00000010

; K
    .byte %00000101
    .byte %00000101
    .byte %00000110
    .byte %00000101
    .byte %00000101

; L
    .byte %00000100
    .byte %00000100
    .byte %00000100
    .byte %00000100
    .byte %00000111
    
; M
    .byte %00000101
    .byte %00000111
    .byte %00000111
    .byte %00000101
    .byte %00000101
    
; N
    .byte %00000110
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000101

; O
    .byte %00000010
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000010

; P
    .byte %00000110
    .byte %00000101
    .byte %00000110
    .byte %00000100
    .byte %00000100
    
; Q
    .byte %00000010
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000011
    
; R
    .byte %00000110
    .byte %00000101
    .byte %00000110
    .byte %00000101
    .byte %00000101
    
; S
    .byte %00000011
    .byte %00000100
    .byte %00000010
    .byte %00000001
    .byte %00000110
    
; T
    .byte %00000111
    .byte %00000010
    .byte %00000010
    .byte %00000010
    .byte %00000010
    
; U
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000111
    
; V
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000010

; W
    .byte %00000101
    .byte %00000101
    .byte %00000111
    .byte %00000111
    .byte %00000101

; X
    .byte %00000101
    .byte %00000101
    .byte %00000010
    .byte %00000101
    .byte %00000101
    
; Y
    .byte %00000101
    .byte %00000101
    .byte %00000010
    .byte %00000010
    .byte %00000010
    
; Z
    .byte %00000111
    .byte %00000001
    .byte %00000010
    .byte %00000100
    .byte %00000111

; 0
    .byte %00000111
    .byte %00000101
    .byte %00000101
    .byte %00000101
    .byte %00000111
    
; 1
    .byte %00000010
    .byte %00000110
    .byte %00000010
    .byte %00000010
    .byte %00000111
    
; 2
    .byte %00000110
    .byte %00000001
    .byte %00000010
    .byte %00000100
    .byte %00000111
    
; 3
    .byte %00000110
    .byte %00000001
    .byte %00000010
    .byte %00000001
    .byte %00000110
    
; 4
    .byte %00000101
    .byte %00000101
    .byte %00000111
    .byte %00000001
    .byte %00000001
    
; 5
    .byte %00000111
    .byte %00000100
    .byte %00000110
    .byte %00000001
    .byte %00000110
    
; 6
    .byte %00000011
    .byte %00000100
    .byte %00000110
    .byte %00000101
    .byte %00000010

; 7
    .byte %00000111
    .byte %00000001
    .byte %00000010
    .byte %00000100
    .byte %00000100

; 8
    .byte %00000010
    .byte %00000101
    .byte %00000010
    .byte %00000101
    .byte %00000010
    
; 9
    .byte %00000010
    .byte %00000101
    .byte %00000011
    .byte %00000001
    .byte %00000110

; space
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000

; period
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000010

; question mark
    .byte %00000110
    .byte %00000001
    .byte %00000010
    .byte %00000000
    .byte %00000010

; exclamation point
    .byte %00000010
    .byte %00000010
    .byte %00000010
    .byte %00000000
    .byte %00000010

; comma
    .byte %00000000
    .byte %00000000
    .byte %00000000
    .byte %00000010
    .byte %00000100

; hyphen
    .byte %00000000
    .byte %00000000
    .byte %00000111
    .byte %00000000
    .byte %00000000

; plus
    .byte %00000010
    .byte %00000010
    .byte %00000111
    .byte %00000010
    .byte %00000010

; apostrophe
    .byte %00000010
    .byte %00000100
    .byte %00000000
    .byte %00000000
    .byte %00000000

; left parenthesis 
    .byte %00000010
    .byte %00000100
    .byte %00000100
    .byte %00000100
    .byte %00000010

; right parenthesis 
    .byte %00000010
    .byte %00000001
    .byte %00000001
    .byte %00000001
    .byte %00000010

; colon
    .byte %00000000
    .byte %00000100
    .byte %00000000
    .byte %00000100
    .byte %00000000

;slash
    .byte %00000001
    .byte %00000001
    .byte %00000010
    .byte %00000100
    .byte %00000100

; equal
    .byte %00000000
    .byte %00000111
    .byte %00000000
    .byte %00000111
    .byte %00000000

; quote
    .byte %00000101
    .byte %00000101
    .byte %00000000
    .byte %00000000
    .byte %00000000

; pound sign
    .byte %00000101
    .byte %00001111
    .byte %00000101
    .byte %00001111
    .byte %00000101
