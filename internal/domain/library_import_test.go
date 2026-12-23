package domain

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/zolanx/drivevision/internal/store"
)

type fakeCloudNode struct {
	ID       string
	ParentID string
	Name     string
	IsDir    bool
	Size     int64
}

type pendingFakeCopy struct {
	node      fakeCloudNode
	hiddenFor int
}

type fakeCloud struct {
	mu            sync.Mutex
	files         map[string]*fakeCloudNode
	pendingCopies []pendingFakeCopy
	nextAuto      int
	listCalls     int
	moveCalls     int
	copyCalls     int
	deleteCalls   int
	renameCalls   int
	listBlockAt   int
	listGate      chan struct{}
	moveBlockAt   int
	moveGate      chan struct{}
	moveEntered   chan struct{}
	copyBlockAt   int
	copyGate      chan struct{}
	copyEntered   chan struct{}
	copyLagPolls  int
	listErr       error
	moveErr       error
	copyErr       error
	deleteErr     error
	renameErr     error
}

func newFakeCloud() *fakeCloud {
	return &fakeCloud{files: map[string]*fakeCloudNode{
		"root": {ID: "root", Name: "", IsDir: true},
	}}
}

func (c *fakeCloud) addFolder(id, parentID, name string) {
	if parentID == "" {
		parentID = "root"
	}
	c.files[id] = &fakeCloudNode{ID: id, ParentID: parentID, Name: name, IsDir: true}
}

func (c *fakeCloud) addFile(id, parentID, name string, size int64) {
	if parentID == "" {
		parentID = "root"
	}
	c.files[id] = &fakeCloudNode{ID: id, ParentID: parentID, Name: name, Size: size}
}

func (c *fakeCloud) list(ctx context.Context, parentID string) ([]CloudEntry, error) {
	c.mu.Lock()
	c.listCalls++
	call := c.listCalls
	blockAt := c.listBlockAt
	gate := c.listGate
	listErr := c.listErr
	c.mu.Unlock()
	if blockAt > 0 && call >= blockAt && gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if listErr != nil {
		return nil, listErr
	}
	if parentID == "" {
		parentID = "root"
	}
	for index := 0; index < len(c.pendingCopies); {
		pending := &c.pendingCopies[index]
		if pending.node.ParentID != parentID {
			index++
			continue
		}
		pending.hiddenFor--
		if pending.hiddenFor > 0 {
			index++
			continue
		}
		node := pending.node
		c.files[node.ID] = &node
		c.pendingCopies = append(c.pendingCopies[:index], c.pendingCopies[index+1:]...)
	}
	output := []CloudEntry{}
	for _, node := range c.files {
		if node.ParentID != parentID || node.ID == "root" {
			continue
		}
		output = append(output, CloudEntry{ID: node.ID, ParentID: node.ParentID, Name: node.Name, IsDir: node.IsDir, Size: node.Size})
	}
	sort.SliceStable(output, func(left, right int) bool { return output[left].Name < output[right].Name })
	return output, nil
}

func (c *fakeCloud) resolveLocked(folderPath string) (string, bool) {
	parent := "root"
	for _, segment := range PathSegments(folderPath) {
		found := ""
		for _, node := range c.files {
			if node.ParentID == parent && node.IsDir && node.Name == segment {
				found = node.ID
				break
			}
		}
		if found == "" {
			return "", false
		}
		parent = found
	}
	return parent, true
}

func (c *fakeCloud) ensurePathLocked(folderPath string) string {
	parent := "root"
	for _, segment := range PathSegments(folderPath) {
		found := ""
		for _, node := range c.files {
			if node.ParentID == parent && node.IsDir && node.Name == segment {
				found = node.ID
				break
			}
		}
		if found == "" {
			c.nextAuto++
			found = fmt.Sprintf("auto-dir-%d", c.nextAuto)
			c.files[found] = &fakeCloudNode{ID: found, ParentID: parent, Name: segment, IsDir: true}
		}
		parent = found
	}
	return parent
}

func (c *fakeCloud) move(ctx context.Context, fileIDs []string, targetPath string) error {
	c.mu.Lock()
	c.moveCalls++
	call := c.moveCalls
	blockAt := c.moveBlockAt
	gate := c.moveGate
	entered := c.moveEntered
	c.mu.Unlock()
	if entered != nil && call == blockAt {
		select {
		case entered <- struct{}{}:
		default:
		}
	}
	if blockAt > 0 && call == blockAt && gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.moveErr != nil {
		return c.moveErr
	}
	targetID, ok := c.resolveLocked(targetPath)
	if !ok {
		targetID = c.ensurePathLocked(targetPath)
	}
	for _, fileID := range fileIDs {
		node := c.files[fileID]
		if node == nil {
			return fmt.Errorf("文件不存在：%s", fileID)
		}
		node.ParentID = targetID
	}
	return nil
}

func (c *fakeCloud) copy(ctx context.Context, files []CloudEntry, targetPath string) error {
	c.mu.Lock()
	c.copyCalls++
	call := c.copyCalls
	blockAt := c.copyBlockAt
	gate := c.copyGate
	entered := c.copyEntered
	c.mu.Unlock()
	if entered != nil && call == blockAt {
		select {
		case entered <- struct{}{}:
		default:
		}
	}
	if blockAt > 0 && call == blockAt && gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.copyErr != nil {
		return c.copyErr
	}
	targetID, ok := c.resolveLocked(targetPath)
	if !ok {
		targetID = c.ensurePathLocked(targetPath)
	}
	for _, file := range files {
		source := c.files[file.ID]
		if source == nil {
			return fmt.Errorf("文件不存在：%s", file.ID)
		}
		c.nextAuto++
		node := fakeCloudNode{
			ID: fmt.Sprintf("copy-%d", c.nextAuto), ParentID: targetID,
			Name: source.Name, Size: source.Size,
		}
		if c.copyLagPolls > 0 {
			c.pendingCopies = append(c.pendingCopies, pendingFakeCopy{
				node: node, hiddenFor: c.copyLagPolls + 1,
			})
			continue
		}
		copied := node
		c.files[copied.ID] = &copied
	}
	return nil
}

func (c *fakeCloud) delete(ctx context.Context, files []CloudEntry) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.deleteCalls++
	if c.deleteErr != nil {
		return c.deleteErr
	}
	for _, file := range files {
		if _, ok := c.files[file.ID]; !ok {
			return fmt.Errorf("文件不存在：%s", file.ID)
		}
		delete(c.files, file.ID)
	}
	return nil
}

func (c *fakeCloud) rename(ctx context.Context, fileID, newName string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.renameCalls++
	if c.renameErr != nil {
		return c.renameErr
	}
	node := c.files[fileID]
	if node == nil {
		return fmt.Errorf("文件不存在：%s", fileID)
	}
	for _, other := range c.files {
		if other.ID != fileID && other.ParentID == node.ParentID && other.Name == newName {
			return fmt.Errorf("同名文件已存在：%s", newName)
		}
	}
	node.Name = newName
	return nil
}

