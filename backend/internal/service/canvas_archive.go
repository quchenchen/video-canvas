package service

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"strconv"
	"strings"
	"unicode"

	"video-canvas/internal/provider"
)

const canvasArchiveMaxBytes = 512 << 20

// CanvasArchiveItem 标识一个选中节点采用的媒体原文件。
type CanvasArchiveItem struct {
	AssetID string `json:"asset_id" binding:"required,max=20"`
	Label   string `json:"label" binding:"max=500"`
}

type canvasArchiveOpen func(context.Context, uint64) (*provider.AssetFile, error)

// WriteCanvasArchive 写入完整可读的原文件并逐项报告结果。
func WriteCanvasArchive(ctx context.Context, dir string, target io.Writer, items []CanvasArchiveItem, open canvasArchiveOpen, progress func(CanvasArchiveItem, string) error) error {
	archive := zip.NewWriter(target)
	names := make(map[string]bool, len(items))
	remaining := int64(canvasArchiveMaxBytes)
	for _, item := range items {
		if err := ctx.Err(); err != nil {
			return err
		}
		used, skipped, err := appendCanvasArchiveItem(ctx, dir, archive, item, open, names, remaining)
		if err != nil {
			return err
		}
		if err := progress(item, skipped); err != nil {
			return err
		}
		remaining -= used
	}
	return archive.Close()
}

func appendCanvasArchiveItem(ctx context.Context, dir string, archive *zip.Writer, item CanvasArchiveItem, open canvasArchiveOpen, names map[string]bool, remaining int64) (int64, string, error) {
	assetID, err := strconv.ParseUint(item.AssetID, 10, 64)
	if err != nil || assetID == 0 {
		return 0, "素材编号无效", nil
	}
	file, err := open(ctx, assetID)
	if err != nil {
		return 0, "素材无权读取或已失效", nil
	}
	defer file.Body.Close()
	name := canvasArchiveName(item.Label, file.Asset.Kind, file.Asset.MimeType, assetID)
	if name == "" {
		return 0, "不支持此素材格式", nil
	}
	if remaining <= 0 || file.Asset.ByteSize > remaining {
		return 0, "超过单包 512 MiB 上限", nil
	}
	stage, err := os.CreateTemp(dir, "source-*")
	if err != nil {
		return 0, "", err
	}
	defer os.Remove(stage.Name())
	defer stage.Close()
	length, err := io.Copy(stage, io.LimitReader(archiveContextReader{ctx, file.Body}, remaining+1))
	if length > remaining {
		return 0, "超过单包 512 MiB 上限", nil
	}
	if err != nil || length == 0 || (file.Asset.ByteSize > 0 && length != file.Asset.ByteSize) {
		return 0, "无法完整读取原文件", nil
	}
	if _, err := stage.Seek(0, io.SeekStart); err != nil {
		return 0, "", err
	}
	entry, err := archive.CreateHeader(&zip.FileHeader{Name: uniqueCanvasArchiveName(name, names), Method: zip.Store})
	if err != nil {
		return 0, "", err
	}
	written, err := io.Copy(entry, archiveContextReader{ctx, stage})
	if err == nil && written != length {
		err = errors.New("incomplete canvas archive entry")
	}
	return written, "", err
}

type archiveContextReader struct {
	ctx context.Context
	io.Reader
}

func (reader archiveContextReader) Read(buffer []byte) (int, error) {
	if err := reader.ctx.Err(); err != nil {
		return 0, err
	}
	return reader.Reader.Read(buffer)
}

func canvasArchiveName(label, kind, mime string, assetID uint64) string {
	ext := assetMimeExt[mime]
	directory := map[string]string{"image": "图片", "video": "视频", "model3d": "模型"}[kind]
	mimePrefixOK := strings.HasPrefix(mime, kind+"/") || (kind == assetKindModel3D && mime == assetMimeGLB)
	if directory == "" || ext == "" || !mimePrefixOK {
		return ""
	}
	clean := strings.Map(func(symbol rune) rune {
		if unicode.IsControl(symbol) || unicode.Is(unicode.Cf, symbol) || strings.ContainsRune(`/\:*?"<>|`, symbol) {
			return '-'
		}
		return symbol
	}, label)
	clean = strings.Trim(clean, ". -")
	clean = strings.TrimSuffix(clean, path.Ext(clean)) + archiveLabelSuffix(clean, ext)
	if runes := []rune(clean); len(runes) > 56 {
		clean = strings.Trim(string(runes[:56]), ". -")
	}
	if clean == "" || windowsArchiveName(clean) {
		clean = fmt.Sprintf("素材-%d", assetID)
	}
	return directory + "/" + clean + ext
}

func archiveLabelSuffix(label, ext string) string {
	suffix := path.Ext(label)
	if strings.EqualFold(suffix, ext) || ext == ".jpg" && strings.EqualFold(suffix, ".jpeg") {
		return ""
	}
	return suffix
}

func windowsArchiveName(label string) bool {
	name := strings.ToUpper(strings.SplitN(label, ".", 2)[0])
	return name == "CON" || name == "PRN" || name == "AUX" || name == "NUL" ||
		(len(name) == 4 && (strings.HasPrefix(name, "COM") || strings.HasPrefix(name, "LPT")) && name[3] >= '0' && name[3] <= '9')
}

func uniqueCanvasArchiveName(name string, names map[string]bool) string {
	ext := path.Ext(name)
	base := strings.TrimSuffix(name, ext)
	for count := 2; names[strings.ToLower(name)]; count++ {
		name = fmt.Sprintf("%s (%d)%s", base, count, ext)
	}
	names[strings.ToLower(name)] = true
	return name
}
