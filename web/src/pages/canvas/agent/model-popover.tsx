import { useState } from "react";
import { LayoutGroup, motion } from "motion/react";
import { Layers3, Plus } from "lucide-react";

import { VendorAvatar } from "@/components/admin-ui/vendor-avatar";
import { ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useRemoteModels } from "@/hooks/use-models";
import { SPRING } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { Chip } from "@/utils/agent/chips";

import {
  AGENT_ICON_BTN,
  AGENT_PICKER_HEADER,
  AGENT_PICKER_LIST,
  AGENT_PICKER_PANEL,
  AGENT_PICKER_ROW,
} from "./styles";

const KINDS = [
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
] as const;

/** 一类模型的清单；点一行插入模型 chip，不关弹层，可以连续插入多个 */
function ModelList({
  kind,
  onPick,
}: {
  kind: (typeof KINDS)[number]["value"];
  onPick: (chip: Chip) => void;
}) {
  const { options, status } = useRemoteModels(kind);
  if (status === "loading" || status === "idle")
    return <p className="text-muted-foreground px-3 py-6 text-center text-xs">加载中…</p>;
  if (options.length === 0)
    return (
      <p className="text-muted-foreground px-3 py-6 text-center text-xs">
        还没有已发布的{kind === "image" ? "图片" : "视频"}模型
      </p>
    );
  return (
    <ul className={AGENT_PICKER_LIST}>
      {options.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            onClick={() => onPick({ type: "model", id: m.id, name: m.label })}
            className={cn(AGENT_PICKER_ROW, "min-h-11")}
          >
            <VendorAvatar
              vendor={m.vendor}
              name={m.label}
              seed={m.id}
              className="size-7 rounded-lg text-xs"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium wrap-anywhere">{m.label}</span>
              {m.hint && (
                <span className="text-muted-foreground block truncate text-xs">{m.hint}</span>
              )}
            </span>
            {m.priceLabel && (
              <span className="text-credit shrink-0 text-xs font-medium tabular-nums">
                {m.priceLabel}
              </span>
            )}
            <Plus aria-hidden className="text-muted-foreground size-4 shrink-0" />
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * 插入模型：图片 / 视频分段（滑块用 layoutId），点一行就在提示词里插入模型 chip。
 * 一条消息里可以插多个，例如「角色用 A，场景用 B」。
 */
export function ModelPopover({
  onPick,
  disabled,
  menu = false,
}: {
  /** 在加号菜单内提供带文字的紧凑入口。 */
  menu?: boolean;
  onPick: (chip: Chip) => void;
  disabled?: boolean;
}) {
  const [kind, setKind] = useState<(typeof KINDS)[number]["value"]>("image");
  return (
    <Popover>
      <ChromeTooltip label="插入模型" side="top">
        <PopoverTrigger
          aria-label="插入模型"
          disabled={disabled}
          className={menu ? AGENT_PICKER_ROW : AGENT_ICON_BTN}
        >
          <Layers3 aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
          {menu && <span className="text-[13px]">插入模型</span>}
        </PopoverTrigger>
      </ChromeTooltip>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className={cn(AGENT_PICKER_PANEL, "max-h-[min(22rem,var(--available-height))]")}
      >
        <header className={cn(AGENT_PICKER_HEADER, "flex items-center justify-between gap-2")}>
          <PopoverTitle className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            <Layers3 aria-hidden className="text-muted-foreground size-4 shrink-0" />
            素材模型
          </PopoverTitle>
          <LayoutGroup id="agent-model-kind">
            <div
              role="radiogroup"
              aria-label="模型种类"
              className="bg-chrome-hover flex shrink-0 rounded-full p-0.5"
            >
              {KINDS.map((k) => (
                <button
                  key={k.value}
                  type="button"
                  role="radio"
                  aria-checked={kind === k.value}
                  onClick={() => setKind(k.value)}
                  className={cn(
                    "focus-visible:ring-node-ring/60 relative h-7 rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-2",
                    kind === k.value ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {kind === k.value && (
                    <motion.span
                      layoutId="agent-model-kind-thumb"
                      transition={SPRING}
                      className="bg-chrome-hover ring-chrome-border absolute inset-0 rounded-full ring-1"
                    />
                  )}
                  <span className="relative">{k.label}</span>
                </button>
              ))}
            </div>
          </LayoutGroup>
        </header>
        <ModelList kind={kind} onPick={onPick} />
      </PopoverContent>
    </Popover>
  );
}
