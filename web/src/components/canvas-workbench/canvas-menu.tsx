import { Fragment } from "react";
import { ChevronDown } from "lucide-react";
import { Logo } from "@/components/brand/logo";
import { ChromeButton, ChromeTooltip } from "@/components/canvas/chrome/chrome";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ResolvedCanvasButton } from "./canvas-actions";

export function CanvasMenu({ actions }: { actions: readonly ResolvedCanvasButton[] }) {
  const sections = [
    actions.filter((action) => action.section === "navigation"),
    actions.filter((action) => action.placement === "menu" && action.section !== "navigation"),
    actions.filter((action) => action.placement === "danger"),
  ].filter((section) => section.length > 0);

  return (
    <DropdownMenu modal={false}>
      <ChromeTooltip label="画布菜单" side="bottom">
        <DropdownMenuTrigger
          render={
            <ChromeButton aria-label="画布菜单" className="gap-1 pr-1.5 pl-1">
              <Logo size={30} className="size-7.5!" />
              <ChevronDown className="size-3! opacity-60" />
            </ChromeButton>
          }
        />
      </ChromeTooltip>
      <DropdownMenuContent className="w-52" sideOffset={10}>
        {sections.map((section, index) => (
          <Fragment key={section[0]?.id}>
            {index > 0 && <DropdownMenuSeparator />}
            {section.map((action) => (
              <DropdownMenuItem
                key={action.id}
                variant={action.placement === "danger" ? "destructive" : "default"}
                disabled={action.disabled}
                onClick={action.invoke}
              >
                {action.icon}
                {action.label}
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
