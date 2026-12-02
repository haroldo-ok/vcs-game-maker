drawscreen
     lda #1
     sta CXCLR
     sta COLUBK ; REVENG - don't start with the lastline color
     ifconst debugscore
         ; Show the time the frame's code left over (the Options tab's "Show remaining CPU cycles as the score"): the
         ; timer started above the 128 that fufu waits for, so what it holds beyond 128 is time still left, and below
         ; 128 the code ran over (shown in red, as the other kernels do).
         ldx #14
         lda INTIM
         bmi dpccycles_left
         ldx #64
         eor #$ff ;make negative
dpccycles_left
         stx scorecolor
         and #$7f ; clear sign bit
         tax
         lda #0
         sta score+1
         sta score+2
         txa
         beq dpcdone_debugscore
         ; each count of the timer is 64 cycles: add that many 64s to the score, in decimal
         sed
dpccycles_add
         lda score+2
         clc
         adc #$64
         sta score+2
         lda score+1
         adc #0
         sta score+1
         dex
         bne dpccycles_add
         cld
dpcdone_debugscore
     endif

fufu
     lda INTIM
     bmi fufu

     VERTICAL_SYNC

     ; A PAL frame ("set tv pal" defines vblank_time 58, NTSC 43) is 50 lines longer than an NTSC one: the timers of the vertical
     ; blank and the overscan count about 25 lines more each, so the picture keeps its place in the middle of the screen.
     ifconst vblank_time
       if vblank_time > 50
DPC_TV_VBLANK SET 30
DPC_TV_OVERSCAN SET 29
         ; (One step more with the Text Minikernel, whose frame is a line shorter: 312 lines either way.)
         ifconst TextIndex
DPC_TV_OVERSCAN SET 30
         endif
       else
DPC_TV_VBLANK SET 0
DPC_TV_OVERSCAN SET 0
       endif
     else
DPC_TV_VBLANK SET 0
DPC_TV_OVERSCAN SET 0
     endif
     lda #41+128+DPC_TV_VBLANK;was 37 - do more w/c code
     sta TIM64T

     ; adjust for pfpos?

     ; set zero to properly enter C code
     lda #<C_function
     sta DF0LOW
     lda #(>C_function) & $0F
     sta DF0HI
     lda #0
     sta DF0WRITE

     ; REVENG - pass the number of vsprites we want...
     ifnconst dpcspritemax
       ifconst readpaddle
          lda #8
       else
          lda #9
       endif
     else
       lda #dpcspritemax
     endif
     sta DF0WRITE 

     lda player0x
     sta player0xcoll ; detect p0x colls

     ; copy RAM to fetcher for C-code
     lda #<(CcodeData + RAMcopylength)
     sta DF0LOW
     lda #(>(CcodeData + RAMcopylength)) & $0F
     sta DF0HI
     ldx #RAMcopylength-1
copy2fetcherloop
     lda RAMcopybegin,x
     sta DF0PUSH
     dex
     bpl copy2fetcherloop

     lda #255
     sta CALLFUNCTION

     ; copy modified data back (just need first 6 bytes, which is sprite sort data)
     ldx #256-19
copyfromfetcherloop
     lda DF0DATA
     sta RAMcopybegin+19,x
     inx
     bmi copyfromfetcherloop

     jsr kernel_setup
     sta WSYNC
     ldy #$80
     sty HMP0
     sty HMP1
     sty HMM0 
     sty HMM1
     sty HMBL

     ; run possible vblank bB code
     ifconst vblank_bB_code
         jsr vblank_bB_code
     endif

     jsr set_fetchers

     ldx #7
setloopfrac
     lda dffraclow,x
     sta DF0FRACLOW,x
     lda dffrachi,x
     sta DF0FRACHI,x
     dex
     bpl setloopfrac
     ; lda #255
     STx DF5FRACINC ; x=255 right now
     STx DF7FRACINC
     lda DF5FRACDATA ; priming read
     lda DF7FRACDATA ; priming read
     ifconst dpccolorprime
     ; Color rows of 2 scanlines: the color lists are read once every 2 scanlines, and one color a read is a step of 256, which their
     ; FRACINC (a byte) holds as 255, so every color came a row late. A read now, before the picture, starts the fraction at 255: each
     ; read of the picture then takes the next color (for up to 255 reads). Bit 0 the playfield colors, bit 1 the background colors.
     lda dpccolorprime
     lsr
     bcc dpcprimepf
     bit DF4FRACDATA
dpcprimepf
     lsr
     bcc dpcprimebk
     bit DF6FRACDATA
dpcprimebk
     endif

     ldx SpriteGfxIndex
     lda _NUSIZ1,x ; top NUSIZ/REFP
     sta NUSIZ1
     sta REFP1

     ;REVENG - allow P0 to wrap at the top
startwrapfix
     lda #255
     sta temp2
     clc
     lda player0y
     adc player0height
     sec
     cmp player0height
     bcc skipwrapfix
     lda #0
     sta temp2
skipwrapfix

     sec
     lda #<P0GFX
     sbc player0y
     sta DF2LOW
     lda #>P0GFX
     ;sbc #0
     sbc temp2
     sta DF2HI
     lda #<(P0GFX-1)
     sta DF2TOP
     sec
     adc player0height
     sta DF2BOT

     ;REVENG - 1/2 of the COLUM0 fix. the rest is in main.c
     lda #<(P0COLOR)
     sta DF0LOW
     sta temp2
     lda #>(P0COLOR)
     sta DF0HI

     ; ball
     lda #<(P1GFX-1)
     clc
     adc bally
     sta DF3TOP
     sec
     adc ballheight
     sta DF3BOT

     ; missile0
     lda temp2
     clc
     adc missile0y
     sta DF0TOP
     sec
     adc missile0height
     sta DF0BOT


fuu
     lda INTIM
     bmi fuu
     sta WSYNC
;     ldy #$80
;     sty HMP0
;     sty HMP1
;     sty HMM0 
;     sty HMM1
;     sty HMBL
; relocated code above prior to vblank, to allow for Cosmic Ark starfield
; and/or skewed players
 sleep 17

     ; vcs-game-maker: without the collision option the loop ends on the timer's flag (TIMINT), which is set one count after the timer
     ; reads 0: one count less here keeps the picture the same height (see the end of the loop).
     ifnconst DPC_kernel_options
     lda #KERNEL_LINES-1
     else
     lda #KERNEL_LINES
     endif
     sta TIM64T
     lda #1
     sta VDELBL
     sta VDELP0

     ; missile1
     lda #<(P1COLOR-1)
     clc
     adc missile1y
     sta DF1TOP
     sec
     adc missile1height
     sta DF1BOT

     lda #0
     sta VBLANK
     sta FASTFETCH
     ;sleep 7
     lda #<DF2DATAW         ; REVENG - added so GRP0 is at TOP
     STA GRP0 ; 36 (VDEL)   ; ""
     sleep 2                ; ""

     lda #<DF0FRACDATA
     sta PF1 ; (PF1L)

     ; enter at cycle ??
