import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronsLeftRight, ImageOff, Pause, Play } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { MediaPreview } from "@/components/canvas/media-preview";
import { Button } from "@/components/ui/button";
import { TAP } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { playIndex, type Look } from "@/utils/agent/media-preview";

/** 卡片只读当前画布里的素材，模型不能指定媒体 URL。 */
export type PreviewFrame = {
  /** 节点或分镜行的稳定 id。 */
  id: string;
  /** 镜头名称，缺图时也能识别。 */
  title: string;
  /** 当前图像，不存在时为 null。 */
  src: string | null;
};

const looks: Record<Look, string> = {
  cool: "brightness-85 saturate-75 bg-status-running/30 [&_img]:mix-blend-luminosity",
  warm: "brightness-105 saturate-150 sepia-[.32]",
  mono: "grayscale contrast-110",
};

const selectable =
  "relative shrink-0 cursor-pointer overflow-hidden rounded-lg outline-none ring-inset hover:ring-2 hover:ring-foreground/35 focus-visible:ring-2 focus-visible:ring-node-ring aria-pressed:after:absolute aria-pressed:after:inset-0 aria-pressed:after:rounded-lg aria-pressed:after:ring-inset aria-pressed:after:ring-2 aria-pressed:after:ring-credit disabled:cursor-not-allowed disabled:opacity-50";
const caption =
  "absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 to-transparent px-2 pt-4 pb-1 text-left text-xs font-medium text-white";

/** 比较时两层采用相同裁切，滑动只改变覆盖比例。 */
export function FrameCompare({
  before,
  after,
  look,
}: {
  /** 原图或上一版 */
  before: string;
  /** 结果图，试色时和原图同源 */
  after: string;
  /** 只有本地模拟才允许调色 */
  look?: Look;
}) {
  const { t } = useTranslation("agent");
  const [split, setSplit] = useState(50);
  return (
    <div className="bg-chrome-hover focus-within:ring-node-ring relative isolate aspect-video max-h-64 w-full overflow-hidden rounded-xl focus-within:ring-2">
      <MediaPreview
        mode="full"
        src={before}
        alt={t(look ? "preview.original" : "preview.previous")}
        fit="cover"
        draggable={false}
      />
      <div
        className={cn("absolute inset-0", look && looks[look])}
        style={{ clipPath: `inset(0 0 0 ${split}%)` }}
      >
        <MediaPreview
          mode="full"
          src={after}
          alt={t(look ? "preview.simulate" : "preview.result")}
          fit="cover"
          draggable={false}
        />
      </div>
      <div className="pointer-events-none absolute inset-x-2 top-2 flex justify-between text-[11px] text-white [&>span]:rounded-md [&>span]:bg-black/55 [&>span]:px-2 [&>span]:py-1">
        <span>{t(look ? "preview.original" : "preview.previous")}</span>
        <span>{t(look ? "preview.simulate" : "preview.result")}</span>
      </div>
      <div
        aria-hidden
        className="absolute inset-y-0 grid w-0.5 place-items-center bg-white"
        style={{ left: `${split}%` }}
      >
        <span className="absolute grid size-8 place-items-center rounded-full bg-white text-black shadow">
          <ChevronsLeftRight className="size-4" />
        </span>
      </div>
      <input
        aria-label={t("preview.compare")}
        type="range"
        min="0"
        max="100"
        value={split}
        onChange={(e) => setSplit(e.currentTarget.valueAsNumber)}
        className="absolute inset-0 size-full cursor-ew-resize touch-pan-y opacity-0"
      />
    </div>
  );
}