func (c *fakeCloud) node(id string) *fakeCloudNode {
	c.mu.Lock()
	defer c.mu.Unlock()
	if node := c.files[id]; node != nil {
		copy := *node
		return &copy
	}
	return nil
}

func (c *fakeCloud) moveCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.moveCalls
}

func (c *fakeCloud) copyCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.copyCalls
}

func (c *fakeCloud) deleteCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.deleteCalls
}

func (c *fakeCloud) renameCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.renameCalls
}

func (c *fakeCloud) revealPendingCopies() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, pending := range c.pendingCopies {
		node := pending.node
		c.files[node.ID] = &node
	}
	c.pendingCopies = nil
}

func (c *fakeCloud) fileIDAtPath(path string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, node := range c.files {
		if node.IsDir || c.pathOfLocked(node) != path {
			continue
		}
		return node.ID
	}
	return ""
}

func (c *fakeCloud) pathOfLocked(node *fakeCloudNode) string {
	parts := []string{node.Name}
	parent := node.ParentID
	for parent != "" && parent != "root" {
		current := c.files[parent]
		if current == nil {
			break
		}
		parts = append([]string{current.Name}, parts...)
		parent = current.ParentID
	}
	return "/" + strings.Join(parts, "/")
}

func (c *fakeCloud) pathOf(id string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	node := c.files[id]
	if node == nil {
		return ""
	}
	return c.pathOfLocked(node)
}

func (c *fakeCloud) namesIn(parentID string) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	output := []string{}
	for _, node := range c.files {
		if node.ParentID == parentID {
			output = append(output, node.Name)
		}
	}
	sort.Strings(output)
	return output
}

type importTestEnv struct {
	service  *Service
	db       *store.Store
	cloud    *fakeCloud
	account  int64
	clouds   map[int64]*fakeCloud
	cloudsMu sync.RWMutex
	metadata *importMetadataFixture
}

type importMetadataFixture struct {
	details map[string]*MetadataDetail
	seasons map[string][]MetadataEpisode
	search  func(query string) []MetadataSummary
}

func newImportTestEnv(t *testing.T) *importTestEnv {
	t.Helper()
	service, db, _ := notificationTestService(t)
	ctx := context.Background()
	if err := service.EnsureDefaults(ctx); err != nil {
		t.Fatalf("ensure defaults: %v", err)
	}
	if _, err := service.SaveSettings(ctx, map[string]any{"activeModelId": ""}); err != nil {
		t.Fatalf("disable model: %v", err)
	}
	cloud := newFakeCloud()
	env := &importTestEnv{
		service: service, db: db, cloud: cloud, clouds: map[int64]*fakeCloud{},
		metadata: &importMetadataFixture{details: map[string]*MetadataDetail{}, seasons: map[string][]MetadataEpisode{}},
	}
	env.account = env.seedAccount(t, "pan115", "主账号")
	service.CloudList = func(ctx context.Context, accountID int64, parentID string) ([]CloudEntry, error) {
		return env.cloudFor(accountID).list(ctx, parentID)
	}
	service.CloudMove = func(ctx context.Context, accountID int64, fileIDs []string, targetPath string) error {
		return env.cloudFor(accountID).move(ctx, fileIDs, targetPath)
	}
	service.CloudCopy = func(ctx context.Context, accountID int64, files []CloudEntry, targetPath string) error {
		return env.cloudFor(accountID).copy(ctx, files, targetPath)
	}
	service.CloudDelete = func(ctx context.Context, accountID int64, files []CloudEntry) error {
		return env.cloudFor(accountID).delete(ctx, files)
	}
	service.CloudRename = func(ctx context.Context, accountID int64, fileID, newName string) error {
		return env.cloudFor(accountID).rename(ctx, fileID, newName)
	}
	service.ImportVerifyInterval = 3 * time.Second
	service.importVerifySleep = func(ctx context.Context, duration time.Duration) error {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
			return nil
		}
	}
	service.ImportSearchMetadata = func(ctx context.Context, query string) ([]MetadataSummary, error) {
		if env.metadata.search == nil {
			return nil, nil
		}
		return env.metadata.search(query), nil
	}
	service.ImportMetadataDetail = func(ctx context.Context, mediaType, externalID string) (*MetadataDetail, error) {
		detail := env.metadata.details[mediaType+":"+externalID]
		if detail == nil {
			return nil, NewError("MEDIA_NOT_FOUND", "not found")
		}
		return detail, nil
	}
	service.ImportMetadataSeason = func(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
		if episodes, ok := env.metadata.seasons[fmt.Sprintf("%s:%d", externalID, seasonNumber)]; ok {
			return episodes, nil
		}
		return []MetadataEpisode{}, nil
	}
	return env
}

func (e *importTestEnv) cloudFor(accountID int64) *fakeCloud {
	e.cloudsMu.RLock()
	defer e.cloudsMu.RUnlock()
	if cloud, ok := e.clouds[accountID]; ok {
		return cloud
	}
	return e.cloud
}

func (e *importTestEnv) setCloud(accountID int64, cloud *fakeCloud) {
	e.cloudsMu.Lock()
	defer e.cloudsMu.Unlock()
	e.clouds[accountID] = cloud
}

func (e *importTestEnv) seedAccount(t *testing.T, clientID, name string) int64 {
	t.Helper()
	ctx := context.Background()
	installation := &store.PluginInstallation{
		PluginID: clientID, Enabled: true, Config: "{}", Status: "installed",
		Version: "1.0.0", Manifest: `{}`, Source: "builtin",
	}
	if err := e.db.SavePluginInstallation(ctx, installation); err != nil {
		t.Fatalf("seed plugin %s: %v", clientID, err)
	}
	encrypted, err := e.service.Encrypt("cookie")
	if err != nil {
		t.Fatalf("encrypt: %v", err)
	}
	now := time.Now().UTC()
	account := store.CloudAccount{
		CloudClientID: clientID, DisplayName: name, CredentialType: "cookie",
		CredentialEncrypted: encrypted, Status: "connected", CreatedAt: now, UpdatedAt: now,
	}
	if err := e.db.DB.Create(&account).Error; err != nil {
		t.Fatalf("create account: %v", err)
	}
	return account.ID
}

func (e *importTestEnv) addMovie(externalID string, title string, year int, genres ...int) {
	summary := MetadataSummary{
		Source: "tmdb", ExternalID: externalID, MediaType: "movie",
		Title: title, OriginalTitle: title, Year: intPtr(year),
	}
	e.metadata.details["movie:"+externalID] = &MetadataDetail{
		MetadataSummary: summary,
		Genres:          []Genre{{ID: 1, Name: "Drama"}},
	}
	if len(genres) > 0 {
		summary.GenreIDs = genres
		e.metadata.details["movie:"+externalID].GenreIDs = genres
	}
}

func (e *importTestEnv) createImport(t *testing.T, folderID string, migrate, rename, subscribe bool) *LibraryImportView {
	t.Helper()
	view, err := e.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: e.account, FolderID: folderID,
		MigrateFiles: migrate, RenameFiles: rename, AddSubscriptions: subscribe,
	})
	if err != nil {
		t.Fatalf("create import: %v", err)
	}
	return waitForImport(t, e.service, view.ID)
}