loop:
     lda #<DF0DATA ;74
     STA COLUP0 ; 1
     lda #<DF1DATA ;3
loop2
     STA COLUP1 ; 6
     lda #<DF3DATA
     STA GRP1 ; 11
     lda #<DF0FLAG
     STA ENAM0 ; 16

     lda #<DF6FRACDATA
     sta COLUBK ; 21
     lda #<DF4FRACDATA
     sta COLUPF ; 26
     lda #<DF1FRACDATA
     sta PF2 ; 31 (PF2L)
loop3
     lda #<DF2DATAW
     STA GRP0 ; 36 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 41 (VDEL)
     ldx #$70 ;in case we get kernel 6
     lda #<DF2FRACDATA ;45
     sta PF2 ; 48
     sty HMP1 ; 51 ; from prev. cycle: $80=nomove
     lda #<DF3FRACDATA ;53
     sta PF1 ; 56
     lda #<DF4DATA ; 58 this is the repos info
     beq repo ;60/61
norepo     ; 60
     tay ; 62
     lda #<DF0DATA ; 64

     ; vcs-game-maker: a line that repositions a sprite (repo) does not read the timer. When the timer's 0 fell on one, "ldx INTIM / beq"
     ; missed it, and the next read (of the timer counting down a cycle at a time after 0) set it back to counting by 64 from about 180:
     ; the picture went on about 95 lines and the screen rolled. The flag stays set once the timer has passed 0, so the next line that
     ; looks ends the loop. Same cycles and bytes. With the collision option X has to hold the timer (temp4, the line of the first
     ; collision), so that one keeps the old test.
     ifnconst DPC_kernel_options
     bit TIMINT ; 68
     bmi exitkernel ; 70/71
     else
     ldx INTIM ; 68 timed for 192 lines
     beq exitkernel; 70/71
     endif
     sta HMOVE ; 73

     STA COLUP0 ; 0
     lda #<DF1DATA ;2
     STA COLUP1 ;5
     lda #<DF3DATA
     STA GRP1 ; 10
     lda #<DF1FLAG
     STA ENAM1 ; 15
     lda #<DF0FRACDATA
     sta PF1 ; 20 (PF1L)
     lda #<DF1FRACDATA
     sta PF2 ; 25 (PF2L)
     lda #<DF2DATAW
     STA GRP0 ; 30 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 35 (VDEL)
     dey ; 37
     STY DF4PUSH ; 41
     ldy #$80 ; 43 no movement next line
     lda #<DF2FRACDATA ;45
     sta PF2 ; 48
     sty HMP1 ; 51 ; from prev. cycle: $80=nomove
     lda #<DF3FRACDATA ;53
     sta PF1 ; 56
     ifnconst DPC_kernel_options
         ;sleep 8 ; REVENG - timing is off - results in a garbled screen
         sleep 5 ; this is better
     else
         bit DPC_kernel_options
         if (DPC_kernel_options > $3F)
             bmi COLfound
         else
             bpl COLfound
         endif
     endif
     stx temp4 ; +3

getbackearly
     lda #<DF0FRACDATA ; +2
     sta PF1 ; 69 (PF1L) too early?
     JMP loop+$4000 ; 72

     ifconst DPC_kernel_options
COLfound
         lda DF0FRACDATA
         sta PF1 ; 69 (PF1L) too early?
         JMP loop+$4000 ; 72
     endif

repo     
     ldy DF7FRACDATA ; 65
     lda #<DF0FRACDATA ; 67 preload PF1L for next line
     if ((>repo) > (>norepo))
         STA PF1
     else
         STA.w PF1 ; 71 ; sta.w if page doesn't wrap
     endif
     lda #<DF0DATA ;73
     STA COLUP0 ; 0
     lda #<DF1DATA 
     STA COLUP1 ;5
     lda #<DF3DATA
     STA GRP1 ; 10
     lda #<DF1FLAG
     STA ENAM1 ; 15
     ; repos info holds HMMx
     jmp (DF5DATA) ; 20 grabs df6/df7=lo/hi

exitkernel     ; exit the kernel
     jsr scorekernel+$4000 ; 1
exit
     ldx #255
     stx FASTFETCH
     sta WSYNC
     ifconst qtcontroller
        lda qtcontroller
        lsr    ; bit 0 in carry
        lda #4
        ror    ; carry into top of A
     else
        lda #2
     endif ; qtcontroller
     STA VBLANK
     ifconst scorebarlines
     ; vcs-game-maker: the score bars' line below a two score layout (dpcscorebars) and the two blank lines with it are taken from the overscan too, in
     ; counts of 64 cycles, so the timer runs out a little earlier or later in its line than without them; the frame keeps its length while that is within
     ; the line the timer ran out in. NTSC: rounded down (up to 60 cycles later keeps it, 16 earlier does not). PAL, whose longer overscan timer runs
     ; out at another point of the line: up to 32 cycles either way keeps it (48 does not), so rounded up when rounding down is more than 32 cycles
     ; late. (Measured with every height and padding: 262.7 and 311.6 lines a frame, as the one score.)
SCOREBARCYCLES = (scorepaddinglines+scorebarlines+2)*76
     if DPC_TV_OVERSCAN > 0
     if (SCOREBARCYCLES & 63) > 32
     lda #OVERSCAN_LINES+DPC_TV_OVERSCAN-((SCOREBARCYCLES+63)/64)
     else
     lda #OVERSCAN_LINES+DPC_TV_OVERSCAN-(SCOREBARCYCLES/64)
     endif
     else
     lda #OVERSCAN_LINES+DPC_TV_OVERSCAN-(SCOREBARCYCLES/64)
     endif
     else
     ifconst scorepaddinglines
     lda #OVERSCAN_LINES+DPC_TV_OVERSCAN-(scorepaddinglines*76/64)
     else
     lda #OVERSCAN_LINES+DPC_TV_OVERSCAN
     endif
     endif
     sta TIM64T
     sec
     lda #KERNEL_LINES
     sbc temp4
     tax
     lsr
     lsr 
     sta temp3 ; div4
     lsr
     lsr
     sta temp2 ; div16
     lsr
     sta temp1 ; div32
     clc
     txa
     adc temp2
     adc temp1
     sec
     sbc temp3
     sta temp4 ; approx line of first pf coll
     RETURN

     ; jmp exit

     ; kernels resp1 23/28/33/38/43/48/53/58/63/68/73

