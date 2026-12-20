import { useState } from "react";
import { ChevronDown, Sparkles } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { TAP } from "@/lib/motion";
import { SCENE_PROMPT_LIMIT } from "@/utils/director/starter-scenes";
import { PromptActions } from "./director-starters";

/** 同一条白模描述用于资产面板和底部的小镜示例。 */
export const CUSTOM_SCULTA_PROMPT =
  "用 Sculta 在人物后方做一座尖拱门，两根圆柱撑起拱顶，门前加三级台阶。保留现有布景和机位。";

/** 可先改写再交给小镜。建模由当前导演台对话处理，预设构建接口不接收自由文本。 */
export function ScultaPrompt({
  draft,
  onEdit,
  onFill,
  onClose,
}: {
  draft?: string;
  onEdit: (text: string) => void;
  onFill?: (text: string) => boolean;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(draft !== undefined);
  const prompt = draft ?? CUSTOM_SCULTA_PROMPT;
  const reduce = useReducedMotion();
  return (
    <div className="bg-muted/50 rounded-xl">
      <motion.button
        type="button"
        aria-expanded={open}
        whileTap={reduce ? undefined : TAP}
        className="focus-visible:ring-ring hover:bg-chrome-hover flex min-h-9 w-full items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium outline-none focus-visible:ring-2"
        onClick={() => setOpen(!open)}
      >
        <Sparkles aria-hidden className="size-3.5" />
        用小镜自定义
        <ChevronDown
          aria-hidden
          className={open ? "ml-auto size-3.5 rotate-180" : "ml-auto size-3.5"}
        />
      </motion.button>
      {open && (
        <div className="px-2.5 pb-2.5">
          <p className="text-muted-foreground mb-1.5 text-xs leading-5">
            描述你想要的造型和位置。小镜可以用基础几何体搭建道具和布景。
          </p>
          <textarea
            aria-label="自定义白模描述"
            rows={4}
            maxLength={SCENE_PROMPT_LIMIT}
            className="bg-background border-border focus-visible:ring-ring placeholder:text-muted-foreground block w-full resize-y rounded-lg border p-2 text-xs leading-5 outline-none focus-visible:ring-2"
            value={prompt}
            onChange={(event) => onEdit(event.target.value)}
            placeholder="例如，用 Sculta 做一个双层圆形展台…"
          />
          <PromptActions prompt={prompt} onFill={onFill} onClose={onClose} />
        </div>
      )}
    </div>
  );
}
