package cloudprovider

import (
	"context"
	"testing"
)

func TestMatchTransferredTargetFilesExpandsDirectoriesAndUsesTargetIDs(t *testing.T) {
	tree := map[string][]File{
		"target": {
			{FID: "unrelated", Name: "unrelated.mkv"},
			{FID: "target-dir", Name: "Show", IsDir: true},
			{FID: "target-special", Name: "Show.S00E01.mkv"},
		},
		"target-dir": {
			{FID: "target-nested", Name: "Show.S01E01.mkv", Size: 2048},
		},
	}
	result, err := matchTransferredTargetFiles(context.Background(), "target", []File{
		{FID: "share-dir", Name: "Show", IsDir: true},
		{FID: "share-special", Name: "Show.S00E01.mkv"},
	}, func(_ context.Context, parentID string) ([]File, error) {
		return tree[parentID], nil
	})
	if err != nil {
		t.Fatalf("match transferred files: %v", err)
	}
	if len(result) != 2 || result[0].FID != "target-nested" || result[1].FID != "target-special" {
		t.Fatalf("unexpected target files: %+v", result)
	}
}
