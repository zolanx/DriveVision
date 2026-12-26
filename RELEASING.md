# 发布流程

发版前按顺序完成下面的清单。Release 页面只展示给用户看的内容。

## 1. 确定版本号

- 版本号格式为 `major.minor.patch`，写在 `internal/version/VERSION`。
- 有新增功能升 minor（如 `1.10.0` → `1.11.0`），只有修复升 patch。

## 2. 更新版本号并同步

1. 修改 `internal/version/VERSION`。
2. 运行 `node scripts/sync-version.mjs`，同步 `web/package.json`、`web/package-lock.json`。
3. 运行 `node scripts/sync-version.mjs --check`，必须通过。
4. 运行 `go test ./internal/version ./cmd/drivevision ./internal/api ./internal/update ./internal/backup`。

## 3. 写 release notes

新建 `release-notes/v<版本号>.md`（例如 `release-notes/v1.11.0.md`），它就是 GitHub Release 的正文。

只写两类内容：

- `## 新增功能`：用户能感知的新能力，说清楚现在能做什么。
- `## 问题修复`：用户遇到的问题，说清楚修复后什么恢复正常。

不要写：

- 构建渠道、内部预览、未签名、签名状态。
- SHA-256、文件大小、安装路径、数据目录、随包组件等构建信息。
- commit hash、重构、测试、CI、依赖升级等开发者内容。

模板：

```markdown
## 新增功能

- ...

## 问题修复

- ...
```

没有新增功能就删掉「新增功能」一节，没有修复就删掉「问题修复」一节。用用户能看懂的话写，不要直接抄 commit message。`scripts/build-installer.ps1` 生成的 `dist/windows/*-notes.md` 只是本地构建记录，不要上传到 Release。

## 4. 提交并打标签

1. 提交版本号和 release notes。
2. 打附注标签：`git tag -a v<版本号> -m "release: v<版本号>"`。
3. 推送 `main`，再推送标签：`git push origin main`、`git push origin v<版本号>`。

## 5. 等待自动发布

推送 `v*` 标签会触发两个 GitHub Actions 工作流：

- `Release Windows desktop`：构建 Windows 安装包并创建或更新 GitHub Release。标题固定为 `DriveVision <版本号>`，正文取 `release-notes/v<标签>.md`。
- `Publish Docker image`：推送 Docker Hub 镜像，标签为 `<版本号>`、`<major>.<minor>` 和 `latest`。

## 6. 发布后检查

- 两个工作流都成功。
- Release 标题是 `DriveVision <版本号>`。
- Release 正文只有「新增功能」「问题修复」。
- Release 附件只有安装包，没有 `*-notes.md` 等构建说明。
- Docker Hub 出现新版本镜像。

## 补发已有标签

在 GitHub Actions 里手动运行 `Release Windows desktop`，`tag` 填已有标签（如 `v1.11.0`）。工作流会重新构建安装包并更新该 Release 的标题和正文，同时删除旧的构建说明附件。

如果没有对应的 `release-notes/v<标签>.md`，正文会退回 GitHub 自动生成的提交列表，所以补发前先补写 release notes。