func waitForImport(t *testing.T, service *Service, id int64) *LibraryImportView {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		view, err := service.LibraryImport(context.Background(), id)
		if err != nil {
			t.Fatalf("load import: %v", err)
		}
		if view.Status != "queued" && view.Status != "running" {
			return view
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatal("import did not finish in time")
	return nil
}

func findImportItem(view *LibraryImportView, fileID string) *LibraryImportItemView {
	for index := range view.Items {
		if view.Items[index].FileID == fileID {
			return &view.Items[index]
		}
	}
	return nil
}

func TestLibraryImportFullPipeline(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-movies", "root", "Movies")
	cloud.addFolder("f-inc", "f-movies", "Inception (2010)")
	cloud.addFolder("f-extras", "f-inc", "Extras")
	cloud.addFile("v-inc", "f-inc", "Inception.2010.1080p.mkv", 5<<30)
	cloud.addFile("s-inc", "f-inc", "Inception.2010.1080p.zh-CN.ass", 1000)
	cloud.addFile("v-sample", "f-inc", "Inception.2010.sample.mkv", 100)
	cloud.addFile("v-unknown", "f-inc", "random-clip.mkv", 500)
	cloud.addFile("v-extra", "f-extras", "featurette.mkv", 100)
	env.addMovie("27205", "Inception", 2010, 878)
	env.metadata.search = func(query string) []MetadataSummary {
		if query == "Inception" {
			return []MetadataSummary{{
				Source: "tmdb", ExternalID: "27205", MediaType: "movie",
				Title: "Inception", OriginalTitle: "Inception", Year: intPtr(2010),
			}}
		}
		return nil
	}

	view := env.createImport(t, "f-inc", true, true, true)
	if view.Status != "partial_failed" {
		t.Fatalf("status = %q, want partial_failed (one unmatched video)", view.Status)
	}
	if view.Stats["videos"] != float64(2) || view.Stats["unmatched"] != float64(1) {
		t.Fatalf("unexpected stats: %#v", view.Stats)
	}
	video := findImportItem(view, "v-inc")
	if video == nil {
		t.Fatal("missing matched video item")
	}
	targetDir := "/DriveVision/电影/Inception.2010.tmdb-27205"
	if video.State != "done" || !video.Migrated || !video.Renamed || !video.Registered || !video.Subscribed {
		t.Fatalf("unexpected video item: %+v", video)
	}
	if video.CurrentPath != targetDir+"/Inception.2010.mkv" {
		t.Fatalf("video current path = %q", video.CurrentPath)
	}
	if cloud.pathOf("v-inc") != "" {
		t.Fatalf("source video should be deleted after copy: %q", cloud.pathOf("v-inc"))
	}
	targetVideoID := cloud.fileIDAtPath(targetDir + "/Inception.2010.mkv")
	if targetVideoID == "" || targetVideoID == "v-inc" {
		t.Fatalf("copied video should have a new file id, got %q", targetVideoID)
	}
	subtitle := findImportItem(view, "s-inc")
	if subtitle == nil || subtitle.State != "done" || subtitle.VideoItemID == nil || *subtitle.VideoItemID != video.ID {
		t.Fatalf("unexpected subtitle item: %+v", subtitle)
	}
	if cloud.pathOf("s-inc") != "" {
		t.Fatalf("source subtitle should be deleted after copy: %q", cloud.pathOf("s-inc"))
	}
	if cloud.fileIDAtPath(targetDir+"/Inception.2010.zh-CN.ass") == "" {
		t.Fatal("copied subtitle not found in target")
	}
	if cloud.pathOf("v-sample") != "/Movies/Inception (2010)/Inception.2010.sample.mkv" {
		t.Fatalf("sample should stay in place: %q", cloud.pathOf("v-sample"))
	}
	if cloud.pathOf("v-extra") != "/Movies/Inception (2010)/Extras/featurette.mkv" {
		t.Fatalf("extras should stay in place: %q", cloud.pathOf("v-extra"))
	}
	if cloud.node("f-inc") == nil {
		t.Fatal("source folder should not be removed")
	}
	unknown := findImportItem(view, "v-unknown")
	if unknown == nil || unknown.State != "pending" || unknown.MatchStatus != "unmatched" {
		t.Fatalf("unexpected unmatched item: %+v", unknown)
	}
	if cloud.pathOf("v-unknown") != "/Movies/Inception (2010)/random-clip.mkv" {
		t.Fatalf("unmatched video must stay in place: %q", cloud.pathOf("v-unknown"))
	}

	var cloudFile store.CloudFile
	if err := env.db.DB.Where("remote_path = ?", targetDir+"/Inception.2010.mkv").First(&cloudFile).Error; err != nil {
		t.Fatalf("cloud file not registered: %v", err)
	}
	if cloudFile.RemoteFileID != targetVideoID || cloudFile.MediaItemID == 0 {
		t.Fatalf("unexpected cloud file: %+v", cloudFile)
	}
	var mediaItem store.MediaItem
	if err := env.db.DB.First(&mediaItem, cloudFile.MediaItemID).Error; err != nil {
		t.Fatalf("load media item: %v", err)
	}
	if mediaItem.CustomDirectoryPath == nil || *mediaItem.CustomDirectoryPath != "电影" {
		t.Fatalf("unexpected custom directory: %+v", mediaItem.CustomDirectoryPath)
	}
	var coverage store.CoverageRecord
	if err := env.db.DB.Where("external_id = ?", "27205").First(&coverage).Error; err != nil {
		t.Fatalf("coverage not created: %v", err)
	}
	if coverage.CloudFileID != cloudFile.ID || coverage.State != "present" {
		t.Fatalf("unexpected coverage: %+v", coverage)
	}
	var subscription store.Subscription
	if err := env.db.DB.Where("external_id = ?", "27205").First(&subscription).Error; err != nil {
		t.Fatalf("subscription not created: %v", err)
	}
	if subscription.TargetCloudAccountID == nil || *subscription.TargetCloudAccountID != env.account ||
		subscription.SubscriberSource != "system" || subscription.SubscriberName == nil || *subscription.SubscriberName != "import" {
		t.Fatalf("unexpected subscription: %+v", subscription)
	}

	tasks, err := env.service.ListTasks(context.Background(), "import", "", 1, 20)
	if err != nil || tasks.TotalCount != 1 || tasks.Items[0].Kind != "import" || tasks.Items[0].ImportVideos != 2 {
		t.Fatalf("unexpected import task list: %+v err=%v", tasks, err)
	}
	detail, err := env.service.GetTask(context.Background(), "import", view.ID)
	if err != nil || detail.Import == nil || len(detail.Import.Items) != 3 {
		t.Fatalf("unexpected import task detail: %+v err=%v", detail, err)
	}

	// Manual match continues the pipeline and creates no duplicate subscription.
	matched, err := env.service.ManualMatchLibraryImportItem(context.Background(), view.ID, unknown.ID, ManualMatchImportItemInput{
		MetadataSource: "tmdb", MediaType: "movie", ExternalID: "27205",
	})
	if err != nil {
		t.Fatalf("manual match: %v", err)
	}
	view = waitForImport(t, env.service, matched.ID)
	if view.Status != "partial_failed" {
		t.Fatalf("status after manual match = %q, want partial_failed (rename target already exists)", view.Status)
	}
	unknown = findImportItem(view, "v-unknown")
	if unknown == nil || unknown.State != "failed" || unknown.MatchMode != "manual" ||
		unknown.Migrated || unknown.Renamed || unknown.Registered || unknown.Subscribed {
		t.Fatalf("manual matched item not processed: %+v", unknown)
	}
	if unknown.ErrorMessage == nil || !strings.Contains(*unknown.ErrorMessage, "重命名目标已存在同名文件") {
		t.Fatalf("expected rename conflict error: %v", unknown.ErrorMessage)
	}
	if cloud.pathOf("v-unknown") != "/Movies/Inception (2010)/random-clip.mkv" {
		t.Fatalf("manual matched file path = %q", cloud.pathOf("v-unknown"))
	}
	if cloud.fileIDAtPath(targetDir+"/random-clip.mkv") != "" {
		t.Fatal("rename conflict must be detected before copying")
	}
	var subscriptionCount int64
	env.db.DB.Model(&store.Subscription{}).Where("external_id = ?", "27205").Count(&subscriptionCount)
	if subscriptionCount != 1 {
		t.Fatalf("subscription count = %d, want 1", subscriptionCount)
	}
	var scanTasks int64
	env.db.DB.Model(&store.MediaTask{}).
		Where("kind IN ?", []string{"scan", "work"}).
		Count(&scanTasks)
	if scanTasks != 0 {
		t.Fatalf("import must not trigger media scan tasks, got %d", scanTasks)
	}
}

func TestLibraryImportConflictKeepsSource(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-new", "f-src", "Movie.2010.mkv", 1000)
	cloud.addFolder("f-root", "root", "DriveVision")
	cloud.addFolder("f-cat", "f-root", "电影")
	cloud.addFolder("f-target", "f-cat", "Movie.2010.tmdb-100")
	cloud.addFile("v-old", "f-target", "Movie.2010.mkv", 2000)
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	view := env.createImport(t, "f-src", true, false, true)
	if view.Status != "failed" {
		t.Fatalf("status = %q, want failed", view.Status)
	}
	item := findImportItem(view, "v-new")
	if item == nil || item.State != "failed" || item.Migrated || item.Registered || item.Subscribed {
		t.Fatalf("unexpected conflict item: %+v", item)
	}
	if item.ErrorMessage == nil || !strings.Contains(*item.ErrorMessage, "同名文件") {
		t.Fatalf("expected conflict error, got %v", item.ErrorMessage)
	}
	if cloud.pathOf("v-new") != "/Incoming/Movie.2010.mkv" {
		t.Fatalf("conflicting source must stay in place: %q", cloud.pathOf("v-new"))
	}
	if cloud.pathOf("v-old") != "/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.mkv" {
		t.Fatalf("existing target file changed: %q", cloud.pathOf("v-old"))
	}
	var files, subscriptions int64
	env.db.DB.Model(&store.CloudFile{}).Count(&files)
	env.db.DB.Model(&store.Subscription{}).Count(&subscriptions)
	if files != 0 || subscriptions != 0 {
		t.Fatalf("conflict must not register or subscribe: files=%d subscriptions=%d", files, subscriptions)
	}
}

func TestLibraryImportCopyVerificationRetries(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
	cloud.copyLagPolls = 1
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	var waits []time.Duration
	env.service.importVerifySleep = func(ctx context.Context, duration time.Duration) error {
		waits = append(waits, duration)
		return nil
	}
	view := env.createImport(t, "f-src", true, true, true)
	if view.Status != "succeeded" {
		t.Fatalf("status = %q, want succeeded: %+v", view.Status, view.Items)
	}
	item := findImportItem(view, "v-1")
	if item == nil || item.State != "done" || !item.Migrated || !item.Renamed || !item.SourceDeleted || !item.Registered || !item.Subscribed {
		t.Fatalf("unexpected item: %+v", item)
	}
	if len(waits) != 1 || waits[0] != 3*time.Second {
		t.Fatalf("verify waits = %v, want one 3s retry", waits)
	}
	if cloud.copyCount() != 1 || cloud.deleteCount() != 1 {
		t.Fatalf("copy/delete calls = %d/%d, want 1/1", cloud.copyCount(), cloud.deleteCount())
	}
	if cloud.pathOf("v-1") != "" {
		t.Fatalf("source should be deleted after verified rename: %q", cloud.pathOf("v-1"))
	}
	targetID := cloud.fileIDAtPath("/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.mkv")
	if targetID == "" || targetID == "v-1" {
		t.Fatalf("target copied file id = %q", targetID)
	}
}

func TestLibraryImportCopyVerificationGivesUpAndRetryAdopts(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
	cloud.copyLagPolls = 4
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	var waits []time.Duration
	env.service.importVerifySleep = func(ctx context.Context, duration time.Duration) error {
		waits = append(waits, duration)
		return nil
	}
	view := env.createImport(t, "f-src", true, true, false)
	if view.Status != "failed" {
		t.Fatalf("status = %q, want failed", view.Status)
	}
	item := findImportItem(view, "v-1")
	if item == nil || item.State != "failed" || item.Migrated || item.Registered {
		t.Fatalf("unexpected failed item: %+v", item)
	}
	if item.ErrorMessage == nil || !strings.Contains(*item.ErrorMessage, "已重试 3 次") {
		t.Fatalf("expected retry exhaustion message, got %v", item.ErrorMessage)
	}
	if len(waits) != 3 {
		t.Fatalf("verify waits = %d, want 3 retries", len(waits))
	}
	for _, wait := range waits {
		if wait != 3*time.Second {
			t.Fatalf("verify wait = %v, want 3s", wait)
		}
	}
	if cloud.pathOf("v-1") != "/Incoming/Movie.2010.1080p.mkv" {
		t.Fatalf("source should be preserved after verify timeout: %q", cloud.pathOf("v-1"))
	}
	if cloud.copyCount() != 1 || cloud.deleteCount() != 0 {
		t.Fatalf("copy/delete calls = %d/%d, want 1/0", cloud.copyCount(), cloud.deleteCount())
	}

	cloud.revealPendingCopies()
	cloud.copyLagPolls = 0
	retried, err := env.service.RetryLibraryImport(context.Background(), view.ID)
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	view = waitForImport(t, env.service, retried.ID)
	if view.Status != "succeeded" {
		t.Fatalf("status after retry = %q, want succeeded: %+v", view.Status, view.Items)
	}
	if cloud.copyCount() != 1 {
		t.Fatalf("retry must adopt existing copy, copy calls = %d", cloud.copyCount())
	}
	if cloud.deleteCount() != 1 || cloud.pathOf("v-1") != "" {
		t.Fatalf("retry should delete source once: delete=%d source=%q", cloud.deleteCount(), cloud.pathOf("v-1"))
	}
	if cloud.fileIDAtPath("/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.mkv") == "" {
		t.Fatal("renamed target file not found after retry")
	}
}

func TestLibraryImportRenameFailureDuringMigrationKeepsSource(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
	cloud.renameErr = errors.New("rename denied")
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	view := env.createImport(t, "f-src", true, true, true)
	item := findImportItem(view, "v-1")
	if item == nil || item.State != "failed" || !item.Migrated || item.Renamed || item.Registered || item.Subscribed {
		t.Fatalf("unexpected rename failure item: %+v", item)
	}
	if item.ErrorMessage == nil || !strings.Contains(*item.ErrorMessage, "重命名失败") {
		t.Fatalf("expected rename failure message, got %v", item.ErrorMessage)
	}
	if cloud.pathOf("v-1") != "/Incoming/Movie.2010.1080p.mkv" {
		t.Fatalf("source should remain when rename fails: %q", cloud.pathOf("v-1"))
	}
	if cloud.deleteCount() != 0 {
		t.Fatalf("delete must not run when rename fails: %d", cloud.deleteCount())
	}
	if cloud.fileIDAtPath("/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.1080p.mkv") == "" {
		t.Fatal("copied target should remain when rename fails")
	}
}

func TestLibraryImportDeleteFailureRetriesOnlyDelete(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
	cloud.addFile("s-1", "f-src", "Movie.2010.1080p.zh-CN.ass", 100)
	cloud.deleteErr = errors.New("delete denied")
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	view := env.createImport(t, "f-src", true, true, true)
	video := findImportItem(view, "v-1")
	subtitle := findImportItem(view, "s-1")
	if video == nil || video.State != "failed" || !video.Migrated || video.SourceDeleted || !video.Renamed || video.Registered || video.Subscribed {
		t.Fatalf("unexpected delete failure video: %+v", video)
	}
	if video.ErrorMessage == nil || !strings.Contains(*video.ErrorMessage, "删除原文件失败") {
		t.Fatalf("expected delete failure message, got %v", video.ErrorMessage)
	}
	if subtitle == nil || subtitle.State != "pending" || subtitle.Migrated {
		t.Fatalf("subtitle must wait for video deletion: %+v", subtitle)
	}
	if cloud.pathOf("v-1") != "/Incoming/Movie.2010.1080p.mkv" {
		t.Fatalf("source video should remain on delete failure: %q", cloud.pathOf("v-1"))
	}
	if cloud.pathOf("s-1") != "/Incoming/Movie.2010.1080p.zh-CN.ass" {
		t.Fatalf("subtitle should stay in source: %q", cloud.pathOf("s-1"))
	}
	if cloud.copyCount() != 1 || cloud.renameCount() != 1 || cloud.deleteCount() != 1 {
		t.Fatalf("calls before retry: copy=%d rename=%d delete=%d", cloud.copyCount(), cloud.renameCount(), cloud.deleteCount())
	}

	cloud.deleteErr = nil
	retried, err := env.service.RetryLibraryImport(context.Background(), view.ID)
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	view = waitForImport(t, env.service, retried.ID)
	if view.Status != "succeeded" {
		t.Fatalf("status after retry = %q, want succeeded: %+v", view.Status, view.Items)
	}
	if cloud.copyCount() != 2 || cloud.renameCount() != 2 {
		t.Fatalf("retry should only delete video and migrate subtitle: copy=%d rename=%d", cloud.copyCount(), cloud.renameCount())
	}
	if cloud.deleteCount() != 3 {
		t.Fatalf("delete calls = %d, want 3 (video retry + video source + subtitle source)", cloud.deleteCount())
	}
	if cloud.pathOf("v-1") != "" || cloud.pathOf("s-1") != "" {
		t.Fatalf("sources should be deleted after retry: video=%q subtitle=%q", cloud.pathOf("v-1"), cloud.pathOf("s-1"))
	}
	retriedVideo := findImportItem(view, "v-1")
	if retriedVideo == nil || !retriedVideo.SourceDeleted {
		t.Fatalf("video should be marked source deleted after retry: %+v", retriedVideo)
	}
	var file store.CloudFile
	if err := env.db.DB.Where("remote_path = ?", "/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.mkv").First(&file).Error; err != nil {
		t.Fatalf("target video should be registered: %v", err)
	}
	if file.RemoteFileID == "" || file.RemoteFileID == "v-1" {
		t.Fatalf("registered file id = %q, want copied target id", file.RemoteFileID)
	}
}

func TestLibraryImportSameFileIDIsIdempotent(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFolder("f-root", "root", "DriveVision")
	cloud.addFolder("f-cat", "f-root", "电影")
	cloud.addFolder("f-target", "f-cat", "Movie.2010.tmdb-100")
	cloud.addFile("v-1", "f-target", "Movie.2010.mkv", 1000)
	env.addMovie("100", "Movie", 2010)
	now := time.Now().UTC()
	row := store.LibraryImport{
		CloudAccountID: env.account, CloudClientID: "pan115", FolderID: "f-src", FolderPath: "/Incoming",
		FolderName: "Incoming", MigrateFiles: true, Status: "queued", Stats: "{}", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&row).Error; err != nil {
		t.Fatalf("create import row: %v", err)
	}
	item := store.LibraryImportItem{
		ImportID: row.ID, CloudAccountID: env.account, FileID: "v-1", ParentID: "f-src",
		FileName: "Movie.2010.mkv", WorkKey: "movie|2010|", SourcePath: "/Incoming/Movie.2010.mkv",
		CurrentPath: "/Incoming/Movie.2010.mkv", Size: 1000, MatchMode: "deterministic",
		MatchStatus: "matched", MetadataSource: "tmdb", ExternalID: "100", Title: "Movie",
		Year: intPtr(2010), MediaType: "movie", State: "pending", Candidates: "[]", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&item).Error; err != nil {
		t.Fatalf("create item row: %v", err)
	}
	env.service.runLibraryImport(row.ID)
	view, err := env.service.LibraryImport(context.Background(), row.ID)
	if err != nil {
		t.Fatalf("load import: %v", err)
	}
	if view.Status != "succeeded" {
		t.Fatalf("status = %q, want succeeded", view.Status)
	}
	processed := findImportItem(view, "v-1")
	if processed == nil || !processed.Migrated || !processed.Registered || processed.State != "done" {
		t.Fatalf("unexpected idempotent item: %+v", processed)
	}
	if cloud.moveCount() != 0 {
		t.Fatalf("same file id already in target should not move again, moveCalls=%d", cloud.moveCount())
	}
	if cloud.copyCount() != 0 || cloud.deleteCount() != 0 {
		t.Fatalf("same file id already in target should not copy or delete: copy=%d delete=%d", cloud.copyCount(), cloud.deleteCount())
	}
	var files int64
	env.db.DB.Model(&store.CloudFile{}).Count(&files)
	if files != 1 {
		t.Fatalf("cloud file count = %d, want 1", files)
	}
}

func TestLibraryImportFailureSemantics(t *testing.T) {
	t.Run("migration failure skips registration and subscription", func(t *testing.T) {
		env := newImportTestEnv(t)
		cloud := env.cloud
		cloud.addFolder("f-src", "root", "Incoming")
		cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
		cloud.copyErr = errors.New("upstream denied")
		env.addMovie("100", "Movie", 2010)
		env.metadata.search = func(query string) []MetadataSummary {
			return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
		}
		view := env.createImport(t, "f-src", true, false, true)
		item := findImportItem(view, "v-1")
		if view.Status != "failed" || item == nil || item.State != "failed" || !strings.Contains(*item.ErrorMessage, "复制文件失败") {
			t.Fatalf("unexpected migration failure: status=%s item=%+v", view.Status, item)
		}
		if item.Registered || item.Subscribed {
			t.Fatalf("migration failure must not register/subscribe: %+v", item)
		}
		var files, subscriptions int64
		env.db.DB.Model(&store.CloudFile{}).Count(&files)
		env.db.DB.Model(&store.Subscription{}).Count(&subscriptions)
		if files != 0 || subscriptions != 0 {
			t.Fatalf("unexpected records: files=%d subscriptions=%d", files, subscriptions)
		}
		if cloud.pathOf("v-1") != "/Incoming/Movie.2010.1080p.mkv" {
			t.Fatalf("source should be preserved: %q", cloud.pathOf("v-1"))
		}
	})

	t.Run("migration conflict keeps matched subtitle in place", func(t *testing.T) {
		env := newImportTestEnv(t)
		cloud := env.cloud
		cloud.addFolder("f-src", "root", "Incoming")
		cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
		cloud.addFile("s-1", "f-src", "Movie.2010.1080p.zh-CN.ass", 100)
		cloud.addFolder("f-root", "root", "DriveVision")
		cloud.addFolder("f-cat", "f-root", "电影")
		cloud.addFolder("f-target", "f-cat", "Movie.2010.tmdb-100")
		cloud.addFile("v-old", "f-target", "Movie.2010.1080p.mkv", 2000)
		env.addMovie("100", "Movie", 2010)
		env.metadata.search = func(query string) []MetadataSummary {
			return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
		}
		view := env.createImport(t, "f-src", true, false, false)
		video := findImportItem(view, "v-1")
		subtitle := findImportItem(view, "s-1")
		if video == nil || video.State != "failed" || video.Migrated {
			t.Fatalf("unexpected conflict video: %+v", video)
		}
		if subtitle == nil || subtitle.State != "pending" || subtitle.Migrated {
			t.Fatalf("subtitle must wait for video migration: %+v", subtitle)
		}
		if cloud.pathOf("s-1") != "/Incoming/Movie.2010.1080p.zh-CN.ass" {
			t.Fatalf("subtitle should stay in source: %q", cloud.pathOf("s-1"))
		}
		if view.Status != "partial_failed" {
			t.Fatalf("status = %q, want partial_failed", view.Status)
		}
	})

	t.Run("rename failure still registers and subscribes", func(t *testing.T) {
		env := newImportTestEnv(t)
		cloud := env.cloud
		cloud.addFolder("f-src", "root", "Incoming")
		cloud.addFile("v-1", "f-src", "Movie.2010.1080p.mkv", 1000)
		cloud.renameErr = errors.New("rename denied")
		env.addMovie("100", "Movie", 2010)
		env.metadata.search = func(query string) []MetadataSummary {
			return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
		}
		view := env.createImport(t, "f-src", false, true, true)
		item := findImportItem(view, "v-1")
		if item == nil || item.State != "done" || item.Renamed || !item.Registered || !item.Subscribed {
			t.Fatalf("unexpected rename failure item: %+v", item)
		}
		if item.ErrorMessage == nil || !strings.Contains(*item.ErrorMessage, "重命名失败") {
			t.Fatalf("expected rename warning: %v", item.ErrorMessage)
		}
		if cloud.pathOf("v-1") != "/Incoming/Movie.2010.1080p.mkv" {
			t.Fatalf("rename failure must keep actual path: %q", cloud.pathOf("v-1"))
		}
		var file store.CloudFile
		if err := env.db.DB.Where("remote_file_id = ?", "v-1").First(&file).Error; err != nil {
			t.Fatalf("file should be registered: %v", err)
		}
		if file.RemotePath != "/Incoming/Movie.2010.1080p.mkv" {
			t.Fatalf("registered path = %q", file.RemotePath)
		}
		var subscriptions int64
		env.db.DB.Model(&store.Subscription{}).Count(&subscriptions)
		if subscriptions != 1 {
			t.Fatalf("subscription count = %d, want 1", subscriptions)
		}
		if view.Status != "partial_failed" {
			t.Fatalf("status = %q, want partial_failed", view.Status)
		}
	})

	t.Run("subscription failure keeps files", func(t *testing.T) {
		env := newImportTestEnv(t)
		cloud := env.cloud
		cloud.addFolder("f-src", "root", "Incoming")
		cloud.addFile("v-1", "f-src", "Show.S01E01.1080p.mkv", 1000)
		env.metadata.details["tv:200"] = &MetadataDetail{MetadataSummary: MetadataSummary{
			Source: "tmdb", ExternalID: "200", MediaType: "tv", Title: "Show", OriginalTitle: "Show", Year: intPtr(2020),
		}}
		env.metadata.search = func(query string) []MetadataSummary {
			return []MetadataSummary{{Source: "tmdb", ExternalID: "200", MediaType: "tv", Title: "Show", Year: intPtr(2020)}}
		}
		env.service.ImportMetadataSeason = func(ctx context.Context, externalID string, seasonNumber int) ([]MetadataEpisode, error) {
			return nil, errors.New("season upstream down")
		}
		view := env.createImport(t, "f-src", false, false, true)
		item := findImportItem(view, "v-1")
		if item == nil || item.State != "done" || !item.Registered || item.Subscribed {
			t.Fatalf("unexpected subscription failure item: %+v", item)
		}
		if item.ErrorMessage == nil || !strings.Contains(*item.ErrorMessage, "添加订阅失败") {
			t.Fatalf("expected subscription warning: %v", item.ErrorMessage)
		}
		var files, subscriptions int64
		env.db.DB.Model(&store.CloudFile{}).Count(&files)
		env.db.DB.Model(&store.Subscription{}).Count(&subscriptions)
		if files != 1 || subscriptions != 0 {
			t.Fatalf("unexpected records: files=%d subscriptions=%d", files, subscriptions)
		}
	})
}

func TestLibraryImportLeavesExistingSubscriptionUntouched(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.mkv", 1000)
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	other := env.seedAccount(t, "quark", "夸克账号")
	now := time.Now().UTC()
	existing := store.Subscription{
		MetadataSource: "tmdb", ExternalID: "100", MediaType: "movie", SeasonNumber: 0,
		Title: "Movie", Year: intPtr(2010), TargetCloudAccountID: &other, Status: "active",
		CompletionMode: "automatic", SubscriberSource: "manual", SubscriberName: stringPtr("alice"),
		CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&existing).Error; err != nil {
		t.Fatalf("create existing subscription: %v", err)
	}
	view := env.createImport(t, "f-src", false, false, true)
	item := findImportItem(view, "v-1")
	if item == nil || item.State != "done" || !item.Subscribed {
		t.Fatalf("expected subscribed item: %+v", item)
	}
	var rows []store.Subscription
	if err := env.db.DB.Where("external_id = ?", "100").Find(&rows).Error; err != nil {
		t.Fatalf("load subscriptions: %v", err)
	}
	if len(rows) != 1 || rows[0].TargetCloudAccountID == nil || *rows[0].TargetCloudAccountID != other ||
		rows[0].SubscriberSource != "manual" || rows[0].SubscriberName == nil || *rows[0].SubscriberName != "alice" {
		t.Fatalf("existing subscription changed: %+v", rows)
	}
}

func TestLibraryImportMultiVersionCoverage(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1080", "f-src", "Movie.2010.1080p.mkv", 1<<30)
	cloud.addFile("v-2160", "f-src", "Movie.2010.2160p.mkv", 4<<30)
	env.addMovie("100", "Movie", 2010)
	env.addMovie("101", "Preferred", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		switch query {
		case "Movie":
			return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
		case "Preferred":
			return []MetadataSummary{{Source: "tmdb", ExternalID: "101", MediaType: "movie", Title: "Preferred", Year: intPtr(2010)}}
		}
		return nil
	}
	view := env.createImport(t, "f-src", false, false, false)
	if view.Status != "succeeded" {
		t.Fatalf("status = %q, want succeeded", view.Status)
	}
	var files []store.CloudFile
	env.db.DB.Where("remote_file_id IN ?", []string{"v-1080", "v-2160"}).Order("id").Find(&files)
	if len(files) != 2 {
		t.Fatalf("expected both versions kept, got %d", len(files))
	}
	var coverage store.CoverageRecord
	if err := env.db.DB.Where("external_id = ?", "100").First(&coverage).Error; err != nil {
		t.Fatalf("coverage: %v", err)
	}
	if coverage.CloudFileID != files[1].ID {
		t.Fatalf("coverage should pick larger version, got %d want %d", coverage.CloudFileID, files[1].ID)
	}

	cloud.addFolder("f-pref", "root", "Preferred")
	cloud.addFile("v-pref-1080", "f-pref", "Preferred.2010.1080p.mkv", 1<<30)
	cloud.addFile("v-pref-2160", "f-pref", "Preferred.2010.2160p.mkv", 4<<30)
	if _, err := env.service.SaveSettings(context.Background(), map[string]any{"sourcePreferences": []string{"1080p"}}); err != nil {
		t.Fatalf("save preferences: %v", err)
	}
	prefView := env.createImport(t, "f-pref", false, false, false)
	if prefView.Status != "succeeded" {
		t.Fatalf("preferred import status = %q, want succeeded", prefView.Status)
	}
	var prefFiles []store.CloudFile
	env.db.DB.Where("remote_file_id IN ?", []string{"v-pref-1080", "v-pref-2160"}).Order("id").Find(&prefFiles)
	if len(prefFiles) != 2 {
		t.Fatalf("expected both preferred versions kept, got %d", len(prefFiles))
	}
	var prefCoverage store.CoverageRecord
	if err := env.db.DB.Where("external_id = ?", "101").First(&prefCoverage).Error; err != nil {
		t.Fatalf("reload coverage: %v", err)
	}
	if prefCoverage.CloudFileID != prefFiles[0].ID {
		t.Fatalf("coverage should honor source preference, got %d want %d", prefCoverage.CloudFileID, prefFiles[0].ID)
	}
}

func TestLibraryImportConcurrencyAndCapabilities(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.mkv", 1000)
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	gate := make(chan struct{})
	cloud.listBlockAt = 3
	cloud.listGate = gate
	first, err := env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: env.account, FolderID: "f-src",
	})
	if err != nil {
		t.Fatalf("create first import: %v", err)
	}
	if _, err := env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: env.account, FolderID: "f-src",
	}); err == nil {
		t.Fatal("same account concurrent import should be rejected")
	} else if appErr := AsAppError(err); appErr == nil || appErr.Code != "IMPORT_ACCOUNT_BUSY" {
		t.Fatalf("unexpected same-account error: %v", err)
	}
	otherAccount := env.seedAccount(t, "quark", "另一账号")
	otherCloud := newFakeCloud()
	otherCloud.addFolder("f-other", "root", "Incoming")
	env.setCloud(otherAccount, otherCloud)
	second, err := env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: otherAccount, FolderID: "f-other",
	})
	if err != nil {
		t.Fatalf("different account should run in parallel: %v", err)
	}
	close(gate)
	waitForImport(t, env.service, first.ID)
	waitForImport(t, env.service, second.ID)

	guangyaAccount := env.seedAccount(t, "guangya", "光鸭账号")
	_, err = env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: guangyaAccount, FolderID: "", MigrateFiles: true,
	})
	if err == nil {
		t.Fatal("guangya move should be rejected")
	}
	if appErr := AsAppError(err); appErr == nil || appErr.Code != "IMPORT_UNSUPPORTED" || !strings.Contains(appErr.Message, "光鸭") {
		t.Fatalf("unexpected guangya capability error: %v", err)
	}
	folders, err := env.service.BrowseLibraryImportFolders(context.Background(), guangyaAccount, "", "")
	if err != nil {
		t.Fatalf("guangya browse should still work: %v", err)
	}
	if len(folders.Breadcrumbs) != 1 || folders.Breadcrumbs[0].Name != "根目录" {
		t.Fatalf("unexpected breadcrumbs: %+v", folders.Breadcrumbs)
	}
	pan123Account := env.seedAccount(t, "pan123", "123 账号")
	_, err = env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: pan123Account, FolderID: "", MigrateFiles: true,
	})
	if err == nil {
		t.Fatal("pan123 migration should be rejected when copy is unsupported")
	}
	if appErr := AsAppError(err); appErr == nil || appErr.Code != "IMPORT_UNSUPPORTED" || !strings.Contains(appErr.Message, "复制") {
		t.Fatalf("unexpected pan123 capability error: %v", err)
	}
}

