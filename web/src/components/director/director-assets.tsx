import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { toast } from "sonner";
import {
  Aperture,
  Box,
  Boxes,
  LoaderCircle,
  PanelLeftClose,
  Search,
  Upload,
  UserRound,
  Video,
} from "lucide-react";

import { ScultaPanel } from "./sculta-panel";
import { DirectorStarters } from "./director-starters";
import { uploadAsset } from "@/api/asset";

import { DURATION, EASE_OUT, TAP, TAP_CARD } from "@/lib/motion";
import { cn } from "@/lib/utils";
import {
  useDirectorStore,
  type AddOptions,
  type AssetTab,
  type DirectorAddKind,
} from "@/store/director";
import type { FigureModel, PoseId, PropShape } from "@/types";
import { assetThumbs, characterThumbKey, propThumbKey } from "@/utils/director/asset-thumbs";
import { FIGURE_MODELS } from "@/utils/director/figure";
import { measureGlb } from "@/utils/director/stage";
import {
  PROP_CATEGORIES,
  type PropCategory,
  propLabel,
  shapesOf,
} from "@/utils/director/prop-presets";
import { FIGURE_LABELS, canAdd, limitMessage } from "@/utils/director/scene";

/** 一张资产卡片：点一下就往场景里加一个 */
type Card = {
  id: string;
  name: string;
  /** 分类名，搜索也认它 */
  category: string;
  /** 卡片上的小标签，预设资产标「预设」 */
  tag: string;
  kind: DirectorAddKind;
  options?: AddOptions;
  /** 点击时的提示，缺省是「添加某某」 */
  hint?: string;
  /** 不是往场景里加对象的卡片（当前视角机位）：点击时执行这个 */
  run?: () => void;
  /** 预览图的 key；没有就画图标 */
  thumbKey?: string;
  icon: ReactNode;
};

const TABS: { id: AssetTab; label: string; icon: ReactNode }[] = [
  { id: "character", label: "人物", icon: <UserRound className="size-4" /> },
  { id: "prop", label: "物体", icon: <Box className="size-4" /> },
  { id: "camera", label: "机位", icon: <Video className="size-4" /> },
];

/** 分类小标签：全部 + 各分类 */
const ALL = "all";
const SCULTA = "sculta";

/** 预设只指定初始姿态，绑定、改色和关节编辑继续使用现有人台。 */
const CHARACTER_PRESETS = [
  { pose: "talk", label: "主持讲解" },
  { pose: "sit", label: "坐姿访谈" },
  { pose: "lookBack", label: "回眸" },
  { pose: "armsCrossed", label: "抱臂对峙" },
] as const satisfies readonly { pose: PoseId; label: string }[];

/** 自包含 GLB 单文件上限（与后端 model3d 校验一致） */
const GLB_MAX_BYTES = 50 * 1024 * 1024;

const characterCard = (model: FigureModel, pose?: PoseId, label?: string): Card => ({
  id: pose ? model + ":" + pose : model,
  name: label ?? FIGURE_LABELS[model],
  category: FIGURE_LABELS[model],
  tag: pose ? FIGURE_LABELS[model] : "预设",
  kind: "character",
  options: { model, pose },
  hint: label ? "添加" + FIGURE_LABELS[model] + " · " + label : undefined,
  thumbKey: characterThumbKey(model, pose),
  icon: <UserRound className="size-8" />,
});

const propCard = (shape: PropShape, category: string): Card => ({
  id: shape,
  name: propLabel(shape),
  category,
  tag: "预设",
  kind: "prop",
  options: { shape },
  thumbKey: propThumbKey(shape),
  icon: <Box className="size-8" />,
});

/**
 * 资产面板（设计稿 docs/design/3D导演台）：左侧可折叠，三个标签页——人物、物体、机位；
 * 每页有搜索和分类小标签，点卡片往场景里加一个并选中。预览图在浏览器里现拍。
 * @param props.onCameraFromView 「当前视角机位」：把导演视角直接变成一台机位
 */
