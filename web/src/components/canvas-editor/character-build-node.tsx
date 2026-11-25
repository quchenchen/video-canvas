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
import { newCharacterData } from "@/utils/characters/node-character";
import {
  CHARACTER_BUILD_SLOTS,
  CHARACTER_BUILD_STYLES,
  characterBuildUploadIds,
  composeCharacterBuildPrompt,
} from "@/utils/characters/character-build";
import type { CanvasNode, CanvasNodeData, NodeCharacterBuild } from "@/types";

import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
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
  // 素材库选择框此刻给哪个槽位选图；null 关着
  const [pickingSlot, setPickingSlot] = useState<BuildSlotKey | null>(null);

  /** 清掉一个槽位：同步 params.images + 清理不再被引用的缩略图 + 重算提示词 */
  const clearSlot = useCallback(
    (slot: BuildSlotKey) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = {
          ...(node.data.characterBuild ?? {}),
          [slot]: null,
        };
        const images = characterBuildUploadIds(next);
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
        const images = characterBuildUploadIds(next);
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
      >
        <BaseNodeContent>
          {/* 产物 / 生成状态 / 空占位 */}
          <NodeVideoBody
            view={vm.view}
            aspect={3 / 4}
            mediaType="image"
            placeholder="选好三槽位后点生成"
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
                      onClick={() => setPickingSlot(slot.key)}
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
                            aria-label={`从素材库选${slot.name}参考`}
                            title={`从素材库选${slot.name}参考`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setPickingSlot(slot.key);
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

      <AssetPickerDialog
        open={pickingSlot !== null}
        onOpenChange={(open) => !open && setPickingSlot(null)}
        kind="image"
        limit={1}
        title={
          pickingSlot
            ? `选择${CHARACTER_BUILD_SLOTS.find((s) => s.key === pickingSlot)?.name}参考`
            : undefined
        }
        onConfirm={(assets) => {
          if (pickingSlot && assets[0]) applySlot(pickingSlot, assets[0]);
        }}
      />
    </>
  );
}
