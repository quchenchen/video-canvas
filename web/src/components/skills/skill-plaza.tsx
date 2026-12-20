import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Segmented } from "@/components/home/segmented";
import { ASSISTANT_NAME } from "@/constants/agent";
import { cn } from "@/lib/utils";
import { DURATION, EASE_OUT, TAP, TAP_CARD } from "@/lib/motion";
import { SKILL_GROUPS } from "@/utils/agent/skills";
import {
  CASTING,
  entryPath,
  filterEntries,
  kindLabels,
  type CatalogKind,
  type Entry,
} from "./catalog";
import { SkillArt, SkillMeta } from "./skill-art";

const typeOptions = (Object.keys(kindLabels) as CatalogKind[]).map((value) => ({
  value,
  label: kindLabels[value],
}));
const featureCopy = [
  {
    id: CASTING,
    title: "从一句人物设定到角色三视图",
    description:
      "给守塔人一条朱红围巾、一串铜钥匙。先在小镜里定下造型和声线，再决定要不要出图或建立角色卡。",
  },
  {
    id: "cinematic-shot-designer",
    title: "雨夜站台，如何拍出不舍？",
    description: "从车门合拢前的六秒开始，用远景、中景和手部特写写一份可拍的分镜。",
  },
  {
    id: "forest-product",
    title: "把雨后的森林装进一瓶香水",
    description: "用一张商品图复现柔和侧逆光、潮湿苔石与玻璃折射，带入模板后可以修改每个细节。",
  },
  {
    id: "director",
    title: "从剧本搭起第一张制作画布",
    description: "先读剧本和已有素材，再安排角色、场景、镜头和参考连线。开始前由你选择画布。",
  },
];
type Actions = {
  detail: (item: Entry) => void;
  use: (item: Entry, example?: boolean) => void;
  disabled: (item: Entry) => boolean;
  label: (item: Entry) => string;
};
type ShelfProps = Actions & { entries: Entry[]; loading: boolean };
const focus = "focus-visible:ring-ring/60 rounded-xl outline-none focus-visible:ring-3";
function Showcase({ entries, detail, use, disabled, label }: ShelfProps) {
  const [page, setPage] = useState(0);
  const slides = featureCopy.flatMap((feature) => {
    const item = entries.find(
      (s) => s.id === feature.id && (!s.skill || s.skill.source === "builtin"),
    );
    return item ? [{ item, ...feature }] : [];
  });
  const count = slides.length;
  if (!count) return null;
  const { item, title, description } = slides[page % count];
  return (
    <section
      aria-label="创作示范"
      className="bg-card ring-border my-6 grid items-center overflow-hidden rounded-[18px] ring-1 @3xl:grid-cols-[1fr_1.43fr]"
    >
      <div className="order-2 flex flex-col items-start gap-3 p-5 @3xl:order-1 @3xl:gap-4 @3xl:p-7 @5xl:p-9">
        <SkillMeta item={item} />
        <h2 className="text-[22px] leading-[1.35] font-semibold tracking-tight text-balance @5xl:text-[30px]">
          {title}
        </h2>
        <p className="text-foreground/70 max-w-[30em] text-sm leading-relaxed">{description}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Button
            size="lg"
            data-testid="feature-use"
            disabled={disabled(item)}
            onClick={() => use(item, !!item.skill)}
          >
            {item.kind === "skill" ? "用这个示例" : label(item)}
            <ArrowRight />
          </Button>
          <Button variant="ghost" onClick={() => detail(item)}>
            查看拆解
            <ChevronRight />
          </Button>
        </div>
      </div>
      <div className="relative order-1 @3xl:order-2">
        <motion.button
          key={item.id}
          type="button"
          className={cn(focus, "block w-full cursor-pointer text-left [&>span]:rounded-none")}
          aria-label={"查看示例 " + title}
          onClick={() => detail(item)}
          initial={{ opacity: 0.6 }}
          animate={{ opacity: 1 }}
          transition={{ duration: DURATION.base, ease: EASE_OUT }}
        >
          <SkillArt item={item} large />
        </motion.button>
        {count > 1 && (
          <div className="bg-cover-scrim text-cover-foreground absolute right-3 bottom-3 flex items-center gap-1 rounded-full px-1 py-0.5 text-xs tabular-nums">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="上一个示范"
              className="rounded-full"
              onClick={() => setPage((page + count - 1) % count)}
            >
              <ChevronLeft />
            </Button>
            {(page % count) + 1} / {count}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="下一个示范"
              className="rounded-full"
              onClick={() => setPage((page + 1) % count)}
            >
              <ChevronRight />
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
const grid = "grid grid-cols-1 gap-x-6 gap-y-8 @xl:grid-cols-2 @4xl:grid-cols-3";

/** 广场是路由页面。筛选条件留在查询串，详情返回和浏览器后退都能恢复。 */
export function SkillPlaza(props: ShelfProps) {
  const { entries, loading, detail, use, disabled, label } = props;
  const [params, setParams] = useSearchParams();
  const search = useRef<HTMLInputElement>(null);
  const q = params.get("q") ?? "";
  const kind = typeOptions.find((o) => o.value === params.get("type"))?.value ?? "all";
  const group = SKILL_GROUPS.find((g) => g.id === params.get("group"))?.id ?? "all";
  const items = filterEntries(entries, q, kind, group);
  function change(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (!value || (key !== "q" && value === "all")) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true, preventScrollReset: true });
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.key !== "/"
      )
        return;
      if ((event.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable]"))
        return;
      event.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight md:text-[34px]">
          技能广场
        </h1>
        <div className="relative w-full @xl:w-80">
          <Search
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2"
          />
          <Input
            ref={search}
            type="text"
            value={q}
            aria-label="搜索技能"
            placeholder="搜索技能、场景或 /命令"
            onChange={(e) => change("q", e.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Escape") change("q", "");
              if (event.key === "Enter" && items.length === 1) detail(items[0]);
            }}
            className="bg-chrome h-10 rounded-full px-10 text-sm"
          />
          {q ? (
            <Button
              size="icon-sm"
              variant="ghost"
              className="absolute top-1 right-1 rounded-full"
              aria-label="清除搜索"
              onClick={() => {
                change("q", "");
                search.current?.focus();
              }}
            >
              <X />
            </Button>
          ) : (
            <kbd className="text-muted-foreground bg-background absolute top-2 right-3 rounded-md border px-1.5 text-xs leading-5">
              /
            </kbd>
          )}
        </div>
      </div>
      {!loading && !q.trim() && kind === "all" && group === "all" && <Showcase {...props} />}
      <div className="my-5 flex flex-wrap items-center justify-between gap-2">
        <div className="max-w-full overflow-x-auto p-1">
          <Segmented
            variant="pill"
            className="w-max [&>button]:flex-none [&>button]:px-4"
            label="内容类型"
            value={kind}
            options={typeOptions}
            onChange={(v) => change("type", v)}
          />
        </div>
        <select
          aria-label="使用场景"
          className="text-foreground/75 hover:bg-chrome-hover focus-visible:ring-ring/60 cursor-pointer rounded-full px-3 py-2 text-sm outline-none focus-visible:ring-2"
          value={group}
          onChange={(e) => change("group", e.target.value)}
        >
          {SKILL_GROUPS.map((g) => (
            <option key={g.id} value={g.id}>
              {g.id === "all" ? "全部场景" : g.label}
            </option>
          ))}
        </select>
      </div>
      {loading ? (
        <div className={grid} aria-label="正在加载技能" aria-busy>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="aspect-video rounded-xl motion-reduce:animate-none" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="text-muted-foreground flex flex-col items-center gap-4 py-20 text-sm">
          <Search />
          <p>没有找到匹配的内容</p>
          <Button variant="outline" onClick={() => setParams({}, { replace: true })}>
            清除筛选
          </Button>
        </div>
      ) : (
        <ul className={grid}>
          {items.map((s) => (
            <li
              key={entryPath(s)}
              data-testid={"skill-card-" + s.id}
              className="flex min-w-0 flex-col"
            >
              <motion.button
                className={cn(focus, "group/cover cursor-pointer")}
                type="button"
                aria-label={"查看" + s.title + "用法"}
                data-detail={s.id}
                onClick={() => detail(s)}
                whileTap={TAP_CARD}
              >
                <SkillArt item={s} />
              </motion.button>
              <div className="mt-3 mb-1 flex items-center justify-between gap-2">
                <h2 className="min-w-0">
                  <motion.button
                    type="button"
                    title={s.title}
                    className="focus-visible:ring-ring/60 block max-w-full cursor-pointer truncate rounded text-left text-base font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                    onClick={() => detail(s)}
                    whileTap={TAP}
                  >
                    {s.short}
                  </motion.button>
                </h2>
                <Button
                  data-use={s.id}
                  aria-label={label(s) + s.title}
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={disabled(s)}
                  onClick={() => use(s)}
                >
                  {label(s)}
                  <ArrowUpRight className="size-3.5" />
                </Button>
              </div>
              <p className="text-foreground/70 mb-2 line-clamp-2 text-[13px] leading-relaxed">
                {s.hook}
              </p>
              <div className="mt-auto">
                <SkillMeta item={s} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <footer className="mt-12 flex justify-center">
        <Link
          to="/assistant"
          className="text-muted-foreground hover:text-foreground rounded-lg px-3 py-2 text-sm focus-visible:ring-2"
        >
          打开{ASSISTANT_NAME}
        </Link>
      </footer>
    </>
  );
}
