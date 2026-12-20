import { useEffect, useEffectEvent, useRef, useState } from "react";
import {
  Armchair,
  Box,
  DoorOpen,
  House,
  Landmark,
  Layers,
  LibraryBig,
  LoaderCircle,
  Plus,
  RotateCcw,
  Store,
  Warehouse,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";

import { buildScultaModel, getScultaStatus } from "@/api/sculta";
import type { ScultaStatusDto } from "@/api/sculta/type";
import { DURATION, EASE_OUT, TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import type { Stage3DVec3 } from "@/types";
import { canAdd, limitMessage } from "@/utils/director/scene";
import { ApiError } from "@/utils/requests/request";
import { ScultaPrompt } from "./sculta-prompt";

const SCULTA_UNAVAILABLE = 59001;

const ICONS = new Map([
  ["room", House],
  ["doorway", DoorOpen],
  ["stairs", Layers],
  ["arch", Warehouse],
  ["podium", Landmark],
  ["bench", Armchair],
  ["counter", Store],
  ["shelf", LibraryBig],
]);
const ACTION =
  "inline-flex min-h-9 min-w-0 items-center justify-center gap-1 rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
const PRIMARY = cn(ACTION, "bg-primary text-primary-foreground enabled:hover:bg-primary/90");
const SECONDARY = cn(ACTION, "bg-chrome ring-1 ring-chrome-border enabled:hover:bg-chrome-hover");

const dimensions = (size: Stage3DVec3) => size.map((n) => Number(n.toFixed(3))).join(" × ") + " m";

/**
 * 按需检测建模引擎。构建返回的是素材，放置前不写场景。
 * 由父组件按导演台会话编号重建，取消后不接收旧请求返回的预览。
 */
export function ScultaPanel({
  query,
  hasNativeResults,
  onFillPrompt,
  onPlaced,
}: {
  query: string;
  hasNativeResults: boolean;
  onFillPrompt?: (text: string) => boolean;
  onPlaced?: () => void;
}) {
  const sessionId = useDirectorStore((s) => s.sessionId);
  const store = useDirectorStore.getState;
  const preview = useDirectorStore((s) => s.scultaPreview);
  const readOnly = useDirectorStore((s) => !!s.readOnlyReason || !s.scene);
  const full = useDirectorStore((s) => !!s.scene && !canAdd(s.scene, "prop"));
  const exporting = useDirectorStore((s) => s.exporting);

  const block = full ? limitMessage("prop") : exporting ? "导出完成后可放入场景" : null;

  const [status, setStatus] = useState<ScultaStatusDto | null>(null);
  const [selected, setSelected] = useState(preview?.presetId ?? "");
  const [busy, setBusy] = useState<"checking" | "building" | null>(preview ? null : "checking");
  const [error, setError] = useState("");
  // 搜索和查看预设图时临时收起编辑框，切换导演台则随面板一起清理。
  const [customDraft, setCustomDraft] = useState<string>();
  const request = useRef<AbortController | null>(null);

  const tap = useReducedMotion() ? undefined : TAP;

  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setBusy(null);
  };

  const execute = async (presetId?: string) => {
    if (readOnly || request.current || store().sessionId !== sessionId) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () =>
      !controller.signal.aborted && store().sessionId === sessionId && !store().readOnlyReason;
    setBusy(presetId ? "building" : "checking");
    setError("");
    try {
      if (presetId) {
        setSelected(presetId);
        const model = await buildScultaModel(presetId, controller.signal);
        if (current()) store().setScultaPreview({ ...model, presetId });
      } else {
        const result = await getScultaStatus(controller.signal);
        if (current()) {
          setStatus(result);
          setSelected((id) =>
            result.presets.some((p) => p.id === id) ? id : (result.presets[0]?.id ?? ""),
          );
        }
      }
    } catch (err) {
      if (current()) {
        if (err instanceof ApiError && err.code === SCULTA_UNAVAILABLE) setStatus(null);
        setError(err instanceof Error ? err.message : "Sculta 服务暂不可用");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (current()) setBusy(null);
      }
    }
  };

  /** 仅在进入白模分类或开始搜索时读一次目录，不随搜索词变化反复探测。 */
  const load = useEffectEvent(() => {
    if (!preview) void execute();
  });
  useEffect(() => {
    let disposed = false;
    queueMicrotask(() => {
      if (!disposed) load();
    });
    return () => {
      disposed = true;
      request.current?.abort();
    };
  }, []);

  const options =
    status?.presets.filter((item) =>
      busy === "building"
        ? item.id === selected
        : !query || ("sculta 白模 " + item.name + " " + item.id).toLowerCase().includes(query),
    ) ?? [];
  const preset = options.find((item) => item.id === selected) ?? options[0];
  const reason = error || status?.reason || "暂无可用白模预设";
  if (readOnly) return null;
  if (!busy && !preview && !preset && hasNativeResults) return null;
  if (!busy && !preview && status?.available && !preset && query)
    return <p className="text-muted-foreground py-8 text-center text-xs">没有匹配的素材</p>;
  return (
    <section
      data-director-overlay
      aria-label="Sculta 建模"
      className="min-w-0 space-y-2 pb-3 text-xs"
    >
      <h3 className="text-muted-foreground flex items-center justify-between">
        <span>Sculta 白模</span>
        {status?.available && <span className="tabular-nums">{status.version}</span>}
      </h3>
      <div className="space-y-2 px-1 pb-1" aria-busy={!!busy}>
        {status?.available && status.customAvailable === true && !preview && !busy && !query && (
          <ScultaPrompt
            draft={customDraft}
            onEdit={setCustomDraft}
            onFill={onFillPrompt}
            onClose={onPlaced}
          />
        )}
        {preview ? (
          <ScultaPreview
            model={preview}
            block={block}
            onPlaced={() => {
              if (onPlaced) onPlaced();
              else if (!status) void execute();
            }}
            onBack={() => {
              store().setScultaPreview(null);
              if (!status) void execute();
            }}
          />
        ) : busy === "checking" ? (
          <div role="status" className="text-muted-foreground flex h-9 items-center gap-2">
            <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
            检测建模服务…
          </div>
        ) : status?.available && preset ? (
          <>
            <div className="grid grid-cols-2 gap-1" role="group" aria-label="白模预设">
              {options.map((item) => {
                const Icon = ICONS.get(item.id) ?? Box;
                return (
                  <motion.button
                    key={item.id}
                    type="button"
                    whileTap={tap}
                    disabled={!!busy}
                    aria-pressed={item.id === preset.id}
                    title={item.name + " · " + dimensions(item.size)}
                    onClick={() => {
                      setSelected(item.id);
                      setError("");
                    }}
                    className="bg-muted/50 focus-visible:ring-ring enabled:hover:bg-chrome-hover aria-pressed:bg-chrome-hover aria-pressed:ring-foreground/50 flex min-h-10 min-w-0 items-center justify-start gap-1 rounded-lg px-2 text-left outline-none focus-visible:ring-2 disabled:opacity-60 aria-pressed:ring-1"
                  >
                    <Icon aria-hidden className="size-3.5 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </motion.button>
                );
              })}
            </div>
            <p className="text-muted-foreground tabular-nums">{dimensions(preset.size)}</p>
            {error && (
              <p role="alert" className="text-destructive break-words">
                {error}
              </p>
            )}
            {busy === "building" ? (
              <div className="flex items-center gap-2">
                <span
                  role="status"
                  className="text-muted-foreground flex flex-1 items-center gap-1"
                >
                  <LoaderCircle
                    aria-hidden
                    className="size-4 animate-spin motion-reduce:animate-none"
                  />
                  生成中…
                </span>
                <motion.button type="button" whileTap={tap} onClick={cancel} className={SECONDARY}>
                  取消
                </motion.button>
              </div>
            ) : (
              <motion.button
                type="button"
                whileTap={tap}
                className={cn(PRIMARY, "w-full")}
                disabled={!!block}
                onClick={() => void execute(preset.id)}
              >
                {error ? "重新生成" : "生成白模"}
              </motion.button>
            )}
          </>
        ) : (
          <>
            <p role="status" className="text-muted-foreground break-words">
              {reason}
              {!reason.includes("GLB") && (
                <span className="mt-1 block">可在「资产 → 物体」中选择道具或导入 GLB。</span>
              )}
            </p>
            <motion.button
              type="button"
              whileTap={tap}
              className={SECONDARY}
              onClick={() => void execute()}
            >
              <RotateCcw aria-hidden className="size-3.5" />
              重新检测
            </motion.button>
          </>
        )}
        {block && (
          <p role="status" className="text-muted-foreground tabular-nums">
            {block}
          </p>
        )}
      </div>
    </section>
  );
}

/** 预览中只改变等比缩放。确认时使用单次 addObject，避免连续修改引入额外的撤销步骤。 */
function ScultaPreview({
  model,
  block,
  onPlaced,
  onBack,
}: {
  model: NonNullable<ReturnType<typeof useDirectorStore.getState>["scultaPreview"]>;
  block: string | null;
  onPlaced: () => void;
  onBack: () => void;
}) {
  const [percent, setPercent] = useState(100);
  const [broken, setBroken] = useState(false);
  const reduce = useReducedMotion();
  const tap = reduce ? undefined : TAP;
  const [w, h, d] = model.size;
  const size: Stage3DVec3 = [(w * percent) / 100, (h * percent) / 100, (d * percent) / 100];
  const place = () => {
    const store = useDirectorStore.getState();
    if (
      store.scultaPreview !== model ||
      !store.scene ||
      store.readOnlyReason ||
      store.exporting ||
      block
    )
      return;
    const message = store.addObject("prop", {
      shape: "glb",
      glbSize: size,
      glbName: model.name,
      glbAssetId: model.assetId,
      glbCentered: model.presetId === "room",
    });
    if (message) {
      toast(message);
      return;
    }
    if (model.url) store.setAssetUrl(model.assetId, model.url);
    store.setScultaPreview(null);
    toast.success(model.name + "已放入场景，可撤销");
    onPlaced();
  };
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: DURATION.base, ease: EASE_OUT }}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <strong className="truncate font-medium">{model.name}</strong>
        <span className="text-muted-foreground shrink-0">素材已入库</span>
      </div>
      {broken ? (
        <p className="text-muted-foreground" role="status">
          四视图加载失败
        </p>
      ) : (
        <img
          alt={model.name + "四视图"}
          src={model.preview}
          onError={() => setBroken(true)}
          className="bg-muted max-h-[36svh] w-full rounded-lg object-contain"
        />
      )}
      <label className="flex min-h-8 items-center gap-2">
        <span>等比缩放</span>
        <input
          aria-label="白模缩放比例"
          type="range"
          min="25"
          max="200"
          step="5"
          value={percent}
          onChange={(event) => setPercent(Number(event.target.value))}
          className="accent-foreground min-w-0 flex-1"
        />
        <span className="w-10 text-right tabular-nums">{percent}%</span>
      </label>
      <p className="text-muted-foreground tabular-nums">{dimensions(size)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <motion.button type="button" whileTap={tap} className={SECONDARY} onClick={onBack}>
          换预设
        </motion.button>
        <motion.button
          type="button"
          whileTap={tap}
          disabled={!!block}
          className={cn(PRIMARY, "flex-1 whitespace-nowrap")}
          onClick={place}
        >
          <Plus aria-hidden className="size-3.5" />
          放入场景
        </motion.button>
      </div>
    </motion.div>
  );
}
