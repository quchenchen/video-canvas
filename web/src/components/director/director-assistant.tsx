import { Activity, useEffect, useImperativeHandle, useRef, useState } from "react";
import { toast } from "sonner";
import {
  SCENE_EXAMPLES,
  SCENE_PROMPT_LIMIT,
  mergeScenePrompt,
} from "@/utils/director/starter-scenes";
import { motion, useReducedMotion } from "motion/react";
import { ArrowUp, ChevronsUpDown, LoaderCircle, MessagesSquare, Sparkles } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { getScultaStatus } from "@/api/sculta";
import { ASSISTANT_NAME } from "@/constants/agent";
import { DURATION, EASE_OUT, TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDirectorStore } from "@/store/director";
import { HEADER_HEIGHT } from "@/utils/director/layout";
import { CUSTOM_SCULTA_PROMPT } from "./sculta-prompt";
import type { DirectorAgent } from "./use-director-agent";

const FOCUS = "focus-visible:ring-ring outline-none focus-visible:ring-2";

export function DirectorAgentButton({ agent }: { agent: DirectorAgent }) {
  if (!agent.visible) return null;
  const { ctl } = agent.host!;
  const { bindTrigger } = agent;
  const name = (agent.open ? "收起" : "打开") + ASSISTANT_NAME;
  return (
    <motion.button
      ref={bindTrigger}
      type="button"
      aria-label={name}
      aria-expanded={agent.open}
      title={agent.unavailable ?? name + "（⌘ / Ctrl + /）"}
      data-director-overlay
      onClick={agent.toggle}
      whileTap={TAP}
      className={cn(
        FOCUS,
        "border-chrome-border bg-chrome hover:bg-chrome-hover relative inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium max-[520px]:px-2",
        agent.open && "bg-primary text-primary-foreground hover:bg-primary/90",
        agent.unavailable && "text-muted-foreground",
      )}
    >
      {ctl.busy && !ctl.pending ? (
        <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
      ) : (
        <Sparkles className="size-4" />
      )}
      <span className="max-[330px]:sr-only">{ASSISTANT_NAME}</span>
      {ctl.pending && (
        <span
          className="bg-status-running absolute top-0 right-0 size-2 rounded-full"
          aria-label="等待确认"
        />
      )}
    </motion.button>
  );
}

const PRESET_SCULTA_PROMPT =
  "先读取当前导演台，用 Sculta 生成一个拱门放在人物后方。保留现有布景和机位，若服务不可用，先告诉我。";
const CAMERA_EXAMPLES = [
  ["运镜设计", "保留现有人物和道具，从全景缓慢推近主体，安排起止机位。"],
  ["黄昏布光", "保留原构图，调整为暖金色的黄昏侧光，降低环境光。"],
] as const;

/** 仅打开示例菜单时读取能力。旧版服务提供预设示例，检测失败不妨碍其余示例使用。 */
function useScultaExample(open: boolean) {
  const [example, setExample] = useState<[string, string] | null>(null);
  const sessionId = useDirectorStore((s) => s.sessionId);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void getScultaStatus(controller.signal)
      .then((status) => {
        if (controller.signal.aborted || !status.available) return;
        setExample(
          status.customAvailable === true
            ? ["自定义白模", CUSTOM_SCULTA_PROMPT]
            : ["Sculta 白模", PRESET_SCULTA_PROMPT],
        );
      })
      .catch(() => {
        /* 其他示例及直接输入始终可用。 */
      });
    return () => controller.abort();
  }, [open, sessionId]);
  return { example, clear: () => setExample(null) };
}