func TestLibraryImportStopWaitsForCurrentCloudOperation(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.mkv", 1000)
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	cloud.copyBlockAt = 1
	cloud.copyGate = make(chan struct{})
	cloud.copyEntered = make(chan struct{}, 1)
	view, err := env.service.CreateLibraryImport(context.Background(), CreateLibraryImportInput{
		CloudAccountID: env.account, FolderID: "f-src", MigrateFiles: true,
	})
	if err != nil {
		t.Fatalf("create import: %v", err)
	}
	select {
	case <-cloud.copyEntered:
	case <-time.After(5 * time.Second):
		t.Fatal("copy was not entered")
	}
	if err := env.service.StopLibraryImport(context.Background(), view.ID); err != nil {
		t.Fatalf("stop import: %v", err)
	}
	close(cloud.copyGate)
	stopped := waitForImport(t, env.service, view.ID)
	if stopped.Status != "cancelled" {
		t.Fatalf("status = %q, want cancelled", stopped.Status)
	}
	item := findImportItem(stopped, "v-1")
	if item == nil || !item.Migrated || item.State != "pending" {
		t.Fatalf("in-flight copy should finish and stay resumable: %+v", item)
	}
	if cloud.copyCount() != 1 || cloud.deleteCount() != 0 {
		t.Fatalf("copy should finish without deleting source: copy=%d delete=%d", cloud.copyCount(), cloud.deleteCount())
	}
	if cloud.pathOf("v-1") != "/Incoming/Movie.2010.mkv" {
		t.Fatalf("source should remain until delete step: %q", cloud.pathOf("v-1"))
	}
	if cloud.fileIDAtPath("/DriveVision/电影/Movie.2010.tmdb-100/Movie.2010.mkv") == "" {
		t.Fatal("current cloud copy should finish in target")
	}
}

