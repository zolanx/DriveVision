package cloudprovider

import (
	"context"
	"time"
)

type targetFileLister func(context.Context, string) ([]File, error)

func waitForTransferredTargetFiles(ctx context.Context, targetFolder string, expected []File, attempts int, lister targetFileLister) ([]File, error) {
	for attempt := 1; attempt <= attempts; attempt++ {
		files, err := matchTransferredTargetFiles(ctx, targetFolder, expected, lister)
		if err != nil {
			return nil, err
		}
		if len(files) > 0 {
			return files, nil
		}
		if attempt < attempts {
			sleep(ctx, time.Duration(attempt)*500*time.Millisecond)
		}
	}
	return nil, nil
}

func matchTransferredTargetFiles(ctx context.Context, targetFolder string, expected []File, lister targetFileLister) ([]File, error) {
	type fileKey struct {
		name  string
		isDir bool
	}
	entries, err := lister(ctx, targetFolder)
	if err != nil {
		return nil, err
	}
	available := map[fileKey][]File{}
	for _, entry := range entries {
		key := fileKey{name: entry.Name, isDir: entry.IsDir}
		available[key] = append(available[key], entry)
	}
	output := []File{}
	visited := map[string]bool{}
	var walk func(File) error
	walk = func(folder File) error {
		if folder.FID == "" || visited[folder.FID] {
			return nil
		}
		visited[folder.FID] = true
		children, err := lister(ctx, folder.FID)
		if err != nil {
			return err
		}
		for _, child := range children {
			if child.IsDir {
				if err := walk(child); err != nil {
					return err
				}
				continue
			}
			child.ParentID = folder.FID
			output = append(output, child)
		}
		return nil
	}
	for _, want := range expected {
		key := fileKey{name: want.Name, isDir: want.IsDir}
		matches := available[key]
		if len(matches) == 0 {
			continue
		}
		matched := matches[0]
		available[key] = matches[1:]
		if matched.IsDir {
			if err := walk(matched); err != nil {
				return nil, err
			}
			continue
		}
		output = append(output, matched)
	}
	return output, nil
}
