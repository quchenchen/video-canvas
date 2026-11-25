import { useCallback, useState } from "react";
import { Position, useReactFlow } from "@xyflow/react";
import { FolderOpen, Upload, UserPlus, X } from "lucide-react";

import { uploadAsset } from "@/api/asset";
import type { AssetDto } from "@/api/asset/type";
import { NodeCard, NodeVideoBody, type NodeCardHandle } from "@/components/canvas";
import { BaseNodeContent } from "@/components/canvas/base-node";
import { Button } from "@/components/ui/button";
import { NODE_META } from "@/constants/canvas";
import { useTaskGeneration } from "@/hooks/use-task-generation";
import { useTaskNode } from "@/hooks/use-task-node";
import { cn } from "@/lib/utils";
import { nodeFrameSize } from "@/utils/canvas/node-frame";
import { newCharacterData } from "@/utils/characters/node-character";
import {
  CHARACTER_BUILD_SLOTS,
  CHARACTER_BUILD_STYLES,
  characterBuildRefIds,
  composeCharacterBuildPrompt,
} from "@/utils/characters/character-build";
import type { GalleryItem, GallerySlot } from "@/api/gallery/type";
import type { CanvasNode, CanvasNodeData, NodeCharacterBuild } from "@/types";

import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
import { GalleryBrowser, type GalleryConfirmPayload } from "@/components/gallery/gallery-browser";
import { useRegisterNodeActions } from "./node-actions";
import { NodeOverlays, NodeOverlaysPresence } from "./node-overlays";
import { useDragSelected } from "./overlay-gate";
import { useMultiSelected } from "./selection-toolbar";
import { NodeStatusLabel, TaskPromptPanel } from "./video-node";

/** 人物捏合节点：一个输入口（可接附加参考图）、一个输出口（产物人物图） */
const HANDLES: NodeCardHandle[] = [
  { type: "target", position: Position.Left },
  { type: "source", position: Position.Right },
];

type BuildSlotKey = "portrait" | "costume" | "pose";

/**
 * 产物框的画幅：人物形象图固定 3:4（竖）。
 * 节点宽度按画布范式由 nodeFrameSize 反推——框的短边恒为 NODE_FRAME_SHORT_SIDE，
 * 不传宽度会回落到 NodeCard 的默认宽（比标准框大一截），把下方的槽位和画风挤出视野。
 */
const BUILD_ASPECT = 3 / 4;

/** 三槽位里选中的素材：缩略图取 paramAssets 里的展示信息，拿不到就用空占位 */
function slotThumb(data: CanvasNodeData, assetId?: string) {
  if (!assetId) return undefined;
  return data.paramAssets?.[assetId]?.url;
}

/**
 * 人物捏合节点（docs/design/人物捏合/人物捏合节点.md）：
 * 一个图片生成节点 + 三槽位配置区。产物、生成状态、空占位都走 NodeVideoBody；
 * 选中后下方浮出和图片节点一样的生成面板（提示词已自动组装捏合提示词，引用条展示三张上传参考图）。
 * 三槽位（人像 / 服装 / 姿势）是节点内部数据，不走连线——每格点开素材库或上传，空槽位给两个入口，
 * 缩略图右上角 × 清掉。产物生成后底部出现「存为角色卡」，新建一个主图 = 产物的角色卡节点。
 */
