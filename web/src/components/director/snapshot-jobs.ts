// 会话级持久快照抓取任务：发起时冻结场景/视觉/姿态输入，异步抓取与上传按会话校验，
// 任务队列和失败重试文件存在导演台 store 里，侧栏切页或收起面板不丢。
import { uploadAsset } from "@/api/asset";
import { useDirectorStore } from "@/store/director";
import type {
  CameraPose,
  CharacterPose,
  DirectorCamera,
  DirectorScene,
  Stage3DSnapshot,
} from "@/types";
import { ensureDirectorVisualAssetUrls } from "@/utils/director/asset-urls";
import { captureDirectorFrame } from "@/utils/director/capture";
import { poseLookupAt, sampleCamera } from "@/utils/director/sample";
import { stageVisualsFromEditor, visualStageAssetIds } from "@/utils/director/stage-visuals";
import { cameraMoveFrameAt, cameraPoseFrom3D, hasCameraMove } from "@/utils/stage3d/camera-bridge";
import type { EditorStageExtras } from "@/utils/stage3d/editor-scene";
import {
  STAGE3D_MAX_SNAPSHOTS,
  nextSnapshotLabel,
  type FrozenSnapshotCapture,
  type SnapshotCaptureJob,
} from "@/utils/stage3d/snapshots";

/** 发起抓取的任务清单：一次单机位或整批全部机位 */
export type SnapshotJobSpec = {
  cameraId: string;
  cameraLabel: string;
  time: number;
};

type DirectorState = ReturnType<typeof useDirectorStore.getState>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 发起时冻结场景、独有字段、临时姿态与相机姿态，后续播放/拖动不影响这批抓取 */
function freezeCapture(
  state: DirectorState,
  camera: DirectorCamera,
  time: number,
): FrozenSnapshotCapture {
  const scene = clone(state.scene!) as DirectorScene;
  const extras = clone(state.extras) as EditorStageExtras;
  const pending = clone(state.pending) as Record<string, CharacterPose | CameraPose>;
  const frame = hasCameraMove(state.extras, camera.id)
    ? cameraMoveFrameAt(state.currentStage3D(), camera.id, time)
    : undefined;
  const cameraPose = frame
    ? cameraPoseFrom3D(frame.camera)
    : ((pending[camera.id] as CameraPose | undefined) ?? sampleCamera(camera, time));
  return {
    scene,
    extras,
    assetRetry: { ...state.assetRetry },
    pending,
    time: frame ? frame.time : time,
    cameraPose,
  };
}

