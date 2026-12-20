import { Keyboard } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger, PopoverTitle } from "@/components/ui/popover";

/** 让出取景范围，只在需要时展开当前视角的键鼠操作。 */
export function ViewportHelp({ camera }: { camera: boolean }) {
  const title = camera ? "机位视角操作" : "导演视角操作";
  const keys = [
    ["调整朝向", "左键拖动"],
    ["上下摇", "滚轮"],
    ["变焦", "Ctrl / Alt + 滚轮"],
    ["水平移动", "WASD / 方向键"],
    ...(camera
      ? []
      : [
          ["平移视角", "右键 / 中键拖动"],
          ["移动 / 旋转物体", "1 / 2"],
        ]),
  ];
  return (
    <Popover>
      <PopoverTrigger
        data-director-overlay
        aria-label={title}
        className="bg-card/90 text-muted-foreground hover:text-foreground border-border focus-visible:ring-ring absolute top-2.5 left-2.5 inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs outline-none focus-visible:ring-2"
      >
        <Keyboard className="size-3.5" /> 操作
      </PopoverTrigger>
      <PopoverContent
        data-director-overlay
        align="start"
        className="dark w-64 max-w-[calc(100vw-2rem)] gap-3 p-3 text-xs motion-reduce:animate-none"
      >
        <PopoverTitle>{title}</PopoverTitle>
        <dl className="space-y-2">
          {keys.map(([action, shortcut]) => (
            <div key={action} className="flex items-center justify-between gap-2">
              <dt className="text-muted-foreground">{action}</dt>
              <dd>
                <kbd className="font-sans">{shortcut}</kbd>
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-muted-foreground border-border border-t pt-2 leading-5">
          {camera
            ? "操作会改变当前机位。要调整人物和道具，请切回导演视角。"
            : "选中人物或道具后，拖动彩色轴调整位置或朝向。"}
        </p>
      </PopoverContent>
    </Popover>
  );
}