func TestLibraryImportRecoveryAndRetry(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-1", "f-src", "Movie.2010.mkv", 1000)
	cloud.copyErr = errors.New("temporary failure")
	env.addMovie("100", "Movie", 2010)
	env.metadata.search = func(query string) []MetadataSummary {
		return []MetadataSummary{{Source: "tmdb", ExternalID: "100", MediaType: "movie", Title: "Movie", Year: intPtr(2010)}}
	}
	view := env.createImport(t, "f-src", true, false, false)
	if view.Status != "failed" {
		t.Fatalf("status = %q, want failed", view.Status)
	}
	cloud.copyErr = nil
	retried, err := env.service.RetryLibraryImport(context.Background(), view.ID)
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	view = waitForImport(t, env.service, retried.ID)
	if view.Status != "succeeded" {
		t.Fatalf("status after retry = %q, want succeeded", view.Status)
	}
	item := findImportItem(view, "v-1")
	if item == nil || item.State != "done" || !item.Migrated {
		t.Fatalf("unexpected retried item: %+v", item)
	}
	copiesAfterRetry := cloud.copyCount()
	retriedAgain, err := env.service.RetryLibraryImport(context.Background(), view.ID)
	if err != nil {
		t.Fatalf("second retry: %v", err)
	}
	view = waitForImport(t, env.service, retriedAgain.ID)
	if view.Status != "succeeded" || cloud.copyCount() != copiesAfterRetry {
		t.Fatalf("retry must skip completed files: status=%s copies=%d/%d", view.Status, cloud.copyCount(), copiesAfterRetry)
	}
	if cloud.pathOf("v-1") != "" {
		t.Fatalf("source should be deleted after successful migration: %q", cloud.pathOf("v-1"))
	}

	// Startup recovery marks queued/running imports interrupted and resets running items.
	now := time.Now().UTC()
	interrupted := store.LibraryImport{
		CloudAccountID: env.account, CloudClientID: "pan115", FolderID: "f-src", FolderPath: "/Incoming",
		FolderName: "Incoming", Status: "running", Stats: "{}", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&interrupted).Error; err != nil {
		t.Fatalf("create interrupted import: %v", err)
	}
	runningItem := store.LibraryImportItem{
		ImportID: interrupted.ID, CloudAccountID: env.account, FileID: "v-2", FileName: "Other.mkv",
		State: "running", MatchStatus: "pending", Candidates: "[]", CreatedAt: now, UpdatedAt: now,
	}
	if err := env.db.DB.Create(&runningItem).Error; err != nil {
		t.Fatalf("create running item: %v", err)
	}
	env.service.RecoverInterruptedLibraryImports(context.Background())
	var recovered store.LibraryImport
	if err := env.db.DB.First(&recovered, interrupted.ID).Error; err != nil {
		t.Fatalf("reload interrupted: %v", err)
	}
	if recovered.Status != "interrupted" || recovered.ErrorCode == nil || *recovered.ErrorCode != "IMPORT_INTERRUPTED" {
		t.Fatalf("unexpected recovered import: %+v", recovered)
	}
	var recoveredItem store.LibraryImportItem
	if err := env.db.DB.First(&recoveredItem, runningItem.ID).Error; err != nil {
		t.Fatalf("reload item: %v", err)
	}
	if recoveredItem.State != "pending" {
		t.Fatalf("running item should return to pending, got %q", recoveredItem.State)
	}
}

