import { create } from "zustand";

import type { ScultaModelDto } from "@/api/sculta/type";
import type {
  CameraPose,
  CharacterPose,
  DirectorProp,
  DirectorScene,
  FigureModel,
  PoseId,
  PropShape,
  Stage3DPoseJoints,
  Stage3DState,
  Stage3DVec3,
} from "@/types";
import {
  moveKey as moveKeyIn,
  removeKey,
  roundKeyTime,
  setKeyEase,
  upsertKey,
} from "@/utils/director/keys";
import { MAX_PITCH, type ViewMode } from "@/utils/director/camera-view";
import {
  DEFAULT_PANELS,
  clampPanel,
  type PanelKind,
  type PanelSizes,
} from "@/utils/director/layout";
import { readFlag, readNumber, writeFlag, writeNumber } from "@/utils/director/prefs";
import {
  EMPTY_EXTRAS,
  canonicalActorJoints,
  editorContentKey,
  resolveEditorData,
  stage3DFromEditorScene,
  type DirectorEditorInput,
  type EditorStageExtras,
} from "@/utils/stage3d/editor-scene";
import { cleanJoints } from "@/utils/stage3d/joint-editor";
import {
  stage3DEditRule,
  type Stage3DEditRule,
  type Stage3DStoredKind,
} from "@/utils/stage3d/session";
import type { SnapshotCaptureJob } from "@/utils/stage3d/snapshots";
import { applyPreset as applyPresetTo, type CameraPresetId } from "@/utils/director/preset";
import { sampleCamera, sampleCharacter } from "@/utils/director/sample";
import {
  addCamera,
  addCharacter,
  addProp,
  canAdd,
  limitMessage,
  removeObject as removeFrom,
  setDuration as setSceneDuration,
} from "@/utils/director/scene";

/** 编辑器撤销栈最多记几步 */
export const DIRECTOR_HISTORY_LIMIT = 100;

/** 视口里变换控件的模式 */
export type DirectorTool = "move" | "rotate";

/** 能添加的对象种类 */
export type DirectorAddKind = "character" | "prop" | "camera";

/** 资产面板的标签页：人物、物体、机位 */
export type AssetTab = "character" | "prop" | "camera";

/** 添加对象时的选项：人物选男女，道具选形状，机位可以指定位置（从当前视角建机位） */
export type AddOptions = {
  model?: FigureModel;
  /** 初始骨骼姿态，与人物放置合并为一次撤销。 */
  pose?: PoseId;
  shape?: PropShape;
  cameraPose?: CameraPose;
  /** 导入的 GLB 资产 ID（shape=glb 时） */
  glbAssetId?: string;
  /** 已测量或等比调整后的 GLB 宽、高、深（米）。 */
  glbSize?: Stage3DVec3;
  /** 预设名称，保留手动导入的默认编号。 */
  glbName?: string;
  /** 房间等整体布景围绕舞台原点摆放。 */
  glbCentered?: boolean;
};

/** 变换控件、属性面板改对象时传的字段；按对象种类取用 */
export type ObjectPatch = Partial<CameraPose & CharacterPose & Pick<DirectorProp, "w" | "h" | "d">>;

