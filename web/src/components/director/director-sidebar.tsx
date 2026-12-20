import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Box,
  Camera,
  ChevronDown,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  TriangleAlert,
  Users,
  Video,
  X,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { useDirectorStore, type DirectorAddKind, type ObjectPatch } from "@/store/director";
import type {
  CameraPose,
  CharacterPose,
  DirectorAspect,
  DirectorCamera,
  DirectorCharacter,
  DirectorProp,
  FigureModel,
  PoseId,
  PropShape,
  Stage3DPoseJoints,
} from "@/types";
import { ASPECT_RATIO, aspectLabel } from "@/utils/director/export";
import { PROP_CATEGORIES, propLabel, shapesOf } from "@/utils/director/prop-presets";
import { retryDirectorAsset } from "@/utils/director/runtime-visuals";
import { JOINT_FIELDS } from "@/utils/stage3d/joint-editor";
import { FIGURE_LABELS, POSE_LABELS, canAdd, limitMessage } from "@/utils/director/scene";
import { removeDirectorObject } from "./remove-object";
import { ScenePanel } from "./scene-panel";
import { SnapshotPanel } from "./snapshot-panel";

type SidebarTab = "layers" | "props" | "scene" | "snapshots";

const TABS: { id: SidebarTab; label: string; icon: ReactNode }[] = [
  { id: "layers", label: "图层", icon: <Layers className="size-3.5" /> },
  { id: "props", label: "属性", icon: <SlidersHorizontal className="size-3.5" /> },
  { id: "scene", label: "场景", icon: <Sun className="size-3.5" /> },
  { id: "snapshots", label: "快照", icon: <Camera className="size-3.5" /> },
];

/** 焦距档位（毫米）和对应的垂直视场角（全画幅 24mm 高） */
const LENSES = [24, 35, 50, 85, 135].map((mm) => ({
  mm,
  fov: Math.round(((2 * Math.atan(12 / mm)) / Math.PI) * 180 * 10) / 10,
}));

/** 输入框、下拉共用的样式 */
const FIELD_CLASS =
  "border-input bg-background text-foreground focus-visible:ring-ring h-7 w-full min-w-0 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-50";

/**
 * 编辑器右侧面板：「图层」按人物 / 道具 / 机位分组列出对象，「属性」改选中对象的参数，
 * 「场景」管理全局灯光、背景与场景提示词，「快照」管理持久快照（Phase 1B）。
 * 选中对象后自动切到属性。
 */