export function CharacterBuildCanvasNode({
  id,
  data,
  selected,
}: {
  id: string;
  data: CanvasNodeData;
  selected?: boolean;
}) {
  const { updateNodeData, addNodes, getNodes } = useReactFlow<CanvasNode>();
  const generation = useTaskGeneration(id, "image");
  const vm = useTaskNode(id, data, "image", generation);
  // 登记提交动作，短剧资产列表的「批量生成」等编辑器之外的触发也能用
  useRegisterNodeActions(id, {
    blockedReason: () => vm.blockedReason,
    submit: () => vm.submit(),
    setModel: vm.applyModel,
  });

  const build = data.characterBuild ?? {
    portrait: null,
    costume: null,
    pose: null,
    stylePreset: "",
  };
  const KindIcon = NODE_META.get("character_build")?.icon;
  const PlaceholderIcon = NODE_META.get("character_build")?.placeholderIcon;
  // 参考图浏览台：记住是哪个槽位点开的，打开时定位到那个槽对应的库
  const [gallery, setGallery] = useState<{ open: boolean; slot: BuildSlotKey }>({
    open: false,
    slot: "portrait",
  });
  // 个人资产库弹框（自传图），由浏览台里的「我的资产库」入口打开
  const [libraryOpen, setLibraryOpen] = useState(false);
  const openGallery = useCallback((slot: BuildSlotKey) => setGallery({ open: true, slot }), []);

  /** 清掉一个槽位：同步 params.images + 清理不再被引用的缩略图 + 重算提示词 */
  const clearSlot = useCallback(
    (slot: BuildSlotKey) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = {
          ...(node.data.characterBuild ?? {}),
          [slot]: null,
        };
        const images = characterBuildRefIds(next);
        const kept = new Set(images);
        const paramAssets = Object.fromEntries(
          Object.entries(node.data.paramAssets ?? {}).filter(([assetId]) => kept.has(assetId)),
        );
        return {
          characterBuild: next,
          params: {
            ...(node.data.params ?? {}),
            images,
            prompt: composeCharacterBuildPrompt(next),
          },
          paramAssets,
        };
      });
    },
    [id, updateNodeData],
  );

  /** 素材库 / 上传选好图后写进槽位（带缩略图） */
  const applySlot = useCallback(
    (slot: BuildSlotKey, asset: AssetDto) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = {
          ...(node.data.characterBuild ?? {}),
          [slot]: { source: "upload", assetId: asset.id },
        };
        const images = characterBuildRefIds(next);
        const paramAssets = { ...(node.data.paramAssets ?? {}) };
        paramAssets[asset.id] = { url: asset.url, mediaType: "image" };
        return {
          characterBuild: next,
          params: {
            ...(node.data.params ?? {}),
            images,
            prompt: composeCharacterBuildPrompt(next),
          },
          paramAssets,
        };
      });
    },
    [id, updateNodeData],
  );

  /** 上传图片写进槽位 */
  const uploadSlot = useCallback(
    (slot: BuildSlotKey) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*,.png,.jpg,.jpeg,.webp,.gif,.heic";
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return;
        void uploadAsset(file).then((asset) => applySlot(slot, asset));
      };
      input.click();
    },
    [applySlot],
  );

  /**
   * 内置库选好图后写进槽位：来源记 gallery（可溯源），但**同时带转存出来的 assetId**，
   * 这样它和自传图一样能进 params.images 参与编号——参考图通道只认数字素材 id。
   */
  const applyGallerySlot = useCallback(
    (slot: BuildSlotKey, item: GalleryItem, assetId: string) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = {
          ...(node.data.characterBuild ?? {}),
          [slot]: { source: "gallery", id: item.id, assetId },
        };
        const images = characterBuildRefIds(next);
        const paramAssets = { ...(node.data.paramAssets ?? {}) };
        paramAssets[assetId] = { url: item.thumb, mediaType: "image" };
        return {
          characterBuild: next,
          params: {
            ...(node.data.params ?? {}),
            images,
            prompt: composeCharacterBuildPrompt(next),
          },
          paramAssets,
        };
      });
    },
    [id, updateNodeData],
  );

  /** 浏览台确认：把这次新选的槽位逐个写回（没动的槽位保持原样） */
  const applyGalleryPicks = useCallback(
    (payload: GalleryConfirmPayload) => {
      for (const [slot, picked] of Object.entries(payload)) {
        if (picked) applyGallerySlot(slot as BuildSlotKey, picked.item, picked.assetId);
      }
    },
    [applyGallerySlot],
  );

  /** 换画风：横向卡片里点选 */
  const setStyle = useCallback(
    (stylePreset: string) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = { ...(node.data.characterBuild ?? {}), stylePreset };
        return {
          characterBuild: next,
          params: { ...(node.data.params ?? {}), prompt: composeCharacterBuildPrompt(next) },
        };
      });
    },
    [id, updateNodeData],
  );

  /** 产物已出，一键存为角色卡：在节点右侧新建一个主图 = 产物的角色卡节点 */
  const saveAsCharacter = useCallback(() => {
    if (!data.assetId || !data.src) return;
    const { label, character } = newCharacterData(getNodes().map((n) => n.data.label));
    addNodes({
      id: `n_${crypto.randomUUID()}`,
      type: "canvas",
      position: { x: 0, y: 0 },
      data: {
        kind: "character",
        label,
        character,
        assetId: data.assetId,
        src: data.src,
        mediaType: "image",
        status: "done",
      },
    });
  }, [addNodes, data.assetId, data.src, getNodes]);

  /** 装填条回显：三槽位现在挂着的缩略图（内置库与自传图都走同一条 paramAssets） */
  const initialPicks: Partial<Record<GallerySlot, { name: string; thumb: string } | null>> = {};
  for (const slot of CHARACTER_BUILD_SLOTS) {
    const thumb = slotThumb(data, build[slot.key]?.assetId);
    initialPicks[slot.key] = thumb ? { name: slot.name, thumb } : null;
  }

  const done = vm.view.phase === "done";
  const multiSelected = useMultiSelected();
  const dragSelected = useDragSelected(id);
  const styleKey = build.stylePreset ?? "";

  return (
    <>
      <NodeCard
        title={data.label}
        onRename={(label) => updateNodeData(id, { label })}
        icon={KindIcon ? <KindIcon /> : undefined}
        status={vm.view.phase !== "idle" ? <NodeStatusLabel view={vm.view} /> : undefined}
        handles={HANDLES}
        canAcceptConnection={() => true}
        width={nodeFrameSize(BUILD_ASPECT).width}
      >
        <BaseNodeContent>
          {/* 产物 / 生成状态 / 空占位 */}
          <NodeVideoBody
            view={vm.view}
            aspect={BUILD_ASPECT}
            mediaType="image"
            placeholder="选好三槽位后点生成"
            placeholderIcon={PlaceholderIcon ? <PlaceholderIcon className="size-10" /> : undefined}
            onCancel={vm.cancel}
            cancelling={vm.cancelling}
            onRetry={vm.view.phase === "failed" ? () => void vm.submit() : undefined}
            retryDisabled={!!vm.blockedReason}
            retryHint={vm.blockedReason ?? undefined}
          />

          {/* 三槽位 + 画风 */}
          <div className="space-y-2 px-2.5 pt-2.5">
            <div className="grid grid-cols-3 gap-1.5">
              {CHARACTER_BUILD_SLOTS.map((slot) => {
                const item = build[slot.key];
                const thumb = slotThumb(data, item?.assetId);
                return (
                  <div key={slot.key} className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => openGallery(slot.key)}
                      className="bg-muted hover:bg-accent focus-visible:ring-ring/60 relative flex aspect-[3/4] flex-col items-center justify-center gap-1 overflow-hidden rounded-lg outline-none focus-visible:ring-2"
                    >
                      {thumb ? (
                        <>
                          <img
                            src={thumb}
                            alt={slot.name}
                            className="size-full rounded-lg object-cover"
                          />
                          {/* 右上角 × 清掉 */}
                          <span
                            role="button"
                            aria-label={`清除${slot.name}`}
                            title={`清除${slot.name}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              clearSlot(slot.key);
                            }}
                            className="absolute top-1 right-1 grid size-5 place-items-center rounded-md bg-black/60 text-white/80 hover:bg-black/85 hover:text-white"
                          >
                            <X className="size-3" />
                          </span>
                        </>
                      ) : (
                        <div className="flex items-center gap-1.5 text-muted-foreground">
                          <span
                            role="button"
                            aria-label={`上传${slot.name}参考`}
                            title={`上传${slot.name}参考`}
                            onClick={(event) => {
                              event.stopPropagation();
                              uploadSlot(slot.key);
                            }}
                            className="hover:bg-accent hover:text-foreground grid size-7 place-items-center rounded-md"
                          >
                            <Upload className="size-3.5" />
                          </span>
                          <span
                            role="button"
                            aria-label={`从内置库挑${slot.name}参考`}
                            title={`从内置库挑${slot.name}参考`}
                            onClick={(event) => {
                              event.stopPropagation();
                              openGallery(slot.key);
                            }}
                            className="hover:bg-accent hover:text-foreground grid size-7 place-items-center rounded-md"
                          >
                            <FolderOpen className="size-3.5" />
                          </span>
                        </div>
                      )}
                    </button>
                    <span className="text-muted-foreground text-center text-[11px] leading-none">
                      {slot.name}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* 画风预设：横向可滚动卡片 */}
            <div className="nowheel -mx-2.5 flex gap-1.5 overflow-x-auto px-2.5 pb-0.5 [scrollbar-width:none]">
              {CHARACTER_BUILD_STYLES.map((style) => (
                <button
                  key={style.key}
                  type="button"
                  onClick={() => setStyle(style.key)}
                  className={cn(
                    "focus-visible:ring-ring/60 shrink-0 rounded-full px-2.5 py-1 text-[11px] leading-none whitespace-nowrap outline-none transition-colors focus-visible:ring-2",
                    styleKey === style.key
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  {style.label}
                </button>
              ))}
            </div>
          </div>

          {/* 存为角色卡：产物生成后出现 */}
          {done && (
            <div className="flex items-center gap-1.5 px-2.5 pb-2.5">
              <Button size="sm" variant="secondary" className="flex-1" onClick={saveAsCharacter}>
                <UserPlus />
                存为角色卡
              </Button>
            </div>
          )}
        </BaseNodeContent>
      </NodeCard>

      {/* 选中浮出的生成面板，和图片节点一致；提示词已自动组装，可继续手改 */}
      <NodeOverlaysPresence multiSelected={multiSelected}>
        {selected && !dragSelected && (
          <NodeOverlays key="overlays" id={id} data={data}>
            {(width) => (
              <TaskPromptPanel vm={vm} data={data} kind="image" nodeId={id} width={width} />
            )}
          </NodeOverlays>
        )}
      </NodeOverlaysPresence>

      {/* 参考图浏览台：内置三库，三槽位在台内连续装填 */}
      <GalleryBrowser
        open={gallery.open}
        onOpenChange={(open) => setGallery((prev) => ({ ...prev, open }))}
        initialSlot={gallery.slot as GallerySlot}
        initialPicks={initialPicks}
        onConfirm={applyGalleryPicks}
        onPickFromLibrary={() => setLibraryOpen(true)}
      />

      {/* 个人资产库（自传图）：能力保留，从浏览台里的「我的资产库」进来 */}
      <AssetPickerDialog
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        kind="image"
        limit={1}
        title={`选择${CHARACTER_BUILD_SLOTS.find((s) => s.key === gallery.slot)?.name}参考`}
        onConfirm={(assets) => {
          if (assets[0]) applySlot(gallery.slot, assets[0]);
        }}
      />
    </>
  );
}