type DirectorState = {
  /** 打开着编辑器的导演台节点；只活在内存里 */
  nodeId: string | null;
  /** 每次打开递增的会话编号：异步上传/资产解析回来时确认仍属于发起会话 */
  sessionId: number;
  /** 当前打开的画布 ID；共享/协作场景用它解析画布作用域媒体地址 */
  canvasId: string | null;
  /** 正在编辑的场景；改动由编辑器组件防抖写回节点 */
  scene: DirectorScene | null;
  /** 打开后要不要直接弹导出（节点功能区点「导出视频」） */
  exportOnOpen: boolean;
  /** 导出中：锁住关闭 */
  exporting: boolean;
  selectedId: string | null;
  selectedKey: { id: string; t: number } | null;
  /** 主视口看哪里：导演视角，或站在当前机位里看（机位视角）；会话状态，每次打开都从导演视角开始 */
  viewMode: ViewMode;
  /** 播放头（秒） */
  t: number;
  playing: boolean;
  /**
   * 临时姿态：已有关键帧的对象在任意时刻被拖动时，改动先放这里（显示「未记录」），
   * 按 K 才写进轨道；移动播放头、播放、撤销时丢弃。
   */
  pending: Record<string, CharacterPose | CameraPose>;
  /** 编辑器独立的撤销栈，关闭即清空 */
  past: DirectorScene[];
  future: DirectorScene[];
  /** 拖动开始时的场景：松手时和它比，变了才算一步 */
  gestureBase: DirectorScene | null;
  /** 面板滑块拖动开始时的独有字段（场景/灯光等连续修改合并成一步） */
  extrasBase: EditorStageExtras | null;
  tool: DirectorTool;
  snap: boolean;
  labels: boolean;
  /** 资产面板展开还是折叠；是偏好，打开关闭编辑器不重置，会记在浏览器里 */
  assetsOpen: boolean;
  /** 资产面板当前的标签页 */
  assetTab: AssetTab;
  /** 搜索和白模分类由场景页与资产抽屉共享，仅限当前导演台。 */
  assetQuery: string;
  /** 物体页是否显示 Sculta 专属分类。 */
  scultaOpen: boolean;
  /** 可拖动调节的面板尺寸（资产面板宽、属性栏宽、时间轴高、分栏比例）；是偏好，会记在浏览器里 */
  panels: PanelSizes;
  /** 机位画面：false 是视口右下角的浮窗，true 是和导演视角左右分栏；偏好，会记在浏览器里 */
  previewSplit: boolean;
  /** 工作台 Stage3D 独有字段（灯光/背景/GLB/运镜/快照） */
  extras: EditorStageExtras;
  /** 已解析的资产访问地址（按素材 ID）；仅内存，不入撤销栈 */
  assetUrls: Record<string, string>;
  /** 已解析的资产像素尺寸（按素材 ID）；快照发送建节点时按真实画幅占位，仅内存 */
  assetDimensions: Record<string, { width: number; height: number }>;
  /** 背景/GLB 等资产加载失败原因（按素材 ID）；供面板分区内提示与重试 */
  assetErrors: Record<string, string>;
  /** 资产重试计数：递增后渲染层重新加载对应资产 */
  assetRetry: Record<string, number>;
  /** 打开时的 Stage3D 基线，用于无损合并未编辑字段 */
  baseStage3D: Stage3DState | null;
  storedKind: Stage3DStoredKind;
  editRule: Stage3DEditRule;
  readOnlyReason: "shared" | "unsupported" | null;
  /** 打开时的有效创作内容指纹（判断是否首次有效修改） */
  baselineEditorKey: string;
  /** 会话级快照抓取任务队列：侧栏切页或收起面板时不丢失进行中/可重试任务 */
  snapshotJobs: SnapshotCaptureJob[];
  /** 本次打开导演台后生成、尚未放入场景的模型。切换侧栏保留，关闭清空。 */
  scultaPreview: (ScultaModelDto & { presetId: string }) | null;
  /** 正在做关节微调的人物 id；从人物属性的「编辑关节」进入 */
  jointEditId: string | null;
  pastExtras: EditorStageExtras[];
  futureExtras: EditorStageExtras[];
  /** 临时试拍：只在内存里，刷新/关闭即丢 */
  tempCapture: { url: string; cameraId: string; time: number } | null;

  open: (
    nodeId: string,
    input: DirectorScene | DirectorEditorInput,
    opts?: {
      exportOnOpen?: boolean;
      canvasId?: string;
      assetUrls?: Record<string, string>;
    },
  ) => void;
  /** 关闭编辑器；导出中拒绝，返回 false */
  close: () => boolean;
  takeExportOnOpen: () => boolean;
  setExporting: (exporting: boolean) => void;
  select: (id: string | null) => void;
  setTime: (t: number) => void;
  setPlaying: (playing: boolean) => void;
  setTool: (tool: DirectorTool) => void;
  toggleSnap: () => void;
  toggleLabels: () => void;
  toggleAssets: () => void;
  setAssetTab: (tab: AssetTab) => void;
  setAssetQuery: (text: string) => void;
  setScultaOpen: (open: boolean) => void;
  toggleSplit: () => void;
  /** 改一个面板的尺寸（夹在它自己的范围里）；拖动过程中连续调用，不写浏览器存储 */
  setPanel: (kind: PanelKind, value: number) => void;
  /** 拖完、键盘调完后把面板尺寸记进浏览器 */
  savePanels: () => void;
  /** 一个面板还原成默认尺寸（双击分界线），并记住 */
  resetPanel: (kind: PanelKind) => void;
  /** 所有面板还原成默认尺寸 */
  resetPanels: () => void;
  /** 切换视角；切到机位视角要求场景里有机位，没有就不切 */
  setViewMode: (mode: ViewMode) => void;
  /** 进指定机位的机位视角：它成为当前机位并被选中（只是视图状态，不进撤销栈）；机位不存在就不动 */
  enterCameraView: (cameraId: string) => void;
  /** 加一个对象并选中；到上限时不改场景，返回提示 */
  addObject: (kind: DirectorAddKind, options?: AddOptions) => string | undefined;
  /** 删除对象；删除机位时一并清理引用它的快照，返回被移除的快照数量 */
  removeObject: (id: string) => number;
  /** 改一个对象的名字、姿势、颜色、画幅等非站位字段，算一步 */
  updateObject: (id: string, patch: Record<string, unknown>) => void;
  /** 改站位 / 机位状态：没有关键帧改静态状态，有关键帧放进临时姿态；不入栈（配合手势或 commit） */
  transformObject: (id: string, patch: ObjectPatch) => void;
  startGesture: () => void;
  endGesture: () => void;
  /** 对象在播放头时刻的样子（含临时姿态） */
  poseOf: (id: string) => CharacterPose | CameraPose | undefined;
  /** 在播放头时刻给人物 / 机位记录关键帧；道具返回 false */
  recordKey: (id: string) => boolean;
  selectKey: (key: { id: string; t: number } | null) => void;
  moveKey: (id: string, from: number, to: number) => void;
  /** 关键帧到下一帧的插值在缓入缓出和线性之间切换 */
  toggleKeyEase: (id: string, t: number) => void;
  deleteSelectedKey: () => void;
  applyPreset: (
    cameraId: string,
    preset: CameraPresetId,
    strength?: number,
  ) => { warning?: string };
  setDuration: (duration: number) => void;
  /** 更新 Stage3D 独有字段；默认算一步撤销，opts.commit=false 用于连续输入 */
  updateExtras: (patch: Partial<EditorStageExtras>, opts?: { commit?: boolean }) => void;
  /** 更新人物关节微调；空/全 0 写入 null 表示清空，opts.commit=false 用于滑块拖动 */
  updateActorJoints: (
    actorId: string,
    joints: Parameters<typeof cleanJoints>[0],
    opts?: { commit?: boolean },
  ) => void;
  /** 进入/退出关节编辑（null 退出）；退出后保持原工具 */
  setJointEdit: (actorId: string | null) => void;
  setAssetUrl: (assetId: string, url: string) => void;
  setAssetDimensions: (
    assetId: string,
    dimensions: { width: number; height: number } | null,
  ) => void;
  setAssetError: (assetId: string, message: string) => void;
  clearAssetError: (assetId: string) => void;
  retryAsset: (assetId: string) => void;
  setTempCapture: (capture: { url: string; cameraId: string; time: number } | null) => void;
  /** 设置待放置模型，不触发场景同步或撤销记录。 */
  setScultaPreview: (preview: DirectorState["scultaPreview"]) => void;
  setSnapshotJobs: (jobs: SnapshotCaptureJob[]) => void;
  /** 放弃未记录的临时姿态（预演/导出前提示后使用） */
  clearPending: () => void;
  /** 同步层写入成功后的确认：更新基线并记录已保存的 Stage3D */
  markSaved: (stage3d: Stage3DState, key: string) => void;
  /** 当前编辑内容合并出的 Stage3D v2 */
  currentStage3D: () => Stage3DState | null;
  undo: () => void;
  redo: () => void;
  reset: () => void;
};

