//go:build !js

// Measures the time gopher2600 gives the ARM of a DPC+ (or CDF) cartridge: for each CALLFN, the 6507 cycles it waits while the coprocessor
// runs (the cartridge feeds it NOPs) and those cycles in ARM cycles (70 MHz), and each frame's scanlines. Fire is held on frames 90 to 95
// and 200 to 205, nothing else, so a run of the same ROM on 6502.ts (tests/emulator/dpcarmtime.cjs) sees the same input.
//
//	go run -mod=vendor ./armtime rom.bin [frames]
package main

import (
	"fmt"
	"os"
	"strconv"

	"github.com/jetsetilly/gopher2600/cartridgeloader"
	"github.com/jetsetilly/gopher2600/environment"
	"github.com/jetsetilly/gopher2600/hardware"
	"github.com/jetsetilly/gopher2600/hardware/preferences"
	"github.com/jetsetilly/gopher2600/hardware/riot/ports"
	"github.com/jetsetilly/gopher2600/hardware/riot/ports/plugging"
	"github.com/jetsetilly/gopher2600/hardware/television"
	"github.com/jetsetilly/gopher2600/hardware/television/frameinfo"
	"github.com/jetsetilly/gopher2600/hardware/television/signal"
)

type frames struct {
	done  bool
	lines int
}

func (c *frames) NewFrame(fi frameinfo.Current) error {
	c.done = true
	c.lines = fi.TotalScanlines
	return nil
}
func (c *frames) NewScanline(_ int) error                            { return nil }
func (c *frames) SetPixels(_ []signal.SignalAttributes, _ int) error { return nil }
func (c *frames) Reset()                                             {}
func (c *frames) EndRendering() error                                { return nil }

func main() {
	if len(os.Args) < 2 {
		fmt.Println("usage: armtime <rom> [frames]")
		os.Exit(2)
	}
	count := 600
	if len(os.Args) > 2 {
		count, _ = strconv.Atoi(os.Args[2])
	}
	romData, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	tv, err := television.NewTelevision("NTSC")
	if err != nil {
		panic(err)
	}
	tv.SetFPSLimit(false)
	prefs, err := preferences.NewPreferences()
	if err != nil {
		panic(err)
	}
	vcs, err := hardware.NewVCS(environment.MainEmulation, tv, nil, prefs)
	if err != nil {
		panic(err)
	}
	fr := &frames{}
	tv.AddPixelRenderer(fr)
	loader, err := cartridgeloader.NewLoaderFromData("rom", romData, "AUTO", "AUTO", nil, tv)
	if err != nil {
		panic(err)
	}
	if err := vcs.AttachCartridge(loader, nil); err != nil {
		panic(err)
	}
	press := func(down bool) {
		vcs.Input.HandleInputEvent(ports.InputEvent{Port: plugging.PortLeft, Ev: ports.Fire, D: down})
	}
	waiting := 0
	active := false
	calls := 0
	onCycle := func(isCycle bool) error {
		if !isCycle {
			return nil
		}
		now := vcs.Mem.Cart.GetBank(0x1000).ExecutingCoprocessor
		if now {
			waiting++
		} else if active {
			calls++
			fmt.Printf("call %d %d %.0f\n", calls, waiting, float64(waiting)*70000000.0/1193182.0)
			waiting = 0
		}
		active = now
		return nil
	}
	for f := 1; f <= count; f++ {
		switch f {
		case 90, 200:
			press(true)
		case 96, 206:
			press(false)
		}
		fr.done = false
		for !fr.done && !vcs.CPU.Jammed {
			if err := vcs.Step(onCycle); err != nil {
				panic(err)
			}
		}
		fmt.Printf("frame %d %d\n", f, fr.lines)
	}
}