export function DirectorAssets({
  onCameraFromView,
  onFillPrompt,
  onClose,
}: {
  onFillPrompt?: (text: string) => boolean;
  onCameraFromView: () => void;
  /** 窄屏抽屉里关闭抽屉；缺省折叠资产面板 */
  onClose?: () => void;
}) {
  const tab = useDirectorStore((state) => state.assetTab);
  const scene = useDirectorStore((state) => state.scene);
  const readOnly = useDirectorStore((state) => !!state.readOnlyReason);
  const query = useDirectorStore((s) => s.assetQuery);
  const setQuery = useDirectorStore((s) => s.setAssetQuery);
  const sculta = useDirectorStore((s) => s.scultaOpen) && tab === "prop";
  const sessionId = useDirectorStore((s) => s.sessionId);
  const preview = useDirectorStore((s) => !!s.scultaPreview);
  const reduce = useReducedMotion();
  const scroll = useRef<HTMLDivElement>(null);
  const glbInput = useRef<HTMLInputElement>(null);
  const [glbUploading, setGlbUploading] = useState(false);
  const [glbError, setGlbError] = useState<string | null>(null);
  /** 每个标签页各记各的分类选择 */
  const [filters, setFilters] = useState<Record<AssetTab, string>>({
    character: ALL,
    prop: ALL,
    camera: ALL,
  });
  const filter = sculta ? SCULTA : filters[tab];
  const text = query.trim().toLowerCase();

  const showSculta = tab === "prop" && !readOnly && (sculta || (filter === ALL && !!text));
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [filter, tab, text]);

  const sections = useMemo(() => {
    const matches = (card: Card) =>
      !text || card.name.toLowerCase().includes(text) || card.category.toLowerCase().includes(text);
    if (tab === "character") {
      const models = FIGURE_MODELS.filter((model) => filter === ALL || model === filter);
      return [
        { title: null, cards: models.map((model) => characterCard(model)).filter(matches) },
        {
          title: "常用人物",
          cards: CHARACTER_PRESETS.flatMap(({ pose, label }) =>
            models.map((model) => characterCard(model, pose, label)),
          ).filter(matches),
        },
      ].filter((section) => section.cards.length > 0);
    }
    if (tab === "prop") {
      return PROP_CATEGORIES.filter((c) => filter === ALL || c.id === filter)
        .map((c) => ({
          title: filter === ALL ? c.label : null,
          cards: shapesOf(c.id)
            .map((shape) => propCard(shape, c.label))
            .filter(matches),
        }))
        .filter((section) => section.cards.length > 0);
    }
    const cameraCards: Card[] = [
      {
        id: "new",
        name: "新建机位",
        category: "机位",
        tag: "预设",
        kind: "camera",
        icon: <Video className="size-8" />,
      },
      {
        id: "view",
        name: "当前视角机位",
        category: "机位",
        tag: "预设",
        kind: "camera",
        hint: "把当前导演视角变成一台机位",
        run: onCameraFromView,
        icon: <Aperture className="size-8" />,
      },
    ];
    const cards = cameraCards.filter(matches);
    return cards.length ? [{ title: null as string | null, cards }] : [];
  }, [filter, onCameraFromView, tab, text]);

  const chips: { id: string; label: string }[] =
    tab === "character"
      ? [
          { id: ALL, label: "全部" },
          ...FIGURE_MODELS.map((m) => ({ id: m, label: FIGURE_LABELS[m] })),
        ]
      : tab === "prop"
        ? [
            { id: ALL, label: "全部" },
            ...PROP_CATEGORIES.map((c: { id: PropCategory; label: string }) => ({
              id: c.id,
              label: c.label,
            })),
          ]
        : [];

  const add = (card: Card) => {
    if (readOnly) return;
    if (card.run) return card.run();
    const message = useDirectorStore.getState().addObject(card.kind, card.options);
    if (message) toast(message);
  };

  const importGlb = async (file: File) => {
    if (!/\.glb$/i.test(file.name)) {
      setGlbError("只支持自包含的 .glb 文件");
      return;
    }
    if (file.size > GLB_MAX_BYTES) {
      setGlbError("GLB 文件超过 50MB 上限");
      return;
    }
    const sessionId = useDirectorStore.getState().sessionId;
    setGlbUploading(true);
    setGlbError(null);
    try {
      const asset = await uploadAsset(file);
      if (useDirectorStore.getState().sessionId !== sessionId) return;
      const glbSize = await measureGlb(file);
      const store = useDirectorStore.getState();
      if (store.sessionId !== sessionId || store.readOnlyReason || !store.scene) return;
      store.setAssetUrl(asset.id, asset.url);
      const message = store.addObject("prop", { shape: "glb", glbAssetId: asset.id, glbSize });
      if (message) {
        setGlbError(message);
        toast(message);
      } else {
        toast.success(`已导入 GLB「${file.name}」`);
      }
    } catch (error) {
      if (useDirectorStore.getState().sessionId !== sessionId) return;
      setGlbError(error instanceof Error ? error.message : "GLB 上传失败，请重试");
    } finally {
      if (useDirectorStore.getState().sessionId === sessionId) setGlbUploading(false);
    }
  };

  const propBlocked = !scene || !canAdd(scene, "prop");

  return (
    <motion.aside
      aria-label="资产"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: DURATION.base, ease: EASE_OUT }}
      className="border-border bg-card/60 flex min-h-0 w-full min-w-0 flex-col border-r"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <Box className="text-muted-foreground size-4" />
        <span className="text-sm font-semibold">资产</span>
        <button
          type="button"
          title={onClose ? "关闭资产抽屉" : "折叠资产面板"}
          aria-label={onClose ? "关闭资产抽屉" : "折叠资产面板"}
          onClick={() => (onClose ? onClose() : useDirectorStore.getState().toggleAssets())}
          className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring ml-auto inline-flex size-7 items-center justify-center rounded-md outline-none focus-visible:ring-2"
        >
          <PanelLeftClose className="size-4" />
        </button>
      </div>

      <div
        role="tablist"
        aria-label="资产类型"
        className="border-border grid shrink-0 grid-cols-3 border-b"
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = TABS.findIndex((item) => item.id === tab);
          let next = index;
          if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
          else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
          else if (event.key === "Home") next = 0;
          else next = TABS.length - 1;
          useDirectorStore.getState().setAssetTab(TABS[next].id);
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
          buttons[next]?.focus();
        }}
      >
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            tabIndex={tab === item.id ? 0 : -1}
            title={item.label}
            onClick={() => useDirectorStore.getState().setAssetTab(item.id)}
            className={cn(
              "text-muted-foreground hover:text-foreground focus-visible:ring-ring relative flex h-10 items-center justify-center gap-1.5 text-xs outline-none focus-visible:ring-2",
              tab === item.id && "text-foreground",
            )}
          >
            {item.icon}
            {item.label}
            {tab === item.id && (
              <motion.span
                layoutId="director-asset-tab"
                className="bg-foreground absolute right-3 bottom-0 left-3 h-0.5 rounded-full"
              />
            )}
          </button>
        ))}
      </div>

      <div className="shrink-0 space-y-2.5 p-3">
        <label className="border-input bg-background focus-within:ring-ring flex h-9 items-center gap-2 rounded-lg border px-2.5 focus-within:ring-2">
          <Search className="text-muted-foreground size-4 shrink-0" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索素材"
            className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-xs outline-none"
          />
        </label>
        {chips.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {chips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                aria-pressed={filter === chip.id}
                onClick={() => {
                  if (sculta) useDirectorStore.getState().setScultaOpen(false);
                  setFilters((prev) => ({ ...prev, [tab]: chip.id }));
                }}
                className={cn(
                  "text-muted-foreground hover:text-foreground focus-visible:ring-ring h-7 rounded-md px-2.5 text-xs outline-none focus-visible:ring-2",
                  filter === chip.id && "bg-muted text-foreground",
                )}
              >
                {chip.label}
              </button>
            ))}
          </div>
        )}
        {tab === "prop" && (
          <div className="space-y-1.5">
            <input
              ref={glbInput}
              type="file"
              accept=".glb,model/gltf-binary"
              className="hidden"
              disabled={readOnly || glbUploading || propBlocked}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importGlb(file);
              }}
            />
            <div className="grid grid-cols-2 gap-1">
              <motion.button
                type="button"
                aria-pressed={sculta}
                disabled={readOnly}
                title={
                  readOnly
                    ? "当前为只读，不能生成白模"
                    : preview
                      ? "查看待放入的白模"
                      : "选择预设，生成白模并查看四视图"
                }
                whileTap={reduce ? undefined : TAP}
                onClick={() => {
                  useDirectorStore.getState().setScultaOpen(!sculta);
                  setFilters((prev) => ({ ...prev, prop: ALL }));
                }}
                className="bg-muted text-foreground enabled:hover:bg-chrome-hover focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground inline-flex h-9 min-w-0 items-center justify-center gap-1 rounded-md text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
              >
                <Boxes aria-hidden className="size-3.5 shrink-0" />
                Sculta 白模
              </motion.button>
              <button
                type="button"
                disabled={readOnly || glbUploading || propBlocked}
                title={
                  readOnly
                    ? "当前为只读，不能导入 GLB"
                    : propBlocked
                      ? limitMessage("prop")
                      : "上传自包含 .glb（≤50MB）并作为道具放入场景"
                }
                onClick={() => glbInput.current?.click()}
                className="border-border text-foreground hover:bg-muted/60 focus-visible:ring-ring inline-flex h-9 w-full items-center justify-center gap-1 rounded-md border border-dashed text-xs outline-none focus-visible:ring-2 disabled:opacity-40"
              >
                {glbUploading ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : (
                  <Upload className="size-3.5" />
                )}
                {glbUploading ? "GLB 上传中…" : "导入 GLB"}
              </button>
            </div>
            {glbError && <p className="text-destructive text-[11px] leading-relaxed">{glbError}</p>}
          </div>
        )}
      </div>

      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {showSculta && (
          <ScultaPanel
            key={sessionId}
            query={text}
            hasNativeResults={sections.length > 0}
            onFillPrompt={onFillPrompt}
            onPlaced={onClose}
          />
        )}
        {sections.length === 0 && !showSculta ? (
          <p className="text-muted-foreground py-8 text-center text-xs">没有匹配的素材</p>
        ) : (
          sections.map((section) => (
            <section key={section.title ?? "list"} className="mb-3">
              {section.title && (
                <h3 className="text-muted-foreground mb-1.5 text-xs">{section.title}</h3>
              )}
              <div className="grid grid-cols-2 gap-2">
                {section.cards.map((card) => {
                  const blocked = readOnly || (!!scene && !canAdd(scene, card.kind));
                  return (
                    <AssetCard
                      key={card.id}
                      card={card}
                      disabled={blocked}
                      title={
                        readOnly
                          ? "当前为只读，不能添加对象"
                          : blocked
                            ? limitMessage(card.kind)
                            : (card.hint ?? `添加${card.name}`)
                      }
                      onClick={() => add(card)}
                    />
                  );
                })}
              </div>
              {tab === "character" && !readOnly && !text && filter === ALL && !section.title && (
                <DirectorStarters onFill={onFillPrompt} onClose={onClose} />
              )}
            </section>
          ))
        )}
      </div>
    </motion.aside>
  );
}

