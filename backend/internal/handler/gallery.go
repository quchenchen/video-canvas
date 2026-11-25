package handler

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"video-canvas/internal/gallery"
	"video-canvas/internal/pkg/errcode"
	"video-canvas/internal/pkg/response"
	"video-canvas/internal/service"
)

// galleryHTTP 转存内置图用：拉图是同步阻塞的，超时给足但不能无限等。
var galleryHTTP = &http.Client{Timeout: 45 * time.Second}

// GalleryHandler 人物捏合三库的只读参考索引（人像 / 服装 / 姿势）。
// 索引内置在二进制里（internal/gallery 的 embed 快照），不碰数据库；
// 只有「把内置图转成用户素材」这一件事要落库，走的是普通素材上传链路。
type GalleryHandler struct {
	assets *service.AssetService
}

// NewGalleryHandler 创建参考库接口。
func NewGalleryHandler(assets *service.AssetService) *GalleryHandler {
	return &GalleryHandler{assets: assets}
}

// Get 某个库的全量索引：GET /character-gallery/:slot，slot ∈ portrait | costume | pose。
// 一次全量下发，筛选与搜索由前端在内存里做（见 docs/design/人物捏合/参考图浏览台.md §6.2）。
func (h *GalleryHandler) Get(c *gin.Context) {
	v, err := gallery.Get(c.Param("slot"))
	if err != nil {
		failGallery(c, err)
		return
	}
	response.OK(c, v)
}

// Materialize 把一条内置参考图转成当前用户的一份素材，返回素材视图（含 assetId）。
//
// 为什么需要这一步：生成链路的参考图只认数字素材 id（canvasgraph.GenSource.manualRefIDs
// 会把非数字丢掉），内置库的图没有 assetId，不转存就进不了 params.images。
// 转存走的是正常上传链路（assetSvc.Upload），所以产物是普通素材：能进参考图、能存角色卡、能进历史。
// URL 一律由后端按索引拼，不接受前端传地址，避免 SSRF。
//
// 先试原图、失败退回缩略图：只同步了 thumbs 的部署也能用（画质差一些但不是不能用）。
// 校验 Content-Type 必须是图片——SPA 的 nginx 对不存在的路径会回 index.html（200 + text/html），
// 不挡就会把一整页 HTML 当图片存进素材库。
//
// POST /character-gallery/:slot/:id/materialize
func (h *GalleryHandler) Materialize(c *gin.Context) {
	item, err := gallery.Find(c.Param("slot"), c.Param("id"))
	if err != nil {
		failGallery(c, err)
		return
	}

	ctx := c.Request.Context()
	userID := currentUserID(c)
	max := h.assets.MaxUpload()
	var lastErr error
	for _, candidate := range []string{item.Full, item.Thumb} {
		if candidate == "" {
			continue
		}
		url, err := gallery.SourceURL(candidate)
		if err != nil {
			// 相对路径且没配绝对 CDN 基址：运维配置问题，直接报出来，别让用户以为图坏了
			response.Fail(c, errcode.ErrInternal.WithMsg(err.Error()))
			return
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			lastErr = err
			continue
		}
		resp, err := galleryHTTP.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "image/") {
			lastErr = fmt.Errorf("%s 返回 %s / %s", url, resp.Status, resp.Header.Get("Content-Type"))
			_ = resp.Body.Close()
			continue
		}
		view, err := h.assets.Upload(ctx, userID, service.UploadInput{
			FileName: item.ID + imageExt(url),
			Size:     resp.ContentLength, // 未知时是 -1，Upload 只用来提前拒绝超大文件
			Body:     io.LimitReader(resp.Body, max+1),
		})
		_ = resp.Body.Close()
		if err != nil {
			response.Fail(c, err)
			return
		}
		response.Created(c, view)
		return
	}
	response.Fail(c, errcode.ErrInternal.WithMsg("内置图取不到："+errText(lastErr)))
}

// errText 把可能为 nil 的错误转成可读文案。
func errText(err error) string {
	if err == nil {
		return "没有可下载的图"
	}
	return err.Error()
}

// imageExt 从地址里取扩展名给素材命名用；取不到就按 webp（内置库绝大多数是 webp）。
func imageExt(raw string) string {
	ext := strings.ToLower(path.Ext(raw))
	switch ext {
	case ".webp", ".jpg", ".jpeg", ".png", ".gif", ".avif":
		return ext
	default:
		return ".webp"
	}
}

// failGallery 统一映射 gallery 包的三种错误：库不存在 / 素材不存在按 404，其余按 500。
func failGallery(c *gin.Context, err error) {
	switch {
	case errors.Is(err, gallery.ErrUnknownSlot):
		response.Fail(c, errcode.ErrNotFound.WithMsg("没有这个参考库"))
	case errors.Is(err, gallery.ErrUnknownItem):
		response.Fail(c, errcode.ErrNotFound.WithMsg("没有这条参考素材"))
	default:
		response.Fail(c, errcode.ErrInternal.WithMsg(err.Error()))
	}
}
