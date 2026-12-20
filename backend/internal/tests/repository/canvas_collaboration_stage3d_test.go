package repository_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"video-canvas/internal/canvasdoc"
	"video-canvas/internal/model"
	"video-canvas/internal/repository"
)

func TestCanvasCollaborationStage3DGuard(t *testing.T) {
	scene := `{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
	payload := `{"nodes":[{"id":"node","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":` + scene + `,"stage3d":{"version":2,"duration":5,"activeCameraId":"cam","actors":[],"cameras":[],"props":[]}}}],"edges":[]}`
	_, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t, payload)

	// 旧协作指令仍只认识 data.scene：改写恢复副本必须被拒绝。
	oldWrite := collaborationEdit(project, "old-scene-write", "data.scene", `{"version":1,"duration":9,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`)
	if _, err := repo.Commit(t.Context(), owner, project.ID, oldWrite); !errors.Is(err, canvasdoc.ErrStage3DProtected) {
		t.Fatalf("旧协作改写 v2 恢复副本应返回 ErrStage3DProtected，得到 %v", err)
	}

	// 不触碰舞台/恢复副本的普通字段编辑仍然允许。
	label := collaborationEdit(project, "rename", "data.label", `"新导演台"`)
	if _, err := repo.Commit(t.Context(), owner, project.ID, label); err != nil {
		t.Fatalf("普通字段编辑应允许，得到 %v", err)
	}

	// 新客户端按 data.stage3d 整字段提交合法 v2 舞台应确认。
	stageEdit := collaborationEdit(project, "stage-edit", "data.stage3d",
		`{"version":2,"duration":6,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`)
	confirmed, err := repo.Commit(t.Context(), owner, project.ID, stageEdit)
	if err != nil {
		t.Fatalf("合法 v2 舞台协作编辑应允许，得到 %v", err)
	}
	if len(confirmed.Changes) != 1 || confirmed.Changes[0].Fields["data.stage3d"] == nil {
		t.Fatalf("应确认一条 data.stage3d 增量，得到 %+v", confirmed.Changes)
	}

	// 非法舞台结构（未知字段）与未知版本整批拒绝，不部分写入。
	for _, invalid := range []struct{ name, opID, payload string }{
		{"未知字段", "stage-invalid-extra", `{"version":2,"duration":6,"activeCameraId":"","actors":[],"cameras":[],"props":[],"extra":1}`},
		{"未知版本", "stage-invalid-version", `{"version":3,"duration":6,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`},
	} {
		edit := collaborationEdit(project, invalid.opID, "data.stage3d", invalid.payload)
		if _, err := repo.Commit(t.Context(), owner, project.ID, edit); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
			t.Fatalf("%s 应整批拒绝，得到 %v", invalid.name, err)
		}
	}
}

func TestCanvasCollaborationStage3DConcurrentMigration(t *testing.T) {
	scene := `{"version":1,"duration":5,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`
	payload := `{"nodes":[{"id":"node","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台","scene":` + scene + `}}],"edges":[]}`
	stage := `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`

	t.Run("源场景已被并发改写时首次迁移冲突", func(t *testing.T) {
		db, repo, owner, _, other, project := newCollaborationFixtureWithPayload(t, payload)
		share := repository.NewCanvasShareRepository(db)
		if err := share.GrantRole(t.Context(), owner, project.ID, other, model.CanvasRoleEditor); err != nil {
			t.Fatal(err)
		}
		sceneEdit := collaborationEdit(project, "scene-edit", "data.scene",
			`{"version":1,"duration":9,"activeCameraId":"cam","characters":[],"props":[],"cameras":[]}`)
		if _, err := repo.Commit(t.Context(), owner, project.ID, sceneEdit); err != nil {
			t.Fatalf("旧场景编辑应允许，得到 %v", err)
		}
		migration := collaborationEdit(project, "stage-migrate", "data.stage3d", stage)
		result, err := repo.Commit(t.Context(), other, project.ID, migration)
		if err != nil {
			t.Fatalf("首次迁移应返回冲突而不是错误，得到 %v", err)
		}
		if len(result.Changes) != 0 || len(result.Conflicts) != 1 || result.Conflicts[0].Field != "data.stage3d" {
			t.Fatalf("源场景过期应报告 data.stage3d 冲突且不写入，得到 %+v", result)
		}
	})

	t.Run("目标舞台已存在时并发首次迁移冲突", func(t *testing.T) {
		db, repo, owner, _, other, project := newCollaborationFixtureWithPayload(t, payload)
		share := repository.NewCanvasShareRepository(db)
		if err := share.GrantRole(t.Context(), owner, project.ID, other, model.CanvasRoleEditor); err != nil {
			t.Fatal(err)
		}
		first := collaborationEdit(project, "stage-first", "data.stage3d", stage)
		if _, err := repo.Commit(t.Context(), owner, project.ID, first); err != nil {
			t.Fatalf("首次迁移应允许，得到 %v", err)
		}
		second := collaborationEdit(project, "stage-second", "data.stage3d", stage)
		result, err := repo.Commit(t.Context(), other, project.ID, second)
		if err != nil {
			t.Fatalf("并发首次迁移应返回冲突而不是错误，得到 %v", err)
		}
		if len(result.Changes) != 0 || len(result.Conflicts) != 1 {
			t.Fatalf("目标舞台已存在应报告冲突且不写入，得到 %+v", result)
		}
	})
}

// 独立的并发迁移必须校验目标版本。原请求重放和升级后的普通同值编辑仍然幂等。
func TestCanvasCollaborationStage3DMigrationVersion(t *testing.T) {
	const stage = `{"version":2,"duration":5,"activeCameraId":"","actors":[],"cameras":[],"props":[]}`
	changed := strings.Replace(stage, `"duration":5`, `"duration":8`, 1)
	for name, source := range map[string]string{
		"旧场景": `"scene":{"version":1,"duration":5,"characters":[],"cameras":[],"props":[]}`,
		"旧舞台": `"stage3d":{"version":1,"duration":5,"actors":[],"cameras":[],"props":[]}`,
	} {
		t.Run(name, func(t *testing.T) {
			payload := `{"nodes":[{"id":"node","type":"canvas","data":{"kind":"director","label":"导演台",` + source + `}}],"edges":[]}`
			_, repo, owner, _, _, project := newCollaborationFixtureWithPayload(t, payload)
			ctx := t.Context()
			first := collaborationEdit(project, "migrate", "data.stage3d", stage)
			accepted, err := repo.Commit(ctx, owner, project.ID, first)
			if err != nil || len(accepted.Changes) != 1 {
				t.Fatalf("升级未成功：%+v %v", accepted, err)
			}
			replay, err := repo.Commit(ctx, owner, project.ID, first)
			if err != nil || replay.Revision != accepted.Revision || len(replay.Conflicts) != 0 || len(replay.Changes) != 1 {
				t.Fatalf("重试必须返回原收据：%+v %v", replay, err)
			}
			for i, proposed := range []string{stage, changed} {
				stale := collaborationEdit(project, fmt.Sprintf("competing-%d", i), "data.stage3d", proposed)
				conflict, err := repo.Commit(ctx, owner, project.ID, stale)
				if err != nil || len(conflict.Conflicts) != 1 || conflict.Conflicts[0].Field != "data.stage3d" || conflict.Conflicts[0].Revision != accepted.Revision || conflict.Revision != accepted.Revision || len(conflict.Changes) != 0 {
					t.Errorf("并发首次迁移必须返回当前舞台版本且不覆盖：%+v %v", conflict, err)
				}
			}
			edit := collaborationEdit(project, "ordinary", "data.stage3d", changed)
			edit.BaseRevision = accepted.Revision
			updated, err := repo.Commit(ctx, owner, project.ID, edit)
			if err != nil || len(updated.Changes) != 1 {
				t.Fatalf("升级后的正常编辑失败：%+v %v", updated, err)
			}
			edit.OpID = "ordinary-again"
			same, err := repo.Commit(ctx, owner, project.ID, edit)
			if err != nil || same.Revision != updated.Revision || len(same.Changes) != 0 || len(same.Conflicts) != 0 {
				t.Fatalf("升级后的同值编辑应幂等：%+v %v", same, err)
			}
			edit.OpID = "before-migration"
			edit.BaseRevision = updated.Revision
			edit.Changes[0].FieldBases = map[string]uint64{"data.stage3d": project.Revision}
			stale, err := repo.Commit(ctx, owner, project.ID, edit)
			if err != nil || len(stale.Conflicts) != 1 || stale.Conflicts[0].Revision != updated.Revision || len(stale.Changes) != 0 {
				t.Fatalf("过期字段基线应跨后续编辑保持迁移保护：%+v %v", stale, err)
			}
		})
	}
}

func TestCanvasCollaborationStage3DAssets(t *testing.T) {
	payload := `{"nodes":[{"id":"node","type":"canvas","position":{"x":0,"y":0},"data":{"kind":"director","label":"导演台"}}],"edges":[]}`
	db, repo, owner, editor, _, project := newCollaborationFixtureWithPayload(t, payload)
	ctx := t.Context()
	if err := db.AutoMigrate(&model.Asset{}); err != nil {
		t.Fatal(err)
	}
	if err := repository.NewCanvasShareRepository(db).GrantRole(ctx, owner, project.ID, editor, model.CanvasRoleEditor); err != nil {
		t.Fatal(err)
	}
	image := model.Asset{UserID: owner, Kind: "image", StorageKey: "owner/snapshot.png"}
	if err := db.Create(&image).Error; err != nil {
		t.Fatal(err)
	}
	model3d := model.Asset{UserID: owner, Kind: "model3d", MimeType: "model/gltf-binary", StorageKey: "owner/prop.glb"}
	if err := db.Create(&model3d).Error; err != nil {
		t.Fatal(err)
	}
	stage := func(glb, other uint64, duration int) string {
		return fmt.Sprintf(`{"version":2,"duration":%d,"activeCameraId":"cam","actors":[],"glbAssetId":"%d","backdropAssetId":"%d",`+
			`"cameras":[{"id":"cam","label":"机位","position":[0,1,4],"target":[0,1,0],"fov":50,"aspectRatio":"16:9","keys":[],"lastCaptureAssetId":"%d"}],`+
			`"props":[{"id":"p1","label":"模型","kind":"glb","position":[0,0,0],"rotation":[0,0,0],"size":[1,1,1],"color":"#fff","glbAssetId":"%d"}],`+
			`"snapshots":[{"id":"s1","cameraId":"cam","label":"快照","assetId":"%d","createdAt":"2026-12-18T00:00:00Z"}],`+
			`"thumb":{"assetId":"%d","url":"/files/owner/stage.png"}}`, duration, glb, other, other, glb, other, other)
	}
	created, err := repo.Commit(ctx, owner, project.ID, collaborationEdit(project, "stage-assets", "data.stage3d", stage(model3d.ID, image.ID, 5)))
	if err != nil {
		t.Fatalf("所有者应能提交带资产的舞台：%v", err)
	}
	// 编辑成员引用画布里已有的所有者素材应允许，且重放不泄漏本机文件地址
	updated, err := repo.Commit(ctx, editor, project.ID, collaborationEdit(&model.CanvasProject{CollaborationEpoch: created.Epoch, Revision: created.Revision}, "stage-assets-edit", "data.stage3d", stage(model3d.ID, image.ID, 6)))
	if err != nil {
		t.Fatalf("编辑成员应能复用画布已引用的素材：%v", err)
	}
	replay, err := repo.Replay(ctx, editor, project.ID, updated.Epoch, created.Revision, 10)
	if err != nil || len(replay.Events) == 0 {
		t.Fatalf("应能重放舞台增量：%+v %v", replay, err)
	}
	field := string(replay.Events[len(replay.Events)-1].Changes[0].Fields["data.stage3d"])
	if !strings.Contains(field, fmt.Sprintf(`"glbAssetId":"%d"`, model3d.ID)) || strings.Contains(field, "/files/owner/") {
		t.Fatalf("重放应保留资产 ID 且不泄漏文件地址：%s", field)
	}
	// GLB 字段引用非 model3d 素材必须整批拒绝
	if _, err := repo.Commit(ctx, owner, project.ID, collaborationEdit(&model.CanvasProject{CollaborationEpoch: updated.Epoch, Revision: updated.Revision}, "stage-wrong-kind", "data.stage3d", stage(image.ID, image.ID, 6))); !errors.Is(err, repository.ErrCanvasCollaborationInvalidBatch) {
		t.Fatalf("GLB 字段引用图片素材应拒绝，得到 %v", err)
	}
}
