import { useRef, useState, type ReactNode } from "react";
import { Box, ArrowRight, ImagePlus, LoaderCircle, Trash2, TriangleAlert } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";

import { uploadAsset } from "@/api/asset";
import { UPLOAD_SIZE_LIMIT } from "@/constants/canvas";
import { TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { Stage3DState } from "@/types";
import { retryDirectorAsset } from "@/utils/director/runtime-visuals";

/** 场景级灯光预设 */
const LIGHTING_OPTIONS: { id: NonNullable<Stage3DState["lightingPreset"]>; label: string }[] = [
  { id: "studio", label: "影棚柔光" },
  { id: "cyber", label: "冷调霓虹" },
  { id: "golden", label: "暖金日落" },
];

const FIELD_CLASS =
  "border-input bg-background text-foreground focus-visible:ring-ring h-7 w-full min-w-0 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-50";

/** 连续拖动/键盘调整：第一次修改起一个手势，结束时合并成一步撤销 */
function liveExtras(
  patch: Parameters<ReturnType<typeof useDirectorStore.getState>["updateExtras"]>[0],
) {
  const state = useDirectorStore.getState();
  if (!state.gestureBase) state.startGesture();
  state.updateExtras(patch, { commit: false });
}

const endExtras = () => useDirectorStore.getState().endGesture();

/**
 * 右侧「场景」页（Phase 1A/1B）：全局灯光预设、主光角度、环境光、网格开关、
 * 场景提示词与背景图上传。只暴露全局灯光，不新增独立灯光对象。
 */
export function ScenePanel({
  disabled = false,
  onRevealAssets,
}: {
  disabled?: boolean;
  onRevealAssets?: () => void;
}) {
  const reduce = useReducedMotion();
  const extras = useDirectorStore((state) => state.extras);
  const assetUrls = useDirectorStore((state) => state.assetUrls);
  const assetErrors = useDirectorStore((state) => state.assetErrors);
  const update = (
    patch: Parameters<ReturnType<typeof useDirectorStore.getState>["updateExtras"]>[0],
  ) => useDirectorStore.getState().updateExtras(patch);

  const keyLightAngle = extras.keyLightAngle ?? 40;
  const ambient = extras.ambientIntensity ?? 1;
  const preset = extras.lightingPreset ?? "studio";
  const showGrid = extras.showGrid !== false;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 pt-1">
      <motion.button
        type="button"
        aria-label="在资产中打开 Sculta 白模"
        whileTap={reduce ? undefined : TAP}
        disabled={disabled}
        onClick={() => {
          useDirectorStore.getState().setScultaOpen(true);
          onRevealAssets?.();
        }}
        className="hover:bg-chrome-hover bg-muted/50 focus-visible:ring-ring flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-xs font-medium outline-none focus-visible:ring-2 disabled:opacity-50"
      >
        <Box className="size-4" aria-hidden />
        Sculta 白模
        <span className="text-muted-foreground ml-auto">资产 · 物体</span>
        <ArrowRight className="text-muted-foreground size-3.5" aria-hidden />
      </motion.button>
      <SceneSection title="全局灯光">
        <Row label="预设">
          <select
            className={FIELD_CLASS}
            value={preset}
            onChange={(event) =>
              update({
                lightingPreset: event.target.value as NonNullable<Stage3DState["lightingPreset"]>,
              })
            }
          >
            {LIGHTING_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </Row>
        <SliderRow
          label="主光角度"
          display={`${Math.round(keyLightAngle)}°`}
          value={keyLightAngle}
          min={0}
          max={360}
          step={1}
          onLive={(keyLightAngle) => liveExtras({ keyLightAngle })}
        />
        <SliderRow
          label="环境光"
          display={ambient.toFixed(2)}
          value={ambient}
          min={0}
          max={2}
          step={0.05}
          onLive={(ambientIntensity) => liveExtras({ ambientIntensity })}
        />
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={showGrid}
            onChange={(event) => update({ showGrid: event.target.checked })}
            className="accent-foreground"
          />
          显示地面网格
        </label>
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          只提供全局灯光配置；网格与地面辅助线不会出现在试拍、快照和导出画面里。
        </p>
      </SceneSection>

      <SceneSection title="背景">
        <BackdropField
          key={extras.backdropAssetId ?? "none"}
          assetId={extras.backdropAssetId}
          url={extras.backdropAssetId ? assetUrls[extras.backdropAssetId] : undefined}
          assetError={extras.backdropAssetId ? assetErrors[extras.backdropAssetId] : undefined}
          disabled={disabled}
        />
      </SceneSection>

      <SceneSection title="场景备注">
        <ScenePromptField value={extras.scenePrompt ?? ""} />
        <p className="text-muted-foreground text-[11px] leading-relaxed">
          保存在当前舞台。可从小镜输入框的示例菜单填入这段备注。
        </p>
      </SceneSection>
    </fieldset>
  );
}

function SceneSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-foreground text-xs font-medium">{title}</h3>
      {children}
    </section>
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

function SliderRow({
  label,
  display,
  value,
  min,
  max,
  step,
  onLive,
}: {
  label: string;
  display: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onLive: (value: number) => void;
}) {
  // 指针可能在滑条外松开：在 window 上兜底结束手势，避免一直合并而未保存
  const beginPointer = () => {
    if (!useDirectorStore.getState().gestureBase) useDirectorStore.getState().startGesture();
    const finish = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      endExtras();
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };
  return (
    <label className="grid grid-cols-[56px_minmax(0,1fr)_40px] items-center gap-2 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onPointerDown={beginPointer}
        onKeyDown={() => useDirectorStore.getState().startGesture()}
        onBlur={endExtras}
        onChange={(event) => onLive(Number(event.target.value))}
        className="accent-foreground h-7 min-w-0"
      />
      <span className="text-muted-foreground text-right text-[11px] tabular-nums">{display}</span>
    </label>
  );
}

/** 背景图上传/移除：走现有 uploadAsset，保存的只是资产 ID */
function BackdropField({
  assetId,
  url,
  assetError,
  disabled,
}: {
  assetId?: string;
  url?: string;
  assetError?: string;
  disabled: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);

  const choose = () => inputRef.current?.click();
  const upload = async (file: File) => {
    if (file.size > UPLOAD_SIZE_LIMIT.image) {
      setUploadError("图片超过 20MB 上限");
      toast.error("背景图超过 20MB 上限");
      return;
    }
    const sessionId = useDirectorStore.getState().sessionId;
    setUploading(true);
    setUploadError(null);
    setBroken(false);
    try {
      const asset = await uploadAsset(file);
      const store = useDirectorStore.getState();
      if (store.sessionId !== sessionId) return;
      store.setAssetUrl(asset.id, asset.url);
      store.updateExtras({ backdropAssetId: asset.id });
      toast.success("背景图已更新");
    } catch {
      if (useDirectorStore.getState().sessionId !== sessionId) return;
      setUploadError("背景图上传失败，请重试");
    } finally {
      if (useDirectorStore.getState().sessionId === sessionId) setUploading(false);
    }
  };

  const remove = () => {
    setBroken(false);
    setUploadError(null);
    useDirectorStore.getState().updateExtras({ backdropAssetId: undefined });
  };

  const retry = () => {
    setBroken(false);
    setUploadError(null);
    if (assetId) retryDirectorAsset(assetId);
  };

  const displayError =
    assetError ?? uploadError ?? (broken ? "背景图加载失败，可重新加载或更换" : null);

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        disabled={disabled || uploading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      {assetId ? (
        <div className="border-border overflow-hidden rounded-lg border">
          <div className="bg-muted/60 relative aspect-video w-full overflow-hidden">
            {url && !broken && !assetError ? (
              <img
                src={url}
                alt="背景图预览"
                className="size-full object-cover"
                onError={() => setBroken(true)}
              />
            ) : (
              <span className="text-muted-foreground absolute inset-0 grid place-items-center text-[11px]">
                {broken || assetError ? "背景图加载失败" : "背景图暂不可用"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 p-2">
            <button
              type="button"
              disabled={disabled || uploading}
              onClick={choose}
              className="bg-muted text-foreground hover:bg-muted/70 focus-visible:ring-ring inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
            >
              {uploading ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <ImagePlus className="size-3.5" />
              )}
              {uploading ? "上传中…" : "更换背景"}
            </button>
            {displayError && (
              <button
                type="button"
                onClick={retry}
                className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring inline-flex h-7 items-center rounded-md px-2 text-xs outline-none focus-visible:ring-2"
              >
                重新加载
              </button>
            )}
            <button
              type="button"
              disabled={disabled || uploading}
              title="移除背景图"
              onClick={remove}
              className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring ml-auto inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
            >
              <Trash2 className="size-3.5" />
              移除
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || uploading}
          onClick={choose}
          className="border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:ring-ring flex h-16 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
        >
          {uploading ? (
            <>
              <LoaderCircle className="size-3.5 animate-spin" />
              上传中…
            </>
          ) : (
            <>
              <ImagePlus className="size-3.5" />
              上传背景图
            </>
          )}
        </button>
      )}
      {displayError && (
        <p className="text-destructive flex items-center gap-1 text-[11px]">
          <TriangleAlert className="size-3.5 shrink-0" />
          {displayError}
        </p>
      )}
    </div>
  );
}

/** 场景提示词：失焦或回车提交，空白保存为空串 */
function ScenePromptField({ value }: { value: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft !== value) useDirectorStore.getState().updateExtras({ scenePrompt: draft });
  };
  return (
    <textarea
      className={cn(FIELD_CLASS, "h-20 resize-y py-1.5 leading-relaxed")}
      value={draft ?? value}
      maxLength={2000}
      placeholder="描述场景氛围、布置或用途（随舞台保存）"
      aria-label="场景备注"
      onFocus={() => setDraft(value)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          (event.target as HTMLTextAreaElement).blur();
        }
      }}
    />
  );
}