func TestLibraryImportIgnorePendingItem(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-src", "root", "Incoming")
	cloud.addFile("v-unknown", "f-src", "random-clip.mkv", 1000)
	view := env.createImport(t, "f-src", false, false, false)
	if view.Status != "partial_failed" {
		t.Fatalf("status = %q, want partial_failed", view.Status)
	}
	item := findImportItem(view, "v-unknown")
	if item == nil || item.MatchStatus != "unmatched" {
		t.Fatalf("unexpected unmatched item: %+v", item)
	}
	ignored, err := env.service.IgnoreLibraryImportItem(context.Background(), view.ID, item.ID)
	if err != nil {
		t.Fatalf("ignore: %v", err)
	}
	if ignored.Status != "succeeded" {
		t.Fatalf("status after ignore = %q, want succeeded", ignored.Status)
	}
	ignoredItem := findImportItem(ignored, "v-unknown")
	if ignoredItem == nil || ignoredItem.State != "ignored" || ignoredItem.MatchStatus != "ignored" {
		t.Fatalf("unexpected ignored item: %+v", ignoredItem)
	}
	if cloud.pathOf("v-unknown") != "/Incoming/random-clip.mkv" {
		t.Fatalf("ignored file must remain untouched: %q", cloud.pathOf("v-unknown"))
	}
}

