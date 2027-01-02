package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type BranchConfig struct {
	ID           string `json:"id"`
	DisplayName  string `json:"display_name"`
	RootFolderID string `json:"root_folder_id"`
	ShelfNo      int    `json:"shelf_no,omitempty"`
	Enabled      bool   `json:"enabled"`
}

type Config struct {
	Branches []BranchConfig `json:"branches"`
}

type FileEntry struct {
	ID             string
	ParentID       string
	Name           string
	MIME           string
	Size           int64
	Modified       string
	Checksum       string
	IsFolder       bool
	WebContentLink string
}

type SnapshotManifest struct {
	Version      int      `json:"version"`
	Storage      string   `json:"storage"`
	BranchID     string   `json:"branch_id"`
	FolderName   string   `json:"folder_name"`
	GenerationID string   `json:"generation_id"`
	Complete     bool     `json:"complete"`
	PageCount    int      `json:"page_count"`
	Pages        []string `json:"pages"`
	ItemCount    int      `json:"item_count"`
	UpdatedAt    string   `json:"updated_at"`
}

type SnapshotItem struct {
	ID             string `json:"id"`
	ParentID       string `json:"parent_id"`
	Name           string `json:"name"`
	MIME           string `json:"mime"`
	Size           int64  `json:"size"`
	Modified       string `json:"modified"`
	Checksum       string `json:"checksum"`
	Folder         bool   `json:"folder"`
	WebContentLink string `json:"web_content_link"`
}

type SnapshotPage struct {
	Items []SnapshotItem `json:"items"`
}

type Branch struct {
	Config          BranchConfig
	DriveFolderName string
	Files           []FileEntry
}

type r2SnapshotClient struct {
	baseURL string
	token   string
	http    *http.Client
}

func newR2SnapshotClient() (*r2SnapshotClient, error) {
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("TANGTHU_R2_API_URL")), "/")
	token := strings.TrimSpace(os.Getenv("TANGTHU_R2_API_TOKEN"))
	if baseURL == "" || token == "" {
		return nil, fmt.Errorf("TANGTHU_R2_API_URL and TANGTHU_R2_API_TOKEN are required")
	}
	return &r2SnapshotClient{
		baseURL: baseURL,
		token:   token,
		http:    &http.Client{Timeout: 60 * time.Second},
	}, nil
}

func (c *r2SnapshotClient) getJSON(ctx context.Context, key string, dst any) error {
	const maxAttempts = 5 // initial request + up to four retries
	parts := strings.Split(key, "/")
	for i := range parts {
		parts[i] = url.PathEscape(parts[i])
	}
	endpoint := c.baseURL + "/v1/objects/" + strings.Join(parts, "/")

	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+c.token)

		resp, err := c.http.Do(req)
		if err != nil {
			if ctx.Err() != nil {
				return fmt.Errorf("GET R2 object %q canceled: %w", key, ctx.Err())
			}
			lastErr = fmt.Errorf("GET R2 object %q: %w", key, err)
		} else {
			if resp.StatusCode == http.StatusOK {
				decodeErr := json.NewDecoder(resp.Body).Decode(dst)
				resp.Body.Close()
				if decodeErr != nil {
					return fmt.Errorf("decode R2 object %q: %w", key, decodeErr)
				}
				return nil
			}

			body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
			status := resp.StatusCode
			resp.Body.Close()
			lastErr = fmt.Errorf("GET R2 object %q: HTTP %d: %s", key, status, strings.TrimSpace(string(body)))
			if status != http.StatusRequestTimeout && status != http.StatusTooManyRequests && (status < 500 || status > 599) {
				return lastErr
			}
		}

		if attempt == maxAttempts {
			break
		}
		delay := time.Second << (attempt - 1) // 1s, 2s, 4s, 8s
		log.Printf("R2 GET retry object=%q attempt=%d/%d wait=%s error=%v", key, attempt+1, maxAttempts, delay, lastErr)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return fmt.Errorf("GET R2 object %q canceled while retrying: %w", key, ctx.Err())
		case <-timer.C:
		}
	}
	return fmt.Errorf("GET R2 object %q failed after %d attempts: %w", key, maxAttempts, lastErr)
}