function AssetCard({
  card,
  disabled,
  title,
  onClick,
}: {
  card: Card;
  disabled: boolean;
  title: string;
  onClick: () => void;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.button
      type="button"
      title={title}
      disabled={disabled}
      whileTap={disabled || reduce ? undefined : TAP_CARD}
      onClick={onClick}
      className="border-border bg-card hover:bg-muted/50 focus-visible:ring-ring flex min-w-0 flex-col gap-2 rounded-xl border p-2 text-left outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <div className="bg-muted/60 text-muted-foreground relative grid aspect-square place-items-center overflow-hidden rounded-lg">
        {card.thumbKey ? <Thumb thumbKey={card.thumbKey} fallback={card.icon} /> : card.icon}
      </div>
      <div className="min-w-0 px-0.5">
        <div className="truncate text-xs font-medium">{card.name}</div>
        <div className="text-muted-foreground text-[11px]">{card.tag}</div>
      </div>
    </motion.button>
  );
}

/** 预览图：现拍的缩略图，没拍出来前是占位，拍失败退回图标 */
function Thumb({ thumbKey, fallback }: { thumbKey: string; fallback: ReactNode }) {
  const state = useSyncExternalStore(
    assetThumbs.subscribe,
    () => assetThumbs.get(thumbKey),
    () => assetThumbs.get(thumbKey),
  );
  useEffect(() => {
    void assetThumbs.request(thumbKey);
  }, [thumbKey]);
  if (state.status === "ready") {
    return <img src={state.url} alt="" draggable={false} className="size-full object-contain" />;
  }
  if (state.status === "failed") return fallback;
  return <span className="bg-muted-foreground/10 size-full animate-pulse" />;
}
