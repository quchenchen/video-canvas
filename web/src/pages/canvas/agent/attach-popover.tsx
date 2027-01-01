import { useTranslation } from "react-i18next";
import { useRef, useState, type ReactNode } from "react";
import { FileText, Image as ImageIcon, Plus } from "lucide-react";
import { toast } from "sonner";

import { ChromeTooltip } from "@/components/canvas/chrome/chrome";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { MAX_ATTACH_IMAGES, pickImageFiles } from "@/utils/agent/image-files";

import { AGENT_ICON_BTN, AGENT_POP } from "./styles";

/**
 * ＋ 附件：
 * - 上传故事或剧本（.txt / .md）：上传成素材，作为文件卡片附件跟着消息发给 Agent，不往输入框里塞字
 * - 上传图片：加到附件托盘，随消息交给 Agent
 */
export function AttachPopover({
  onAttachDocuments,
  onAttachImages,
  disabled,
  actions,
  allowUploads = true,
  hasDraft = false,
}: {
  /** 画布额外工具只在打开加号后挂载。 */
  actions?: (close: () => void) => ReactNode;
  /** 等待用户决定时仅支持文字。 */
  allowUploads?: boolean;
  /** 有下轮草稿时用小圆点提示。 */
  hasDraft?: boolean;
  /** 有文档回调时显示附件菜单，否则直接打开图片选择器。 */
  onAttachDocuments?: (files: File[]) => void;
  /** 将选好的图片放进附件托盘。 */
  onAttachImages: (files: File[]) => void | Promise<unknown>;
  disabled?: boolean;
}) {
  const { t } = useTranslation("agent");
  const [open, setOpen] = useState(false);
  const story = useRef<HTMLInputElement>(null);
  const image = useRef<HTMLInputElement>(null);
  const triggerClass = cn(AGENT_ICON_BTN, "size-8 [&_svg]:size-[17px]");
  const imagePicker = (
    <input
      ref={image}
      type="file"
      accept="image/*"
      multiple
      className="sr-only"
      tabIndex={-1}
      aria-hidden
      onChange={(e) => {
        const { images, clipped } = pickImageFiles(e.target.files);
        e.target.value = "";
        setOpen(false);
        if (clipped > 0)
          toast.info(`一次最多附 ${MAX_ATTACH_IMAGES} 张图，多出的 ${clipped} 张没放进来`);
        if (images.length) void onAttachImages(images);
      }}
    />
  );

  if (!onAttachDocuments && !actions) {
    return (
      <>
        <ChromeTooltip label="添加图片" side="top">
          <button
            type="button"
            aria-label="添加图片"
            disabled={disabled}
            className={triggerClass}
            onClick={() => image.current?.click()}
          >
            <Plus className="size-4" />
          </button>
        </ChromeTooltip>
        {imagePicker}
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <ChromeTooltip label={actions ? t("compose.more") : "添加附件"} side="top">
        <PopoverTrigger
          aria-label="添加附件"
          disabled={disabled}
          className={cn(triggerClass, "relative", actions && "rounded-full [&_svg]:size-5")}
        >
          <Plus className="size-4" />
          {hasDraft && (
            <span
              aria-hidden
              className="bg-credit absolute top-0.5 right-0.5 size-1.5 rounded-full"
            />
          )}
        </PopoverTrigger>
      </ChromeTooltip>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        className={cn(
          AGENT_POP,
          "agent-scroll max-h-[var(--available-height)] w-[min(250px,calc(100vw-24px))] origin-bottom-left gap-0.5 p-1.5",
          actions && "w-[min(215px,calc(100vw-24px))]",
        )}
      >
        {allowUploads && (
          <>
            <button
              type="button"
              onClick={() => image.current?.click()}
              className="hover:bg-chrome-hover focus-visible:ring-node-ring/60 flex items-start gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] outline-none focus-visible:ring-2"
            >
              <ImageIcon className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0">
                <span className="block">上传图片</span>
                {!actions && (
                  <span className="text-muted-foreground block text-xs leading-snug">
                    也可以直接粘贴或拖进输入框
                  </span>
                )}
              </span>
            </button>
            {onAttachDocuments && (
              <>
                <button
                  type="button"
                  onClick={() => story.current?.click()}
                  className="hover:bg-chrome-hover focus-visible:ring-node-ring/60 flex items-start gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] outline-none focus-visible:ring-2"
                >
                  <FileText className="mt-0.5 size-4 shrink-0" />
                  <span className="min-w-0">
                    <span className="block">上传故事或剧本</span>
                    {!actions && (
                      <span className="text-muted-foreground block text-xs leading-snug">
                        选一个 .txt 或 .md 文件，作为附件发给 Agent
                      </span>
                    )}
                  </span>
                </button>
                <input
                  ref={story}
                  type="file"
                  accept=".txt,.md,.markdown,text/plain,text/markdown"
                  multiple
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    setOpen(false);
                    if (picked.length) onAttachDocuments(picked);
                  }}
                />
              </>
            )}
            {imagePicker}
          </>
        )}
        {actions?.(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}
