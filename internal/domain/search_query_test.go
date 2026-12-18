package domain

import "testing"

func TestStripSeasonQualifier(t *testing.T) {
	cases := map[string]string{
		"进击的巨人 第二季":          "进击的巨人",
		"The Bear S03":       "The Bear",
		"Severance Season 2": "Severance",
		"全12季":               "",
	}
	for input, expected := range cases {
		if got := stripSeasonQualifier(input); got != expected {
			t.Fatalf("stripSeasonQualifier(%q) = %q, want %q", input, got, expected)
		}
	}
}
