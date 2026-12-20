import { useRef, useState } from "react";
import {
  ArrowRightLeft,
  Diamond,
  Lock,
  Pause,
  Play,
  SkipBack,
  Trash2,
  UserRound,
  Video,
} from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { Stage3DCameraMoveEasing } from "@/types";
import { aspectLabel } from "@/utils/director/export";
import { blockOnPendingPose } from "@/utils/director/pending-guard";
import { CAMERA_PRESETS, type CameraPresetId } from "@/utils/director/preset";
import { DIRECTOR_FPS, DURATION_RANGE } from "@/utils/director/scene";

/** 时长下拉的选项：1–15 秒，0.5 一档 */
const DURATIONS = Array.from(
  { length: (DURATION_RANGE.max - DURATION_RANGE.min) / DURATION_RANGE.step + 1 },
  (_, i) => DURATION_RANGE.min + i * DURATION_RANGE.step,
);

/** 轨道行高、刻度行高（像素） */
const ROW = 28;
const RULER = 24;

const FIELD_CLASS =
  "border-input bg-background text-foreground focus-visible:ring-ring h-7 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-50";

/**
 * 编辑器底部的时间轴：播放控制、时长、记录关键帧、运镜预设，
 * 下面每个机位、每个人物一条轨道。点刻度或拖播放头跳转，拖关键帧改时间，右键关键帧切换插值。
 */