kernel1
     sta RESP1 ; 23
     lda #<DF2DATAW
     STA GRP0 ; 28 (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 33
     lda #<DF3FLAG
     STA ENABL ; 38 (VDEL)
     sleep 5
     lda #<DF2FRACDATA ;45
     sta PF2 ; 48
     lda #<DF3FRACDATA ;50
     sta PF1 ; 53
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 58
     STA REFP1 ; 61
     jmp getbackearly ;64

kernel2
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     sta RESP1 ;28
     lda #<DF1FRACDATA
     STA PF2 ; 33
     lda #<DF3FLAG
     STA ENABL ; 38 (VDEL)
     sleep 5
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1
     STA REFP1
     jmp getbackearly ;64

kernel3
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 30
     sta RESP1 ;33
     lda #<DF3FLAG
     STA ENABL ; 38 (VDEL)
     sleep 5
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1
     STA REFP1
     JMP getbackearly ; 64

kernel4
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 30(VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     sta RESP1 ;38
     sleep 5
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 58
     STA REFP1 ; 61
     JMP getbackearly ; 64

kernel5
     lda #<DF2DATAW
     STA GRP0 ; (VDEL)
     lda #<DF3FLAG
     STA ENABL ; (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     sleep 5
     sta RESP1 ;43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1
     STA REFP1
     JMP getbackearly ; 64

kernel6
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 30 (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; 37 NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 40
     STA REFP1 ; 43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta RESP1 ;53
     ; do a move right by 15
     sta PF1 ; 56
     stx HMP1 ; 59
     lda #<DF1FRACDATA
     sta PF2 ; 64 (PF2L)
     lda #<DF0FRACDATA
     sta PF1 ; 69 (PF1L) too early?
     lda #<DF0DATA ; 71
     sta HMOVE ; 74 adjust to +15 right

     STA COLUP0 ; 1
     lda #<DF1DATA
     sta COLUP1 ; 6
     lda #<DF3DATA
     STA GRP1 ; 11
     lda #<DF0FLAG
     STA ENAM0 ; 16
     lda #<DF6FRACDATA
     STA COLUBK ; 21
     lda #<DF4FRACDATA
     sta COLUPF ; 26
     sleep 2
     jmp loop3 ; 31

kernel7
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 30 (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; 37 NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 40
     STA REFP1 ; 43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     sleep 2
     sta RESP1 ;53
     lda #<DF3FRACDATA;55
     sta PF1 ; 58
     sleep 3
     JMP getbackearly ; 64

kernel8
     lda #<DF2DATAW
     STA GRP0 ; (VDEL)
     lda #<DF3FLAG
     STA ENABL ; (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; 37 NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 40
     STA REFP1 ; 43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     sleep 2
     sta RESP1 ;58
     sleep 3
     JMP getbackearly ; 64

kernel9
     lda #<DF2DATAW
     STA GRP0 ; (VDEL)
     lda #<DF3FLAG
     STA ENABL ; (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; 37 NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 40
     STA REFP1 ; 43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     sleep 5
     lda #<DF0FRACDATA
     sta RESP1 ;63
     sleep 3
     sta PF1 ; 69 (PF1L) too early?
     jmp loop ;72

kernel10
     lda #<DF2DATAW
     STA GRP0 ; 25 (VDEL)
     lda #<DF3FLAG
     STA ENABL ; 30 (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; 37 NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1 ; 40
     STA REFP1 ; 43
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     sleep 6
     lda #<DF0FRACDATA
     LDX DF0DATA ; 65
     sta RESP1 ; 68
     STA PF1 ; 71
     lda #<DF1DATA ; 74
     STX COLUP0 ; 0
     jmp loop2 ; 3

kernel11
     lda #<DF2DATAW
     STA GRP0 ; (VDEL)
     lda #<DF3FLAG
     STA ENABL ; (VDEL)
     lda #<DF1FRACDATA
     STA PF2 ; 35
     lda #<DF5FRACDATA ; NUSIZ/RESP info (OK here, GRP1 off)
     STA NUSIZ1
     STA REFP1
     lda #<DF2FRACDATA;45
     sta PF2 ; 48
     lda #<DF3FRACDATA;50
     sta PF1 ; 53
     sleep 3
     lda #<DF1FRACDATA;45
     sta PF2 ; 61
     LDX DF0DATA ; 65

     lda #<DF0FRACDATA ; 67
     sta PF1 ; 70
     sta RESP1 ; 73
     STX COLUP0 ; 0
     lda #<DF1DATA ; 2
     sta COLUP1 ; 5
     lda #<DF3DATA
     STA GRP1 ; 10
     lda #<DF0FLAG
     STA ENAM0 ; 25
     lda #<DF6FRACDATA
     STA COLUBK ; 20
     lda #<DF4FRACDATA
     sta COLUPF ; 25
     sleep 3
     jmp loop3 ; 31

set_fetchers
     lda dflow
     sta DF0LOW
     lda dfhigh
     sta DF0HI

     lda dflow+1
     sta DF1LOW
     lda dfhigh+1
     sta DF1HI

     lda dflow+2
     sta DF2LOW
     lda dfhigh+2
     sta DF2HI

set_fetchers36 ; sets just 3-6
     lda dflow+3
     sta DF3LOW
     lda dfhigh+3
     sta DF3HI

     lda dflow+4
     sta DF4LOW
     lda dfhigh+4
     sta DF4HI

     lda dflow+5
     sta DF5LOW
     lda dfhigh+5
     sta DF5HI

     lda dflow+6
     sta DF6LOW
     lda dfhigh+6
     sta DF6HI

     rts

     ;9d bad
     ; the below isn't quite right
     ;DF0DATA: COLUP0
     ;DF1DATA: COLUP1
     ;DF2DATAW: GRP0
     ;DF3DATA: GRP1 
     ;DF4DATA: 2lk lines until repos/HMP1
     ;DF5DATA: low byte of repo kernels (xpos mod 15)
     ;DF6DATA: High byte of repo kernels (x pos div 15)
     ;DF7DATA: Programmer's stack
     ;DF0FRACDATA: PF1L
     ;DF1FRACDATA: PF2L
     ;DF4FRACDATA: COLUPF
     ;DF2FRACDATA: PF2R
     ;DF3FRACDATA: PF2L
     ;DF5FRACDATA: Sprite NUSIZ1/REFP1 (only during repos)
     ;DF6FRACDATA: COLUBK
     ;DF7FRACDATA: HMP1
     ;DF3FLAG: kernel exit loop ?? (use flags instead?)
     ;DF0FLAG: ENAM0
     ;DF1FLAG: ENAM1 
     ;DF3FLAG: ENABL 

fetcher_address_table
kernello
     .byte <kernel1
     .byte <kernel2
     .byte <kernel3
     .byte <kernel4
     .byte <kernel5
     .byte <kernel6
     .byte <kernel7
     .byte <kernel8
     .byte <kernel9
     .byte <kernel10
     .byte <kernel11
kernelhi
     .byte >kernel1
     .byte >kernel2
     .byte >kernel3
     .byte >kernel4
     .byte >kernel5
     .byte >kernel6
     .byte >kernel7
     .byte >kernel8
     .byte >kernel9
     .byte >kernel10
     .byte >kernel11
dflow     
     .byte <P0COLOR
     .byte <P1COLOR
     .byte <P0GFX
     .byte <P1GFX
     .byte <P1SKIP
     .byte <JUMPTABLELO
     .byte <JUMPTABLEHI
     .byte <USERSTACK
dfhigh
     .byte (>P0COLOR) & $0F
     .byte (>P1COLOR) & $0F
     .byte (>P0GFX) & $0F
     .byte (>P1GFX) & $0F
     .byte (>P1SKIP) & $0F
     .byte (>JUMPTABLELO) & $0F
     .byte (>JUMPTABLEHI) & $0F
     .byte (>USERSTACK) & $0F
dffraclow
     .byte <PF1L
     .byte <PF2L
     .byte <PF1R
     .byte <PF2R
     .byte <PFCOLS
     .byte <NUSIZREFP
     .byte <BKCOLS
     .byte <P1HMP
dffrachi
     .byte (>PF1L) & $0F
     .byte (>PF2L) & $0F
     .byte (>PF1R) & $0F
     .byte (>PF2R) & $0F
     .byte (>PFCOLS) & $0F
     .byte (>NUSIZREFP) & $0F 
     .byte (>BKCOLS) & $0F
     .byte (>P1HMP) & $0F
scorepointer
     .byte <scoretable
     .byte ((>scoretable) & $0f) | (((>scoretable) / 2) & $70)
scoresetup     ; pointers to digit graphics
     .byte <scoredata
     .byte (>scoredata) & $0F
Hmval; 112 wuz first
     .byte 96, 80, 64, 48, 32, 16, 1, 240
Hmval74
     .byte 224, 208, 192, 176, 160, 144, 128
     .byte 96, 80, 64, 48, 32, 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96
     .byte 80, 64, 48, 32, 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80
     .byte 64, 48, 32, 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64
     .byte 48, 32, 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48
     .byte 32, 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48, 32
     .byte 16, 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48, 32, 16
     .byte 1, 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48, 32, 16, 1
     .byte 240, 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48, 32, 16, 1, 240
     .byte 224, 208, 192, 176, 160, 144, 128, 96, 80, 64, 48, 32, 16, 1, 240, 224, 208, 192
     .byte 176,160,144,128,16,1,240,224


     ; vcs-game-maker: the loop that sets the horizontal positions of the sprites (HorPosLoop, DivideLoop) counts cycles: its branches take one cycle more when they
     ; cross a page, and every sprite would be put 3 color clocks to the right for each time round (the same weakness as the score loop below had). Where the code
     ; before it (the size of the coprocessor program, the options) puts the loop across a page boundary, it is moved to the start of the next page: the padding is
     ; here, before the routine, after the tables, where nothing runs.
KSETUPSTART = *
KSETUPLOOP = KSETUPSTART + (HorPosLoop - kernel_setup)
KSETUPLOOPEND = KSETUPSTART + (HorPosLoopEnd - kernel_setup)
     if (KSETUPLOOP / 256) != (KSETUPLOOPEND / 256)
         ds (((KSETUPLOOP / 256) + 1) * 256) - KSETUPLOOP, 0
     endif
kernel_setup
     ;--position P0, top P1, M0, M1, BL
     ldx #0 ; first sprite displayed
     lda SpriteGfxIndex,x
     tax
     lda player1x,x
     cmp #160
     bcc nostorep1
     cmp #208
     bcs ksadjustdown
     ; 160-208: minus 160
     ;add 160 is like minus 96
     ; so minus 64
     sbc #63 ;cc
ksadjustdown
     ; 209-255: add 160 
     adc #159 ; cs
     sta player1x,x
nostorep1
     sta WSYNC
     ldx #4
     sta topP1x ; cache top p1
HorPosLoop
     lda player0x,X
     sec
DivideLoop
     sbc #15
     bcs DivideLoop
     sleep 4
     sta RESP0,X
     sta WSYNC
     dex ;2
     bpl HorPosLoop ;4/5
HorPosLoopEnd

     ldy player0x ; 7
     lda Hmval,y ; 11
     sta HMP0 ; 14

     ldy player0x+1 
     lda Hmval,y
     sta HMP0+1 ; 24

     ldy player0x+2 
     lda Hmval,y
     sta HMP0+2 ; 34

     ldy player0x+3
     lda Hmval,y
     sta HMP0+3 ; 44

     ldy player0x+4 
     lda Hmval,y
     sta HMP0+4 ; 54

     sta WSYNC
     sta HMOVE

myrts
     rts


pfsetup     
     
     sty temp1 
     sta temp2
     stx temp3
     ldx #3
pfsetupp
     lda dffraclow,x
     sta DF0LOW,x
     lda dffrachi,x
     sta DF0HI,x 
     lda temp2
     sta PARAMETER
     lda temp3
     sta PARAMETER
     stx PARAMETER
     sty PARAMETER 
     LDA #1
     sta CALLFUNCTION
     clc
     lda temp2
     adc temp1
     sta temp2
     lda temp3
     adc #0
     sta temp3
     dex
     bpl pfsetupp
     RETURN


     ; vcs-game-maker: the score loop must not cross a page: its branch back to scoreloop takes one cycle more when it does, and every line of the score
     ; is then drawn one cycle late, which scrambles the digits. Where the code before it (the size of the coprocessor program, the options) puts
     ; the loop across a page boundary, the loop is moved to the start of the next page: the padding is here, before the routine, where nothing runs.
     ifnconst noscore
     ; (Not when the one score's code is left out for a two score layout: dpcscorenonormal, see dpcscorelayout below.)
     ifnconst dpcscorenonormal
SCOREKERNELSTART = *
SCOREKERNELLOOP = SCOREKERNELSTART + (scoreloop - scorekernel)
SCOREKERNELEND = SCOREKERNELSTART + (scoreloopbpl - scorekernel) + 2
         if (SCOREKERNELLOOP / 256) != (SCOREKERNELEND / 256)
             ds (((SCOREKERNELLOOP / 256) + 1) * 256) - SCOREKERNELLOOP, 0
         endif
     endif
     endif
scorekernel
     ; vcs-game-maker: the picture is left partway into its last line, and the score setup below would cut that line short and draw the rest of it
     ; in the score's colors. The minikernel (if any) only gives the score row's background color, in Y (it is called here, where it takes
     ; the time it takes), and the line is finished: the new color and the cleared playfield start with the next one, in its blanking.
     ; (A hidden score with the Text Minikernel waits for the line further on, see dpchidescore.)
     ifconst minikernel
         ;; disable fast fetch, call the minikernel, and re-enable fast fetch
         lda #255
         sta FASTFETCH
         jsr minikernel
         lda #0
         sta.w FASTFETCH
     endif
    ifnconst dpchidescore
    ifnconst noscore
     ldx #0
     sta WSYNC
     ifconst minikernel
         sty COLUBK
     endif
     stx PF1
     stx PF2
    endif
    endif
     ldx scorecolor
     stx COLUP0
     stx COLUP1
     ldx #0
     stx REFP0
     stx REFP1
     STx GRP0
     STx GRP1
    ifconst dpchidescore
     stx PF1
     stx PF2
    endif
    ifconst noscore
     stx PF1
     stx PF2
    endif
     stx HMCLR
     stx ENAM0
     stx ENAM1
     stx ENABL


     ifconst pfscore
         lda pfscorecolor
         sta COLUPF
     endif

     ifconst noscore
         ldx #10
noscoreloop
         sta WSYNC
         dex
         bpl noscoreloop
         rts
     else

     sta HMCLR
     ; vcs-game-maker: the Score tab's "5 score digits" switch moves the digits 1 color clock to the right, to look centered (HMP1 is set here too: later, it would delay the HMOVE below).
     ifconst score5digits
     ldx #$d0
     else
     ldx #$f0
     endif
     stx HMP0
     ifconst score5digits
     ldx #$e0
     stx HMP1
     endif

     ; set up fetchers 0-5 to handle score digits
     ldx #<(scoredata)
     stx DF6LOW
     ldx #(>(scoredata)) & $0F
     stx DF6HI
     ; vcs-game-maker: the Score tab's "5 score digits" switch drops the leftmost digit: each place reads the digit to its right, and
     ; the last place reads 8 bytes that hold zeros (set at startup, see generateDpcPlusBankPreamble), so the five digits sit where the
     ; left five of six would, centered. (An immediate 0 can not be loaded instead: with fast fetch on, LDA #0 reads a data fetcher.)
     ifconst score5digits
SCOREBLANK = scoredata+80
SCOREPLACE0 = scoredata+32
SCOREPLACE1 = scoredata+8
SCOREPLACE2 = scoredata+48
SCOREPLACE3 = scoredata+24
SCOREPLACE4 = SCOREBLANK
SCOREPLACE5 = scoredata+40
     else
SCOREPLACE0 = scoredata+8
SCOREPLACE1 = scoredata+16
SCOREPLACE2 = scoredata+24
SCOREPLACE3 = scoredata+32
SCOREPLACE4 = scoredata+40
SCOREPLACE5 = scoredata+48
     endif
     ldx #<(SCOREPLACE0)
     stx DF0LOW
     ldx #(>(SCOREPLACE0)) & $0F
     stx DF0HI
     ldx #<(SCOREPLACE1)
     stx DF1LOW
     ; cycle 0??
     ldx #(>(SCOREPLACE1)) & $0F
     stx DF1HI
     ldx #<(SCOREPLACE2)
     stx DF2LOW
     ldx #(>(SCOREPLACE2)) & $0F
     stx DF2HI

     ; vcs-game-maker: the two score layouts (dpcscorelayout, the Score tab's "Score layout" and the Set score layout blocks, see
     ; generators/bbasic/score-layout.js): batari's score minikernels of the standard kernel (score33.asm, score42.asm, score51.asm in
     ; score-minikernel) drawn with the fetchers, each write to the TIA at the cycle of his (dpcscore33 and the others below). The layout showing is
     ; the one whose bit (dpcscoremask33 ...) is set in dpcscoreflags, else the first (dpcscorefirst33 ...; none: this one score). Fetcher 5 is set
     ; up here, before the line the routine waits for (its first line has no room left).
     ifconst dpcscorelayout
     ldx #<(SCOREPLACE5)
     stx DF5LOW
     ldx #(>(SCOREPLACE5)) & $0F
     stx DF5HI
     ifconst dpcscoremask33
     lda dpcscoreflags
     and #dpcscoremask33
     beq dpcscoreno33
     jmp dpcscore33
dpcscoreno33
     endif
     ifconst dpcscoremask42
     lda dpcscoreflags
     and #dpcscoremask42
     beq dpcscoreno42
     jmp dpcscore42
dpcscoreno42
     endif
     ifconst dpcscoremask51
     lda dpcscoreflags
     and #dpcscoremask51
     beq dpcscoreno51
     jmp dpcscore51
dpcscoreno51
     endif
     ifconst dpcscoremasknormal
     lda dpcscoreflags
     and #dpcscoremasknormal
     bne dpcscoreisnormal
     endif
     ifconst dpcscorefirst33
     jmp dpcscore33
     endif
     ifconst dpcscorefirst42
     jmp dpcscore42
     endif
     ifconst dpcscorefirst51
     jmp dpcscore51
     endif
dpcscoreisnormal
     endif
     ; (Without the one score layout, its code below is left out: dpcscorenonormal.)
     ifnconst dpcscorenonormal

     ; vcs-game-maker: with score bars the left bar's value has to be in PF1 before the first line of the score is drawn: the loop puts it there at the end of each line,
     ; for the line that follows, and the first line has no line before it. A write in the first line itself (the one the loop makes, after the first pixels of the bar)
     ; left the first line of the left bar without its first two pixels when the bars have the colors of the score lines, which move that write 3 cycles later. The
     ; write is made at the end of the line before the first one instead (not before the right half of that line is drawn, so nothing shows there), in the time
     ; of the fetcher 5 and temp1 setup, which is done before the WSYNC (the time before it is free); the timed instructions stay at the cycle they were (the RESP
     ; strobes and the HMOVE).
     ifconst pfscore
     ldx #<(SCOREPLACE5)
     stx DF5LOW
     ldx #(>(SCOREPLACE5)) & $0F
     stx DF5HI
     LDY #7
     sty temp1
     endif

     sta WSYNC
     ldx #0
     STx GRP0
     STx GRP1 ; seems to be needed because of vdel

     ldx #<(SCOREPLACE3)
     stx DF3LOW
     ldx #(>(SCOREPLACE3)) & $0F
     stx DF3HI
     ldx #<(SCOREPLACE4)
     stx DF4LOW
     ldx #(>(SCOREPLACE4)) & $0F
     stx DF4HI

     LDY #7
     LDx #$03
     STY VDELP0
     STA RESP0
     STA RESP1
     ifnconst pfscore
     sty temp1
     endif

     STx NUSIZ0
     STx NUSIZ1
     STx VDELP1
     ifconst pfscore
     sleep 9
     lda pfscore1
     sta PF1
     else
     ldx #<(SCOREPLACE5)
     stx DF5LOW
     ldx #(>(SCOREPLACE5)) & $0F
     stx DF5HI
     endif
     STA.w HMOVE ; cycle 73 ?
scoreloop
     lda #<DF6DATA ;59
     sta COLUP0 ;62
     sta COLUP1 ;65
     ; vcs-game-maker: the score bars (pfscore) take the color of each line of the score too: the color is written to COLUPF with the digits' (here, after the
     ; last bar pixels of the line that is ending, so the bars of the next line, which are drawn along with its digits, have that line's color). With "const
     ; scorebarflat = 1" (a Score bars set color block) the bars keep the color of pfscorecolor instead. Cycle neutral: the 3 cycles are taken from the first sleep below.
     ifconst pfscore
     ifnconst scorebarflat
         sta COLUPF
     endif
     endif
     lda #<DF1DATA;75
     sta GRP0 ;2
     lda #<DF0DATA ;4
     sta GRP1 ;7
     lda #<DF3DATA ;9
     sta GRP0 ;12

     ; REVENG - rearranged to correct pf write timing and A register overwrite
     ifconst pfscore
         lda pfscore1
         sta PF1
     else
         sleep 6
     endif
     ifconst pfscore
     ifnconst scorebarflat
         sleep 2
     else
         sleep 5
     endif
     else
         sleep 5
     endif
     ldx DF2DATA;16
     ldy DF5DATA;20
     lda #<DF4DATA;22 

     stx GRP1;40
     sty GRP0;43
     sta GRP1;46
     sta GRP0;49
     ifconst pfscore
         lda pfscore2
         sta PF1
     else
         sleep 6
     endif
     ; sleep 2 ;57
     ; vcs-game-maker: the left bar's value is put in PF1 here too, after the right bar's last pixel of this line (the dots of a bar with a bit 7 or 6 set,
     ; the 4 lives, lit the first pixels of the left bar of the next line, because its early write below comes after those pixels are drawn).
     ; The load and the store take the 6 cycles the sleep did; the store is after the dec, which the branch needs the flags of (a store changes none).
     ifconst pfscore
         lda pfscore1
         dec temp1;70
         sta PF1
     else
         sleep 6
         dec temp1;70
     endif
scoreloopbpl
     bpl scoreloop;72/73
     LDx #0 
     stx PF1
     STx GRP0
     STx GRP1
     STx VDELP0
     STx VDELP1;do we need these
     STx NUSIZ0
     STx NUSIZ1
     ; vcs-game-maker: with the score bars' line of the two score layouts (dpcscorebars) in the ROM, the one score has as many blank lines (its bars
     ; are beside its digits), so the frame is as long whatever layout shows.
     ifconst scorebarlines
     ldx #scorebarlines+2
scorebarblank
     sta WSYNC
     dex
     bne scorebarblank
     endif
     endif ; dpcscorenonormal
scorekernelpad

     ; vcs-game-maker: the Score tab's "Add score padding" (scorepaddinglines, 0 to 2): blank lines after the score, in the score row's
     ; background color. The WSYNC lines are taken from the overscan timer at exit, so the frame keeps its length.
     ifconst scorepaddinglines
         if scorepaddinglines >= 1
             sta WSYNC
         endif
         if scorepaddinglines >= 2
             sta WSYNC
         endif
     endif
     rts

     ; vcs-game-maker: the two score layouts of DPC+ (see dpcscorelayout above). Each draws what batari's minikernel of the same name draws on the
     ; standard kernel: the same RESP, HMP, NUSIZ and VDEL writes and the same GRP writes, at the same cycles, the digits read from the fetchers
     ; (the six places of the score left to right are fetchers 1, 0, 3, 2, 5 and 4). The comments count the cycles of a line from 0 at the
     ; WSYNC; the TIA sees each write one cycle after the count (the "@" cycle, a write's color clock / 3, as tests/emulator/linewrites.cjs
     ; shows it, the same as for batari's routines). The same lines as the one score: the line of the RESP strobes, 8 lines of digits, the
     ; clearing.
     ; Fast fetch is on: an immediate LDA below 40 reads a fetcher, so the numbers are loaded with LDX.
     ifconst dpcscorelayout
; (A wait of 12 cycles in three bytes: JSR dpcsrts.)
dpcsrts
     rts
     ; vcs-game-maker: the score bars and lives (pfscore1, pfscore2) of a two score layout, which has no time for them beside its digits: a blank line,
     ; then scorebarlines lines (the Score tab's "Score bars line") with the left bar in PF1 by cycle 6 (9 after the first) and the right one at cycle
     ; 52 (55), where the one score's loop writes them. Called on the line after the last line of digits (the 3+3 ends that line first: its digits
     ; end a line later than the others', so the 4+2 and 5+1 end one more blank line after the bars, and every layout adds scorebarlines+2 lines).
     ifconst scorebarlines
dpcscorebars
     ldx #scorebarlines
     sta WSYNC
dpcscorebarsline
     lda pfscore1
     sta PF1
     ; (40 cycles in 7 bytes, not 20 of SLEEP: the bank of the kernel is full with several layouts. Y is free after the score.)
     ldy #7
dpcscorebarswait
     dey
     bne dpcscorebarswait
     nop
     nop
     lda pfscore2
     sta PF1
     dex
     sta WSYNC
     bne dpcscorebarsline
     stx PF1
     rts
     endif
     ifconst dpcscoreuse33
DPCS33START = *
DPCS33LOOP = DPCS33START + (dpcs33loop - dpcscore33)
DPCS33END = DPCS33START + (dpcs33bpl - dpcscore33) + 2
     if (DPCS33LOOP / 256) != (DPCS33END / 256)
     ds (((DPCS33LOOP / 256) + 1) * 256) - DPCS33LOOP, 0
     endif
; 3+3 (score33.asm): the players placed late on the line, their copies wrapped round to the left edge.
dpcscore33
     ldx #$a0
     stx HMP0
     sta WSYNC
     ldx #0                  ; 2  (2)
     stx GRP0                ; 3  (5)
     stx GRP1                ; 3  (8)
     ldx #<(SCOREPLACE3)     ; 2  (10)
     stx DF3LOW              ; 4  (14)
     ldx #(>(SCOREPLACE3)) & $0F ; 2 (16)
     stx DF3HI               ; 4  (20)
     ldx #<(SCOREPLACE4)     ; 2  (22)
     stx DF4LOW              ; 4  (26)
     ldx #(>(SCOREPLACE4)) & $0F ; 2 (28)
     stx DF4HI               ; 4  (32)
     ldy #7                  ; 2  (34)
     sty temp1               ; 3  (37)
     sty VDELP0              ; 3  (40)  @40
     ldx #$03                ; 2  (43)
     stx NUSIZ0              ; 3  (46)  @45
     stx NUSIZ1              ; 3  (49)  @48
     stx VDELP1              ; 3  (52)  @51
     ldx #$b0                ; 2  (54)
     stx HMP1                ; 3  (57)  @56
     lda #<DF2DATA           ; 2  (59)  4th digit
     sleep 3                 ; 3  (62)
     sta GRP0                ; 3  (65)  @64
     sta RESP0               ; 3  (68)  @67
     sta RESP1               ; 3  (71)  @70
     sta HMOVE               ; 3  (74)  @73
     ldx #7                  ; 2  (76/0)
dpcs33wait
     dex                     ; 2
     bne dpcs33wait          ; 3 / 2 (35)
     nop                     ; 2  (37)
     nop                     ; 2  (39)
     jmp dpcs33begin         ; 3  (42)
dpcs33loop
     sleep 5                 ; 5  (36)
     lda #<DF2DATA           ; 2  (38)  4th digit
     sta GRP0                ; 3  (41)  @40
dpcs33begin
     lda #<DF5DATA           ; 2  (43)  5th digit
     sleep 3                 ; 3  (46)
     sta GRP1                ; 3  (49)  @48
     lda #<DF4DATA           ; 2  (51)  6th digit
     sleep 3                 ; 3  (54)
     sta GRP0                ; 3  (57)  @56
     lda #<DF1DATA           ; 2  (59)  1st digit
     php                     ; 3
     plp                     ; 4
     sleep 3                 ; 3  (69)
     sta GRP1                ; 3  (72)  @71
     lda #<DF0DATA           ; 2  (74)  2nd digit
     ldx DF3DATA             ; 4  (2)   3rd digit
     dec temp1               ; 5  (7)
     jsr dpcsrts             ; 12 (19)
     sta GRP0                ; 3  (22)  @21
     stx GRP1                ; 3  (25)  @24
     sta GRP0                ; 3  (28)  @27
dpcs33bpl
     bpl dpcs33loop          ; 3  (31)
     ; (The clearing sooner than batari's, which made the line end too late for the WSYNC after the return (a frame a line longer): any time
     ; after the left score's last pixels (clock 116) and before the right score's (clock 201) draws the same picture. The padding lines
     ; and the return here, not through scorekernelpad, for the same reason.)
     ldx #0                  ; 2  (32)
     sleep 6                 ; 6  (38)
     stx GRP0                ; 3  (41)  @41
     stx GRP1                ; 3  (44)  @44
     stx PF1                 ; 3  (47)
     stx VDELP0              ; 3  (50)
     stx VDELP1              ; 3  (53)
     stx NUSIZ0              ; 3  (56)
     stx NUSIZ1              ; 3  (59)
     ifconst scorebarlines
     sta WSYNC
     jsr dpcscorebars
     endif
     ifconst scorepaddinglines
         if scorepaddinglines >= 1
             sta WSYNC
         endif
         if scorepaddinglines >= 2
             sta WSYNC
         endif
     endif
     rts
     endif
     ifconst dpcscoreuse42
DPCS42START = *
DPCS42LOOP = DPCS42START + (dpcs42loop - dpcscore42)
DPCS42END = DPCS42START + (dpcs42bpl - dpcscore42) + 2
     if (DPCS42LOOP / 256) != (DPCS42END / 256)
     ds (((DPCS42LOOP / 256) + 1) * 256) - DPCS42LOOP, 0
     endif
; 4+2 (score42.asm): the copies of both players two apart, narrowed to one apart in the middle of each line.
dpcscore42
     ldx #$e0
     stx HMP0
     ; (Fetcher 4 here: the line below has no cycle to spare before the RESP strobes.)
     ldx #<(SCOREPLACE4)
     stx DF4LOW
     ldx #(>(SCOREPLACE4)) & $0F
     stx DF4HI
     sta WSYNC
     ldx #0                  ; 2  (2)
     stx GRP0                ; 3  (5)
     stx GRP1                ; 3  (8)
     ldx #<(SCOREPLACE3)     ; 2  (10)
     stx DF3LOW              ; 4  (14)
     ldx #(>(SCOREPLACE3)) & $0F ; 2 (16)
     stx DF3HI               ; 4  (20)
     php                     ; 3
     plp                     ; 4
     nop                     ; 2
     nop                     ; 2  (31)
     sta RESP0               ; 3  (34)  @34
     sta RESP1               ; 3  (37)  @37
     ldy #7                  ; 2  (39)
     sty.w temp1             ; 4  (43)
     sty VDELP0              ; 3  (46)  @46
     ldx #$01                ; 2  (49)
     stx NUSIZ0              ; 3  (52)  @51
     stx NUSIZ1              ; 3  (55)  @54
     stx VDELP1              ; 3  (58)  @57
     ldx #$f0                ; 2  (60)
     stx HMP1                ; 3  (63)  @62
     lda #<DF1DATA           ; 2  (65)  1st digit
     sleep 3                 ; 3  (68)
     sta GRP0                ; 3  (71)  @70
     sta HMOVE               ; 3  (74)  @73
     jmp dpcs42begin         ; 3  (1)
dpcs42loop
     lda #<DF1DATA           ; 2  (66)  1st digit
     sta GRP0                ; 3  (69)  @68
     ldx #1                  ; 2  (71)
     stx NUSIZ1              ; 3  (74)  @73
     stx NUSIZ0              ; 3  (1)   @0
dpcs42begin
     sleep 3                 ; 3  (4)
     lda #<DF0DATA           ; 2  (6)   2nd digit
     sta GRP1                ; 3  (9)   @8
     lda #<DF3DATA           ; 2  (11)  3rd digit
     sleep 3                 ; 3  (14)
     sta GRP0                ; 3  (17)  @16
     ldy DF4DATA             ; 4  (21)  6th digit
     lda #<DF2DATA           ; 2  (23)  4th digit
     php                     ; 3
     plp                     ; 4
     nop                     ; 2
     nop                     ; 2  (34)
     sta GRP1                ; 3  (37)  @36
     lda #<DF5DATA           ; 2  (39)  5th digit
     sta GRP0                ; 3  (42)  @41
     ldx #4                  ; 2  (44)
     stx NUSIZ1              ; 3  (47)  @46
     stx NUSIZ0              ; 3  (50)  @49
     sty GRP1                ; 3  (53)  @52
     stx GRP0                ; 3  (56)  @55
     dec temp1               ; 5  (61)
dpcs42bpl
     bpl dpcs42loop          ; 3  (64)
     ldx #0                  ; 2  (65)
     sleep 8                 ; 8  (73)
     stx PF1                 ; 3  (76/0)
     stx GRP0                ; 3  (3)
     stx GRP1                ; 3  (6)
     stx VDELP0              ; 3  (9)
     stx VDELP1              ; 3  (12)
     stx NUSIZ0              ; 3  (15)
     stx NUSIZ1              ; 3  (18)
     ifconst scorebarlines
     jsr dpcscorebars
     sta WSYNC
     endif
     jmp scorekernelpad
     endif
     ifconst dpcscoreuse51
DPCS51START = *
DPCS51LOOP = DPCS51START + (dpcs51loop - dpcscore51)
DPCS51END = DPCS51START + (dpcs51bpl - dpcscore51) + 2
     if (DPCS51LOOP / 256) != (DPCS51END / 256)
     ds (((DPCS51LOOP / 256) + 1) * 256) - DPCS51LOOP, 0
     endif
; 5+1 (score51.asm): the second player one copy, the first three close copies.
dpcscore51
     ldx #$e0
     stx HMP0
     ; (Fetcher 4 here: the line below has no cycle to spare before the RESP strobes.)
     ldx #<(SCOREPLACE4)
     stx DF4LOW
     ldx #(>(SCOREPLACE4)) & $0F
     stx DF4HI
     sta WSYNC
     ldx #0                  ; 2  (2)
     stx GRP0                ; 3  (5)
     stx GRP1                ; 3  (8)
     ldx #<(SCOREPLACE3)     ; 2  (10)
     stx DF3LOW              ; 4  (14)
     ldx #(>(SCOREPLACE3)) & $0F ; 2 (16)
     stx DF3HI               ; 4  (20)
     php                     ; 3
     plp                     ; 4
     nop                     ; 2
     nop                     ; 2  (31)
     sta RESP0               ; 3  (34)  @34
     sta RESP1               ; 3  (37)  @37
     ldy #7                  ; 2  (39)
     sty.w temp1             ; 4  (43)
     sty VDELP0              ; 3  (46)  @46
     ldx #$03                ; 2  (49)
     stx NUSIZ0              ; 3  (52)  @51
     stx VDELP1              ; 3  (55)  @54
     ldx #$f1                ; 2  (57)
     stx HMP1                ; 3  (60)  @59
     stx NUSIZ1              ; 3  (63)  @62
     lda #<DF1DATA           ; 2  (65)  1st digit
     sleep 3                 ; 3  (68)
     sta GRP0                ; 3  (71)  @70
     sta HMOVE               ; 3  (74)  @73
     jmp dpcs51begin         ; 3  (1)
dpcs51loop
     lda #<DF1DATA           ; 2  (66)  1st digit
     sta GRP0                ; 3  (69)  @68
     ldx #1                  ; 2  (71)
     stx NUSIZ1              ; 3  (74)  @73
     sleep 3                 ; 3  (1)
dpcs51begin
     sleep 3                 ; 3  (4)
     lda #<DF0DATA           ; 2  (6)   2nd digit
     sta GRP1                ; 3  (9)   @8
     lda #<DF3DATA           ; 2  (11)  3rd digit
     sleep 3                 ; 3  (14)
     sta GRP0                ; 3  (17)  @16
     ldy DF4DATA             ; 4  (21)  6th digit
     lda #<DF2DATA           ; 2  (23)  4th digit
     php                     ; 3
     plp                     ; 4
     nop                     ; 2
     nop                     ; 2  (34)
     sta GRP1                ; 3  (37)  @36
     lda #<DF5DATA           ; 2  (39)  5th digit
     sta GRP0                ; 3  (42)  @41
     sty GRP1                ; 3  (45)  @44
     sta GRP0                ; 3  (48)  @47
     ldx #4                  ; 2  (50)
     stx NUSIZ1              ; 3  (53)  @52
     dec temp1               ; 5  (58)
     sleep 3                 ; 3  (61)
dpcs51bpl
     bpl dpcs51loop          ; 3  (64)
     ldx #0                  ; 2  (65)
     sleep 8                 ; 8  (73)
     stx PF1                 ; 3  (76/0)
     stx GRP0                ; 3  (3)
     stx GRP1                ; 3  (6)
     stx VDELP0              ; 3  (9)
     stx VDELP1              ; 3  (12)
     stx NUSIZ0              ; 3  (15)
     stx NUSIZ1              ; 3  (18)
     ifconst scorebarlines
     jsr dpcscorebars
     sta WSYNC
     endif
     jmp scorekernelpad
     endif
     endif ; dpcscorelayout

     endif ; noscore
