import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import type { ConfigListItem } from "@/api/admin/ai/type.d";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * 一把渠道 Key 的「可用模型」：空数组 = 所有模型都能用，非空 = 只有这些模型能轮到这把 Key。
 *
 * 权限由申请资格决定（如企业 Key 没有某个模型的权限），所以归属写在 Key 上，
 * 不在每个模型下重复列一遍渠道的全部 Key。只列这个渠道下的模型：跨渠道选模型没有意义。
 * 每次勾选立刻保存（super_admin 专用接口），失败时全局 toast 已弹，父级保持原视图。
 */
export function KeyModelScope({
  channelKey,
  allowed,
  models,
  busy,
  onSave,
}: {
  channelKey: string;
  allowed: string[];
  models: ConfigListItem[];
  busy: boolean;
  onSave: (keys: string[]) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const scoped = models.filter((model) => model.channel === channelKey);
  const summary = allowed.length === 0 ? "所有模型" : `指定 ${allowed.length} 个模型`;

  const toggle = (modelKey: string, checked: boolean) => {
    const next = checked ? [...allowed, modelKey] : allowed.filter((key) => key !== modelKey);
    onSave(next);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={`设置这把 Key 的可用模型，当前${summary}`}
        aria-expanded={expanded}
        className="h-6 px-1.5 text-xs"
        onClick={() => setExpanded((value) => !value)}
      >
        可用模型：{summary}
        {expanded ? <ChevronUp /> : <ChevronDown />}
      </Button>
      {expanded && (
        <div className="border-border bg-muted/30 flex flex-col gap-1.5 rounded-md border px-3 py-2">
          <div className="text-muted-foreground text-xs">
            不勾 = 所有模型都能用（包括没有权限的模型，只在确认通用时才这么做）
          </div>
          {scoped.length === 0 ? (
            <div className="text-muted-foreground text-xs">这个渠道下还没有模型。</div>
          ) : (
            scoped.map((model) => {
              const id = `key-model-${channelKey}-${model.key}`;
              return (
                <div key={model.key} className="flex items-center gap-2 text-xs">
                  <Checkbox
                    id={id}
                    checked={allowed.includes(model.key)}
                    disabled={busy}
                    onCheckedChange={(next) => toggle(model.key, next === true)}
                  />
                  <label htmlFor={id} className="flex min-w-0 cursor-pointer items-center gap-2">
                    <span className="truncate">{model.label || model.name || model.key}</span>
                    <span className="text-muted-foreground truncate font-mono text-[11px]">
                      {model.key}
                    </span>
                  </label>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
