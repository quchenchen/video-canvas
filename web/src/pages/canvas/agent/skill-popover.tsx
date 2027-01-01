import { useState } from "react";
import { Plus, Search, Workflow } from "lucide-react";

import { ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Chip } from "@/utils/agent/chips";
import { filterSkills } from "@/utils/agent/skills";

import {
  AGENT_ICON_BTN,
  AGENT_PICKER_HEADER,
  AGENT_PICKER_LIST,
  AGENT_PICKER_PANEL,
  AGENT_PICKER_ROW,
} from "./styles";
import { useSkillCatalog } from "./use-skill-catalog";

/** 搜索已启用的技能，选中后插入引用并关闭弹层。 */
export function SkillPopover({
  onPick,
  disabled,
  menu = false,
}: {
  /** 在加号菜单内提供带文字的紧凑入口。 */
  menu?: boolean;
  onPick: (chip: Chip) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { skills: catalog, status, reload } = useSkillCatalog(open);
  const skills = filterSkills(catalog, query);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ChromeTooltip label="插入技能" side="top">
        <PopoverTrigger
          aria-label="插入技能"
          disabled={disabled}
          className={menu ? AGENT_PICKER_ROW : AGENT_ICON_BTN}
        >
          <Workflow aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
          {menu && <span className="text-[13px]">插入技能</span>}
        </PopoverTrigger>
      </ChromeTooltip>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className={cn(AGENT_PICKER_PANEL, "max-h-[min(24rem,var(--available-height))]")}
      >
        <header className={cn(AGENT_PICKER_HEADER, "grid gap-2.5")}>
          <PopoverTitle className="flex items-center gap-2 text-sm font-semibold">
            <Workflow aria-hidden className="text-muted-foreground size-4 shrink-0" />
            技能
          </PopoverTitle>
          <div className="relative shrink-0">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索技能"
              aria-label="搜索技能"
              className="bg-chrome-hover border-chrome-border h-8 rounded-full pl-8 text-xs"
            />
          </div>
        </header>
        {status === "loading" ? (
          <div
            className="flex flex-col gap-1.5 px-2.5 py-2"
            aria-busy="true"
            aria-label="正在加载技能"
          >
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-48" />
            <Skeleton className="mt-1 h-4 w-20" />
            <Skeleton className="h-3 w-40" />
          </div>
        ) : status === "error" ? (
          <p className="text-muted-foreground px-3 py-6 text-center text-xs">
            技能加载失败，
            <button
              type="button"
              onClick={() => void reload()}
              className="text-foreground focus-visible:ring-node-ring/60 rounded underline underline-offset-2 outline-none focus-visible:ring-2"
            >
              重试
            </button>
          </p>
        ) : skills.length === 0 ? (
          <p className="text-muted-foreground px-3 py-6 text-center text-xs">
            {catalog.length === 0 ? "还没有启用的技能" : "没有找到匹配的技能"}
          </p>
        ) : (
          <ul className={AGENT_PICKER_LIST}>
            {skills.map((s) => (
              <li key={s.name}>
                <button
                  type="button"
                  onClick={() => {
                    onPick({ type: "skill", id: s.name, name: s.title });
                    setOpen(false);
                    setQuery("");
                  }}
                  className={cn(AGENT_PICKER_ROW, "min-h-14")}
                  title={s.description || undefined}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium wrap-anywhere">{s.title}</span>
                    {s.description && (
                      <span className="text-muted-foreground line-clamp-2 text-xs leading-snug wrap-anywhere">
                        {s.description}
                      </span>
                    )}
                  </span>
                  <Plus aria-hidden className="text-muted-foreground size-4 shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
