package service_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"gorm.io/datatypes"

	"video-canvas/internal/pkg/errcode"
	. "video-canvas/internal/service"
)

func TestApplyOps_RejectsStage3DRecoveryOrRemoval(t *testing.T) {
	const sceneA = `{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
	const sceneB = `{"version":1,"duration":9,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
	const stageV2 = `{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}],"props":[]}`
	const stageV2Edited = `{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[{"id":"cam","label":"机位","position":[0,2,5],"target":[0,1,0],"fov":50,"aspectRatio":"16:9"}],"props":[],"presetId":"p2"}`
	const payload = `{"nodes":[{"id":"d1","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":` + sceneA + `,"stage3d":` + stageV2 + `}}],"edges":[]}`

	newService := func(t *testing.T) (*fakeOpsCanvasRepo, *CanvasProjectService) {
		t.Helper()
		repo := newOpsCanvasRepo(3, nil)
		repo.cv.PayloadJSON = datatypes.JSON(payload)
		return repo, NewCanvasProjectService(repo)
	}

	t.Run("改写旧 scene 恢复副本被拒绝", func(t *testing.T) {
		repo, svc := newService(t)
		_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision: 3,
			DataPatch: &CanvasNodeDataPatch{
				ID:     "d1",
				Fields: map[string]json.RawMessage{"scene": json.RawMessage(sceneB)},
			},
		})
		var biz *errcode.Error
		if !errors.As(err, &biz) || biz.Code != errcode.ErrCanvasConflict.Code {
			t.Fatalf("应返回 Stage3D 冲突错误码，得到 %v", err)
		}
		if repo.updates != 0 {
			t.Fatalf("被拒绝时不能写库，updates=%d", repo.updates)
		}
	})

	t.Run("删除 stage3d 被拒绝", func(t *testing.T) {
		repo, svc := newService(t)
		_, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision:  3,
			DataPatch: &CanvasNodeDataPatch{ID: "d1", Delete: []string{"stage3d"}},
		})
		var biz *errcode.Error
		if !errors.As(err, &biz) || biz.Code != errcode.ErrCanvasConflict.Code {
			t.Fatalf("应返回 Stage3D 冲突错误码，得到 %v", err)
		}
		if repo.updates != 0 {
			t.Fatalf("被拒绝时不能写库，updates=%d", repo.updates)
		}
	})

	t.Run("损坏的轨道和无关字段禁止写入", func(t *testing.T) {
		for _, fields := range []map[string]json.RawMessage{
			{"stage3d": json.RawMessage(`{"version":2}`)},
			{"status": json.RawMessage(`"running"`)},
			{"stage3d": json.RawMessage(stageV2Edited[:len(stageV2Edited)-1] + `,"glbAssetId":"81"}`)},
		} {
			repo, svc := newService(t)
			_, err := svc.ApplyOps(t.Context(), 9, 5, &CanvasOpsReq{Revision: 3, DataPatch: &CanvasNodeDataPatch{ID: "d1", Fields: fields}})
			if err == nil || repo.updates != 0 {
				t.Fatalf("不安全的舞台补丁被写入：%v", fields)
			}
		}
	})
	t.Run("v2 舞台正常编辑允许", func(t *testing.T) {
		repo, svc := newService(t)
		res, err := svc.ApplyOps(context.Background(), 9, 5, &CanvasOpsReq{
			Revision: 3,
			DataPatch: &CanvasNodeDataPatch{
				ID:     "d1",
				Fields: map[string]json.RawMessage{"stage3d": json.RawMessage(stageV2Edited)},
			},
		})
		if err != nil {
			t.Fatalf("v2 舞台编辑不应拒绝: %v", err)
		}
		if repo.updates != 1 || res.Revision != 4 {
			t.Fatalf("应写入一次并推进 revision: updates=%d revision=%d", repo.updates, res.Revision)
		}
	})
}