/** 预览播放不写入画布。失焦、换卡或改时长都停止计时。 */
export function ShotPlayer({
  frames,
  times,
  selected,
  onSelect,
}: {
  /** 按分镜表顺序 */
  frames: PreviewFrame[];
  /** 各镜十分之一秒 */
  times: number[];
  /** 当前编辑的行下标 */
  selected: number;
  /** 用户主动切镜 */
  onSelect: (index: number) => void;
}) {
  const { t } = useTranslation("agent");
  const reduce = useReducedMotion();
  const [playing, setPlaying] = useState(false);
  const [index, setIndex] = useState<number | null>(null);
  const elapsed = useRef(0);
  const started = useRef(0);
  const rail = useRef<HTMLDivElement>(null);
  const total = times.reduce((a, b) => a + b, 0);
  const current = index ?? selected;
  const frame = frames[current];
  function stop() {
    elapsed.current = 0;
    setPlaying(false);
    setIndex(null);
  }
  useEffect(() => {
    if (!playing) return;
    const start = performance.now() - elapsed.current;
    started.current = start;
    let timer: number;
    function advance() {
      elapsed.current = performance.now() - start;
      const next = playIndex(times, elapsed.current);
      if (next < 0) {
        stop();
        return;
      }
      setIndex(next);
      const boundary = times.slice(0, next + 1).reduce((a, b) => a + b * 100, 0);
      timer = window.setTimeout(advance, Math.max(1, boundary - elapsed.current));
    }
    const pause = () => {
      elapsed.current = performance.now() - start;
      setPlaying(false);
    };
    advance();
    document.addEventListener("visibilitychange", pause);
    window.addEventListener("blur", pause);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", pause);
      window.removeEventListener("blur", pause);
    };
  }, [playing, times]);
  useEffect(() => {
    const list = rail.current;
    const row = list?.children[current] as HTMLElement | undefined;
    if (!list || !row) return;
    if (
      row.offsetLeft < list.scrollLeft ||
      row.offsetLeft + row.offsetWidth > list.scrollLeft + list.clientWidth
    )
      list.scrollLeft = row.offsetLeft;
  }, [current]);
  const duration = (v: number) => t("preview.time", { time: (v / 10).toFixed(1) });
  if (!frame) return null;
  return (
    <div className="space-y-2 tabular-nums">
      <div className="bg-chrome-hover relative grid aspect-[2/1] max-h-56 place-items-center overflow-hidden rounded-xl">
        {frame.src ? (
          <MediaPreview
            mode="full"
            src={frame.src}
            alt={frame.title}
            fit="cover"
            draggable={false}
          />
        ) : (
          <p className="text-muted-foreground line-clamp-2 px-6 text-sm">{frame.title}</p>
        )}
        <span className="absolute top-2 left-2 max-w-[85%] truncate rounded-md bg-black/60 px-2 py-1 text-xs text-white">
          {t("preview.shot", { no: current + 1 })}
        </span>
        <motion.button
          type="button"
          aria-label={t(playing ? "preview.pause" : "preview.play")}
          aria-pressed={playing}
          whileTap={reduce ? undefined : TAP}
          className="bg-background text-foreground focus-visible:ring-node-ring absolute bottom-2 left-2 grid size-10 cursor-pointer place-items-center rounded-full shadow hover:opacity-90 focus-visible:ring-2"
          onClick={() => {
            if (playing) elapsed.current = performance.now() - started.current;
            setPlaying(!playing);
          }}
        >
          {playing ? (
            <Pause className="size-4 fill-current" />
          ) : (
            <Play className="size-4 fill-current" />
          )}
        </motion.button>
        <span className="absolute right-2 bottom-2 rounded-md bg-black/60 px-2 py-1 text-xs text-white">
          {duration(total)}
        </span>
      </div>
      <div ref={rail} className="relative flex gap-2 overflow-x-auto py-0.5">
        {frames.map((f, i) => (
          <motion.button
            key={f.id}
            type="button"
            className={cn(selectable, "bg-chrome-hover h-16 min-w-20 flex-1 basis-1/4")}
            whileTap={reduce ? undefined : TAP}
            title={f.title}
            aria-label={`${f.title} · ${duration(times[i])}`}
            aria-pressed={current === i}
            onClick={() => {
              stop();
              onSelect(i);
            }}
          >
            {f.src ? (
              <MediaPreview mode="thumb" fit="cover" src={f.src} draggable={false} />
            ) : (
              <ImageOff className="text-muted-foreground m-auto size-4" />
            )}
            <span className={cn(caption, "flex justify-between")}>
              <span>{i + 1}</span>
              {duration(times[i])}
            </span>
          </motion.button>
        ))}
      </div>
    </div>
  );
}