async function runSnapshotJob(id: string): Promise<void> {
  const initial = useDirectorStore.getState();
  const job = initial.snapshotJobs.find((item) => item.id === id);
  if (!job) return;
  const sessionId = job.sessionId;

  /** 仍属于发起会话且任务还在队列里才返回当前状态，否则丢弃异步结果 */
  const currentState = () => {
    const state = useDirectorStore.getState();
    if (state.sessionId !== sessionId) return null;
    if (!state.snapshotJobs.some((item) => item.id === id)) return null;
    return state;
  };
  const updateJob = (patch: Partial<SnapshotCaptureJob>) => {
    const state = currentState();
    if (!state) return;
    state.setSnapshotJobs(
      state.snapshotJobs.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  };

  try {
    let file = job.file;
    if (!file) {
      updateJob({ status: "capturing", error: undefined });
      const state = currentState();
      if (!state) return;
      if (!state.scene?.cameras.some((camera) => camera.id === job.cameraId)) {
        throw new Error("机位已不存在");
      }
      if (state.extras.snapshots.length >= STAGE3D_MAX_SNAPSHOTS) {
        throw new Error(`快照已达 ${STAGE3D_MAX_SNAPSHOTS} 个上限，未保存`);
      }
      const ready = await ensureDirectorVisualAssetUrls();
      if (!currentState()) return;
      if (!ready.ok) throw new Error("场景素材地址加载失败，请重试");
      const afterReady = currentState();
      if (!afterReady) return;
      if (!afterReady.scene?.cameras.some((camera) => camera.id === job.cameraId)) {
        throw new Error("机位已删除，未保存快照");
      }
      const frozen = job.frozen;
      const frozenCamera = frozen.scene.cameras.find((camera) => camera.id === job.cameraId);
      if (!frozenCamera) throw new Error("机位已删除，未保存快照");
      const missing = visualStageAssetIds({
        extras: frozen.extras,
        scene: frozen.scene,
      }).filter((assetId) => !ready.assetUrls[assetId]);
      if (missing.length > 0) throw new Error("场景素材地址加载失败，请重试");
      const blob = await captureDirectorFrame({
        scene: frozen.scene,
        cameraId: frozenCamera.id,
        pose: frozen.cameraPose,
        aspect: frozenCamera.aspect,
        time: frozen.time,
        visuals: stageVisualsFromEditor(frozen.extras, ready.assetUrls, frozen.assetRetry),
        poseOf: poseLookupAt(frozen.scene, frozen.time, frozen.pending),
      });
      if (!currentState()) return;
      if (!blob) throw new Error("画面渲染失败");
      file = new File([blob], `snapshot-${job.cameraLabel}.jpg`, { type: "image/jpeg" });
      updateJob({ file });
    }

    const beforeUpload = currentState();
    if (!beforeUpload) return;
    if (!beforeUpload.scene?.cameras.some((camera) => camera.id === job.cameraId)) {
      throw new Error("机位已删除，未保存快照");
    }
    if (beforeUpload.extras.snapshots.length >= STAGE3D_MAX_SNAPSHOTS) {
      throw new Error(`快照已达 ${STAGE3D_MAX_SNAPSHOTS} 个上限，未保存`);
    }
    updateJob({ status: "uploading", error: undefined });
    const asset = await uploadAsset(file);
    const store = currentState();
    if (!store) return;
    if (!store.scene?.cameras.some((camera) => camera.id === job.cameraId)) {
      throw new Error("机位已删除，未保存快照");
    }
    const currentSnapshots = store.extras.snapshots;
    if (currentSnapshots.length >= STAGE3D_MAX_SNAPSHOTS) {
      throw new Error(`快照已达 ${STAGE3D_MAX_SNAPSHOTS} 个上限，未保存`);
    }
    store.setAssetUrl(asset.id, asset.url);
    store.setAssetDimensions(
      asset.id,
      asset.width && asset.height ? { width: asset.width, height: asset.height } : null,
    );
    const snapshot: Stage3DSnapshot = {
      id: crypto.randomUUID(),
      cameraId: job.cameraId,
      label: nextSnapshotLabel(job.cameraLabel, currentSnapshots),
      assetId: asset.id,
      createdAt: new Date().toISOString(),
    };
    store.updateExtras({ snapshots: [...currentSnapshots, snapshot] });
    const afterSave = useDirectorStore.getState();
    if (afterSave.sessionId === sessionId) {
      afterSave.setSnapshotJobs(afterSave.snapshotJobs.filter((item) => item.id !== id));
    }
  } catch (error) {
    const state = currentState();
    if (!state) return;
    state.setSnapshotJobs(
      state.snapshotJobs.map((item) =>
        item.id === id
          ? {
              ...item,
              status: "failed",
              error: error instanceof Error ? error.message : "快照保存失败",
            }
          : item,
      ),
    );
  }
}

/**
 * 发起一批快照抓取：同步冻结每个机位的输入并立刻登记任务，随后依次抓取、上传。
 * 已有任务在抓取/上传中时忽略重复发起，避免并发占用剩余名额。
 * @param specs 机位与抓取时间清单（一次调用同一批）
 */
export function startSnapshotJobs(specs: readonly SnapshotJobSpec[]): void {
  if (specs.length === 0) return;
  const state = useDirectorStore.getState();
  if (!state.scene || state.readOnlyReason) return;
  if (state.snapshotJobs.some((job) => job.status !== "failed")) return;
  const sessionId = state.sessionId;
  const created: SnapshotCaptureJob[] = [];
  for (const spec of specs) {
    const camera = state.scene.cameras.find((item) => item.id === spec.cameraId);
    if (!camera) continue;
    created.push({
      id: crypto.randomUUID(),
      cameraId: camera.id,
      cameraLabel: spec.cameraLabel,
      time: spec.time,
      status: "capturing",
      sessionId,
      frozen: freezeCapture(state, camera, spec.time),
    });
  }
  if (created.length === 0) return;
  state.setSnapshotJobs([...state.snapshotJobs, ...created]);
  void (async () => {
    for (const job of created) await runSnapshotJob(job.id);
  })();
}

/**
 * 重试一条失败任务：已拍好的文件只重传，未拍好的按发起时冻结的输入重拍。
 * @param id 任务 id
 */
export function retrySnapshotJob(id: string): void {
  const state = useDirectorStore.getState();
  const job = state.snapshotJobs.find((item) => item.id === id);
  if (!job || job.status !== "failed") return;
  if (state.sessionId !== job.sessionId) return;
  void runSnapshotJob(id);
}

/**
 * 移除一条失败任务（含它保留的重试文件引用）。
 * @param id 任务 id
 */
export function removeSnapshotJob(id: string): void {
  const state = useDirectorStore.getState();
  const job = state.snapshotJobs.find((item) => item.id === id);
  if (!job || job.status !== "failed") return;
  state.setSnapshotJobs(state.snapshotJobs.filter((item) => item.id !== id));
}
