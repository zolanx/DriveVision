package domain

import (
	"context"
	"fmt"
	"slices"
	"sync"
	"testing"

	"github.com/zolanx/drivevision/internal/offline"
	"github.com/zolanx/drivevision/internal/store"
)

func offlineService(t *testing.T) *Service {
	t.Helper()
	s, db, _ := notificationTestService(t)
	if err := db.SavePluginInstallation(t.Context(), &store.PluginInstallation{PluginID: "pan115", Enabled: true, Status: "installed", Source: "builtin", Manifest: "{}", Config: "{}", Version: "1.0.0"}); err != nil {
		t.Fatal(err)
	}
	for id := int64(1); id <= 2; id++ {
		if err := db.DB.Create(&store.CloudAccount{ID: id, CloudClientID: "pan115", Status: "connected"}).Error; err != nil {
			t.Fatal(err)
		}
	}
	s.CloudOfflineCapabilities = func(context.Context, string) offline.Capabilities {
		return offline.Capabilities{Protocols: []string{"ed2k", "magnet"}, Cancel: true, RemoveTask: true}
	}
	s.CloudOffline = func(context.Context, int64, string, offline.Request) (offline.Result, error) {
		return offline.Result{Status: "downloading", RemoteID: "remote"}, nil
	}
	return s
}

func offlineInput(number int) OfflineInputItem {
	return OfflineInputItem{URL: fmt.Sprintf("ed2k://|file|test.mkv|1024|%032x|/", number), MediaType: "tv", ExternalID: "42", SeasonNumber: 1, EpisodeNumber: number}
}

func TestOfflineSubmissionHoldsTargetsAcrossAccountsAndRestart(t *testing.T) {
	s := offlineService(t)
	ctx := t.Context()
	input := OfflineSubmitInput{RequestID: "one", AccountID: 1, Mode: "library"}
	for i := 1; i <= 24; i++ {
		input.Items = append(input.Items, offlineInput(i))
	}
	input.Items = append(input.Items, offlineInput(5))
	id, err := s.SubmitOffline(ctx, input)
	if err != nil || id == 0 {
		t.Fatalf("submit: %d %v", id, err)
	}
	restarted := NewService(s.Store, s.Config, nil)
	again, err := restarted.SubmitOffline(ctx, input)
	if err != nil || again != id {
		t.Fatalf("repeat: %d %v", again, err)
	}
	active, err := restarted.ActiveOfflineEpisodes(ctx, "tv", "42", 1)
	if err != nil || len(active) != 24 || !slices.Contains(active, 5) {
		t.Fatalf("active episodes: %v %v", active, err)
	}
	alternate := offlineInput(25)
	alternate.EpisodeNumber = 5
	_, err = s.SubmitOffline(ctx, OfflineSubmitInput{RequestID: "two", AccountID: 2, Mode: "library", Items: []OfflineInputItem{alternate}})
	if app := AsAppError(err); app == nil || app.Code != "OFFLINE_DUPLICATE" {
		t.Fatalf("episode 5 already active: %v", err)
	}
}
func TestOfflineWorkersShareAccountLimitsAndRecoverByID(t *testing.T) {
	s := offlineService(t)
	ctx := t.Context()
	for account := int64(1); account <= 2; account++ {
		input := OfflineSubmitInput{RequestID: fmt.Sprint(account), AccountID: account, Mode: "library"}
		for i := 1; i <= 4; i++ {
			input.Items = append(input.Items, offlineInput(int(account)*10+i))
		}
		if _, err := s.SubmitOffline(ctx, input); err != nil {
			t.Fatal(err)
		}
	}
	var mu sync.Mutex
	downloads := map[int64]map[string]string{1: {}, 2: {}}
	s.CloudOffline = func(_ context.Context, account int64, action string, req offline.Request) (offline.Result, error) {
		mu.Lock()
		defer mu.Unlock()
		if action != "create" || req.URL == "" || req.TargetPath == "" || downloads[account][req.TargetPath] != "" {
			t.Errorf("duplicate or unexpected operation: %s %q", action, req.TargetPath)
		}
		id := fmt.Sprintf("remote-%d-%d", account, len(downloads[account])+1)
		downloads[account][req.TargetPath] = id
		return offline.Result{Status: "downloading", RemoteID: id}, nil
	}
	workers := []*Service{s, NewService(s.Store, s.Config, nil)}
	var group sync.WaitGroup
	for _, worker := range workers {
		worker.CloudOffline, worker.CloudOfflineCapabilities = s.CloudOffline, s.CloudOfflineCapabilities
	}
	for _, worker := range workers {
		group.Go(func() {
			if err := worker.RunOfflineOnce(ctx); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	for account, items := range downloads {
		if len(items) != 3 {
			t.Fatalf("account %d has %d active downloads", account, len(items))
		}
	}
}