func (c *r2SnapshotClient) putJSON(ctx context.Context, key string, value any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	parts := strings.Split(key, "/")
	for i := range parts {
		parts[i] = url.PathEscape(parts[i])
	}
	endpoint := c.baseURL + "/v1/objects/" + strings.Join(parts, "/")
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, strings.NewReader(string(data)))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("PUT R2 object %q: %w", key, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("PUT R2 object %q: HTTP %d: %s", key, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func loadShelfSnapshot(ctx context.Context, client *r2SnapshotClient, bc BranchConfig) ([]FileEntry, string, error) {
	manifestKey := "snapshots/" + bc.ID + "/manifest.json"
	log.Printf("SNAPSHOT R2 shelf=%s manifest_key=%q", bc.ID, manifestKey)

	var manifest SnapshotManifest
	if err := client.getJSON(ctx, manifestKey, &manifest); err != nil {
		// A newly registered shelf has no manifest until its first Drive scan.
		// Treat only that missing object (HTTP 404) as an empty initial shelf;
		// authentication, network, and other R2 errors must still fail the build.
		missingManifest := `GET R2 object "snapshots/` + bc.ID + `/manifest.json": HTTP 404:`
		if strings.Contains(err.Error(), missingManifest) {
			log.Printf("SNAPSHOT R2 shelf=%s manifest not found; publishing empty shelf", bc.ID)
			return []FileEntry{}, bc.DisplayName, nil
		}
		return nil, "", fmt.Errorf("read R2 manifest for shelf %s: %w", bc.ID, err)
	}
	log.Printf("SNAPSHOT R2 shelf=%s manifest loaded: version=%d storage=%s branch=%s generation=%s pages=%d items=%d complete=%t",
		bc.ID, manifest.Version, manifest.Storage, manifest.BranchID, manifest.GenerationID,
		len(manifest.Pages), manifest.ItemCount, manifest.Complete)

	if !validSnapshotManifest(manifest, bc.ID) {
		return nil, "", fmt.Errorf("invalid or incomplete R2 snapshot manifest for shelf %s", bc.ID)
	}

	converted := make([]FileEntry, 0, manifest.ItemCount)
	loadedItemCount := 0
	for _, pageKey := range manifest.Pages {
		if !strings.HasPrefix(pageKey, "snapshots/"+bc.ID+"/generations/"+manifest.GenerationID+"/pages/") {
			return nil, "", fmt.Errorf("manifest page key %q is outside generation %s for shelf %s", pageKey, manifest.GenerationID, bc.ID)
		}
		var page SnapshotPage
		if err := client.getJSON(ctx, pageKey, &page); err != nil {
			return nil, "", fmt.Errorf("read R2 page %s: %w", pageKey, err)
		}
		for _, item := range page.Items {
			loadedItemCount++
			if !item.Folder && !isSupportedBookName(item.Name, item.Size) {
				continue
			}
			converted = append(converted, FileEntry{
				ID: item.ID, ParentID: item.ParentID, Name: item.Name,
				MIME: item.MIME, Size: item.Size, Modified: item.Modified,
				Checksum: item.Checksum, IsFolder: item.Folder,
				WebContentLink: item.WebContentLink,
			})
		}
	}
	if loadedItemCount != manifest.ItemCount {
		return nil, "", fmt.Errorf("R2 snapshot item count mismatch for shelf %s: manifest=%d loaded=%d", bc.ID, manifest.ItemCount, loadedItemCount)
	}
	log.Printf("SNAPSHOT R2 shelf=%s loaded: entries=%d generation=%s complete=%t",
		bc.ID, len(converted), manifest.GenerationID, manifest.Complete)
	return converted, manifest.FolderName, nil
}

func validSnapshotManifest(manifest SnapshotManifest, branchID string) bool {
	return manifest.Version == 2 && manifest.Storage == "r2" &&
		manifest.BranchID == branchID && manifest.GenerationID != "" &&
		manifest.PageCount == len(manifest.Pages) && manifest.ItemCount >= 0
}

func isSupportedBookName(name string, size int64) bool {
	if size < 0 {
		return false
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".epub", ".mobi", ".azw3", ".cbz", ".lit", ".chm", ".prc",
		".pdf", ".zip", ".rar", ".doc", ".docx", ".txt", ".md",
		".cpfont", ".ttf", ".otf":
		return true
	default:
		return false
	}
}

func main() {
	r2Client, err := newR2SnapshotClient()
	if err != nil {
		fatal(err.Error())
	}
	cfgPath := getenv("TANGTHU_BRANCH_CONFIG", "config/branches.json")
	outDir := getenv("TANGTHU_OUTPUT_DIR", "docs")
	baseURL := strings.TrimRight(getenv("TANGTHU_BASE_URL", "https://zenkjt.github.io/tangthu-opds"), "/")
	downloadBaseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("TANGTHU_DOWNLOAD_WORKER_URL")), "/")
	if downloadBaseURL == "" {
		fatal("TANGTHU_DOWNLOAD_WORKER_URL is required for CrossPoint-compatible OPDS acquisition links")
	}

	data, err := os.ReadFile(cfgPath)
	if err != nil {
		fatal(err.Error())
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		fatal(err.Error())
	}

	ctx := context.Background()
	selected := selectedShelves(os.Getenv("TANGTHU_SHELVES"))
	incremental := len(selected) > 0 && hasStaticCatalogStats(filepath.Join(outDir, "catalog.json"))
	staticExcluded := selectedShelves(os.Getenv("TANGTHU_STATIC_EXCLUDE_SHELVES"))
	staticExcludedSet := make(map[string]bool, len(staticExcluded))
	for _, id := range staticExcluded {
		staticExcludedSet[id] = true
	}
	selectedSet := make(map[string]bool, len(selected))
	for _, id := range selected {
		selectedSet[id] = true
	}

	var branches []Branch
	for _, bc := range cfg.Branches {
		if !bc.Enabled || (incremental && !selectedSet[bc.ID]) {
			continue
		}
		if staticExcludedSet[bc.ID] {
			log.Printf("STATIC BUILD EXCLUDED shelf=%s; preserving configured metadata and existing OPDS index", bc.ID)
			continue
		}
		converted, folderName, err := loadShelfSnapshot(ctx, r2Client, bc)
		if err != nil {
			fatal(fmt.Sprintf("snapshot %s: %v", bc.ID, err))
		}
		if folderName == "" {
			folderName = bc.DisplayName
		}
		log.Printf("SHELF %s: R2 snapshot items=%d", bc.ID, len(converted))
		branches = append(branches, Branch{Config: bc, DriveFolderName: folderName, Files: converted})
	}

	sort.SliceStable(branches, func(i, j int) bool {
		return branchLess(branches[i].Config.DisplayName, branches[j].Config.DisplayName)
	})

	if err := publishOPDSR2(ctx, r2Client, cfg.Branches, branches, downloadBaseURL); err != nil {
		fatal(fmt.Sprintf("publish OPDS indexes to R2: %v", err))
	}

	if incremental {
		if len(branches) != len(selected) {
			fatal("incremental build aborted: one or more selected shelves are unavailable")
		}

		allowNewShelf := strings.EqualFold(strings.TrimSpace(os.Getenv("TANGTHU_ALLOW_NEW_SHELF")), "true")
		if err := mergeCatalogShardsWithNewShelf(outDir, branches, allowNewShelf); err != nil {
			fatal(err.Error())
		}
		fmt.Printf("Incrementally generated %d branches at %s (%s)\n", len(branches), outDir, time.Now().Format(time.RFC3339))
		return
	}

	// Keep excluded shelves visible in the static website with an empty catalog
	// placeholder. OPDS branch-list metadata is published from cfg.Branches above;
	// because excluded shelves are absent from branches, their existing OPDS item
	// index is deliberately left untouched in R2.
	for _, bc := range cfg.Branches {
		if bc.Enabled && staticExcludedSet[bc.ID] {
			branches = append(branches, Branch{Config: bc, DriveFolderName: bc.DisplayName, Files: []FileEntry{}})
		}
	}
	sort.SliceStable(branches, func(i, j int) bool {
		return branchLess(branches[i].Config.DisplayName, branches[j].Config.DisplayName)
	})

	if err := os.RemoveAll(outDir); err != nil {
		fatal(err.Error())
	}
	if err := os.MkdirAll(filepath.Join(outDir, "covers"), 0755); err != nil {
		fatal(err.Error())
	}
	if err := writeWeb(outDir, baseURL, branches); err != nil {
		fatal(err.Error())
	}
	if err := writeCatalogShards(outDir, branches); err != nil {
		fatal(err.Error())
	}
	if err := writeCatalogManifest(outDir, branches); err != nil {
		fatal(err.Error())
	}
	fmt.Printf("Generated %d branches at %s (%s)\n", len(branches), outDir, time.Now().Format(time.RFC3339))
}

type opdsBranchMeta struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	RootFolderID string `json:"root_folder_id"`
}