func TestBrowseLibraryImportFoldersBreadcrumbs(t *testing.T) {
	env := newImportTestEnv(t)
	cloud := env.cloud
	cloud.addFolder("f-movies", "root", "Movies")
	cloud.addFolder("f-inc", "f-movies", "Inception (2010)")
	cloud.addFolder("f-tv", "f-movies", "TV")
	cloud.addFile("v-1", "f-inc", "Inception.2010.mkv", 1000)
	root, err := env.service.BrowseLibraryImportFolders(context.Background(), env.account, "", "")
	if err != nil {
		t.Fatalf("browse root: %v", err)
	}
	if len(root.Folders) != 1 || root.Folders[0].Name != "Movies" {
		t.Fatalf("unexpected root folders: %+v", root.Folders)
	}
	nested, err := env.service.BrowseLibraryImportFolders(context.Background(), env.account, "f-inc", "")
	if err != nil {
		t.Fatalf("browse nested: %v", err)
	}
	names := []string{}
	for _, crumb := range nested.Breadcrumbs {
		names = append(names, crumb.Name)
	}
	if strings.Join(names, "/") != "根目录/Movies/Inception (2010)" {
		t.Fatalf("unexpected breadcrumbs: %v", names)
	}
	if nested.FolderPath != "/Movies/Inception (2010)" || len(nested.Folders) != 0 {
		t.Fatalf("unexpected nested view: %+v", nested)
	}
}
