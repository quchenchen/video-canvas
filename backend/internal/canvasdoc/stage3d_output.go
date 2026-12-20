package canvasdoc

import (
	"encoding/json"
	"fmt"
)

// ErrStage3DTransfer 表示场景当前不能安全地跨画布转移。
var ErrStage3DTransfer = fmt.Errorf("%w: 导演台存档无法转移", ErrInvalid)

// 导出文件里不能带出源站编号。已登记的素材在导出阶段统一转换为哈希。
var stageAssetFields = map[string]bool{
	"assetId": true, "glbAssetId": true, "backdropAssetId": true, "lastCaptureAssetId": true,
}

// prepareStageOutput 只接收从画布 JSON 新解码的节点，避免改写画布内用于恢复的旧场景。
func prepareStageOutput(data map[string]any) error {
	if _, present := data["stage3d"]; !present {
		return nil
	}
	stage, ok := data["stage3d"].(map[string]any)
	if !ok || data["kind"] != "director" {
		return ErrStage3DTransfer
	}
	version, _ := stage3DVersionFromAny(stage)
	if version == 1 {
		// v1 尚未升级，保留旧场景和该舞台各自的缩略图。
		for _, key := range []string{"actors", "cameras", "props"} {
			if _, ok := stage[key].([]any); !ok {
				return ErrStage3DTransfer
			}
		}
		return nil
	}
	if !ValidStage3D(stage) {
		return ErrStage3DTransfer
	}
	raw, err := json.Marshal(stage)
	if err != nil || len(raw) > Stage3DMaxBytes {
		return ErrStage3DTransfer
	}
	delete(data, "scene")
	return nil
}

func validatePortableStage(data map[string]any) error {
	stage, present := data["stage3d"]
	if !present {
		return nil
	}
	if _, backup := data["scene"]; backup && hasStage3DV2(stage) || data["kind"] != "director" || stage == nil {
		return ErrStage3DTransfer
	}
	if _, found := findKey(stage, stageAssetFields); found {
		return fmt.Errorf("%w: 含有尚未转换的素材", ErrStage3DTransfer)
	}

	return nil
}
