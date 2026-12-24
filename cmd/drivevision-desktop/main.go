package main

import (
	"fmt"
	"os"
	_ "time/tzdata"

	"github.com/zolanx/drivevision/internal/desktophost"
)

func main() {
	if err := desktophost.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