/** 会话里打开、关闭时要清空的部分；工具、吸附、标签这些偏好跨会话保留 */
type Session = Pick<
  DirectorState,
  | "nodeId"
  | "sessionId"
  | "canvasId"
  | "scene"
  | "exportOnOpen"
  | "exporting"
  | "selectedId"
  | "selectedKey"
  | "viewMode"
  | "t"
  | "playing"
  | "pending"
  | "past"
  | "future"
  | "gestureBase"
  | "extrasBase"
  | "extras"
  | "pastExtras"
  | "futureExtras"
  | "baseStage3D"
  | "storedKind"
  | "editRule"
  | "readOnlyReason"
  | "baselineEditorKey"
  | "snapshotJobs"
  | "scultaPreview"
  | "assetQuery"
  | "scultaOpen"
  | "jointEditId"
  | "tempCapture"
  | "assetUrls"
  | "assetDimensions"
  | "assetErrors"
  | "assetRetry"
>;

const IDLE: Session = {
  nodeId: null,
  sessionId: 0,
  canvasId: null,
  scene: null,
  exportOnOpen: false,
  exporting: false,
  selectedId: null,
  selectedKey: null,
  viewMode: "director",
  t: 0,
  playing: false,
  pending: {},
  past: [],
  future: [],
  gestureBase: null,
  extrasBase: null,
  extras: EMPTY_EXTRAS,
  pastExtras: [],
  futureExtras: [],
  baseStage3D: null,
  storedKind: "legacy",
  editRule: { editable: true, writeMode: "first-edit-migrate" },
  readOnlyReason: null,
  baselineEditorKey: "",
  snapshotJobs: [],
  scultaPreview: null,
  assetQuery: "",
  scultaOpen: false,
  jointEditId: null,
  tempCapture: null,
  assetUrls: {},
  assetDimensions: {},
  assetErrors: {},
  assetRetry: {},
};