/** 快捷输入与场景备注分离。填入示例和读取备注都需要用户主动发送。 */
export function DirectorPromptBar({ agent, visible }: { agent: DirectorAgent; visible: boolean }) {
  const [draft, setDraft] = useState("");
  const [examples, setExamples] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const sculta = useScultaExample(examples);
  const choices = [
    ...SCENE_EXAMPLES,
    ...(sculta.example ? [sculta.example] : []),
    ...CAMERA_EXAMPLES,
  ];
  const note = useDirectorStore((s) => s.extras.scenePrompt?.trim());
  const ctl = agent.host?.ctl;
  const insert = (text: string) => {
    // 从原样的示例切换时替换整句。用户已经改写的白模描述与未发送的草稿都要保留。
    const example =
      draft === CUSTOM_SCULTA_PROMPT ||
      draft === PRESET_SCULTA_PROMPT ||
      CAMERA_EXAMPLES.some(([, prompt]) => prompt === draft);
    const next = mergeScenePrompt(example ? "" : draft, text);
    if (next === null) {
      toast("输入内容超过 4000 字，请先精简草稿");
      return false;
    }
    setDraft(next);
    setExamples(false);
    return true;
  };
  useImperativeHandle(agent.insertExample, () => (text: string) => {
    if (!input.current || !insert(text)) return false;
    // 抽屉或右侧小镜收起后，聚焦已露出的快捷输入框。
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    return true;
  });
  if (!agent.visible || !ctl) return null;
  const submit = async () => {
    if (!draft.trim() || agent.sending) return;
    if (await agent.quickSend(draft)) setDraft((current) => (current === draft ? "" : current));
  };
  const status = agent.promptStatus;
  return (
    <div
      hidden={!visible}
      data-director-overlay
      className="@container border-border bg-background absolute inset-x-0 bottom-0 h-14 border-t px-2 py-2"
    >
      <div className="bg-card border-chrome-border focus-within:ring-ring/50 mx-auto flex h-10 max-w-3xl items-center gap-1 rounded-2xl border pr-1 pl-3 text-xs shadow-sm focus-within:ring-2">
        <Sparkles aria-hidden className="text-foreground size-4 shrink-0" />
        {agent.unavailable ? (
          <span
            role="status"
            className="text-muted-foreground truncate px-1"
            title={agent.unavailable}
          >
            {agent.unavailable}
          </span>
        ) : status ? (
          <button
            type="button"
            className={cn(
              FOCUS,
              "hover:bg-chrome-hover flex h-8 min-w-0 flex-1 items-center justify-between gap-1 rounded-xl px-2",
            )}
            onClick={agent.show}
          >
            <span className="truncate">{status}</span>
            <MessagesSquare className="size-4 shrink-0" />
          </button>
        ) : (
          <>
            <Popover
              open={examples}
              onOpenChange={(open) => {
                if (open) sculta.clear();
                setExamples(open);
              }}
            >
              <PopoverTrigger
                title="选择搭建示例或场景备注"
                aria-label="场景搭建示例"
                className={cn(
                  FOCUS,
                  "hover:bg-muted inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-1 font-medium",
                )}
              >
                <span className="hidden @[420px]:inline">小镜搭建</span>
                <ChevronsUpDown className="text-muted-foreground size-3.5" />
              </PopoverTrigger>
              <PopoverContent
                side="top"
                align="start"
                data-director-overlay
                finalFocus={input}
                className="dark max-h-[min(75svh,26rem)] max-w-[calc(100vw-2rem)] gap-1 overflow-y-auto p-1.5"
              >
                {(note ? [["使用场景备注", note], ...choices] : choices).map(([title, text]) => (
                  <button
                    type="button"
                    key={title}
                    className={cn(
                      FOCUS,
                      "hover:bg-muted flex w-full flex-col items-start gap-1 rounded-md px-2 py-2 text-left text-xs",
                    )}
                    disabled={agent.sending}
                    onClick={() => insert(text)}
                  >
                    <span className="font-medium">{title}</span>
                    <span className="text-muted-foreground line-clamp-2 leading-4">{text}</span>
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <span className="bg-border mx-1 h-4 w-px shrink-0" />
            <input
              ref={input}
              aria-label="描述要搭建的场景"
              placeholder="描述场景、人物或运镜…"
              value={draft}
              maxLength={SCENE_PROMPT_LIMIT}
              readOnly={agent.sending}
              onChange={(e) => setDraft(e.target.value)}
              className="placeholder:text-muted-foreground h-8 min-w-0 flex-1 bg-transparent px-1 text-[13px] outline-none"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submit();
                }
                if (e.key === "Escape") e.currentTarget.blur();
              }}
            />
            <motion.button
              type="button"
              aria-label="发送给小镜"
              title="发送给小镜（Enter）"
              whileTap={TAP}
              disabled={!draft.trim() || agent.sending}
              onClick={() => void submit()}
              className={cn(
                FOCUS,
                "bg-primary text-primary-foreground hover:bg-primary/90 grid size-8 shrink-0 place-items-center rounded-xl disabled:opacity-40",
              )}
            >
              {agent.sending ? (
                <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <ArrowUp className="size-4" />
              )}
            </motion.button>
          </>
        )}
      </div>
    </div>
  );
}

export function DirectorConversation({
  agent,
  label,
  drawer,
  width,
}: {
  agent: DirectorAgent;
  label: string;
  drawer: boolean;
  width: number;
}) {
  const reduce = useReducedMotion();
  const [opened, setOpened] = useState(false);
  if (agent.open && !opened) setOpened(true);
  if (!agent.visible || !agent.host || agent.unavailable || (!opened && !agent.open)) return null;
  const Panel = agent.host.Panel;
  const content = (
    <div
      data-director-overlay
      className="min-h-0 h-full w-full"
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          !agent.host?.ctl.busy &&
          e.currentTarget.contains(e.target as Node)
        ) {
          e.stopPropagation();
          agent.close();
        }
      }}
    >
      <Panel send={agent.send} nodeId={agent.nodeId} label={label} onClose={agent.close} />
    </div>
  );
  if (drawer)
    return (
      <Sheet
        open={agent.open}
        onOpenChange={(open) => {
          if (!open) agent.close();
        }}
      >
        <SheetContent
          showCloseButton={false}
          className="dark bg-card text-foreground w-[min(26rem,calc(100vw-1rem))]! max-w-none! gap-0 p-0 motion-reduce:transition-none"
        >
          <SheetTitle className="sr-only">导演台小镜</SheetTitle>
          {content}
        </SheetContent>
      </Sheet>
    );
  return (
    <Activity mode={agent.open ? "visible" : "hidden"}>
      <motion.aside
        aria-label="导演台小镜"
        className="border-border bg-card absolute right-0 bottom-0 z-10 min-h-0 border-l"
        style={{ top: HEADER_HEIGHT, width }}
        initial={{ opacity: 0, x: reduce ? 0 : 12 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: DURATION.base, ease: EASE_OUT }}
      >
        {content}
      </motion.aside>
    </Activity>
  );
}
