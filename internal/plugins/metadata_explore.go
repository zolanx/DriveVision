package plugins

import (
	"context"
	"encoding/json"

	"github.com/zolanx/drivevision/internal/domain"
)

func (m *Manager) requireExploreProvider(ctx context.Context, pluginID string) error {
	row, err := m.store.GetPluginInstallation(ctx, pluginID)
	if err != nil {
		return domain.NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+pluginID+"。")
	}
	manifest, err := m.Manifest(*row)
	if err != nil || !manifest.Permissions.MetadataProvider || !manifest.HasCapability("metadata-provider") {
		return domain.NewError("PROVIDER_NOT_SUPPORTED", "未找到支持条件探索的元数据源："+pluginID+"。")
	}
	return nil
}

func (m *Manager) ExploreOptions(ctx context.Context, pluginID string, filters map[string][]string) (domain.ExploreOptions, error) {
	if err := m.requireExploreProvider(ctx, pluginID); err != nil {
		return domain.ExploreOptions{}, err
	}
	if filters == nil {
		filters = map[string][]string{}
	}
	raw, err := m.Invoke(ctx, pluginID, "metadataProvider.exploreOptions", map[string]any{"filters": filters})
	if err != nil {
		return domain.ExploreOptions{}, err
	}
	var options domain.ExploreOptions
	if err := json.Unmarshal(raw, &options); err != nil {
		return domain.ExploreOptions{}, domain.NewError("METADATA_UPSTREAM_ERROR", "元数据源返回了无法识别的探索筛选定义。")
	}
	if options.Filters == nil {
		options.Filters = []domain.ExploreFilter{}
	}
	if options.Defaults == nil {
		options.Defaults = map[string][]string{}
	}
	return options, nil
}

func (m *Manager) ExploreMetadata(ctx context.Context, pluginID string, query domain.ExploreQuery) (domain.ExplorePage, error) {
	if err := m.requireExploreProvider(ctx, pluginID); err != nil {
		return domain.ExplorePage{}, err
	}
	if query.Page <= 0 {
		query.Page = 1
	}
	if query.Filters == nil {
		query.Filters = map[string][]string{}
	}
	raw, err := m.Invoke(ctx, pluginID, "metadataProvider.explore", map[string]any{
		"filters": query.Filters, "page": query.Page,
	})
	if err != nil {
		return domain.ExplorePage{}, err
	}
	var page domain.ExplorePage
	if err := json.Unmarshal(raw, &page); err != nil {
		return domain.ExplorePage{}, domain.NewError("METADATA_UPSTREAM_ERROR", "元数据源返回了无法识别的探索结果。")
	}
	if page.Items == nil {
		page.Items = []domain.MetadataSummary{}
	}
	return page, nil
}