export function DirectorSidebar({ onRevealAssets }: { onRevealAssets?: () => void }) {
  const [tab, setTab] = useState<SidebarTab>("layers");
  const selectedId = useDirectorStore((state) => state.selectedId);
  const nodeId = useDirectorStore((state) => state.nodeId);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  const tabRefs = useRef<Partial<Record<SidebarTab, HTMLButtonElement | null>>>({});
  // 新选中一个对象时切到属性页：渲染时对比上一次的选中，不用 effect 再渲染一轮
  const [seen, setSeen] = useState(selectedId);
  if (selectedId !== seen) {
    setSeen(selectedId);
    if (selectedId) setTab("props");
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((item) => item.id === tab);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    else return;
    event.preventDefault();
    const target = TABS[next];
    setTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <aside className="border-border bg-card flex min-h-0 flex-col border-l">
      <div
        role="tablist"
        aria-label="导演台面板"
        className="grid grid-cols-4 gap-1 p-2"
        onKeyDown={onTabKeyDown}
      >
        {TABS.map((item) => (
          <TabButton
            key={item.id}
            ref={(element) => {
              tabRefs.current[item.id] = element;
            }}
            active={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
          >
            {item.icon}
            {item.label}
          </TabButton>
        ))}
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {readOnly && (
          <p className="text-status-running bg-status-running/10 border-status-running/30 mb-2 rounded-md border px-2 py-1.5 text-[11px] leading-relaxed">
            只读模式：可以查看场景与快照，不能修改、上传或发送。
          </p>
        )}
        {tab === "layers" ? (
          <LayerList />
        ) : tab === "props" ? (
          <Properties />
        ) : tab === "scene" ? (
          <ScenePanel disabled={readOnly} onRevealAssets={onRevealAssets} />
        ) : nodeId ? (
          <SnapshotPanel nodeId={nodeId} />
        ) : null}
      </div>
      <AddBar />
    </aside>
  );
}

function TabButton({
  ref,
  active,
  tabIndex,
  onClick,
  children,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  active: boolean;
  tabIndex?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={tabIndex}
      onClick={onClick}
      className={cn(
        "text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex h-8 min-w-0 items-center justify-center gap-1 rounded-md px-1 text-[11px] font-medium outline-none focus-visible:ring-2",
        active && "bg-muted text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** 面板底部的添加按钮：到上限或只读时禁用并写原因 */
function AddBar() {
  const scene = useDirectorStore((state) => state.scene);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  const add = (kind: DirectorAddKind) => useDirectorStore.getState().addObject(kind);
  const button = (kind: DirectorAddKind, label: string) => {
    const allowed = !!scene && !readOnly && canAdd(scene, kind);
    return (
      <button
        type="button"
        disabled={!allowed}
        title={allowed ? undefined : readOnly ? "当前为只读，不能添加对象" : limitMessage(kind)}
        onClick={() => add(kind)}
        className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring h-8 rounded-md text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
      >
        + {label}
      </button>
    );
  };
  return (
    <div className="border-border grid grid-cols-3 gap-1.5 border-t p-2">
      {button("character", "人物")}
      {button("prop", "道具")}
      {button("camera", "机位")}
    </div>
  );
}

/** 图层列表：点行选中，悬停出现显隐和删除 */
function LayerList() {
  const scene = useDirectorStore((state) => state.scene);
  const selectedId = useDirectorStore((state) => state.selectedId);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  if (!scene) return null;
  const group = (
    title: string,
    icon: ReactNode,
    items: (DirectorCharacter | DirectorProp | DirectorCamera)[],
    swatch: (item: DirectorCharacter | DirectorProp | DirectorCamera) => string,
  ) => (
    <div className="mt-1">
      <div className="text-muted-foreground flex h-7 items-center gap-1.5 text-xs">
        <ChevronDown className="size-3.5" />
        {icon}
        {title} ({items.length})
      </div>
      {items.map((item) => {
        const keys = "keys" in item ? item.keys.length : 0;
        const hidden = "hidden" in item && item.hidden;
        return (
          <div
            key={item.id}
            role="button"
            tabIndex={0}
            onClick={() => useDirectorStore.getState().select(item.id)}
            onKeyDown={(event) =>
              event.key === "Enter" && useDirectorStore.getState().select(item.id)
            }
            className={cn(
              "group/row hover:bg-muted/60 focus-visible:ring-ring flex h-8 cursor-pointer items-center gap-2 rounded-md pr-1 pl-6 text-xs outline-none focus-visible:ring-2",
              selectedId === item.id && "bg-muted",
              hidden && "text-muted-foreground",
            )}
          >
            <span className="size-2 shrink-0 rounded-full" style={{ background: swatch(item) }} />
            <span className="truncate">{item.name}</span>
            {keys > 0 && (
              <span className="bg-background text-muted-foreground rounded px-1 text-[10px] tabular-nums">
                {keys} 帧
              </span>
            )}
            <span className="ml-auto flex opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100">
              {!("fov" in item) && (
                <RowAction
                  title={readOnly ? "只读，不能显隐" : hidden ? "显示" : "隐藏"}
                  disabled={readOnly}
                  onClick={() =>
                    useDirectorStore.getState().updateObject(item.id, { hidden: !hidden })
                  }
                >
                  {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </RowAction>
              )}
              <RowAction
                title={readOnly ? "只读，不能删除" : "删除"}
                disabled={readOnly}
                onClick={() => removeDirectorObject(item.id)}
              >
                <X className="size-3.5" />
              </RowAction>
            </span>
          </div>
        );
      })}
    </div>
  );
  return (
    <>
      {group("人物", <Users className="size-3.5" />, scene.characters, (item) =>
        "color" in item ? item.color : "",
      )}
      {group("道具", <Box className="size-3.5" />, scene.props, () => "var(--muted-foreground)")}
      {group("机位", <Video className="size-3.5" />, scene.cameras, (item) =>
        item.id === scene.activeCameraId ? "var(--foreground)" : "var(--muted-foreground)",
      )}
    </>
  );
}

function RowAction({
  title,
  disabled,
  onClick,
  children,
}: {
  title: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex size-6 items-center justify-center rounded outline-none focus-visible:ring-2 disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** 一次性改站位 / 机位状态并算一步撤销（属性面板提交时用） */
const commitTransform = (id: string, patch: ObjectPatch) => {
  const store = useDirectorStore.getState();
  store.startGesture();
  store.transformObject(id, patch);
  store.endGesture();
};

/** 选中对象的属性 */
function Properties() {
  const scene = useDirectorStore((state) => state.scene);
  const selectedId = useDirectorStore((state) => state.selectedId);
  const extras = useDirectorStore((state) => state.extras);
  const assetUrls = useDirectorStore((state) => state.assetUrls);
  const assetErrors = useDirectorStore((state) => state.assetErrors);
  const jointEditId = useDirectorStore((state) => state.jointEditId);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  // 订阅播放头和临时姿态：站位字段显示的是播放头时刻的样子
  // poseOf 每次返回新对象，按字段浅比较，免得每次读都当成变化
  const pose = useDirectorStore(
    useShallow((state) => (selectedId ? (state.poseOf(selectedId) ?? null) : null)),
  );
  const pending = useDirectorStore((state) => (selectedId ? !!state.pending[selectedId] : false));
  const t = useDirectorStore((state) => state.t);
  if (!scene || !selectedId) {
    return (
      <p className="text-muted-foreground mt-2 text-xs">
        在视口或图层里选中一个对象，这里显示它的参数。
      </p>
    );
  }
  const character = scene.characters.find((c) => c.id === selectedId);
  const prop = scene.props.find((p) => p.id === selectedId);
  const camera = scene.cameras.find((c) => c.id === selectedId);
  const update = (patch: Record<string, unknown>) =>
    useDirectorStore.getState().updateObject(selectedId, patch);
  const item = character ?? prop ?? camera;
  if (!item) return null;

  const keyHint = (keys: number) => (
    <p
      className={cn(
        "mt-3 text-[11px] leading-relaxed",
        pending ? "text-status-running" : "text-muted-foreground",
      )}
    >
      {keys > 0
        ? pending
          ? `未记录：按 K 把改动写到 ${t.toFixed(2)}s 的关键帧`
          : `已有 ${keys} 个关键帧：在这里改是临时姿态，按 K 写到 ${t.toFixed(2)}s`
        : "没有关键帧：这里改的是静态站位"}
    </p>
  );

  return (
    <fieldset disabled={readOnly} className="min-w-0 space-y-2 pt-1">
      <Row label="名称">
        <TextField
          key={item.id}
          value={item.name}
          onCommit={(name) => update({ name: name.slice(0, 20) })}
        />
      </Row>
      {character && (
        <>
          <Row label="模型">
            <select
              className={FIELD_CLASS}
              value={character.model ?? "male"}
              onChange={(event) => update({ model: event.target.value as FigureModel })}
            >
              {(Object.keys(FIGURE_LABELS) as FigureModel[]).map((model) => (
                <option key={model} value={model}>
                  {FIGURE_LABELS[model]}
                </option>
              ))}
            </select>
          </Row>
          <Row label="姿势">
            <select
              className={FIELD_CLASS}
              value={character.pose}
              onChange={(event) => update({ pose: event.target.value as PoseId })}
            >
              {(Object.keys(POSE_LABELS) as PoseId[]).map((id) => (
                <option key={id} value={id}>
                  {POSE_LABELS[id]}
                </option>
              ))}
            </select>
          </Row>
          <Row label="关节">
            <button
              type="button"
              title="进入关节微调：叠加在当前姿势预设上，不改 12 个姿势预设"
              aria-pressed={jointEditId === character.id}
              onClick={() =>
                useDirectorStore
                  .getState()
                  .setJointEdit(jointEditId === character.id ? null : character.id)
              }
              className={cn(
                "bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 items-center justify-center rounded-md px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-40",
                jointEditId === character.id && "ring-border ring-1",
              )}
            >
              {jointEditId === character.id ? "关节编辑中（点此退出）" : "编辑关节"}
            </button>
          </Row>
          {jointEditId === character.id && (
            <JointControls
              actorId={character.id}
              joints={extras.actorJoints?.[character.id] ?? {}}
            />
          )}
          <Row label="颜色">
            <input
              type="color"
              value={character.color}
              onChange={(event) => update({ color: event.target.value })}
              className="h-7 w-12 cursor-pointer rounded border-0 bg-transparent"
            />
          </Row>
          <NumberRow
            label="位置 X"
            unit="m"
            step={0.05}
            value={(pose as CharacterPose).x}
            onCommit={(x) => commitTransform(item.id, { x })}
          />
          <NumberRow
            label="位置 Z"
            unit="m"
            step={0.05}
            value={(pose as CharacterPose).z}
            onCommit={(z) => commitTransform(item.id, { z })}
          />
          <NumberRow
            label="朝向"
            unit="°"
            step={1}
            value={(pose as CharacterPose).yaw}
            onCommit={(yaw) => commitTransform(item.id, { yaw })}
          />
          <NumberRow
            label="体型"
            step={0.05}
            min={0.8}
            max={1.2}
            value={character.scale}
            onCommit={(scale) => update({ scale })}
          />
          <p className="text-muted-foreground text-[11px]">姿势在一段镜头内固定，不进时间轴。</p>
          {keyHint(character.keys.length)}
        </>
      )}
      {prop && (
        <>
          <Row label="形状">
            {prop.shape === "glb" ? (
              <span className="text-muted-foreground truncate text-xs">GLB 模型（外部导入）</span>
            ) : (
              <select
                className={FIELD_CLASS}
                value={prop.shape}
                onChange={(event) => update({ shape: event.target.value as PropShape })}
              >
                {PROP_CATEGORIES.map((category) => (
                  <optgroup key={category.id} label={category.label}>
                    {shapesOf(category.id).map((shape) => (
                      <option key={shape} value={shape}>
                        {propLabel(shape)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </Row>
          {prop.shape === "glb" && (
            <div className="text-muted-foreground space-y-1 text-[11px] leading-relaxed">
              {!prop.glbAssetId ? (
                <p>缺少 GLB 资产引用，暂用占位体显示。</p>
              ) : assetErrors[prop.glbAssetId] ? (
                <div className="text-status-running flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1">
                    <TriangleAlert className="size-3 shrink-0" />
                    <span className="truncate">{assetErrors[prop.glbAssetId]}</span>
                  </span>
                  <button
                    type="button"
                    title="重新加载 GLB 模型"
                    onClick={() => retryDirectorAsset(prop.glbAssetId!)}
                    className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] outline-none focus-visible:ring-2"
                  >
                    <RefreshCw className="size-3" />
                    重试
                  </button>
                </div>
              ) : !assetUrls[prop.glbAssetId] ? (
                <p>GLB 素材地址加载中或暂不可用。</p>
              ) : null}
            </div>
          )}
          <NumberRow
            label="位置 X"
            unit="m"
            step={0.05}
            value={prop.x}
            onCommit={(x) => commitTransform(prop.id, { x })}
          />
          <NumberRow
            label="位置 Z"
            unit="m"
            step={0.05}
            value={prop.z}
            onCommit={(z) => commitTransform(prop.id, { z })}
          />
          <NumberRow
            label="旋转"
            unit="°"
            step={1}
            value={prop.yaw}
            onCommit={(yaw) => commitTransform(prop.id, { yaw })}
          />
          <NumberRow
            label="宽"
            unit="m"
            step={0.1}
            min={0.05}
            max={20}
            value={prop.w}
            onCommit={(w) => commitTransform(prop.id, { w })}
          />
          <NumberRow
            label="高"
            unit="m"
            step={0.1}
            min={0.05}
            max={10}
            value={prop.h}
            onCommit={(h) => commitTransform(prop.id, { h })}
          />
          <NumberRow
            label="深"
            unit="m"
            step={0.1}
            min={0.02}
            max={20}
            value={prop.d}
            onCommit={(d) => commitTransform(prop.id, { d })}
          />
          <p className="text-muted-foreground mt-3 text-[11px]">
            道具不打关键帧。物体的正面朝 -z，旋转可以调整朝向。
          </p>
        </>
      )}
      {camera && (
        <>
          <Row label="画幅">
            <select
              className={FIELD_CLASS}
              value={typeof camera.aspect === "number" ? String(camera.aspect) : camera.aspect}
              onChange={(event) => update({ aspect: event.target.value as DirectorAspect })}
            >
              {(Object.keys(ASPECT_RATIO) as DirectorAspect[]).map((aspect) => (
                <option key={aspect} value={aspect}>
                  {aspectLabel(aspect)}
                </option>
              ))}
              {typeof camera.aspect === "number" && (
                <option value={String(camera.aspect)}>{aspectLabel(camera.aspect)}</option>
              )}
            </select>
          </Row>
          <Row label="焦距">
            <select
              className={FIELD_CLASS}
              value=""
              onChange={(event) => {
                const fov = Number(event.target.value);
                if (fov) commitTransform(camera.id, { fov });
              }}
            >
              <option value="">选择镜头…</option>
              {LENSES.map((lens) => (
                <option key={lens.mm} value={lens.fov}>
                  {lens.mm}mm（FOV {lens.fov}°）
                </option>
              ))}
            </select>
          </Row>
          <Row label="看向">
            <select
              className={FIELD_CLASS}
              value={camera.lookAt ?? ""}
              onChange={(event) => update({ lookAt: event.target.value || undefined })}
            >
              <option value="">无</option>
              {scene.characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Row>
          <NumberRow
            label="FOV"
            unit="°"
            step={1}
            min={10}
            max={120}
            value={(pose as CameraPose).fov}
            onCommit={(fov) => commitTransform(camera.id, { fov })}
          />
          <NumberRow
            label="位置 X"
            unit="m"
            step={0.05}
            value={(pose as CameraPose).x}
            onCommit={(x) => commitTransform(camera.id, { x })}
          />
          <NumberRow
            label="高度"
            unit="m"
            step={0.05}
            min={0.1}
            value={(pose as CameraPose).y}
            onCommit={(y) => commitTransform(camera.id, { y })}
          />
          <NumberRow
            label="位置 Z"
            unit="m"
            step={0.05}
            value={(pose as CameraPose).z}
            onCommit={(z) => commitTransform(camera.id, { z })}
          />
          <NumberRow
            label="偏航"
            unit="°"
            step={1}
            value={(pose as CameraPose).yaw}
            onCommit={(yaw) => commitTransform(camera.id, { yaw })}
          />
          <NumberRow
            label="俯仰"
            unit="°"
            step={1}
            min={-85}
            max={85}
            value={(pose as CameraPose).pitch}
            onCommit={(pitch) => commitTransform(camera.id, { pitch })}
          />
          {keyHint(camera.keys.length)}
          <div className="border-border mt-3 space-y-1.5 border-t pt-2">
            <div className="text-muted-foreground text-[11px]">A→B 运镜</div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={extras.endCameraId === camera.id}
                title={
                  extras.endCameraId === camera.id
                    ? "当前机位已是终点 B，起点与终点不能是同一机位"
                    : "把当前机位设为 A→B 运镜的起点 A"
                }
                onClick={() =>
                  useDirectorStore.getState().updateExtras({
                    startCameraId: extras.startCameraId === camera.id ? undefined : camera.id,
                  })
                }
                className={cn(
                  "bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 items-center rounded-md px-2 text-[11px] outline-none focus-visible:ring-2 disabled:opacity-40",
                  extras.startCameraId === camera.id && "ring-border ring-1",
                )}
              >
                {extras.startCameraId === camera.id ? "已是起点 A" : "设为起点 A"}
              </button>
              <button
                type="button"
                disabled={extras.startCameraId === camera.id}
                title={
                  extras.startCameraId === camera.id
                    ? "当前机位已是起点 A，起点与终点不能是同一机位"
                    : "把当前机位设为 A→B 运镜的终点 B"
                }
                onClick={() =>
                  useDirectorStore.getState().updateExtras({
                    endCameraId: extras.endCameraId === camera.id ? undefined : camera.id,
                  })
                }
                className={cn(
                  "bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 items-center rounded-md px-2 text-[11px] outline-none focus-visible:ring-2 disabled:opacity-40",
                  extras.endCameraId === camera.id && "ring-border ring-1",
                )}
              >
                {extras.endCameraId === camera.id ? "已是终点 B" : "设为终点 B"}
              </button>
            </div>
          </div>
        </>
      )}
    </fieldset>
  );
}

/** 关节微调滑块：拖动合并为一步撤销，叠在姿势预设上只保存在 stage3d.poseJoints */
function JointControls({ actorId, joints }: { actorId: string; joints: Stage3DPoseJoints }) {
  const store = () => useDirectorStore.getState();
  const begin = () => {
    if (!store().gestureBase) store().startGesture();
    const finish = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      store().endGesture();
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };
  const update = (key: string, value: number) => {
    const current = store().extras.actorJoints?.[actorId] ?? {};
    if (!store().gestureBase) store().startGesture();
    store().updateActorJoints(actorId, { ...current, [key]: value }, { commit: false });
  };
  return (
    <div className="border-border space-y-1.5 border-t pt-2">
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-[11px]">关节微调（叠加在姿势预设上）</span>
        <button
          type="button"
          title="清空当前人物的关节微调"
          onClick={() => store().updateActorJoints(actorId, {})}
          className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-6 items-center rounded px-1.5 text-[11px] outline-none focus-visible:ring-2"
        >
          重置
        </button>
      </div>
      {JOINT_FIELDS.map((field) => {
        const value = joints[field.key] ?? 0;
        return (
          <label
            key={field.key}
            title={field.hint}
            className="grid grid-cols-[64px_minmax(0,1fr)_32px] items-center gap-1.5 text-[11px]"
          >
            <span className="text-muted-foreground truncate">{field.label}</span>
            <input
              type="range"
              min={field.min}
              max={field.max}
              step={field.step}
              value={value}
              aria-label={field.label}
              onPointerDown={begin}
              onKeyDown={() => {
                if (!store().gestureBase) store().startGesture();
              }}
              onBlur={() => store().endGesture()}
              onChange={(event) => update(field.key, Number(event.target.value))}
              className="accent-foreground h-6 min-w-0"
            />
            <span className="text-muted-foreground text-right tabular-nums">{value}°</span>
          </label>
        );
      })}
      <p className="text-muted-foreground text-[11px] leading-relaxed">
        在视口顶部操作条可完成 / 重置 / 退出；关节不写关键帧。
      </p>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid grid-cols-[56px_minmax(0,1fr)] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** 文本框：失焦或回车才提交，空白退回原值；没在编辑时显示最新的值 */
function TextField({ value, onCommit }: { value: string; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = draft?.trim();
    setDraft(null);
    if (next && next !== value) onCommit(next);
  };
  return (
    <input
      className={FIELD_CLASS}
      value={draft ?? value}
      maxLength={20}
      onFocus={() => setDraft(value)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
    />
  );
}

/**
 * 数字框：失焦或回车才提交（一次提交算一步撤销），超出范围夹回去；
 * 没在编辑时跟着播放头、拖动实时刷新。
 */
function NumberRow({
  label,
  value,
  unit,
  step,
  min,
  max,
  onCommit,
}: {
  label: string;
  value: number;
  unit?: string;
  step: number;
  min?: number;
  max?: number;
  onCommit: (value: number) => void;
}) {
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const shown = value.toFixed(decimals);
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const parsed = Number(draft);
    setDraft(null);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
    if (clamped.toFixed(decimals) !== shown) onCommit(clamped);
  };
  return (
    <Row label={label}>
      <span className="flex items-center gap-1.5">
        <input
          type="number"
          inputMode="decimal"
          step={step}
          min={min}
          max={max}
          className={cn(FIELD_CLASS, "tabular-nums")}
          value={draft ?? shown}
          onFocus={() => setDraft(shown)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
        />
        {unit && <span className="text-muted-foreground w-3 text-[11px]">{unit}</span>}
      </span>
    </Row>
  );
}
