import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import { listChannelKeys } from "@/api/admin/ai";
import type { ChannelKeyView } from "@/api/admin/ai/type.d";
import { Notice } from "@/components/admin-ui/notice";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { readModelKeySlots, withModelKeySlots } from "@/utils/admin/model-key-slots";

/**
 * 模型身份页里的「API Key 轮转」区块：挑这个模型在所属渠道下能用哪几把 Key。
 *
 * 一个都不勾 = 空白名单 = 用渠道全部启用的 Key（旧行为）；勾了就只在这些槽位里轮转。
 * 用途：同一个渠道下不同 Key 分组能用的模型不一样（例如企业 Key 没有某模型的权限），
 * 不能把没权限的 Key 轮给这个模型。
 *
 * Key 列表接口是 super_admin 专用：读不到时给出提示，不阻塞模型其它字段的编辑。
 */
export function ModelKeySlots({
  body,
  channel,
  onChange,
}: {
  body: Record<string, unknown>;
  channel: string;
  onChange: (mutate: (current: Record<string, unknown>) => Record<string, unknown> | null) => void;
}) {
  // 单个 state 记下结果属于哪个渠道：切渠道时渲染期就能判成“加载中”，不必在 effect 里同步重置。
  const [state, setState] = useState<{
    channel: string;
    keys: ChannelKeyView[];
    failed: boolean;
  }>({ channel: "", keys: [], failed: false });
  const selected = readModelKeySlots(body);

  useEffect(() => {
    if (!channel) return;
    let alive = true;
    void listChannelKeys(channel)
      .then((list) => {
        if (alive) setState({ channel, keys: list.filter((item) => item.enabled), failed: false });
      })
      .catch(() => {
        if (alive) setState({ channel, keys: [], failed: true });
      });
    return () => {
      alive = false;
    };
  }, [channel]);

  const current = state.channel === channel ? state : null;
  const keys = current?.keys ?? null;
  const failed = current?.failed ?? false;

  const toggle = (slot: number, checked: boolean) => {
    const next = checked ? [...selected, slot] : selected.filter((s) => s !== slot);
    onChange((current) => withModelKeySlots(current, next));
  };

  if (!channel || (!failed && keys?.length === 0)) return null;

  return (
    <div id="model-key-slots" data-slot="model-key-slots" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">API Key 轮转</span>
        <span className="text-muted-foreground text-xs">
          一个都不勾 = 用渠道全部启用的 Key；勾了就只在这些 Key 之间轮转
        </span>
      </div>
      {failed ? (
        <Notice tone="warning" title="无法读取渠道 Key">
          只有超级管理员能查看渠道的 Key 槽位。请让 super_admin 设置，或直接用 JSON 视图填
          channels[0].key_slots。
        </Notice>
      ) : keys === null ? (
        <div className="text-muted-foreground flex items-center gap-2 text-xs">
          <Loader2 className="size-3.5 animate-spin" />
          正在读取渠道 Key…
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {keys.map((item) => {
            const on = selected.includes(item.slot);
            return (
              <li
                key={item.slot}
                className={cn(
                  "flex items-center gap-3 rounded-md border px-3 py-2 text-xs",
                  on && "bg-accent/40",
                )}
              >
                <Switch
                  aria-label={on ? `不使用第 ${item.slot} 把 Key` : `使用第 ${item.slot} 把 Key`}
                  checked={on}
                  onCheckedChange={(checked) => toggle(item.slot, checked)}
                />
                <span className="text-muted-foreground font-mono">#{item.slot}</span>
                <span className="font-mono">••••{item.hint || "????"}</span>
                {item.remark && (
                  <span className="text-muted-foreground max-w-48 truncate">{item.remark}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
