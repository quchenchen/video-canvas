import { Clapperboard, Film, Image, Layers, Sparkles } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { DURATION, EASE_OUT_CSS, ms } from "@/lib/motion";
import { STAGE, kindLabels, type Entry } from "./catalog";

const kindIcons = { image: Image, workflow: Layers, skill: Sparkles, video: Film };
export function SkillMeta({ item }: { item: Entry }) {
  const Kind = kindIcons[item.kind];
  const label = item.skill
    ? (item.groups[0] ?? (item.skill.source === "imported" ? "团队" : "内置"))
    : item.mode;
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
      <Kind className="size-3.5" aria-hidden />
      {item.scene === STAGE ? "3D 导演台" : kindLabels[item.kind]}
      <span aria-hidden>·</span>
      {label}
    </span>
  );
}

/** 图集按 3 × 3 分区。浏览器只下载两张压缩图，角色详情另用独立大图。 */
export function SkillArt({ item, large = false }: { item: Entry; large?: boolean }) {
  const { cover } = item;
  const hero = large && cover === 17;
  const asset = hero ? "hero" : cover === undefined ? null : cover < 9 ? "atlas1" : "atlas2";
  const [failed, setFailed] = useState<string | null>(null);
  const offset = (cover ?? 0) % 9;
  return (
    <span
      className={cn(
        "bg-muted relative block aspect-video w-full overflow-hidden rounded-[14px]",
        large && "rounded-2xl",
      )}
    >
      {!asset || failed === asset ? (
        <span className="text-muted-foreground absolute inset-0 grid content-center justify-items-center gap-2 p-4 text-center text-sm">
          <Clapperboard aria-hidden className="size-8" />
          {item.short}
        </span>
      ) : (
        <span
          className={cn(
            "absolute inset-0",
            !large &&
              "transition-transform group-hover/cover:scale-[1.035] motion-reduce:transition-none motion-reduce:group-hover/cover:scale-100",
          )}
          style={{ transitionDuration: ms(DURATION.slow), transitionTimingFunction: EASE_OUT_CSS }}
        >
          <img
            src={"/skills/" + asset + ".webp"}
            alt=""
            loading={large ? "eager" : "lazy"}
            decoding="async"
            onError={() => setFailed(asset)}
            className="pointer-events-none absolute max-w-none select-none"
            style={
              hero
                ? { width: "100%", height: "100%", objectFit: "cover" }
                : {
                    width: "306%",
                    height: "306%",
                    left: -(offset % 3) * 102 - 1 + "%",
                    top: -Math.floor(offset / 3) * 102 - 1 + "%",
                  }
            }
          />
        </span>
      )}
    </span>
  );
}
