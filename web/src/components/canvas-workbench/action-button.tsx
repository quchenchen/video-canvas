import { ChromeButton, ChromeTooltip } from "@/components/canvas/chrome/chrome";
import type { ResolvedCanvasButton } from "./canvas-actions";

export function CanvasActionButton({
  action,
  size,
  side,
}: {
  action: ResolvedCanvasButton;
  size?: "lg";
  side?: "top" | "right" | "bottom";
}) {
  const button = (
    <ChromeButton
      size={size}
      aria-label={action.label}
      aria-pressed={action.active}
      active={action.active}
      className={action.className}
      disabled={action.disabled}
      onClick={action.invoke}
    >
      {action.icon ?? action.label}
    </ChromeButton>
  );
  return action.tooltip || action.shortcut ? (
    <ChromeTooltip
      label={action.tooltipLabel ?? action.label}
      side={side}
      shortcut={action.shortcut}
    >
      {button}
    </ChromeTooltip>
  ) : (
    button
  );
}
