import { useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { ArrowDownToLine, Copy } from "lucide-react";
import { toast } from "sonner";
import { TAP } from "@/lib/motion";
import { useDirectorStore } from "@/store/director";
import { copyToClipboard } from "@/utils/admin/clipboard";
import { SCENE_EXAMPLES } from "@/utils/director/starter-scenes";

/** 只为当前导演台准备文字，不写场景、场景备注或会话。 */
export function DirectorStarters({
  onFill,
  onClose,
}: {
  onFill?: (text: string) => boolean;
  onClose?: () => void;
}) {
  const [index, setIndex] = useState(0);
  const reduce = useReducedMotion();
  const readOnly = useDirectorStore((s) => !!s.readOnlyReason || !s.scene);
  if (readOnly) return null;
  const [, prompt] = SCENE_EXAMPLES[index];
  return (
    <section
      data-director-overlay
      aria-label="场景灵感"
      className="border-border mt-3 border-t pt-3"
    >
      <h3 className="text-foreground text-xs font-medium">场景灵感</h3>
      <p className="text-muted-foreground mt-1 text-xs leading-5">
        先说地点和人物动作，再描述想拍的镜头。
      </p>
      <div role="group" aria-label="选择场景示例" className="mt-2 flex flex-wrap gap-1">
        {SCENE_EXAMPLES.map(([label], i) => (
          <motion.button
            key={label}
            type="button"
            aria-label={label}
            aria-pressed={i === index}
            whileTap={reduce ? undefined : TAP}
            onClick={() => setIndex(i)}
            className="text-muted-foreground hover:bg-muted focus-visible:ring-ring aria-pressed:bg-secondary aria-pressed:text-secondary-foreground min-h-7 flex-1 rounded-md px-1 text-[11px] whitespace-nowrap outline-none focus-visible:ring-2"
          >
            {label}
          </motion.button>
        ))}
      </div>
      <div className="bg-muted/50 mt-1.5 rounded-xl p-2.5">
        <p aria-live="polite" className="text-foreground cursor-text text-xs leading-5 select-text">
          {prompt}
        </p>
        <PromptActions prompt={prompt} onFill={onFill} onClose={onClose} />
      </div>
    </section>
  );
}

/** 提示词仅填入草稿。没有输入框或草稿过长时保留复制入口，不替用户改写剪贴板。 */
export function PromptActions({
  prompt,
  onFill,
  onClose,
}: {
  prompt: string;
  onFill?: (text: string) => boolean;
  onClose?: () => void;
}) {
  const [rejected, setRejected] = useState<string>();
  const tap = useReducedMotion() ? undefined : TAP;
  const text = prompt.trim();
  const fill = () => {
    if (!text || !onFill) return;
    if (!onFill(text)) {
      setRejected(text);
      return;
    }
    setRejected(undefined);
    onClose?.();
  };
  const copy = async () => {
    if (await copyToClipboard(text)) toast.success("提示词已复制");
    else toast.error("复制失败，请选中示例文字手动复制");
  };
  const button =
    "border-border bg-background enabled:hover:bg-chrome-hover text-foreground focus-visible:ring-ring inline-flex min-h-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs outline-none focus-visible:ring-2 disabled:opacity-50";
  return (
    <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
      {onFill && rejected !== text && (
        <span className="text-muted-foreground mr-auto text-[11px]">填入后可编辑</span>
      )}
      {(!onFill || rejected === text) && (
        <motion.button
          type="button"
          onClick={() => void copy()}
          disabled={!text}
          aria-label="复制提示词"
          whileTap={tap}
          className={button}
        >
          <Copy aria-hidden className="size-3.5" />
          复制提示词
        </motion.button>
      )}
      {onFill && (
        <motion.button
          type="button"
          onClick={fill}
          disabled={!text}
          aria-label="填入小镜"
          whileTap={tap}
          className={button}
        >
          <ArrowDownToLine aria-hidden className="size-3.5" />
          填入小镜
        </motion.button>
      )}
    </div>
  );
}
