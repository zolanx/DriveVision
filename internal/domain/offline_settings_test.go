package domain

import "testing"

func TestOfflineSettingsUpgradeAndRestart(t *testing.T) {
	s, db, _ := notificationTestService(t)
	ctx := t.Context()
	settings, err := s.GetSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := settings.OfflineDownload; got != (OfflineSettings{Method: "share_first", Protocol: "auto", TimeoutHours: 24, PollSeconds: 60, Concurrency: 3, Retries: 3}) {
		t.Fatalf("old settings default to %+v", got)
	}
	want := OfflineSettings{Method: "offline_only", Protocol: "magnet_first", TimeoutHours: 48, PollSeconds: 10, Concurrency: 2, Retries: 0, AutoRemove: true}
	if _, err := s.SaveSettings(ctx, map[string]any{"offlineDownload": want}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveSettings(ctx, map[string]any{"offlineDownload": map[string]any{"concurrency": -1}}); err == nil {
		t.Fatal("accepted negative concurrency")
	}
	settings, err = NewService(db, s.Config, nil).GetSettings(ctx)
	if err != nil || settings.OfflineDownload != want {
		t.Fatalf("restart: %+v, %v", settings, err)
	}
}