/** 浏览器里存面板尺寸用的名字 */
const PANEL_KEYS: Record<PanelKind, string> = {
  assets: "panel-assets",
  sidebar: "panel-sidebar",
  timeline: "panel-timeline",
  split: "panel-split",
};

const readPanels = (): PanelSizes =>
  Object.fromEntries(
    (Object.keys(PANEL_KEYS) as PanelKind[]).map((kind) => [
      kind,
      clampPanel(kind, readNumber(PANEL_KEYS[kind], DEFAULT_PANELS[kind])),
    ]),
  ) as PanelSizes;

const writePanels = (panels: PanelSizes) => {
  for (const kind of Object.keys(PANEL_KEYS) as PanelKind[]) {
    writeNumber(PANEL_KEYS[kind], panels[kind]);
  }
};

const MIN_CAMERA_HEIGHT = 0.1;

/** 把改动里的机位高度、俯仰夹到合法范围 */
const clampCamera = <P extends ObjectPatch>(patch: P): P => ({
  ...patch,
  ...(patch.y !== undefined ? { y: Math.max(MIN_CAMERA_HEIGHT, patch.y) } : {}),
  ...(patch.pitch !== undefined
    ? { pitch: Math.min(MAX_PITCH, Math.max(-MAX_PITCH, patch.pitch)) }
    : {}),
});

const isLegacySceneInput = (value: DirectorScene | DirectorEditorInput): value is DirectorScene =>
  Array.isArray((value as DirectorScene).characters);

const pick = <T extends object>(source: object, fields: readonly (keyof T)[]) =>
  Object.fromEntries(
    fields.flatMap((field) =>
      (source as T)[field] !== undefined ? [[field, (source as T)[field]]] : [],
    ),
  ) as Partial<T>;

const CHARACTER_FIELDS = ["x", "z", "yaw"] as const;
const CAMERA_FIELDS = ["x", "y", "z", "yaw", "pitch", "fov"] as const;
const PROP_FIELDS = ["x", "z", "yaw", "w", "h", "d"] as const;

/**
 * 导演台编辑器的会话（设计稿 docs/design/3D导演台 §6.3、§7）：
 * 打开哪个节点、正在编辑的场景、选中、播放头、临时姿态和独立撤销栈。
 * 不进画布撤销栈，关闭即清空；场景由编辑器组件写回节点。
 */