export function DirectorTimeline() {
  const scene = useDirectorStore((state) => state.scene);
  const t = useDirectorStore((state) => state.t);
  const playing = useDirectorStore((state) => state.playing);
  const selectedId = useDirectorStore((state) => state.selectedId);
  const selectedKey = useDirectorStore((state) => state.selectedKey);
  const pending = useDirectorStore((state) => state.pending);
  const extras = useDirectorStore((state) => state.extras);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  /** 关键帧轨 / A→B 运镜：只是控制条视图状态，切换不重写任何关键帧或轨道时间 */
  const [mode, setMode] = useState<"keys" | "move">("keys");
  const [presetId, setPresetId] = useState<CameraPresetId>("dollyIn");
  const preset = CAMERA_PRESETS.find((p) => p.id === presetId)!;
  const [strength, setStrength] = useState(preset.defaultStrength);
  const lanesRef = useRef<HTMLDivElement>(null);
  if (!scene) return null;

  const store = () => useDirectorStore.getState();
  const isCamera = !!selectedId && scene.cameras.some((c) => c.id === selectedId);
  const keyable = isCamera || (!!selectedId && scene.characters.some((c) => c.id === selectedId));
  const rows = [
    ...scene.cameras.map((item) => ({ item, icon: <Video className="size-3.5" /> })),
    ...scene.characters.map((item) => ({ item, icon: <UserRound className="size-3.5" /> })),
  ];
  const startCamera = scene.cameras.find((item) => item.id === extras.startCameraId);
  const endCamera = scene.cameras.find((item) => item.id === extras.endCameraId);
  const sameCamera = !!startCamera && startCamera.id === endCamera?.id;
  const moveReady = !!startCamera && !!endCamera && !sameCamera;
  const easing: Stage3DCameraMoveEasing = extras.cameraMoveEasing ?? "easeInOut";
  const updateExtras = (
    patch: Parameters<ReturnType<typeof useDirectorStore.getState>["updateExtras"]>[0],
  ) => store().updateExtras(patch);
  const pct = (time: number) => `${(time / scene.duration) * 100}%`;
  /** 指针横坐标换成时间 */
  const timeAt = (clientX: number) => {
    const rect = lanesRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * scene.duration;
  };

  /** 在空白处按下：跳到那里并可以拖着走 */
  const scrub = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    store().selectKey(null);
    store().setTime(timeAt(event.clientX));
    const move = (e: PointerEvent) => store().setTime(timeAt(e.clientX));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  /** 按下关键帧：选中并跳过去；拖动松手后改时间（算一步） */
  const grabKey = (event: React.PointerEvent, id: string, keyTime: number) => {
    if (event.button !== 0 || readOnly) return;
    event.stopPropagation();
    store().selectKey({ id, t: keyTime });
    store().setTime(keyTime);
    let target = keyTime;
    const element = event.currentTarget as HTMLElement;
    const move = (e: PointerEvent) => {
      target = Math.round(timeAt(e.clientX) * 100) / 100;
      element.style.left = pct(target);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (Math.abs(target - keyTime) >= 0.01) {
        store().moveKey(id, keyTime, target);
        store().setTime(target);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const runPreset = () => {
    if (!isCamera || !selectedId) return;
    const { warning } = store().applyPreset(
      selectedId,
      presetId,
      preset.unit ? strength : undefined,
    );
    if (warning) toast(warning);
    else toast.success(`已套用「${preset.label}」，按空格播放`);
  };

  return (
    <section className="border-border bg-card grid min-h-0 grid-rows-[44px_minmax(0,1fr)] border-t">
      <div className="border-border flex items-center gap-1.5 overflow-x-auto border-b px-2">
        <IconButton
          title={playing ? "暂停（空格）" : "播放（空格）"}
          onClick={() => {
            if (!playing && blockOnPendingPose()) return;
            store().setPlaying(!playing);
          }}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </IconButton>
        <IconButton title="回到开头" onClick={() => store().setTime(0)}>
          <SkipBack className="size-4" />
        </IconButton>
        <span className="min-w-28 text-xs tabular-nums">
          F{Math.round(t * DIRECTOR_FPS)} · {t.toFixed(2)}s / {scene.duration.toFixed(1)}s
        </span>
        {mode === "keys" ? (
          <>
            <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
              时长
              <select
                className={FIELD_CLASS}
                value={scene.duration}
                disabled={readOnly}
                title={readOnly ? "只读模式，不能调整时长" : "调整场景时长（会重算/延展全部轨道）"}
                onChange={(event) => store().setDuration(Number(event.target.value))}
              >
                {DURATIONS.map((d) => (
                  <option key={d} value={d}>
                    {d}s
                  </option>
                ))}
              </select>
            </label>
            <Divider />
            <button
              type="button"
              disabled={!keyable || readOnly}
              title={
                readOnly
                  ? "只读模式，不能记录关键帧"
                  : keyable
                    ? "把选中对象此刻的样子记成关键帧（K）"
                    : "先选中一个人物或机位"
              }
              onClick={() => selectedId && store().recordKey(selectedId)}
              className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
            >
              <Diamond className="size-3.5" />
              记录关键帧
            </button>
            <Divider />
            <select
              className={FIELD_CLASS}
              value={presetId}
              disabled={!isCamera || readOnly}
              title={readOnly ? "只读模式" : isCamera ? preset.description : "先选中一台机位"}
              onChange={(event) => {
                const next = CAMERA_PRESETS.find((p) => p.id === event.target.value)!;
                setPresetId(next.id);
                setStrength(next.defaultStrength);
              }}
            >
              {CAMERA_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  运镜：{p.label}
                </option>
              ))}
            </select>
            {preset.unit && (
              <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
                <input
                  type="number"
                  className={cn(FIELD_CLASS, "w-16 tabular-nums")}
                  disabled={!isCamera || readOnly}
                  min={preset.min}
                  max={preset.max}
                  step={preset.step}
                  value={strength}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value))
                      setStrength(Math.min(preset.max, Math.max(preset.min, value)));
                  }}
                />
                {preset.unit}
              </label>
            )}
            <button
              type="button"
              disabled={!isCamera || readOnly}
              title={readOnly ? "只读模式" : undefined}
              onClick={runPreset}
              className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring h-7 shrink-0 rounded-md px-2.5 text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
            >
              套用
            </button>
          </>
        ) : (
          <>
            <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
              起点 A
              <select
                className={cn(FIELD_CLASS, "w-24")}
                value={startCamera?.id ?? ""}
                disabled={readOnly || scene.cameras.length < 2}
                title={readOnly ? "只读模式" : "A→B 运镜起点机位（起始姿态取自 A）"}
                onChange={(event) =>
                  updateExtras({ startCameraId: event.target.value || undefined })
                }
              >
                <option value="">选择机位…</option>
                {scene.cameras
                  .filter((c) => c.id !== endCamera?.id || c.id === startCamera?.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <ArrowRightLeft className="text-muted-foreground size-3.5 shrink-0" />
            <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
              终点 B
              <select
                className={cn(FIELD_CLASS, "w-24")}
                value={endCamera?.id ?? ""}
                disabled={readOnly || scene.cameras.length < 2}
                title={readOnly ? "只读模式" : "A→B 运镜终点机位（结束姿态取自 B）"}
                onChange={(event) => updateExtras({ endCameraId: event.target.value || undefined })}
              >
                <option value="">选择机位…</option>
                {scene.cameras
                  .filter((c) => c.id !== startCamera?.id || c.id === endCamera?.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <span
              className="text-muted-foreground bg-muted inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs tabular-nums"
              title="输出画幅取自起点 A 机位；B 的构图按 A 画幅呈现，导出前锁定"
            >
              <Lock className="size-3" />
              画幅 {startCamera ? aspectLabel(startCamera.aspect) : "—"}
            </span>
            <span
              className="text-muted-foreground bg-muted inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs tabular-nums"
              title="输出时长沿用场景时长；在 A→B 模式下只读，不提供改时长入口"
            >
              <Lock className="size-3" />
              时长 {scene.duration.toFixed(1)}s
            </span>
            <label className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
              缓动
              <select
                className={cn(FIELD_CLASS, "w-24")}
                value={easing}
                disabled={readOnly || !moveReady}
                title={moveReady ? "A→B 运镜进度缓动" : "先选择起点 A 与终点 B"}
                onChange={(event) =>
                  updateExtras({ cameraMoveEasing: event.target.value as Stage3DCameraMoveEasing })
                }
              >
                <option value="easeInOut">缓入缓出</option>
                <option value="linear">线性</option>
              </select>
            </label>
            {!moveReady && (
              <span
                className={cn(
                  "shrink-0 text-[11px]",
                  scene.cameras.length < 2 ? "text-muted-foreground" : "text-status-running",
                )}
              >
                {scene.cameras.length < 2
                  ? "至少需要两台不同机位"
                  : sameCamera
                    ? "起点与终点不能是同一机位，请重新选择"
                    : !startCamera && !endCamera
                      ? "请选择起点 A 与终点 B"
                      : !startCamera
                        ? "机位已变动，请重新选择起点 A"
                        : "机位已变动，请重新选择终点 B"}
              </span>
            )}
          </>
        )}
        <div
          role="tablist"
          aria-label="时间轴模式"
          className="border-border bg-background ml-auto flex h-7 shrink-0 items-center rounded-md border p-0.5 text-xs"
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next =
              event.key === "Home"
                ? "keys"
                : event.key === "End"
                  ? "move"
                  : mode === "keys"
                    ? "move"
                    : "keys";
            setMode(next);
            const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
            const target = next === "keys" ? buttons[0] : buttons[1];
            target?.focus();
          }}
        >
          {(
            [
              { id: "keys" as const, label: "关键帧轨" },
              { id: "move" as const, label: "A→B 运镜" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={mode === item.id}
              tabIndex={mode === item.id ? 0 : -1}
              onClick={() => setMode(item.id)}
              className={cn(
                "focus-visible:ring-ring h-6 rounded px-2 text-[11px] outline-none focus-visible:ring-2",
                mode === item.id
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        {selectedKey && (
          <button
            type="button"
            disabled={readOnly}
            title={readOnly ? "只读模式，不能删除关键帧" : "删除选中的关键帧（Delete）"}
            onClick={() => store().deleteSelectedKey()}
            className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
          >
            <Trash2 className="size-3.5" />
            删除关键帧
          </button>
        )}
      </div>

      <div className="grid min-h-0 grid-cols-[148px_minmax(0,1fr)] overflow-y-auto">
        <div className="border-border border-r">
          <div style={{ height: RULER }} />
          {rows.map(({ item, icon }) => (
            <button
              key={item.id}
              type="button"
              onClick={() => store().select(item.id)}
              className={cn(
                "text-muted-foreground hover:text-foreground flex w-full items-center gap-1.5 truncate px-2.5 text-xs",
                selectedId === item.id && "text-foreground",
              )}
              style={{ height: ROW }}
            >
              {icon}
              <span className="truncate">{item.name}</span>
            </button>
          ))}
        </div>
        <div ref={lanesRef} className="relative cursor-pointer select-none" onPointerDown={scrub}>
          <div
            className="border-border text-muted-foreground relative border-b text-[10px] tabular-nums"
            style={{ height: RULER }}
          >
            {Array.from({ length: Math.floor(scene.duration) + 1 }, (_, s) => (
              <span key={s} className="absolute top-1 -translate-x-1/2" style={{ left: pct(s) }}>
                {s}s
              </span>
            ))}
          </div>
          {rows.map(({ item }) => (
            <div
              key={item.id}
              className={cn(
                "border-border/50 relative border-b",
                selectedId === item.id && "bg-muted/40",
              )}
              style={{ height: ROW }}
            >
              {item.keys.map((key) => {
                const chosen =
                  selectedKey?.id === item.id && Math.abs(selectedKey.t - key.t) < 0.005;
                return (
                  <span
                    key={key.t}
                    title={`${key.t.toFixed(2)}s · ${key.ease === "linear" ? "线性" : "缓入缓出"}（右键切换）`}
                    onPointerDown={(event) => grabKey(event, item.id, key.t)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      if (!readOnly) store().toggleKeyEase(item.id, key.t);
                    }}
                    className={cn(
                      "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-grab rounded-[2px]",
                      chosen ? "bg-status-running" : "bg-foreground",
                      key.ease === "linear" && !chosen && "bg-muted-foreground",
                    )}
                    style={{ left: pct(key.t) }}
                  />
                );
              })}
              {pending[item.id] && (
                <span
                  title="未记录，按 K 写入"
                  className="border-status-running pointer-events-none absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border border-dashed"
                  style={{ left: pct(t) }}
                />
              )}
            </div>
          ))}
          <div
            className="bg-foreground pointer-events-none absolute top-0 bottom-0 w-px"
            style={{ left: pct(t) }}
          >
            <span className="bg-foreground absolute -top-0 left-1/2 size-2.5 -translate-x-1/2 rounded-full" />
          </div>
          {rows.every(({ item }) => item.keys.length === 0) && (
            <p className="text-muted-foreground pointer-events-none absolute top-10 left-4 text-xs">
              {mode === "move"
                ? "选择起点 A 与终点 B 后，预览、试拍与导出按同一套逐帧采样；不改动原关键帧或轨道时间"
                : "选中机位，从上方选一个运镜预设点「套用」；或拖动对象后按 K 记录关键帧"}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function IconButton({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="text-foreground hover:bg-muted focus-visible:ring-ring inline-flex size-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2"
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="bg-border mx-0.5 h-5 w-px shrink-0" />;
}
