package instance

import "testing"

func TestLockRejectsSecondInstance(t *testing.T) {
	dir := t.TempDir()
	first, err := Acquire(dir)
	if err != nil {
		t.Fatalf("first acquire: %v", err)
	}
	if _, err := Acquire(dir); err == nil {
		t.Fatal("expected second acquire to fail")
	}
	first.Close()
	second, err := Acquire(dir)
	if err != nil {
		t.Fatalf("acquire after release: %v", err)
	}
	second.Close()
}
