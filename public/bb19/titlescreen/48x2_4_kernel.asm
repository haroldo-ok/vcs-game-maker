
draw_bmp_48x2_4

 ; (With the ball the rows' colors are read a row later, see draw_bmp_48x2_XB: their pointer is a row on.)
bmp_48x2_4_cshift SET 0
 ifconst bmp_48x2_4_ball
bmp_48x2_4_cshift SET 1
 endif

 ifconst bmp_48x2_4_shared
  ; The shared setup (see 48x2_S_kernel.asm): the variables the card has go to temp3 to temp5 and its numbers follow the "jsr".
bmp_48x2_4_dyn SET 0
  ifconst bmp_48x2_4_index
bmp_48x2_4_dyn SET 1
  endif
  ifconst bmp_48x2_4_colorindex
bmp_48x2_4_dyn SET 1
  endif
  ifconst bmp_48x2_4_colorpage
bmp_48x2_4_dyn SET 1
  endif
  if bmp_48x2_4_dyn
   ifconst bmp_48x2_4_index
	lda bmp_48x2_4_index
	sta temp3
   else
	lda #0
	sta temp3
   endif
   ifconst bmp_48x2_4_colorindex
	lda bmp_48x2_4_colorindex
	sta temp4
   else
    ifconst bmp_48x2_4_index
	lda bmp_48x2_4_index
	sta temp4
    else
	lda #0
	sta temp4
    endif
   endif
   ifconst bmp_48x2_4_colorpage
	lda bmp_48x2_4_colorpage
	sta temp5
   else
	lda #0
	sta temp5
   endif
	jsr title48x2_setup
  else
	jsr title48x2_setup_static
  endif
	.word (bmp_48x2_4_00+#bmp_48x2_4_height-#bmp_48x2_4_window)
	.word (bmp_48x2_4_01+#bmp_48x2_4_height-#bmp_48x2_4_window)
	.word (bmp_48x2_4_02+#bmp_48x2_4_height-#bmp_48x2_4_window)
	.word (bmp_48x2_4_03+#bmp_48x2_4_height-#bmp_48x2_4_window)
	.word (bmp_48x2_4_04+#bmp_48x2_4_height-#bmp_48x2_4_window)
	.word (bmp_48x2_4_05+#bmp_48x2_4_height-#bmp_48x2_4_window)
  ifconst bmp_48x2_4_colorheight
	.byte <(bmp_48x2_4_colors-1+bmp_48x2_4_colorheight-bmp_48x2_4_window), >(bmp_48x2_4_colors-1+bmp_48x2_4_colorheight-bmp_48x2_4_window)
  else
	.byte <(bmp_48x2_4_colors-1+bmp_48x2_4_height-bmp_48x2_4_window), >(bmp_48x2_4_colors-1+bmp_48x2_4_height-bmp_48x2_4_window)
  endif
	.byte (bmp_48x2_4_window-1), bmp_48x2_4_pf1c, bmp_48x2_4_pf2c, bmp_48x2_4_bgc
 else

 ; (A single color graphic has one color byte and no list of row colors: see generators/bbasic/titlescreen.js.)
 ifnconst bmp_48x2_4_onecolor
 ifconst bmp_48x2_4_colorheight
	lda #<(bmp_48x2_4_colors-1+bmp_48x2_4_cshift+bmp_48x2_4_colorheight-bmp_48x2_4_window)
 else
	lda #<(bmp_48x2_4_colors-1+bmp_48x2_4_cshift+bmp_48x2_4_height-bmp_48x2_4_window)
 endif
 ifconst bmp_48x2_4_colorindex
	sec
	sbc bmp_48x2_4_colorindex
 else
  ifconst bmp_48x2_4_index
	sec
	sbc bmp_48x2_4_index
  endif
 endif
	sta aux5+0
 ifconst bmp_48x2_4_colorheight
	lda #>(bmp_48x2_4_colors-1+bmp_48x2_4_cshift+bmp_48x2_4_colorheight-bmp_48x2_4_window)
 else
	lda #>(bmp_48x2_4_colors-1+bmp_48x2_4_cshift+bmp_48x2_4_height-bmp_48x2_4_window)
 endif
 ifconst title_uniform_48x2
  ifconst bmp_48x2_4_colorindex
	sbc #0			; (the list of one color is found past its table's start: the row of the pointer can be on the page before)
  endif
 endif
 ifconst bmp_48x2_4_colorpage
	clc
	adc bmp_48x2_4_colorpage
 endif
	sta aux5+1
 endif

        ldy #11
bmp_48x2_4_pointersetup
        lda bmp_48x2_4_values,y
        sta scorepointers,y
        dey
        lda bmp_48x2_4_values,y
 ifconst bmp_48x2_4_index
        sec
        sbc bmp_48x2_4_index
 endif
        sta scorepointers,y
        dey
        bpl bmp_48x2_4_pointersetup


 ifconst bmp_48x2_4_win
	ldy bmp_48x2_4_win	; the number of lines less one, in a byte (a graphic with a window height block; see windowVarValue in generators/bbasic/titlescreen.js)
 else
	ldy #(bmp_48x2_4_window-1)
 endif
	sty aux2

 ifconst bmp_48x2_4_onecolor
	lda bmp_48x2_4_color
 else
  if bmp_48x2_4_cshift
	lda (aux5),y		; (the pointer is a row on, see bmp_48x2_4_cshift)
  else
	iny
	lda (aux5),y
	dey
  endif
 endif

        sta COLUP0              ;3
        sta COLUP1              ;3
        sta HMCLR               ;3
 ifconst title_uniform_48x2
  ifconst bmp_48x2_4_onecolor
	lda #1			; one color: the loop that does not read row colors (see 48x2_X_kernel.asm)
  else
	and #1			; bit 0 of the color: set for a list of one color (see 48x2_X_kernel.asm)
  endif
	sta stack2		; (not temp6: on the standard kernel that is scorepointers+11, the picture pointer of the sixth column)
 endif

        lda titlescreencolor
        sta COLUPF

 ifconst bmp_48x2_4_background
	lda bmp_48x2_4_background
 else
	lda titlescreencolor
 endif
	sta aux4
  ifconst bmp_48x2_4_PF1
        lda bmp_48x2_4_PF1
  else
        lda #0
        nop
  endif
        sta PF1

  ifconst bmp_48x2_4_PF2
        lda bmp_48x2_4_PF2
  else
        lda #0
        nop
  endif
        sta PF2

 ifconst bmp_48x2_4_ball
	; The ball behind the picture (see draw_bmp_48x2_XB): its place, the ball's line and position48; then the end of the rows, the first rows'
	; width and the loop. The index of the top row (as the pictures' pointers: the height less one, less the frame's offset) goes to aux2 first
	; (position48 and draw_bmp_48x2_XB_place leave it as it is). The top row's ENABL, set on the line before it (draw_bmp_48x2_XB), and its
	; fourth column, which the loop reads from scorepointers (see pf48x2_4_ball_loop). (Read here, before the lines that are timed: on the line
	; after position48 they put the graphic a line lower.)
	; vcs-game-maker (2026-12-06): the labels pf48x2_4_ball_setup and _setup_end, for the bytes shown beside the graphic's ID; the index worked
	; out once; the loop of an earlier graphic with the same tables when bmp_48x2_4_ballshared is set (its address in bmp_48x2_4_ballloop).
pf48x2_4_ball_setup
	lda #<(bmp_48x2_4_height-1)
  ifconst bmp_48x2_4_index
	sec
	sbc bmp_48x2_4_index
  endif
	sta aux2
	tay
	lda bmp_48x2_4_ballen,y
	sta stack2
  ifconst bmp_48x2_4_ballcolors
	lda bmp_48x2_4_ballc,y		; (vcs-game-maker: the top row's ball color: draw_bmp_48x2_XB puts aux4 in COLUPF)
	sta aux4
  endif
	lda bmp_48x2_4_04,y
	sta scorepointers
	lda bmp_48x2_4_ballx
	sta missile0y
	jsr draw_bmp_48x2_XB_place
	ldy aux2
	lda bmp_48x2_4_ballw,y
	sta CTRLPF
	lda #<(bmp_48x2_4_height-bmp_48x2_4_window-1)
  ifconst bmp_48x2_4_index
	sec
	sbc bmp_48x2_4_index
  endif
	sta missile0y
  ifconst bmp_48x2_4_ballshared
	lda #<bmp_48x2_4_ballloop
	sta aux5
	lda #>bmp_48x2_4_ballloop
  else
	lda #<pf48x2_4_ball_loop
	sta aux5
	lda #>pf48x2_4_ball_loop
  endif
	sta aux5+1
	jmp draw_bmp_48x2_XB
pf48x2_4_ball_setup_end
 else
 	jmp draw_bmp_48x2_X
 endif
	
 endif

 ifnconst bmp_48x2_4_shared
bmp_48x2_4_values
        .word (bmp_48x2_4_00+#bmp_48x2_4_height-#bmp_48x2_4_window)
        .word (bmp_48x2_4_01+#bmp_48x2_4_height-#bmp_48x2_4_window)
        .word (bmp_48x2_4_02+#bmp_48x2_4_height-#bmp_48x2_4_window)
        .word (bmp_48x2_4_03+#bmp_48x2_4_height-#bmp_48x2_4_window)
        .word (bmp_48x2_4_04+#bmp_48x2_4_height-#bmp_48x2_4_window)
        .word (bmp_48x2_4_05+#bmp_48x2_4_height-#bmp_48x2_4_window)
 endif

 ifconst bmp_48x2_4_ball
; The ball's loop of this graphic (see draw_bmp_48x2_XB): two rows a pass, each row two lines; aux2 the row's index in the tables, missile0y
; the index after the last row. The ball is on its rows' lines: what it has for a row (ENABL, and for a pair of rows the width, CTRLPF, and the
; move, an HMOVE) is set on the line before the row, with the row's color. To have the time for it on those lines, the first line of a row
; reads three columns and the sixth from the tables and its fourth from a byte of scorepointers, read on the line before (32 cycles before the
; picture's stores: LDY has no abs,Y; the pointers are not used by this loop; scorepointers+0 for the pass's first row, +1 for its second); the
; second line reads four too, with the next row's index (the tables at +1: a table is in one page with a byte after it, see the build), the
; fourth from the same byte, and the sixth column is still in X. The test for the last row is on the first line of a row: the last row's second
; line is then drawn by a copy of it that ends the loop (pf48x2_4_ball_lastA, _lastB, after a WSYNC, so the branch's time does not count;
; with the index of that row, as the next one can be 255). The top row's ENABL is set before the loop (stack2), its fourth column read by the
; card's setup; the loop starts at pf48x2_4_ball_loop (cycle 9).
; Free cycles on each line (the sleeps): the first line of the pass's first row 9; the line before the pass's second row none after its
; HMOVE (the pair's width is set there) and 10 before it on a single color graphic without ball colors (3 with them); the first line of the
; pass's second row 6 (13 without the moves into every row); the line before the next pass none (7 without a ball color for a graphic with row
; colors, 3 more without the moves; 10 more on a single color graphic without ball colors).
; vcs-game-maker (2026-11-23): the moves into every row and a ball color a row or a pass (bmp_48x2_4_ballc into
; COLUPF); then, for more free cycles, the third column of a row is no longer read on the line before into scorepointers+2 / +3 (7 cycles a
; row): both rows of a pass start at cycle 9, not 10, which has the time to read it from its table (the loop's jmp is at the end of the first
; line of the pass's second row, so the line before the pass's first row falls into the loop; draw_bmp_48x2_XB jumps to it a cycle sooner).
; The move into the next pass's first row is bmp_48x2_4_ballhm2 into HMBL, its HMOVE at the end of the line before that row. The copies
; that end the loop (lastA and lastB) are after it, in range of their branches.
; vcs-game-maker (2026-12-06): one copy of the last row's second line: lastA puts its fourth column (scorepointers) in scorepointers+1 and
; goes on to lastB's line (in the 13 cycles lastB sleeps before it, so the line is drawn at the same cycles); the jmp of pf48x2_4_ball_end,
; which nothing jumped to, is out and the label marks the end of the loop. A graphic with bmp_48x2_4_ballshared has no loop here: it uses
; the loop of the earlier graphic whose tables it shares (bmp_48x2_4_ballloop, see the card's setup).
 ifnconst bmp_48x2_4_ballshared
pf48x2_4_ball_next
	; Its second line, then the line before the next pass's first row: its color, its ball color, the move into it and its ENABL.
	lda bmp_48x2_4_00+1,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_01+1,y		;4
	sta GRP1			;3
	lda bmp_48x2_4_02+1,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_03+1,y		;4
	ldy scorepointers+1		;3 (X still has the sixth column)
	sta GRP1			;3
	sty GRP0			;3
	stx GRP1			;3
	sty GRP0			;3

	ldy aux2			;3 (the next row)
 ifconst bmp_48x2_4_onecolor
  ifconst bmp_48x2_4_ballcolors
	lda bmp_48x2_4_ballc,y		;4 (the row's ball color, COLUPF: after the picture on this line)
	sta COLUPF			;3
	sleep 3
  else
	sleep 10			; (free: a single color graphic has no color to store)
  endif
	sleep 7				; (free)
 else
	lda bmp_48x2_4_colors,y		;4
	sta COLUP1			;3
	sta COLUP0			;3
  ifconst bmp_48x2_4_ballcolors
	lda bmp_48x2_4_ballc,y		;4 (the pass's ball color, COLUPF: after the picture on this line)
	sta COLUPF			;3
  else
	sleep 7				; (free)
  endif
 endif
 ifconst bmp_48x2_4_ballmoves
	sta HMOVE			;3 (cycle 76)
	lda bmp_48x2_4_ballen,y		;4 (ENABL on the row's first line, in the blank)
	sta ENABL			;3
	sleep 2				; (the loop starts at cycle 9)
 else
	lda bmp_48x2_4_ballen,y		;4
	sta ENABL			;3
	sleep 5				; (free)
 endif

pf48x2_4_ball_loop
	; The pass's first row, its first line.
	lda bmp_48x2_4_00,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_01,y		;4
	sta GRP1			;3
	lda bmp_48x2_4_02,y		;4
	sta GRP0			;3
	ldx bmp_48x2_4_05,y		;4
	lda bmp_48x2_4_03,y		;4 (the third column)
	ldy scorepointers		;3 (the fourth column, read on the line before)
	sta GRP1			;3
	sty GRP0			;3
	stx GRP1			;3
	sty GRP0			;3

	dec aux2			;5
	ldy aux2			;3 (the next row)
	cpy missile0y			;3
	beq pf48x2_4_ball_lastA		;2 (this row is the last)
	lda bmp_48x2_4_04,y		;4
	sta scorepointers+1		;3 (the next row's fourth column)
	lda bmp_48x2_4_ballhm+1,y	;4 (this row's: the move for the HMOVE at the end of the next line)
	sta HMBL			;3
	sleep 9				; (free)

	; Its second line, then the line before the second row: its color, ENABL, the pair's width and move.
	lda bmp_48x2_4_00+1,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_01+1,y		;4
	sta GRP1			;3
	lda bmp_48x2_4_02+1,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_03+1,y		;4
	ldy scorepointers		;3 (X still has the sixth column)
	sta GRP1			;3
	sty GRP0			;3
	stx GRP1			;3
	sty GRP0			;3

	ldy aux2			;3 (the next row)
 ifconst bmp_48x2_4_onecolor
  ifconst bmp_48x2_4_ballcolors
	lda bmp_48x2_4_ballc,y		;4 (vcs-game-maker: the row's ball color, COLUPF: after the picture on this line)
	sta COLUPF			;3
	sleep 3
  else
	sleep 10			; (free: a single color graphic has no color to store)
  endif
 else
	lda bmp_48x2_4_colors,y		;4
	sta COLUP1			;3
	sta COLUP0			;3
 endif
	lda bmp_48x2_4_ballen,y		;4
	sta ENABL			;3
	sta HMOVE			;3 (cycle 76: see draw_bmp_48x2_XB)
	lda bmp_48x2_4_ballw,y		;4
	sta CTRLPF			;3
	sleep 2				; (the second row starts at cycle 9)

	; The pass's second row, its first line.
	lda bmp_48x2_4_00,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_01,y		;4
	sta GRP1			;3
	lda bmp_48x2_4_02,y		;4
	sta GRP0			;3
	ldx bmp_48x2_4_05,y		;4
	lda bmp_48x2_4_03,y		;4 (the third column)
	ldy scorepointers+1		;3 (the fourth column, read on the line before)
	sta GRP1			;3
	sty GRP0			;3
	stx GRP1			;3
	sty GRP0			;3

	dec aux2			;5
	ldy aux2			;3 (the next row)
	cpy missile0y			;3
	beq pf48x2_4_ball_lastB		;2 (this row is the last)
	lda bmp_48x2_4_04,y		;4
	sta scorepointers		;3 (the next row's fourth column)
 ifconst bmp_48x2_4_ballmoves
	lda bmp_48x2_4_ballhm2,y		;4 (the move into the next row, the first of the next pass: its HMOVE at the end of the next line)
	sta HMBL			;3
	sleep 6				; (free)
 else
	sleep 13			; (free)
 endif
	jmp pf48x2_4_ball_next		;3


pf48x2_4_ball_lastA
	iny				;2 (the row's index: the next one can be 255, past the table at +1)
	sta WSYNC			;3
	lda scorepointers		;3 (the row's fourth column, which lastB's line reads from scorepointers+1)
	sta scorepointers+1		;3
	sleep 4
	jmp pf48x2_4_ball_lastline	;3 (13 cycles, as lastB's sleep)

pf48x2_4_ball_lastB
	iny				;2 (the row's index)
	sta WSYNC			;3
	sleep 13
pf48x2_4_ball_lastline
	lda bmp_48x2_4_00,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_01,y		;4
	sta GRP1			;3
	lda bmp_48x2_4_02,y		;4
	sta GRP0			;3
	lda bmp_48x2_4_03,y		;4
	ldy scorepointers+1		;3 (X still has the sixth column)
	sta GRP1			;3
	sty GRP0			;3
	stx GRP1			;3
	sty GRP0			;3
	jmp pf48x2_XB_done

pf48x2_4_ball_end
 endif
 endif
