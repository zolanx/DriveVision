package domain

import (
	"context"
	"encoding/json"

	"github.com/zolanx/drivevision/internal/store"
)

func (s *Service) CloudFileCapabilities(ctx context.Context, pluginID string) CloudFileCapabilities {
	if s.CloudCapabilities != nil {
		return s.CloudCapabilities(ctx, pluginID)
	}
	return StaticCloudFileCapabilities(ctx, s.Store, pluginID)
}

func StaticCloudFileCapabilities(ctx context.Context, db *store.Store, pluginID string) CloudFileCapabilities {
	if definition := FindCloudClient(pluginID); definition != nil {
		capabilities := CloudFileCapabilities{
			Browse: definition.FileCapabilities["browse"],
			Move:   definition.FileCapabilities["move"],
			Copy:   definition.FileCapabilities["copy"],
			Delete: definition.FileCapabilities["delete"],
			Rename: definition.FileCapabilities["rename"],
		}
		if !capabilities.Browse {
			capabilities.BrowseReason = definition.FileCapabilityReasons["browse"]
		}
		if !capabilities.Move {
			capabilities.MoveReason = definition.FileCapabilityReasons["move"]
		}
		if !capabilities.Copy {
			capabilities.CopyReason = definition.FileCapabilityReasons["copy"]
		}
		if !capabilities.Delete {
			capabilities.DeleteReason = definition.FileCapabilityReasons["delete"]
		}
		if !capabilities.Rename {
			capabilities.RenameReason = definition.FileCapabilityReasons["rename"]
		}
		if capabilities.BrowseReason == "" && !capabilities.Browse {
			capabilities.BrowseReason = "当前网盘客户端不支持浏览目录。"
		}
		if capabilities.MoveReason == "" && !capabilities.Move {
			capabilities.MoveReason = "当前网盘客户端不支持文件移动。"
		}
		if capabilities.CopyReason == "" && !capabilities.Copy {
			capabilities.CopyReason = "当前网盘客户端不支持文件复制。"
		}
		if capabilities.DeleteReason == "" && !capabilities.Delete {
			capabilities.DeleteReason = "当前网盘客户端不支持删除文件。"
		}
		if capabilities.RenameReason == "" && !capabilities.Rename {
			capabilities.RenameReason = "当前网盘客户端不支持文件重命名。"
		}
		return capabilities
	}
	if db != nil {
		var row store.PluginInstallation
		if err := db.DB.WithContext(ctx).Where("plugin_id = ?", pluginID).First(&row).Error; err == nil {
			var manifest struct {
				Permissions struct {
					CloudFiles bool `json:"cloudFiles"`
				} `json:"permissions"`
			}
			if json.Unmarshal([]byte(row.Manifest), &manifest) == nil && manifest.Permissions.CloudFiles {
				return CloudFileCapabilities{
					Browse: true, Move: true, Copy: true, Delete: true, Rename: true,
				}
			}
		}
	}
	return CloudFileCapabilities{
		BrowseReason: "该网盘客户端未声明文件管理能力。",
		MoveReason:   "该网盘客户端未声明文件移动能力。",
		CopyReason:   "该网盘客户端未声明文件复制能力。",
		DeleteReason: "该网盘客户端未声明删除文件能力。",
		RenameReason: "该网盘客户端未声明文件重命名能力。",
	}
}
