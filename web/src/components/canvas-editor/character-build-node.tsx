import { useCallback } from "react";
import { Position, useReactFlow } from "@xyflow/react";
import { Loader2, Plus, UserPlus } from "lucide-react";

import type { AssetDto } from "@/api/asset/type";
import { NodeCard, NodeVideoBody, type NodeCardHandle } from "@/components/canvas";
import { BaseNodeContent } from "@/components/canvas/base-node";
import { Button } from "@/components/ui/button";
import { NODE_META } from "@/constants/canvas";
import { useCharacterMedia } from "@/hooks/use-character-media";
import { useTaskGeneration } from "@/hooks/use-task-generation";
import { useTaskNode } from "@/hooks/use-task-node";
import { newCharacterData } from "@/utils/characters/node-character";
import {
  CHARACTER_BUILD_SLOTS,
  CHARACTER_BUILD_STYLES,
  characterBuildUploadIds,
  composeCharacterBuildPrompt,
} from "@/utils/characters/character-build";
import type { CanvasNode, CanvasNodeData, NodeCharacterBuild } from "@/types";

import { NodeStatusLabel } from "./video-node";

/** 人物捏合节点：一个输入口（可接参考图 / 文本）、一个输出口（产物人物图） */
const HANDLES: NodeCardHandle[] = [
  { type: "target", position: Position.Left },
  { type: "source", position: Position.Right },
];

/** 三槽位里选中的素材：缩略图取 paramAssets 里的展示信息，拿不到就用空占位 */
function slotThumb(data: CanvasNodeData, assetId?: string) {
  if (!assetId) return undefined;
  return data.paramAssets?.[assetId]?.url;
}

/**
 * 人物捏合节点（docs/design/人物捏合/人物捏合节点.md）：
 * 从人像 / 服装 / 姿势三张参考图（上传）+ 画风预设，组装语义提示词生成一张人物形象图；
 * 产物是普通图片素材，可连下游，也可一键存为角色卡（新建一个主图 = 产物的角色卡节点）。
 * 复用图片生成任务链路：useTaskNode / useTaskGeneration 都以 "image" 接入。
 */
export function CharacterBuildCanvasNode({
  id,
  data,
}: {
  id: string;
  data: CanvasNodeData;
  selected?: boolean;
}) {
  const { updateNodeData, addNodes, getNodes } = useReactFlow<CanvasNode>();
  const generation = useTaskGeneration(id, "image");
  const vm = useTaskNode(id, data, "image", generation);
  const build = data.characterBuild ?? {
    portrait: null,
    costume: null,
    pose: null,
    stylePreset: "",
  };
  const KindIcon = NODE_META.get("character_build")?.icon;

  const applySlot = useCallback(
    (slot: "portrait" | "costume" | "pose", asset: AssetDto) => {
      updateNodeData(id, (node) => {
        const next: NodeCharacterBuild = {
          ...(node.data.characterBuild ?? {}),
          [slot]: { source: "upload", assetId: asset.id },
        };
        // 参考图进 params.images（手动参考通道），paramAssets 记缩略图
        const images = characterBuildUploadIds(next);
        const paramAssets = { ...(node.data.paramAssets ?? {}) };
        paramAssets[asset.id] = { url: asset.url, mediaType: "image" };
        // 提示词按三槽位重新组装
        const prompt = composeCharacterBuildPrompt(next);
        return {
          characterBuild: next,
          params: { ...(node.data.params ?? {}), images, prompt },
          paramAssets,
        };
      });
    },
    [id, updateNodeData],
  );

  const media = useCharacterMedia((asset, purpose) => {
    // purpose 只借「main / extra / voice」三个桶，依次对应人像 / 服装 / 姿势
    const slot = purpose === "main" ? "portrait" : purpose === "extra" ? "costume" : "pose";
    applySlot(slot, asset);
  });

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
    const position = { x: 0, y: 0 };
    addNodes({
      id: `n_${crypto.randomUUID()}`,
      type: "canvas",
      position,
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

  return (
    <NodeCard
      title={data.label}
      onRename={(label) => updateNodeData(id, { label })}
      icon={KindIcon ? <KindIcon /> : undefined}
      status={vm.view.phase !== "idle" ? <NodeStatusLabel view={vm.view} /> : undefined}
      handles={HANDLES}
      canAcceptConnection={() => true}
    >
      <BaseNodeContent>
        {/* 三槽位 + 画风 */}
        <div className="space-y-2 px-2.5 pt-2.5">
          <div className="grid grid-cols-3 gap-1.5">
            {CHARACTER_BUILD_SLOTS.map((slot, index) => {
              const item = build[slot.key];
              const thumb = slotThumb(data, item?.assetId);
              return (
                <button
                  key={slot.key}
                  type="button"
                  onClick={() =>
                    media.pickFile("image", index === 0 ? "main" : index === 1 ? "extra" : "voice")
                  }
                  className="bg-muted hover:bg-accent focus-visible:ring-ring/60 flex aspect-[3/4] flex-col items-center justify-center gap-1 rounded-lg outline-none focus-visible:ring-2"
                >
                  {thumb ? (
                    <img
                      src={thumb}
                      alt={slot.name}
                      className="size-full rounded-lg object-cover"
                    />
                  ) : (
                    <>
                      <Plus className="size-4" />
                      <span className="text-muted-foreground text-[11px]">{slot.name}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          <select
            value={build.stylePreset ?? ""}
            onChange={(e) => setStyle(e.target.value)}
            className="bg-muted w-full rounded-lg px-2 py-1.5 text-xs outline-none"
          >
            {CHARACTER_BUILD_STYLES.map((style) => (
              <option key={style.key} value={style.key}>
                {style.label}
              </option>
            ))}
          </select>
        </div>

        {/* 产物 / 生成占位 */}
        <NodeVideoBody
          view={vm.view}
          aspect={3 / 4}
          mediaType="image"
          placeholder="选好三槽位后点下方生成"
          onCancel={vm.cancel}
          cancelling={vm.cancelling}
          onRetry={vm.view.phase === "failed" ? () => void vm.submit() : undefined}
          retryDisabled={!!vm.blockedReason}
          retryHint={vm.blockedReason ?? undefined}
        />

        {/* 生成 + 存为角色卡 */}
        <div className="flex items-center gap-1.5 px-2.5 pb-2.5">
          <Button
            size="sm"
            className="flex-1"
            disabled={!!vm.blockedReason || media.uploading !== null}
            onClick={() => void vm.submit()}
          >
            {generation.submitting ? <Loader2 className="animate-spin" /> : null}
            生成人物
          </Button>
          {done && (
            <Button size="sm" variant="secondary" onClick={saveAsCharacter}>
              <UserPlus />
              存为角色卡
            </Button>
          )}
        </div>
      </BaseNodeContent>
    </NodeCard>
  );
}
