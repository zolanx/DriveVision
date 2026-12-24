package taskgroup

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestGroupCancelWaitsForRunningTask(t *testing.T) {
	group := New(context.Background())
	started := make(chan struct{})
	release := make(chan struct{})

	if err := group.Go(func(ctx context.Context) {
		close(started)
		<-ctx.Done()
		<-release
	}); err != nil {
		t.Fatalf("start task: %v", err)
	}

	<-started
	group.Cancel()

	waitDone := make(chan error, 1)
	go func() {
		waitDone <- group.Wait(context.Background())
	}()

	select {
	case err := <-waitDone:
		t.Fatalf("wait returned before task finished: %v", err)
	case <-time.After(30 * time.Millisecond):
	}

	close(release)
	if err := <-waitDone; err != nil {
		t.Fatalf("wait: %v", err)
	}
}

func TestGroupRejectsTasksAfterCancel(t *testing.T) {
	group := New(context.Background())
	group.Cancel()

	err := group.Go(func(context.Context) {})
	if !errors.Is(err, ErrClosed) {
		t.Fatalf("expected ErrClosed, got %v", err)
	}
}