export const useDirectorStore = create<DirectorState>((set, get) => {
  let sessionSeq = 0;
  let stageCache: {
    scene: DirectorScene;
    extras: EditorStageExtras;
    base: Stage3DState;
    value: Stage3DState;
  } | null = null;

  /** 记一步：把改之前的场景与独有字段压栈、清掉重做 */
  const commit = (
    next: DirectorScene,
    extra: Partial<DirectorState> = {},
    nextExtras: EditorStageExtras = get().extras,
  ) => {
    const { scene, extras, past, pastExtras, readOnlyReason } = get();
    if (!scene || readOnlyReason) return;
    if (next === scene && nextExtras === extras) return;
    set({
      scene: next,
      extras: nextExtras,
      past: [...past, scene].slice(-DIRECTOR_HISTORY_LIMIT),
      pastExtras: [...pastExtras, extras].slice(-DIRECTOR_HISTORY_LIMIT),
      future: [],
      futureExtras: [],
      ...extra,
    });
  };

  return {
    ...IDLE,
    tool: "move",
    snap: true,
    labels: true,
    assetsOpen: readFlag("assets-open", true),
    assetTab: "character",
    previewSplit: readFlag("preview-split", false),
    panels: readPanels(),

    open: (nodeId, input, opts) => {
      const resolved = resolveEditorData(isLegacySceneInput(input) ? { scene: input } : input);
      set({
        ...IDLE,
        nodeId,
        sessionId: ++sessionSeq,
        canvasId: opts?.canvasId ?? null,
        assetUrls: { ...(opts?.assetUrls ?? {}) },
        scene: resolved.scene,
        extras: resolved.extras,
        baseStage3D: resolved.base ?? null,
        storedKind: resolved.kind,
        editRule: resolved.rule,
        readOnlyReason: resolved.readOnlyReason,
        baselineEditorKey: editorContentKey(resolved.scene, resolved.extras),
        exportOnOpen: !!opts?.exportOnOpen,
      });
    },
    close: () => {
      if (get().exporting) return false;
      set({ ...IDLE });
      return true;
    },
    takeExportOnOpen: () => {
      const wanted = get().exportOnOpen;
      if (wanted) set({ exportOnOpen: false });
      return wanted;
    },
    setExporting: (exporting) => set({ exporting }),

    select: (id) => {
      const { scene } = get();
      if (!scene) return;
      const isCamera = !!id && scene.cameras.some((c) => c.id === id);
      set({
        selectedId: id,
        selectedKey: null,
        ...(get().jointEditId && get().jointEditId !== id ? { jointEditId: null } : {}),
        // 选中机位就切成当前机位：只是视图状态，不算一步
        ...(isCamera && scene.activeCameraId !== id
          ? { scene: { ...scene, activeCameraId: id! } }
          : {}),
      });
    },
    setTime: (t) => {
      const { scene } = get();
      if (!scene) return;
      set({ t: Math.min(scene.duration, Math.max(0, t)), pending: {} });
    },
    setPlaying: (playing) => set({ playing, pending: {} }),
    setTool: (tool) => set({ tool }),
    toggleSnap: () => set((state) => ({ snap: !state.snap })),
    toggleLabels: () => set((state) => ({ labels: !state.labels })),
    toggleAssets: () =>
      set((state) => {
        writeFlag("assets-open", !state.assetsOpen);
        return { assetsOpen: !state.assetsOpen };
      }),
    setAssetTab: (assetTab) => set({ assetTab, assetQuery: "" }),
    setAssetQuery: (assetQuery) => set({ assetQuery }),
    setScultaOpen: (scultaOpen) => set({ assetTab: "prop", scultaOpen, assetQuery: "" }),
    setViewMode: (mode) => {
      const { scene } = get();
      if (mode === "camera" && !scene?.cameras.length) return;
      set({ viewMode: mode });
    },
    enterCameraView: (cameraId) => {
      const { scene, select } = get();
      if (!scene?.cameras.some((c) => c.id === cameraId)) return;
      select(cameraId);
      set({ viewMode: "camera" });
    },
    setPanel: (kind, value) =>
      set((state) => ({ panels: { ...state.panels, [kind]: clampPanel(kind, value) } })),
    savePanels: () => writePanels(get().panels),
    resetPanel: (kind) => {
      set((state) => ({ panels: { ...state.panels, [kind]: DEFAULT_PANELS[kind] } }));
      writePanels(get().panels);
    },
    resetPanels: () => {
      set({ panels: { ...DEFAULT_PANELS } });
      writePanels(get().panels);
    },
    toggleSplit: () =>
      set((state) => {
        writeFlag("preview-split", !state.previewSplit);
        return { previewSplit: !state.previewSplit };
      }),

    addObject: (kind, options) => {
      const { scene } = get();
      if (!scene || get().readOnlyReason) return;
      if (!canAdd(scene, kind)) return limitMessage(kind);
      const newId = () => crypto.randomUUID();
      const added =
        kind === "character"
          ? addCharacter(scene, newId, options?.model, options?.pose)
          : kind === "prop"
            ? addProp(scene, newId, options?.shape)
            : addCamera(scene, newId, options?.cameraPose);
      let nextScene = added.scene;
      if (kind === "prop" && options?.glbAssetId) {
        const { glbAssetId, glbName, glbSize, glbCentered } = options;
        nextScene = {
          ...nextScene,
          props: nextScene.props.map((prop) =>
            prop.id === added.id
              ? {
                  ...prop,
                  glbAssetId,
                  ...(glbSize ? { w: glbSize[0], h: glbSize[1], d: glbSize[2] } : {}),
                  ...(glbName ? { name: glbName } : {}),
                  ...(glbCentered ? { x: 0, z: 0 } : {}),
                }
              : prop,
          ),
        };
      }
      commit(nextScene, { selectedId: added.id, selectedKey: null });
      return undefined;
    },
    removeObject: (id) => {
      const { scene, selectedId, selectedKey, pending } = get();
      if (!scene || get().readOnlyReason) return 0;
      const { [id]: _dropped, ...rest } = pending;
      const next = removeFrom(scene, id);
      const extras = get().extras;
      const dependentSnapshots = extras.snapshots.filter((item) => item.cameraId === id);
      const nextExtras = {
        ...extras,
        ...(extras.startCameraId === id ? { startCameraId: undefined } : {}),
        ...(extras.endCameraId === id ? { endCameraId: undefined } : {}),
        ...(dependentSnapshots.length
          ? { snapshots: extras.snapshots.filter((item) => item.cameraId !== id) }
          : {}),
      };
      commit(
        next,
        {
          pending: rest,
          // 删光机位后没有机位可看，回到导演视角（再加机位也不会自己跳进机位视角）
          ...(next.cameras.length === 0 ? { viewMode: "director" as const } : {}),
          selectedId: selectedId === id ? null : selectedId,
          selectedKey: selectedKey?.id === id ? null : selectedKey,
          ...(get().jointEditId === id ? { jointEditId: null } : {}),
        },
        nextExtras,
      );
      return dependentSnapshots.length;
    },
    updateObject: (id, patch) => {
      const { scene } = get();
      if (!scene) return;
      const apply = <O extends { id: string }>(list: O[]) =>
        list.map((item) => (item.id === id ? { ...item, ...patch } : item));
      commit({
        ...scene,
        characters: apply(scene.characters),
        props: apply(scene.props),
        cameras: apply(scene.cameras),
      });
    },
    transformObject: (id, patch) => {
      const { scene, pending, t } = get();
      if (!scene || get().readOnlyReason) return;
      const character = scene.characters.find((c) => c.id === id);
      const camera = scene.cameras.find((c) => c.id === id);
      const prop = scene.props.find((p) => p.id === id);
      if (prop) {
        const next = pick<DirectorProp>(patch, PROP_FIELDS);
        set({
          scene: {
            ...scene,
            props: scene.props.map((p) => (p.id === id ? { ...p, ...next } : p)),
          },
        });
        return;
      }
      if (character) {
        const next = pick<CharacterPose>(patch, CHARACTER_FIELDS);
        if (character.keys.length) {
          const base = pending[id] ?? sampleCharacter(character, t);
          set({ pending: { ...pending, [id]: { ...base, ...next } } });
        } else {
          set({
            scene: {
              ...scene,
              characters: scene.characters.map((c) => (c.id === id ? { ...c, ...next } : c)),
            },
          });
        }
        return;
      }
      if (camera) {
        const next = clampCamera(pick<CameraPose>(patch, CAMERA_FIELDS));
        if (camera.keys.length) {
          const base = pending[id] ?? sampleCamera(camera, t);
          set({ pending: { ...pending, [id]: { ...base, ...next } } });
        } else {
          set({
            scene: {
              ...scene,
              cameras: scene.cameras.map((c) => (c.id === id ? { ...c, ...next } : c)),
            },
          });
        }
      }
    },
    startGesture: () => {
      const { gestureBase, scene, extras } = get();
      if (gestureBase || !scene) return;
      set({ gestureBase: scene, extrasBase: extras });
    },
    endGesture: () => {
      const { gestureBase, extrasBase, scene, extras, past, pastExtras } = get();
      if (!gestureBase || !scene) return set({ gestureBase: null, extrasBase: null });
      const baseExtras = extrasBase ?? extras;
      if (gestureBase === scene && baseExtras === extras) {
        return set({ gestureBase: null, extrasBase: null });
      }
      set({
        gestureBase: null,
        extrasBase: null,
        past: [...past, gestureBase].slice(-DIRECTOR_HISTORY_LIMIT),
        pastExtras: [...pastExtras, baseExtras].slice(-DIRECTOR_HISTORY_LIMIT),
        future: [],
        futureExtras: [],
      });
    },
    poseOf: (id) => {
      const { scene, pending, t } = get();
      if (!scene) return undefined;
      if (pending[id]) return pending[id];
      const character = scene.characters.find((c) => c.id === id);
      if (character) return sampleCharacter(character, t);
      const camera = scene.cameras.find((c) => c.id === id);
      return camera ? sampleCamera(camera, t) : undefined;
    },

    recordKey: (id) => {
      const { scene, t, pending } = get();
      if (!scene || get().readOnlyReason) return false;
      const character = scene.characters.find((c) => c.id === id);
      const camera = scene.cameras.find((c) => c.id === id);
      if (!character && !camera) return false;
      const pose = get().poseOf(id)!;
      const { [id]: _done, ...rest } = pending;
      const at = Math.round(t * 100) / 100;
      if (character) {
        const keys = upsertKey(character.keys, {
          ...(pose as CharacterPose),
          t: at,
          ease: "smooth",
        });
        commit(
          {
            ...scene,
            characters: scene.characters.map((c) => (c.id === id ? { ...c, keys } : c)),
          },
          { pending: rest, selectedKey: { id, t: at } },
        );
      } else {
        const keys = upsertKey(camera!.keys, { ...(pose as CameraPose), t: at, ease: "smooth" });
        commit(
          { ...scene, cameras: scene.cameras.map((c) => (c.id === id ? { ...c, keys } : c)) },
          { pending: rest, selectedKey: { id, t: at } },
        );
      }
      return true;
    },
    selectKey: (key) => set({ selectedKey: key }),
    moveKey: (id, from, to) => {
      const { scene } = get();
      if (!scene) return;
      const target = Math.round(Math.min(scene.duration, Math.max(0, to)) * 100) / 100;
      commit(
        {
          ...scene,
          characters: scene.characters.map((c) =>
            c.id === id ? { ...c, keys: moveKeyIn(c.keys, from, target) } : c,
          ),
          cameras: scene.cameras.map((c) =>
            c.id === id ? { ...c, keys: moveKeyIn(c.keys, from, target) } : c,
          ),
        },
        { selectedKey: { id, t: target } },
      );
    },
    toggleKeyEase: (id, t) => {
      const { scene } = get();
      if (!scene) return;
      const flip = <K extends { t: number; ease: "smooth" | "linear" }>(keys: K[]) => {
        const key = keys.find((k) => roundKeyTime(k.t) === roundKeyTime(t));
        return key ? setKeyEase(keys, t, key.ease === "linear" ? "smooth" : "linear") : keys;
      };
      commit({
        ...scene,
        characters: scene.characters.map((c) => (c.id === id ? { ...c, keys: flip(c.keys) } : c)),
        cameras: scene.cameras.map((c) => (c.id === id ? { ...c, keys: flip(c.keys) } : c)),
      });
    },
    deleteSelectedKey: () => {
      const { scene, selectedKey } = get();
      if (!scene || !selectedKey) return;
      const { id, t } = selectedKey;
      commit(
        {
          ...scene,
          characters: scene.characters.map((c) =>
            c.id === id ? { ...c, keys: removeKey(c.keys, t) } : c,
          ),
          cameras: scene.cameras.map((c) =>
            c.id === id ? { ...c, keys: removeKey(c.keys, t) } : c,
          ),
        },
        { selectedKey: null },
      );
    },
    applyPreset: (cameraId, preset, strength) => {
      const { scene, pending } = get();
      if (!scene) return {};
      const { [cameraId]: _done, ...rest } = pending;
      const result = applyPresetTo(scene, cameraId, preset, strength);
      commit(result.scene, { pending: rest });
      return { warning: result.warning };
    },
    setDuration: (duration) => {
      const { scene, t } = get();
      if (!scene) return;
      const next = setSceneDuration(scene, duration);
      if (next.duration === scene.duration) return;
      commit(next, { t: Math.min(t, next.duration), pending: {} });
    },
    updateExtras: (patch, opts) => {
      const { scene, extras } = get();
      if (!scene) return;
      const nextExtras = { ...extras, ...patch };
      if (opts?.commit === false) {
        if (get().readOnlyReason) return;
        set({ extras: nextExtras });
        return;
      }
      commit(scene, {}, nextExtras);
    },
    updateActorJoints: (actorId, joints, opts) => {
      const { scene, extras } = get();
      if (!scene || get().readOnlyReason) return;
      const current = canonicalActorJoints(extras.actorJoints);
      const cleaned = cleanJoints(joints);
      const nextMap: Record<string, Stage3DPoseJoints | null> = { ...(extras.actorJoints ?? {}) };
      if (cleaned) nextMap[actorId] = cleaned;
      else delete nextMap[actorId];
      const next = canonicalActorJoints(nextMap);
      if (JSON.stringify(current ?? {}) === JSON.stringify(next ?? {})) return;
      get().updateExtras({ actorJoints: next }, opts);
    },
    setJointEdit: (actorId) => {
      const { scene, readOnlyReason } = get();
      if (!scene || readOnlyReason) return;
      if (actorId && !scene.characters.some((character) => character.id === actorId)) return;
      set({ jointEditId: actorId });
    },
    setAssetUrl: (assetId, url) =>
      set((state) => ({ assetUrls: { ...state.assetUrls, [assetId]: url } })),
    setAssetDimensions: (assetId, dimensions) =>
      set((state) => {
        if (!dimensions || !(dimensions.width > 0) || !(dimensions.height > 0)) {
          if (!(assetId in state.assetDimensions)) return {};
          const { [assetId]: _removed, ...rest } = state.assetDimensions;
          return { assetDimensions: rest };
        }
        return {
          assetDimensions: {
            ...state.assetDimensions,
            [assetId]: { width: dimensions.width, height: dimensions.height },
          },
        };
      }),
    setAssetError: (assetId, message) =>
      set((state) =>
        state.assetErrors[assetId] === message
          ? {}
          : { assetErrors: { ...state.assetErrors, [assetId]: message } },
      ),
    clearAssetError: (assetId) =>
      set((state) => {
        if (!(assetId in state.assetErrors)) return {};
        const { [assetId]: _removed, ...rest } = state.assetErrors;
        return { assetErrors: rest };
      }),
    retryAsset: (assetId) =>
      set((state) => {
        const { [assetId]: _removed, ...rest } = state.assetErrors;
        return {
          assetErrors: rest,
          assetRetry: { ...state.assetRetry, [assetId]: (state.assetRetry[assetId] ?? 0) + 1 },
        };
      }),
    setTempCapture: (tempCapture) => set({ tempCapture }),
    setScultaPreview: (scultaPreview) =>
      set(scultaPreview ? { scultaPreview, scultaOpen: true, assetQuery: "" } : { scultaPreview }),
    setSnapshotJobs: (snapshotJobs) => set({ snapshotJobs }),
    clearPending: () => set({ pending: {} }),
    markSaved: (stage3d, key) => {
      stageCache = null;
      set({
        baseStage3D: stage3d,
        baselineEditorKey: key,
        storedKind: "v2",
        editRule: stage3DEditRule("v2", "workbench"),
      });
    },
    currentStage3D: () => {
      const { scene, extras, baseStage3D } = get();
      if (!scene || !baseStage3D) return null;
      if (
        stageCache &&
        stageCache.scene === scene &&
        stageCache.extras === extras &&
        stageCache.base === baseStage3D
      ) {
        return stageCache.value;
      }
      const value = stage3DFromEditorScene(baseStage3D, scene, extras);
      stageCache = { scene, extras, base: baseStage3D, value };
      return value;
    },
    undo: () => {
      const { past, pastExtras, future, futureExtras, scene, extras } = get();
      if (!past.length || !scene) return;
      const index = past.length - 1;
      set({
        scene: past[index],
        extras: pastExtras[index] ?? extras,
        past: past.slice(0, -1),
        pastExtras: pastExtras.slice(0, -1),
        future: [scene, ...future],
        futureExtras: [extras, ...futureExtras],
        pending: {},
        selectedKey: null,
        gestureBase: null,
        extrasBase: null,
      });
    },
    redo: () => {
      const { past, pastExtras, future, futureExtras, scene, extras } = get();
      if (!future.length || !scene) return;
      set({
        scene: future[0],
        extras: futureExtras[0] ?? extras,
        future: future.slice(1),
        futureExtras: futureExtras.slice(1),
        past: [...past, scene],
        pastExtras: [...pastExtras, extras],
        pending: {},
        selectedKey: null,
        gestureBase: null,
        extrasBase: null,
      });
    },
    reset: () => set({ ...IDLE }),
  };
});
