import { useRef, useState } from "react";
import { RotateCw } from "lucide-react";

import { ChromeButton } from "@/components/canvas/chrome/chrome";
import { cn } from "@/lib/utils";

/** 画布名最长多少字 */
const TITLE_MAX = 60;

/** 画布名：点一下原地变输入框，Enter / 失焦提交，Esc 放弃 */
export function CanvasTitle({
  title,
  onRename,
  readOnly,
}: {
  title: string;
  onRename?: (title: string) => Promise<boolean> | void;
  /** 只读预览：名字能看不能改 */
  readOnly?: boolean;
}) {
  // 没在编辑时显示外面给的名字；一聚焦就拿当前名字起草
  const [draft, setDraft] = useState<string | null>(null);
  const [failedTitle, setFailedTitle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const composing = useRef(false);
  const blurredDuringComposition = useRef(false);
  const editing = useRef(false);
  const shown = readOnly ? title : (draft ?? failedTitle ?? title);

  const submit = async (next: string) => {
    if (!onRename || readOnly || pending.current) return;
    pending.current = true;
    setSaving(true);
    setFailedTitle(null);
    try {
      if ((await onRename(next)) === false) setFailedTitle(next);
    } catch {
      setFailedTitle(next);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const commit = (value: string) => {
    if (!editing.current) return;
    editing.current = false;
    const next = value.trim().slice(0, TITLE_MAX);
    setDraft(null);
    if (next && next !== title) void submit(next);
    else setFailedTitle(null);
  };

  return (
    <>
      <span className="relative grid min-w-0">
        {/* 隐形的同文本撑出宽度，输入框跟着字数变宽 */}
        <span className="invisible col-start-1 row-start-1 max-w-[28ch] truncate px-2 text-[13px] font-semibold whitespace-pre">
          {shown || " "}
        </span>
        <input
          value={shown}
          maxLength={TITLE_MAX}
          aria-label="画布名称"
          spellCheck={false}
          readOnly={readOnly || saving}
          aria-busy={saving}
          className={cn(
            "col-start-1 row-start-1 h-8 w-full min-w-[4ch] truncate rounded-lg bg-transparent px-2 text-[13px] font-semibold outline-none",
            "hover:bg-chrome-hover focus:bg-chrome-hover transition-colors",
            readOnly && "hover:bg-transparent focus:bg-transparent cursor-default",
          )}
          onFocus={(event) => {
            if (readOnly || pending.current) {
              event.currentTarget.blur();
              return;
            }
            editing.current = true;
            blurredDuringComposition.current = false;
            setDraft(failedTitle ?? title);
            event.currentTarget.select();
          }}
          onChange={(event) => {
            if (editing.current) setDraft(event.target.value);
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            if (blurredDuringComposition.current) {
              blurredDuringComposition.current = false;
              commit(event.currentTarget.value);
            }
          }}
          onBlur={(event) => {
            if (composing.current) blurredDuringComposition.current = true;
            else commit(event.currentTarget.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || composing.current) return;
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              editing.current = false;
              setDraft(null);
              setFailedTitle(null);
              event.currentTarget.blur();
            }
          }}
        />
      </span>
      {!readOnly && failedTitle && (
        <ChromeButton
          aria-label="重试改名"
          title="改名失败，点击重试"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void submit(failedTitle)}
        >
          <RotateCw />
        </ChromeButton>
      )}
    </>
  );
}