type opdsItem struct {
	ID       string `json:"id"`
	ParentID string `json:"parent_id"`
	Name     string `json:"name"`
	MIME     string `json:"mime"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	Folder   bool   `json:"folder"`
}

type opdsBranchIndex struct {
	BranchID     string     `json:"branch_id"`
	Name         string     `json:"name"`
	RootFolderID string     `json:"root_folder_id"`
	UpdatedAt    string     `json:"updated_at"`
	Items        []opdsItem `json:"items"`
}

func publishOPDSR2(ctx context.Context, client *r2SnapshotClient, configured []BranchConfig, selected []Branch, downloadBaseURL string) error {
	ordered := make([]BranchConfig, 0, len(configured))
	for _, bc := range configured {
		if bc.Enabled {
			ordered = append(ordered, bc)
		}
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		return branchLess(ordered[i].DisplayName, ordered[j].DisplayName)
	})
	metas := make([]opdsBranchMeta, 0, len(ordered))
	for _, bc := range ordered {
		metas = append(metas, opdsBranchMeta{ID: bc.ID, Name: bc.DisplayName, RootFolderID: bc.RootFolderID})
	}
	if err := client.putJSON(ctx, "opds/branches.json", struct {
		Version         int              `json:"version"`
		DownloadBaseURL string           `json:"download_base_url"`
		Branches        []opdsBranchMeta `json:"branches"`
	}{Version: 1, DownloadBaseURL: downloadBaseURL, Branches: metas}); err != nil {
		return fmt.Errorf("write branch list: %w", err)
	}

	for _, br := range selected {
		items := make([]opdsItem, 0, len(br.Files))
		for _, f := range br.Files {
			items = append(items, opdsItem{
				ID: f.ID, ParentID: f.ParentID, Name: f.Name, MIME: f.MIME,
				Size: f.Size, Modified: f.Modified, Folder: f.IsFolder,
			})
		}
		index := opdsBranchIndex{
			BranchID: br.Config.ID, Name: br.Config.DisplayName, RootFolderID: br.Config.RootFolderID,
			UpdatedAt: time.Now().UTC().Format(time.RFC3339), Items: items,
		}
		if err := client.putJSON(ctx, "opds/branches/"+br.Config.ID+".json", index); err != nil {
			return fmt.Errorf("write shelf %s: %w", br.Config.ID, err)
		}
		log.Printf("OPDS R2 published shelf=%s items=%d", br.Config.ID, len(items))
	}
	return nil
}

func selectedShelves(raw string) []string {
	seen := make(map[string]bool)
	var ids []string
	for _, part := range strings.Split(raw, ",") {
		id := strings.TrimSpace(part)
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids
}

func hasStaticCatalogStats(path string) bool {
	manifest, err := readCatalogManifest(path)
	if err != nil || manifest.Version != 2 || len(manifest.Branches) == 0 {
		return false
	}
	for _, branch := range manifest.Branches {
		if branch.FormatCounts == nil || branch.BookCount < 0 || branch.FontCount < 0 {
			return false
		}
	}
	return true
}

type catalogFile struct {
	ID       string `json:"id"`
	ParentID string `json:"parent_id"`
	Name     string `json:"name"`
	MIME     string `json:"mime"`
	Size     int64  `json:"size"`
	Modified string `json:"modified"`
	Checksum string `json:"checksum,omitempty"`
	Folder   bool   `json:"folder"`
}

type catalogDirectory struct {
	ID     string   `json:"id"`
	Name   string   `json:"name"`
	Parent string   `json:"parent_id"`
	Shards []string `json:"shards"`
}

type catalogBranch struct {
	ID             string         `json:"id"`
	Name           string         `json:"name"`
	RootFolderID   string         `json:"root_folder_id"`
	DriveName      string         `json:"drive_name"`
	ShelfNo        int            `json:"shelf_no,omitempty"`
	Status         string         `json:"status,omitempty"`
	RootShard      string         `json:"root_shard"`
	SearchShards   []string       `json:"search_shards"`
	FileCount      int            `json:"file_count"`
	DirectoryCount int            `json:"directory_count"`
	BookCount      int            `json:"book_count"`
	FontCount      int            `json:"font_count"`
	FormatCounts   map[string]int `json:"format_counts"`
	Revision       string         `json:"revision"`
}

type catalogManifest struct {
	Version   int             `json:"version"`
	Generated string          `json:"generated_at"`
	Branches  []catalogBranch `json:"branches"`
}

func toCatalogFiles(files []FileEntry) []catalogFile {
	out := make([]catalogFile, 0, len(files))
	for _, f := range files {
		out = append(out, catalogFile{ID: f.ID, ParentID: f.ParentID, Name: f.Name, MIME: f.MIME, Size: f.Size, Modified: f.Modified, Checksum: f.Checksum, Folder: f.IsFolder})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Folder != out[j].Folder {
			return out[i].Folder
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

func branchRevision(br Branch) string {
	data, _ := json.Marshal(toCatalogFiles(br.Files))
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func branchCatalogMeta(br Branch) catalogBranch {
	return catalogBranch{
		ID: br.Config.ID, Name: br.Config.DisplayName, RootFolderID: br.Config.RootFolderID,
		DriveName: br.DriveFolderName, ShelfNo: br.Config.ShelfNo, Status: "active",
		RootShard:    "catalog/" + safe(br.Config.ID) + "/root.json",
		SearchShards: searchShardPaths(br.Config.ID, countNonFolders(br.Files)),
		FileCount:    len(br.Files), DirectoryCount: countFolders(br.Files),
		BookCount: countBooks(br.Files), FontCount: countFonts(br.Files),
		FormatCounts: countBookFormats(br.Files), Revision: branchRevision(br),
	}
}

var supportedBookFormats = []string{"EPUB", "MOBI", "AZW3", "CBZ", "LIT", "CHM", "PRC", "PDF", "ZIP", "RAR", "DOC", "DOCX", "TXT", "MD"}

func fileExtension(name string) string {
	return strings.TrimPrefix(strings.ToUpper(filepath.Ext(name)), ".")
}

func countBookFormats(files []FileEntry) map[string]int {
	counts := make(map[string]int)
	for _, file := range files {
		if file.IsFolder {
			continue
		}
		ext := fileExtension(file.Name)
		for _, supported := range supportedBookFormats {
			if ext == supported {
				counts[ext]++
				break
			}
		}
	}
	return counts
}

func countBooks(files []FileEntry) int {
	total := 0
	for _, count := range countBookFormats(files) {
		total += count
	}
	return total
}

func countFonts(files []FileEntry) int {
	total := 0
	for _, file := range files {
		if file.IsFolder {
			continue
		}
		switch fileExtension(file.Name) {
		case "CPFONT", "TTF", "OTF":
			total++
		}
	}
	return total
}

func countFolders(files []FileEntry) int {
	n := 0
	for _, f := range files {
		if f.IsFolder {
			n++
		}
	}
	return n
}

func writeJSON(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0644)
}

type catalogSearchItem struct {
	catalogFile
	Path string `json:"path"`
}

func countNonFolders(files []FileEntry) int {
	n := 0
	for _, f := range files {
		if !f.IsFolder {
			n++
		}
	}
	return n
}

func searchShardPaths(branchID string, fileCount int) []string {
	const pageSize = 1000
	pages := (fileCount + pageSize - 1) / pageSize
	paths := make([]string, 0, pages)
	for page := 1; page <= pages; page++ {
		paths = append(paths, fmt.Sprintf("catalog/%s/search/%04d.json", safe(branchID), page))
	}
	return paths
}

func writeCatalogSearchIndex(out string, br Branch) ([]string, error) {
	const pageSize = 1000
	branchDir := filepath.Join(out, "catalog", safe(br.Config.ID), "search")
	if err := os.RemoveAll(branchDir); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(branchDir, 0755); err != nil {
		return nil, err
	}
	folders := make(map[string]FileEntry)
	for _, f := range br.Files {
		if f.IsFolder {
			folders[f.ID] = f
		}
	}
	items := make([]catalogSearchItem, 0, len(br.Files))
	for _, f := range br.Files {
		if f.IsFolder {
			continue
		}
		parts := []string{}
		parent := f.ParentID
		seen := map[string]bool{}
		for parent != "" && parent != br.Config.RootFolderID && !seen[parent] {
			seen[parent] = true
			folder, ok := folders[parent]
			if !ok {
				break
			}
			parts = append(parts, folder.Name)
			parent = folder.ParentID
		}
		for i, j := 0, len(parts)-1; i < j; i, j = i+1, j-1 {
			parts[i], parts[j] = parts[j], parts[i]
		}
		path := "/"
		if len(parts) > 0 {
			path += strings.Join(parts, "/") + "/"
		}
		items = append(items, catalogSearchItem{catalogFile: catalogFile{ID: f.ID, ParentID: f.ParentID, Name: f.Name, MIME: f.MIME, Size: f.Size, Modified: f.Modified, Checksum: f.Checksum}, Path: path})
	}
	sort.Slice(items, func(i, j int) bool { return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name) })
	paths := make([]string, 0, (len(items)+pageSize-1)/pageSize)
	for offset, page := 0, 1; offset < len(items); offset, page = offset+pageSize, page+1 {
		end := offset + pageSize
		if end > len(items) {
			end = len(items)
		}
		rel := fmt.Sprintf("catalog/%s/search/%04d.json", safe(br.Config.ID), page)
		payload := struct {
			Version  int                 `json:"version"`
			BranchID string              `json:"branch_id"`
			Page     int                 `json:"page"`
			Items    []catalogSearchItem `json:"items"`
		}{2, br.Config.ID, page, items[offset:end]}
		if err := writeJSON(filepath.Join(out, filepath.FromSlash(rel)), payload); err != nil {
			return nil, err
		}
		paths = append(paths, rel)
	}
	return paths, nil
}

// Each directory is an independently cacheable shard. The branch root shard
// contains only root children plus a compact directory-to-shard index.
func writeCatalogBranchShards(out string, br Branch) error {
	branchID := safe(br.Config.ID)
	branchDir := filepath.Join(out, "catalog", branchID)
	if err := os.RemoveAll(branchDir); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(branchDir, "dirs"), 0755); err != nil {
		return err
	}

	filesByParent := make(map[string][]FileEntry)
	for _, f := range br.Files {
		filesByParent[f.ParentID] = append(filesByParent[f.ParentID], f)
	}
	for parent := range filesByParent {
		sort.SliceStable(filesByParent[parent], func(i, j int) bool {
			a, b := filesByParent[parent][i], filesByParent[parent][j]
			if a.IsFolder != b.IsFolder {
				return a.IsFolder
			}
			return strings.ToLower(a.Name) < strings.ToLower(b.Name)
		})
	}

	writePages := func(folderID, relativeDir string, files []FileEntry) ([]string, error) {
		const pageSize = 1000
		paths := make([]string, 0)
		if len(files) == 0 {
			return paths, nil
		}
		for offset, page := 0, 1; offset < len(files); offset, page = offset+pageSize, page+1 {
			end := offset + pageSize
			if end > len(files) {
				end = len(files)
			}
			name := fmt.Sprintf("%s-%04d.json", safe(folderID), page)
			rel := filepath.ToSlash(filepath.Join(relativeDir, name))
			path := filepath.Join(out, filepath.FromSlash(rel))
			items := toCatalogFiles(files[offset:end])
			payload := struct {
				Version  int           `json:"version"`
				BranchID string        `json:"branch_id"`
				FolderID string        `json:"folder_id"`
				Page     int           `json:"page"`
				Items    []catalogFile `json:"items"`
			}{2, br.Config.ID, folderID, page, items}
			if err := writeJSON(path, payload); err != nil {
				return nil, err
			}
			paths = append(paths, rel)
		}
		return paths, nil
	}

	rootRelative := filepath.ToSlash(filepath.Join("catalog", branchID))
	rootShards, err := writePages(br.Config.RootFolderID, rootRelative, filesByParent[br.Config.RootFolderID])
	if err != nil {
		return err
	}

	directories := make([]catalogDirectory, 0)
	for _, f := range br.Files {
		if !f.IsFolder {
			continue
		}
		relativeDir := filepath.ToSlash(filepath.Join("catalog", branchID, "dirs"))
		shards, err := writePages(f.ID, relativeDir, filesByParent[f.ID])
		if err != nil {
			return err
		}
		directories = append(directories, catalogDirectory{ID: f.ID, Name: f.Name, Parent: f.ParentID, Shards: shards})
	}
	sort.Slice(directories, func(i, j int) bool { return directories[i].ID < directories[j].ID })
	searchPaths, err := writeCatalogSearchIndex(out, br)
	if err != nil {
		return err
	}
	_ = searchPaths
	return writeJSON(filepath.Join(branchDir, "root.json"), struct {
		Version      int                `json:"version"`
		BranchID     string             `json:"branch_id"`
		RootFolderID string             `json:"root_folder_id"`
		RootShards   []string           `json:"root_shards"`
		Directories  []catalogDirectory `json:"directories"`
	}{2, br.Config.ID, br.Config.RootFolderID, rootShards, directories})
}

func writeCatalogShards(out string, branches []Branch) error {
	for _, br := range branches {
		if err := writeCatalogBranchShards(out, br); err != nil {
			return err
		}
	}
	return nil
}

func readCatalogManifest(path string) (catalogManifest, error) {
	var manifest catalogManifest
	data, err := os.ReadFile(path)
	if err != nil {
		return manifest, err
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		return manifest, err
	}
	return manifest, nil
}

func writeCatalogManifest(out string, branches []Branch) error {
	rows := make([]catalogBranch, 0, len(branches))
	for _, br := range branches {
		rows = append(rows, branchCatalogMeta(br))
	}
	return writeJSON(filepath.Join(out, "catalog.json"), catalogManifest{Version: 2, Generated: time.Now().UTC().Format(time.RFC3339), Branches: rows})
}

func mergeCatalogShards(out string, replacements []Branch) error {
	return mergeCatalogShardsWithNewShelf(out, replacements, false)
}

func mergeCatalogShardsWithNewShelf(out string, replacements []Branch, allowNewShelf bool) error {
	path := filepath.Join(out, "catalog.json")
	manifest, err := readCatalogManifest(path)
	if err != nil {
		return err
	}
	if manifest.Version != 2 {
		return fmt.Errorf("cannot incrementally update legacy catalog; full build required")
	}

	byID := make(map[string]catalogBranch, len(replacements))
	for _, br := range replacements {
		if err := writeCatalogBranchShards(out, br); err != nil {
			return err
		}
		byID[br.Config.ID] = branchCatalogMeta(br)
	}
	merged := make([]catalogBranch, 0, len(manifest.Branches)+len(byID))
	for _, old := range manifest.Branches {
		if replacement, ok := byID[old.ID]; ok {
			merged = append(merged, replacement)
			delete(byID, old.ID)
		} else {
			merged = append(merged, old)
		}
	}
	if len(byID) != 0 {
		if !allowNewShelf || len(byID) != 1 {
			return fmt.Errorf("incremental catalog merge found unknown shelf IDs; full build required")
		}
		for _, added := range byID {
			merged = append(merged, added)
		}
	}
	sort.SliceStable(merged, func(i, j int) bool {
		return branchLess(merged[i].Name, merged[j].Name)
	})
	manifest.Generated = time.Now().UTC().Format(time.RFC3339)
	manifest.Branches = merged
	return writeJSON(path, manifest)
}

func getenv(k, d string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return d
}

func fatal(s string) {
	fmt.Fprintln(os.Stderr, s)
	os.Exit(1)
}

func branchLess(a, b string) bool {
	av := strings.HasPrefix(a, "VN")
	bv := strings.HasPrefix(b, "VN")
	if av != bv {
		return av
	}
	return strings.ToLower(a) < strings.ToLower(b)
}

func esc(s string) string  { return html.EscapeString(s) }
func safe(s string) string { return url.PathEscape(s) }

func mime(s string) string {
	if s != "" {
		return s
	}
	return "application/octet-stream"
}

func children(b Branch, parent string) []FileEntry {
	var out []FileEntry
	for _, f := range b.Files {
		if f.ParentID == parent {
			out = append(out, f)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].IsFolder != out[j].IsFolder {
			return out[i].IsFolder
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out
}

func acquisitionURL(f FileEntry) string {
	return "https://drive.usercontent.google.com/download?id=" +
		url.QueryEscape(f.ID) +
		"&export=download&confirm=t"
}

func writeWeb(out, base string, branches []Branch) error {
	var b strings.Builder
	b.WriteString(`<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="Bookshelves-OPDS">
<title>Bookshelves-OPDS</title>
<style>
:root{--gray:#c0c0c0;--light:#dfdfdf;--white:#fff;--dark:#404040;--black:#000;--select:#e6e6e6;--text:#111;--yellow:#ffffcc}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#c0c0c0;color:var(--text);font-family:Tahoma,Arial,sans-serif;font-size:14px}
body{min-height:100vh;padding:7px}
button,input,select{font:inherit}
button{cursor:pointer;color:#000;background:#c0c0c0}
button:disabled{cursor:default;color:#777}
.win{max-width:1500px;margin:0 auto;border:2px solid #fff;border-right-color:#404040;border-bottom-color:#404040;background:#c0c0c0;box-shadow:1px 1px 0 #000}
.titlebar{height:34px;display:flex;align-items:center;gap:8px;padding:3px 7px;background:#dfdfdf;color:#000;border-bottom:2px solid #808080;font-weight:bold;font-size:17px}
.titlebar .appicon{width:24px;height:24px;display:grid;place-items:center;background:#ffffcc;color:#000;border:1px solid #777;font-size:15px}
.titlebar .caption{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.toolbar{display:flex;gap:4px;padding:5px;border-bottom:1px solid #808080;overflow-x:auto;background:#c0c0c0}
.tool{flex:0 0 auto;min-width:90px;height:70px;padding:4px 7px;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px}
.tool:active{border-color:#555 #fff #fff #555;padding:5px 6px 3px 8px}
.tool .ico{font-size:26px;line-height:28px}.tool .lbl{font-size:13px}
.brand{margin-left:auto;min-width:255px;height:70px;padding:6px 16px;border:2px solid #808080;border-right-color:#fff;border-bottom-color:#fff;background:#ffffcc;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center}
.brand strong{font-size:21px}.brand em{font-family:Georgia,serif;font-size:15px;margin-top:3px}
.main{display:grid;grid-template-columns:300px minmax(0,1fr);gap:7px;padding:5px}
.panel{min-width:0;border:2px solid #808080;border-right-color:#fff;border-bottom-color:#fff;background:#fff;display:flex;flex-direction:column;overflow:hidden}
.panel-title{height:35px;display:flex;align-items:center;padding:5px 9px;background:#dfdfdf;color:#000;border-bottom:1px solid #888;font-weight:bold;font-size:16px}
.panel-title .count{margin-left:auto;font-weight:normal;font-size:13px}
.panel-body{min-height:0;overflow:auto;background:#fff}
.library-list{list-style:none;margin:0;padding:4px}
.branch{padding:7px 8px;display:flex;align-items:center;gap:7px;border:1px dotted transparent;cursor:pointer}
.branch:hover{background:#f3f3f3}
.branch.active{background:var(--select);border:1px dotted #555}
.folder-icon{width:25px;text-align:center;font-size:20px;flex:0 0 25px}.branch-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sidebar-foot{margin-top:auto;border-top:2px solid #808080;padding:7px;background:#c0c0c0}
.content-path{padding:7px 10px;background:#ffffcc;border-bottom:1px solid #888;font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.books{width:100%;border-collapse:collapse;table-layout:fixed}
.books th{position:sticky;top:0;z-index:2;background:#dfdfdf;color:#000;border:1px solid #888;padding:5px;text-align:left;font-weight:bold}
.books td{border-bottom:1px solid #ccc;padding:6px 7px;vertical-align:middle;overflow:hidden;text-overflow:ellipsis}
.book-row{cursor:pointer}.book-row:hover{background:#f5f5f5}.book-row.selected{background:var(--select);outline:1px dotted #555;outline-offset:-2px}
.cover{width:64px;height:90px;object-fit:cover;display:block;background:#eee;border:1px solid #777}
.cover-fallback{width:64px;height:90px;display:grid;place-items:center;background:#ddd;border:1px solid #777;font-weight:bold;font-size:12px;text-align:center}
.name-cell strong{display:block;font-weight:bold;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.name-cell small{display:block;color:#444;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.author-cell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.meta-line{color:#444;margin-top:2px;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.searchbar{display:flex;gap:5px;align-items:center;padding:7px;border-top:1px solid #808080;background:#c0c0c0}.searchbar label{font-weight:bold;white-space:nowrap}.searchbar input{min-width:0;flex:1;height:34px;padding:5px 8px;background:#fff;border:2px solid #777;border-right-color:#fff;border-bottom-color:#fff}.searchbar button,.searchbar select{height:34px;min-width:80px;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555}.searchbar select{max-width:190px}
.status{display:flex;justify-content:space-between;gap:8px;padding:5px 9px;border-top:2px solid #808080;background:#c0c0c0}.status span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.modal-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.22);display:none;align-items:center;justify-content:center;padding:12px;z-index:20}.modal-backdrop.open{display:flex}.modal{width:min(760px,100%);max-height:90vh;overflow:auto;background:#c0c0c0;border:2px solid #fff;border-right-color:#404040;border-bottom-color:#404040;box-shadow:3px 3px 0 #000}.modal-title{display:flex;align-items:center;justify-content:space-between;background:#dfdfdf;color:#000;border-bottom:2px solid #808080;padding:5px 8px;font-weight:bold}.close{min-width:28px;height:24px;padding:0;background:#c0c0c0;color:#000;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555}.modal-body{padding:14px}.modal-body p{line-height:1.5}.modal-body fieldset{border:2px groove #ddd;margin:0 0 12px;padding:12px}.modal-body legend{font-weight:bold}.modal-body label{display:block;font-weight:bold;margin-bottom:5px}.modal-body input[type=text],.modal-body input[type=url]{width:100%;height:34px;padding:5px 7px;border:2px solid #777;border-right-color:#fff;border-bottom-color:#fff;background:#fff;color:#111}.modal-actions{display:flex;justify-content:flex-end;gap:6px;margin-top:12px}.modal-actions button{min-width:120px;height:34px;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555}.download-file{display:inline-flex;align-items:center;justify-content:center;min-width:120px;height:34px;padding:0 12px;background:#c0c0c0;color:#000;text-decoration:none;border:2px solid #fff;border-right-color:#555;border-bottom-color:#555}.note{background:#ffffcc;color:#111;border:1px solid #888;padding:9px;line-height:1.45}.muted{color:#222}.detail-wrap{display:grid;grid-template-columns:150px 1fr;gap:16px;align-items:start}.detail-cover{width:140px;max-height:200px;object-fit:contain;display:block;background:#eee;border:1px solid #777}.detail-cover-fallback{width:140px;height:190px;display:grid;place-items:center;background:#ddd;border:1px solid #777;font-weight:bold;text-align:center}.detail{display:grid;grid-template-columns:95px 1fr;gap:7px 12px}.detail dt{font-weight:bold}.detail dd{margin:0;word-break:break-word}.detail-title{font-size:18px;font-weight:bold;margin-bottom:10px}.detail-authors{margin-bottom:12px;color:#333}.detail-description{margin-top:14px;white-space:pre-wrap;line-height:1.45}
.empty{padding:30px;text-align:center;color:#555}.folder-row td{font-weight:bold}.folder-row:hover{background:#eee}
.lookup-state{margin-top:8px;padding:7px 9px;background:#dfdfdf;border:1px solid #888;color:#111}
@media(max-width:850px){body{padding:3px}.titlebar{height:31px;font-size:15px}.toolbar{display:grid;grid-template-columns:repeat(4,minmax(70px,1fr));overflow:visible}.tool{min-width:0;width:auto;height:58px}.tool .ico{font-size:22px;line-height:22px}.brand{grid-column:1/-1;margin:0;height:52px;min-width:0}.brand strong{font-size:17px}.brand em{font-size:13px}.main{grid-template-columns:1fr;gap:5px}.panel:first-child{max-height:230px}.panel:nth-child(2){min-height:430px}.books th:nth-child(3),.books td:nth-child(3),.books th:nth-child(5),.books td:nth-child(5){display:none}.books th:nth-child(1),.books td:nth-child(1){width:74px}.books th:nth-child(2),.books td:nth-child(2){width:auto}.books th:nth-child(4),.books td:nth-child(4){width:68px}.searchbar{flex-wrap:wrap}.searchbar label{width:100%}.searchbar input{width:100%;flex-basis:calc(100% - 86px)}.searchbar select{max-width:none;flex:1}.status{font-size:12px}.detail-wrap{grid-template-columns:1fr}.detail-cover,.detail-cover-fallback{width:120px;height:auto;max-height:180px;margin-bottom:10px}}
@media(max-width:430px){.toolbar{grid-template-columns:repeat(3,minmax(70px,1fr))}.tool{height:54px}.tool .lbl{font-size:12px}.panel:first-child{max-height:190px}.books th:nth-child(4),.books td:nth-child(4){display:none}.cover{width:58px;height:82px}.cover-fallback{width:58px;height:82px}.name-cell strong{font-size:13px}.name-cell small{font-size:11px}.modal-body{padding:10px}.detail{grid-template-columns:82px 1fr}}
</style>
</head>
<body>
<div class="win">
  <div class="titlebar"><div class="appicon">📖</div><div class="caption">Tàng thư - by Zenkjt</div></div>
  <div class="toolbar">
    <button class="tool" id="upBtn"><span class="ico">📁</span><span class="lbl">Up</span></button>
    <button class="tool" id="homeBtn"><span class="ico">⌂</span><span class="lbl">Home</span></button>
    <button class="tool" id="refreshBtn"><span class="ico">⟳</span><span class="lbl">Refresh</span></button>
    <button class="tool" id="searchBtn"><span class="ico">🔎</span><span class="lbl">Search</span></button>
    <button class="tool" id="shelfBtn"><span class="ico">📚</span><span class="lbl">Tủ sách</span></button>
    <button class="tool" id="viewsBtn"><span class="ico">▤</span><span class="lbl">Views</span></button>
    <button class="tool" id="infoBtn"><span class="ico">ℹ</span><span class="lbl">Info</span></button>
    <div class="brand"><strong>Bookshelves</strong><em>A book is a dream holding in your hands.</em></div>
  </div>
  <div class="main">
    <section class="panel" id="shelfPanel">
      <div class="panel-title">TỦ SÁCH <span class="count" id="branchCount"></span></div>
      <div class="panel-body"><ul class="library-list" id="branchList"></ul></div>
      <div class="sidebar-foot" id="sidebarFoot">Đang tải...</div>
    </section>
    <section class="panel" id="contentPanel">
      <div class="panel-title">NỘI DUNG <span class="count" id="itemCount"></span></div>
      <div class="content-path" id="pathBar">Tàng Thư</div>
      <div class="panel-body" id="contentBody"></div>
    </section>
  </div>
  <div class="searchbar">
    <label for="searchInput">🔎 Tìm kiếm:</label>
    <input id="searchInput" type="search" placeholder="Nhập tên file, định dạng hoặc tên tủ sách..." autocomplete="off">
    <button id="searchDo">Tìm</button>
    <select id="searchScope" title="Phạm vi tìm kiếm"><option value="all">Tất cả tủ sách</option><option value="current">Tủ đang mở</option></select>
  </div>
  <div class="status"><span id="statusLeft">Sẵn sàng.</span><span>TÀNG THƯ | OPDS | 2026</span></div>
</div>

<div class="modal-backdrop" id="modalBackdrop">
  <div class="modal" role="dialog" aria-modal="true">
    <div class="modal-title"><span id="modalTitle">Thông tin</span><button class="close" id="modalClose">×</button></div>
    <div class="modal-body" id="modalBody"></div>
  </div>
</div>
<script>
(function(){
  'use strict';
  var state={catalog:null,branch:null,parent:null,view:'list',selected:null,search:'',fileCache:{},renderToken:0};
  var $=function(id){return document.getElementById(id)};
  var esc=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};
  var size=function(n){n=Number(n)||0;if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';if(n<1073741824)return (n/1048576).toFixed(1)+' MB';return (n/1073741824).toFixed(2)+' GB'};
  var ext=function(n){var m=String(n||'').toLowerCase().match(/\.([^.]+)$/);return m?m[1].toUpperCase():'FILE'};
  var first=function(v){return v&&v.length?v[0]:''};
  var authors=function(m){return m&&m.authors?m.authors.join(', '):''};
  var normalizeSearch=function(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[đĐ]/g,'d').toLocaleLowerCase('vi-VN').trim()};
  var editDistanceOne=function(a,b){if(a===b)return true;if(Math.abs(a.length-b.length)>1)return false;var i=0,j=0,edits=0;while(i<a.length&&j<b.length){if(a[i]===b[j]){i++;j++;continue;}if(++edits>1)return false;if(a.length>b.length)i++;else if(b.length>a.length)j++;else{i++;j++;}}if(i<a.length||j<b.length)edits++;return edits<=1};
  var fuzzyMatch=function(query,target){var raw=String(query||'').trim();var quoted=raw.length>=2&&raw.charAt(0)==='"'&&raw.charAt(raw.length-1)==='"';if(quoted){var phrase=normalizeSearch(raw.slice(1,-1)).replace(/\s+/g,' ');return !!phrase&&normalizeSearch(target).replace(/\s+/g,' ').indexOf(phrase)!==-1;}var q=normalizeSearch(raw).split(/\s+/).filter(Boolean);var t=normalizeSearch(target).split(/[^a-z0-9]+/).filter(Boolean);if(!q.length)return true;return q.every(function(token){return t.some(function(word){return token.length>=3?editDistanceOne(token,word):token===word;});});};  var modalTaskBusy=false,modalTaskLabel='',modalGeneration=0;
  var modalSetBusy=function(busy,label){
    modalTaskBusy=!!busy;
    modalTaskLabel=String(label||'tác vụ hiện tại');
    window.__tangthuModalSetBusy=modalSetBusy;
  window.__tangthuModalGeneration=modalGeneration;
  };
  var modal=function(title,body){
    modalGeneration++;
    window.__tangthuModalGeneration=modalGeneration;
    modalSetBusy(false,'');
    $('modalTitle').textContent=title;
    $('modalBody').innerHTML=body;
    $('modalBackdrop').classList.add('open');
  };
  var closeModal=function(force){
    if(!force&&modalTaskBusy){
      var label=modalTaskLabel||'tác vụ hiện tại';
      if(!window.confirm('Đang '+label+'.\n\nĐóng cửa sổ sẽ không hủy tác vụ đã gửi lên máy chủ; tác vụ vẫn tiếp tục chạy ở chế độ nền. Mày có muốn đóng cửa sổ không?'))return false;
    }
    $('modalBackdrop').classList.remove('open');
    modalGeneration++;
    window.__tangthuModalGeneration=modalGeneration;
    modalSetBusy(false,'');
    return true;
  };
  window.__tangthuModalSetBusy=modalSetBusy;
  window.__tangthuModalClose=closeModal;
  $('modalClose').onclick=function(){closeModal(false)};
  $('modalBackdrop').onclick=function(e){if(e.target===$('modalBackdrop'))e.preventDefault()};
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'&&$('modalBackdrop').classList.contains('open'))closeModal(false);
  });

  function branches(){return state.catalog&&state.catalog.branches||[]}
  function currentBranch(){return branches().find(function(b){return b.id===state.branch})}
  function cacheFor(b){if(!state.fileCache[b.id])state.fileCache[b.id]={dirs:{},directories:null,searchPromise:null,searchItems:null};return state.fileCache[b.id]}
  function directoryMeta(b,id){var c=cacheFor(b);return (c.directories||[]).find(function(d){return d.id===id})}
  function filesOf(b){var c=cacheFor(b);return Object.keys(c.dirs).reduce(function(all,key){return all.concat(c.dirs[key]||[])},[])}
  function children(b,parent){var c=cacheFor(b);return (c.dirs[parent]||[]).slice().sort(function(a,z){if(!!a.folder!==!!z.folder)return a.folder?-1:1;return a.name.localeCompare(z.name,'vi',{sensitivity:'base'})})}
  function findFile(b,id){return filesOf(b).find(function(f){return f.id===id})}
  function folderPath(b,id){var out=[];var guard=0;while(id&&id!==b.root_folder_id&&guard++<100){var f=directoryMeta(b,id)||findFile(b,id);if(!f)break;out.unshift(f.name);id=f.parent_id}return out}
  function fetchJSON(path,revision){var url=path+(path.indexOf('?')>=0?'&':'?')+'v='+encodeURIComponent(revision||'');return fetch(url,{cache:'force-cache'}).then(function(r){if(!r.ok)throw new Error(path+' HTTP '+r.status);return r.json()})}
  function loadRootShard(b){var c=cacheFor(b);if(c.rootPromise)return c.rootPromise;if(c.directories)return Promise.resolve(c);c.rootPromise=fetchJSON(b.root_shard,b.revision).then(function(data){if(data.branch_id!==b.id)throw new Error('Branch ID không khớp trong root shard');c.directories=data.directories||[];c.rootShards=data.root_shards||[];return c}).catch(function(e){c.rootPromise=null;throw e});return c.rootPromise}
  function loadDirectory(b,parent){return loadRootShard(b).then(function(c){if(c.dirs[parent])return c.dirs[parent];var paths=parent===b.root_folder_id?c.rootShards:(directoryMeta(b,parent)||{}).shards;if(!paths)throw new Error('Không tìm thấy shard thư mục '+parent);if(!paths.length){c.dirs[parent]=[];return c.dirs[parent]}return Promise.all(paths.map(function(path){return fetchJSON(path,b.revision)})).then(function(pages){var items=[];pages.forEach(function(data){if(data.branch_id!==b.id||data.folder_id!==parent)throw new Error('Directory shard không khớp');items=items.concat(data.items||[])});c.dirs[parent]=items;return items})})}
  function loadSearchIndex(b){var c=cacheFor(b);if(c.searchItems)return Promise.resolve(c.searchItems);if(c.searchPromise)return c.searchPromise;var paths=b.search_shards||[];if(!paths.length)return Promise.resolve([]);c.searchPromise=Promise.all(paths.map(function(path){return fetchJSON(path,b.revision)})).then(function(pages){var items=[];pages.forEach(function(page){if(page.branch_id!==b.id)throw new Error('Search index không khớp tủ');items=items.concat(page.items||[])});c.searchItems=items;return items}).catch(function(e){c.searchPromise=null;throw e});return c.searchPromise}
  function displayDate(s){if(!s)return '';var d=new Date(s);return isNaN(d)?s:d.toLocaleString('vi-VN',{dateStyle:'short',timeStyle:'short'})}

  // Browser history for navigation inside Tàng Thư.
  function navState(){
    return {tangthu:true,branch:state.branch,parent:state.parent,search:state.search||'',searchScope:state.searchScope||'all'};
  }
  function pushNavState(){
    history.pushState(navState(),'');
  }
  function restoreNavState(s){
    if(!s||!s.tangthu)return false;
    state.branch=s.branch||null;
    var b=currentBranch();
    state.parent=b?(s.parent||b.root_folder_id):null;
    state.search=s.search||'';
    state.searchScope=s.searchScope||'all';
    state.selected=null;
    $('searchInput').value=state.search;
    $('searchScope').value=state.searchScope;
    renderBranches();
    renderContent();
    return true;
  }
  window.addEventListener('popstate',function(e){
    if(!restoreNavState(e.state))return;
  });

  $('branchList').addEventListener('click',function(e){
    if(e.target.closest('li.branch'))pushNavState();
  });

  function renderBranches(){
    var list=$('branchList');list.innerHTML='';
    branches().forEach(function(b){
      var li=document.createElement('li');li.className='branch'+(state.branch===b.id?' active':'');
      li.innerHTML='<span class="folder-icon">📚</span><span class="branch-name">'+esc(b.name)+'</span>';
      li.onclick=function(){state.branch=b.id;state.parent=b.root_folder_id;state.selected=null;renderBranches();renderContent()};
      list.appendChild(li);
    });
    $('branchCount').textContent=branches().length+' tủ';
    $('sidebarFoot').textContent=branches().length+' tủ sách';
  }

  function renderContent(){
    var b=currentBranch();var body=$('contentBody');body.innerHTML='';
    if(!b){$('pathBar').textContent='Tàng Thư';$('itemCount').textContent='';body.innerHTML='<div class="empty">Chưa có tủ sách. Hãy dùng nút <strong>Tủ sách</strong> để tạo tủ mới.</div>';return}
    var token=++state.renderToken;
    var q=state.search.trim();
    var searchAll=q&&state.searchScope==='all';
    var searchBranches=searchAll?branches():[b];
    $('pathBar').textContent=q?(searchAll?'Tìm trong tất cả tủ sách':'Tìm trong '+b.name):[b.name].concat(folderPath(b,state.parent)).join('  ›  ');
    $('itemCount').textContent='Đang tải…';
    var loading=q?Promise.all(searchBranches.map(loadSearchIndex)):loadRootShard(b).then(function(c){if(state.parent!==b.root_folder_id&&!directoryMeta(b,state.parent)){state.parent=b.root_folder_id;}return loadDirectory(b,state.parent)});
    loading.then(function(){
      if(token!==state.renderToken)return;
      if(!q)$('pathBar').textContent=[b.name].concat(folderPath(b,state.parent)).join('  ›  ');
      var rows=[];
      if(q){searchBranches.forEach(function(shelf){(cacheFor(shelf).searchItems||[]).forEach(function(item){var f={id:item.id,parent_id:item.parent_id,name:item.name,mime:item.mime,size:item.size,modified:item.modified,checksum:item.checksum,path:item.path||'/',folder:false};var target=[f.name,f.mime,shelf.name,f.path].join(' ');if(fuzzyMatch(q,target))rows.push({file:f,shelf:shelf})})})}
      else{rows=children(b,state.parent).map(function(f){return {file:f,shelf:b}})}
      $('itemCount').textContent=rows.length+(q?' kết quả':' mục');
      if(!rows.length){body.innerHTML='<div class="empty">'+(q?'Không tìm thấy file phù hợp.':'Thư mục này chưa có nội dung.')+'</div>';return}
      var table=document.createElement('table');table.className='books';
      table.innerHTML='<thead><tr><th style="width:78px">Bìa</th><th>Tên sách</th><th style="width:190px">Tác giả</th><th style="width:90px">Định dạng</th><th style="width:105px">Dung lượng</th><th style="width:85px">Ngày</th></tr></thead>';
      var tb=document.createElement('tbody');
      rows.forEach(function(result){
        var f=result.file;var shelf=result.shelf;
        var tr=document.createElement('tr');tr.className=(f.folder?'folder-row ':'book-row ')+(state.selected===f.id?'selected':'');
        if(f.folder){tr.innerHTML='<td>📁</td><td class="name-cell"><strong>'+esc(f.name)+'</strong><small>Thư mục</small></td><td></td><td>DIR</td><td></td><td></td>';tr.onclick=function(){state.parent=f.id;state.selected=f.id;pushNavState();renderContent()};}
        else {
          var m=f.metadata||{};var a=authors(m);var sub=[m.year,m.series].filter(Boolean).join(' · ');
          var locationParts=String(f.path||'/').split('/').filter(Boolean);var locationLabel=[shelf.name].concat(locationParts).join(' / ');var shelfLine=q?'<small class="meta-line shelf-name">'+esc(locationLabel)+'</small>':'';
          var img=f.cover?'<img class="cover" loading="lazy" src="'+esc(f.cover)+'" alt="" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'grid\'">':'<span class="cover-fallback">'+esc(ext(f.name))+'</span>';
          var fallback=f.cover?'<span class="cover-fallback" style="display:none">'+esc(ext(f.name))+'</span>':'';
          tr.innerHTML='<td>'+img+fallback+'</td><td class="name-cell"><strong>'+esc(f.name)+'</strong><small>'+esc((m.title&&m.title!==f.name)?m.title:'')+'</small><div class="meta-line">'+esc(sub)+'</div>'+shelfLine+'</td><td class="author-cell">'+esc(a||'—')+'</td><td>'+esc(ext(f.name))+'</td><td>'+esc(size(f.size))+'</td><td>'+esc(displayDate(f.modified))+'</td>';
          tr.onclick=function(){state.selected=f.id;renderContent();showBook(f)};
        }
        tb.appendChild(tr);
      });
      table.appendChild(tb);body.appendChild(table);
    }).catch(function(e){if(token!==state.renderToken)return;$('itemCount').textContent='';body.innerHTML='<div class="empty">Không tải được dữ liệu thư mục.<br><small>'+esc(e.message)+'</small></div>';});
  }

  function showBook(f){
    var m=f.metadata||{};var a=authors(m);var coverHtml=f.cover?'<img class="detail-cover" src="'+esc(f.cover)+'" alt="" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'grid\'">':'<div class="detail-cover-fallback">'+esc(ext(f.name))+'</div>';
    var fallback=f.cover?'<div class="detail-cover-fallback" style="display:none">'+esc(ext(f.name))+'</div>':'';
    var info='<dl class="detail"><dt>Tên file</dt><dd>'+esc(f.name)+'</dd>';
    if(m.title)info+='<dt>Tên sách</dt><dd>'+esc(m.title)+'</dd>';
    if(a)info+='<dt>Tác giả</dt><dd>'+esc(a)+'</dd>';
    if(m.publisher)info+='<dt>Nhà xuất bản</dt><dd>'+esc(m.publisher)+'</dd>';
    if(m.year)info+='<dt>Năm</dt><dd>'+esc(m.year)+'</dd>';
    if(m.isbn)info+='<dt>ISBN</dt><dd>'+esc(m.isbn)+'</dd>';
    if(m.language)info+='<dt>Ngôn ngữ</dt><dd>'+esc(m.language)+'</dd>';
    if(m.series)info+='<dt>Bộ sách</dt><dd>'+esc(m.series)+'</dd>';
    info+='<dt>Định dạng</dt><dd>'+esc(ext(f.name))+'</dd><dt>Dung lượng</dt><dd>'+esc(size(f.size))+'</dd><dt>Cập nhật</dt><dd>'+esc(displayDate(f.modified))+'</dd><dt>MIME</dt><dd>'+esc(f.mime||'')+'</dd><dt>Checksum</dt><dd>'+esc(f.checksum||'—')+'</dd></dl>';
    if(m.description)info+='<div class="detail-description">'+esc(m.description)+'</div>';
    if(['ZIP','RAR'].indexOf(ext(f.name))>=0)info+='<div class="modal-actions"><a class="download-file" href="https://drive.usercontent.google.com/download?id='+encodeURIComponent(f.id)+'&export=download&confirm=t" target="_blank" rel="noopener">Tải file '+ext(f.name)+'</a></div>';
    modal('THÔNG TIN SÁCH','<div class="detail-wrap"><div>'+coverHtml+fallback+'</div><div><div class="detail-title">'+esc(m.title||f.name)+'</div>'+(a?'<div class="detail-authors">'+esc(a)+'</div>':'')+info+'</div></div>');
  }

  function showInfo(){
    modal('GIỚI THIỆU TÀNG THƯ','<p><strong>Tàng Thư mến chào bạn!</strong></p><p>Tàng Thư là thư viện sách theo chuẩn <strong>OPDS</strong>, phân tán, ẩn danh và luôn ở bên bạn.</p><p>Bạn có muốn kho sách của mình luôn sẵn sàng để tải về trên máy đọc sách? Hãy tạo một <strong>tủ sách</strong> trên Tàng Thư nhé:</p><ol><li>Điền địa chỉ sau vào OPDS server trên máy đọc sách của bạn: <strong><code>https://tangthu.pages.dev/opds</code></strong></li><li>Copy địa chỉ thư mục sách của bạn trên Google drive. Thư mục này phải để chế độ chia sẻ (cho phép ghi nếu bạn muốn sử dụng tính năng đọc báo mỗi ngày).</li><li>Quay lại đây, nhấn nút <strong>Tủ sách</strong>, dán địa chỉ thư mục vào ô “Đường link…”, đặt tên ngắn gọn cho tủ sách rồi chọn <strong>Tạo tủ</strong>.</li><li>Muốn sửa hoặc xoá tủ, bạn chỉ cần paste lại đường link thư mục như trên. Để xoá tủ, bạn thay tên tủ bằng "delete" rồi bấm nút "Xóa tủ" .</li></ol><p>Cùng với sách, bạn cũng có thể chép font (định dạng ttf, otf, cpfont) vào thư mục google chia sẻ - trên Tàng thư, bạn bấm vào tên font để xem trước và tải về.</p><p>Và tận hưởng thành quả thôi! ;)</p><p><strong>Happy reading...</strong></p><p><strong>Zenkjt</strong></p>');
  }

  function parseDriveId(s){
    var text=String(s||'').trim();
    var m=text.match(/\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)/);
    if(m)return m[1];
    m=text.match(/\/folders\/([A-Za-z0-9_-]+)/);
    if(m)return m[1];
    m=text.match(/[?&]id=([A-Za-z0-9_-]+)/);
    return m?m[1]:'';
  }

  function issueURL(title,body){return 'https://github.com/Zenkjt/tangthu-opds/issues/new?title='+encodeURIComponent(title)+'&body='+encodeURIComponent(body)}
  function shelfIssue(action,id,name,link){var title='[TANGTHU] '+name;var body='- Google Drive: '+link+'\
- Tên tủ: '+name+'\
- Hành động: '+action+'\
- Folder ID: '+id+'\
\
Yêu cầu được tạo từ trang TÀNG THƯ.';return issueURL(title,body)}

  function showShelf(){
    modal('ĐĂNG KÝ / ĐỔI TÊN TỦ SÁCH','<fieldset><legend>Google Drive</legend><label for="driveLink">Đường link thư mục</label><input id="driveLink" type="url" placeholder="https://drive.google.com/drive/folders/..." value=""></fieldset>'+
      '<fieldset><legend>Tên hiển thị</legend><label for="shelfName">Tên tủ sách</label><input id="shelfName" type="text" placeholder="Tên muốn hiển thị trên Tàng Thư" value=""></fieldset>'+
      '<div class="note"><strong>Kiểm tra link</strong> chỉ nhận diện tủ trong danh mục hiện tại. Nếu đã có, tên hiện tại sẽ được điền vào và nút hành động chuyển thành <strong>Đổi tên</strong>. Nếu chưa có, nút sẽ là <strong>Tạo tủ</strong>. Với tủ đã có, nhập đúng <strong>DELETE</strong> để chuyển thành <strong>Xóa tủ</strong>. Thao tác sẽ mở một GitHub Issue để hệ thống xử lý; không bao giờ xóa thư mục Google Drive.</div>'+
      '<div class="lookup-state" id="shelfMsg">Chưa kiểm tra link.</div><div class="modal-actions"><button id="lookupBtn">Kiểm tra link</button><button id="shareBtn" disabled>Kiểm tra link trước</button></div>');
    var mode='none',found=null,checkedId='';var setMessage=function(text){$('shelfMsg').textContent=text};
    var updateAction=function(){var name=$('shelfName').value.trim();var isDelete=found&&name.toUpperCase()==='DELETE';var btn=$('shareBtn');if(mode==='create'){btn.textContent='Tạo tủ';btn.disabled=!checkedId||!name}else if(mode==='rename'){btn.textContent='Đổi tên';btn.disabled=!checkedId||!name||isDelete}else if(mode==='delete'){btn.textContent='Xóa tủ';btn.disabled=!checkedId||!isDelete}else{btn.textContent='Kiểm tra link trước';btn.disabled=true}};
    $('lookupBtn').onclick=function(){var link=$('driveLink').value.trim();var id=parseDriveId(link);if(!id){mode='none';found=null;checkedId='';$('shelfName').value='';setMessage('Không nhận ra Folder ID từ đường link Google Drive này.');updateAction();return}found=branches().find(function(x){return String(x.root_folder_id)===String(id)});checkedId=id;if(found){mode='rename';$('shelfName').value=found.name;setMessage('Đã nhận ra tủ "'+found.name+'". Bạn có thể đổi tên; hoặc nhập DELETE để xóa đăng ký tủ khỏi Tàng Thư.')}else{mode='create';$('shelfName').value='';setMessage('Link hợp lệ nhưng chưa đăng ký. Nhập tên mới rồi bấm Tạo tủ.')}updateAction()};
    $('shelfName').oninput=updateAction;$('driveLink').oninput=function(){checkedId='';mode='none';found=null;updateAction();setMessage('Đã thay đổi link. Bấm Kiểm tra link để nhận diện.')};
    $('shareBtn').onclick=function(){var link=$('driveLink').value.trim();var id=parseDriveId(link);var name=$('shelfName').value.trim();if(!id||id!==checkedId)return;var action=mode;if(found&&name.toUpperCase()==='DELETE')action='delete';if(action==='rename'&&!name)return;if(action==='create'&&!name)return;if(action==='delete'&&name.toUpperCase()!=='DELETE')return;var titleName=action==='delete'?found.name:name;window.location.href=shelfIssue(action,id,titleName,link)};
  }

  function runSearch(){state.search=$('searchInput').value;state.searchScope=$('searchScope').value||'all';state.selected=null;pushNavState();renderContent()}
  $('upBtn').onclick=function(){var b=currentBranch();if(!b)return;if(state.search){state.search='';$('searchInput').value='';pushNavState();renderContent();return}if(state.parent!==b.root_folder_id){var f=directoryMeta(b,state.parent)||findFile(b,state.parent);state.parent=f?f.parent_id:b.root_folder_id;state.selected=null;pushNavState();renderContent()}};
  $('homeBtn').onclick=function(){state.search='';$('searchInput').value='';state.selected=null;if(branches().length){state.branch=branches()[0].id;state.parent=branches()[0].root_folder_id}pushNavState();renderBranches();renderContent()};
  $('refreshBtn').onclick=function(){location.reload()};$('searchBtn').onclick=function(){$('searchInput').focus();$('searchInput').select()};$('searchDo').onclick=runSearch;$('searchScope').onchange=runSearch;$('searchInput').onkeydown=function(e){if(e.key==='Enter')runSearch()};$('shelfBtn').onclick=showShelf;$('infoBtn').onclick=showInfo;$('viewsBtn').onclick=function(){state.view=state.view==='list'?'compact':'list';$('viewsBtn').querySelector('.lbl').textContent=state.view==='list'?'Views':'List'};
  fetch('catalog.json',{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('catalog '+r.status);return r.json()}).then(function(c){state.catalog=c;var bs=branches();if(!restoreNavState(history.state)&&bs.length){state.branch=bs[0].id;state.parent=bs[0].root_folder_id;history.replaceState(navState(),'')}renderBranches();renderContent();$('statusLeft').textContent='Sẵn sàng. '+bs.length+' tủ sách.'}).catch(function(e){$('statusLeft').textContent='Không tải được catalog manifest.';$('contentBody').innerHTML='<div class="empty">Không thể tải danh mục sách.<br><small>'+esc(e.message)+'</small></div>'});
})();
</script>
</body>
</html>`)
	return os.WriteFile(filepath.Join(out, "index.html"), []byte(b.String()), 0644)
}

func formatFileInfo(f FileEntry) string {
	return fmt.Sprintf("%s · %s · Modified: %s", formatSize(f.Size), displayType(f.MIME, f.Name), formatModified(f.Modified))
}
func formatSize(size int64) string {
	if size < 1024 {
		return fmt.Sprintf("%d B", size)
	}
	if size < 1024*1024 {
		return fmt.Sprintf("%.1f KB", float64(size)/1024)
	}
	if size < 1024*1024*1024 {
		return fmt.Sprintf("%.1f MB", float64(size)/(1024*1024))
	}
	return fmt.Sprintf("%.2f GB", float64(size)/(1024*1024*1024))
}
func displayType(mimeType, name string) string {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".epub":
		return "EPUB"
	case ".pdf":
		return "PDF"
	case ".azw3":
		return "AZW3"
	case ".azw":
		return "AZW"
	case ".mobi":
		return "MOBI"
	case ".fb2":
		return "FB2"
	case ".cbz":
		return "CBZ"
	case ".lit":
		return "LIT"
	case ".chm":
		return "CHM"
	case ".prc":
		return "PRC"
	case ".cbr":
		return "CBR"
	case ".txt":
		return "TXT"
	case ".md":
		return "MD"
	case ".doc":
		return "DOC"
	case ".docx":
		return "DOCX"
	case ".rtf":
		return "RTF"
	case ".zip":
		return "ZIP"
	case ".rar":
		return "RAR"
	default:
		if mimeType != "" {
			return mimeType
		}
		return "FILE"
	}
}
func formatModified(s string) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.Local().Format("02/01/2006 15:04")
	}
	return s
}
func writeFile(path, s string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(s), 0644)
}