/** 色调选择和镜头勾选都是本地操作。只在明确请求时才把引用交回对话。 */
export function LookPicker({
  frames,
  locked,
  onRequest,
}: {
  /** 可用的图片节点 */
  frames: PreviewFrame[];
  /** 禁用发送的原因 */
  locked: string;
  /** 由宿主提交给当前会话，成功才收起报价入口 */
  onRequest: (targets: PreviewFrame[], look: Look) => Promise<boolean>;
}) {
  const { t } = useTranslation("agent");
  const [look, setLook] = useState<Look>("cool");
  const [picked, setPicked] = useState(() => new Set(frames.length ? [frames[0].id] : []));
  const [active, setActive] = useState(frames[0]?.id);
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const reduce = useReducedMotion();
  const selected = frames.filter((f) => f.src && picked.has(f.id));
  const current =
    frames.find((f) => f.id === active && f.src) ?? selected[0] ?? frames.find((f) => f.src);
  const src = current?.src;
  if (!src)
    return (
      <p role="status" className="text-muted-foreground text-xs">
        {t("preview.missing")}
      </p>
    );
  const sending = state === "sending";
  async function request() {
    if (locked || !selected.length || state !== "idle") return;
    setState("sending");
    const sent = await onRequest(selected, look);
    setState(sent ? "sent" : "idle");
  }
  return (
    <div className="space-y-2">
      <FrameCompare before={src} after={src} look={look} />
      <div className="grid grid-cols-3 gap-2">
        {(Object.keys(looks) as Look[]).map((key) => (
          <motion.button
            key={key}
            type="button"
            disabled={sending}
            whileTap={reduce ? undefined : TAP}
            onClick={() => {
              setLook(key);
              setState("idle");
            }}
            aria-pressed={look === key}
            className={cn(selectable, "h-14")}
          >
            <MediaPreview
              src={src}
              mode="thumb"
              fit="cover"
              className={looks[key]}
              draggable={false}
            />
            <span className={caption}>{t(`preview.${key}`)}</span>
          </motion.button>
        ))}
      </div>
      <div className="text-muted-foreground text-xs">{t("preview.scope")}</div>
      <div className="grid grid-cols-3 gap-2">
        {frames.map((f) => (
          <motion.button
            key={f.id}
            type="button"
            disabled={!f.src || sending}
            title={f.src ? f.title : t("preview.missing")}
            aria-pressed={picked.has(f.id)}
            className={cn(selectable, "bg-chrome-hover h-16")}
            whileTap={reduce ? undefined : TAP}
            onClick={() => {
              const next = new Set(picked);
              if (next.has(f.id)) next.delete(f.id);
              else next.add(f.id);
              setActive(next.has(f.id) ? f.id : (next.values().next().value ?? f.id));
              setPicked(next);
              setState("idle");
            }}
          >
            {f.src ? (
              <MediaPreview src={f.src} mode="thumb" fit="cover" draggable={false} />
            ) : (
              <ImageOff className="m-auto size-4" />
            )}
            <span className={caption}>{f.title}</span>
            {picked.has(f.id) && (
              <Check className="bg-credit text-primary-foreground absolute top-1 right-1 size-5 rounded-full p-1" />
            )}
          </motion.button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {locked && <span className="text-muted-foreground text-xs">{locked}</span>}
        <Button
          size="sm"
          disabled={!!locked || state !== "idle" || !selected.length}
          onClick={() => void request()}
        >
          {t(
            state === "sent"
              ? "preview.sent"
              : sending
                ? "preview.saving"
                : !selected.length
                  ? "preview.none"
                  : "preview.request",
          )}
        </Button>
      </div>
    </div>
  );
}
