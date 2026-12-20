import { ActionContextMenu } from "@/components/action-context-menu";
import {
  hasCanvasCapability,
  type CanvasSession,
} from "@/components/canvas-workbench/canvas-session";
import type { CanvasWorkbenchExtension } from "@/components/canvas-workbench/workbench-extension";
import { ASSISTANT_NAME } from "@/constants/agent";
import { useAgentNotifications } from "@/hooks/use-agent-notifications";
import { usePageTitle } from "@/hooks/use-page-title";
import { useAgentSettings } from "@/store/agent-settings";
import { usePetStore } from "@/store/pet";
import { cornerLayout } from "@/utils/pet/assets-status";
import { watchTitlePrefix } from "@/utils/agent/watch";
import { canvasPageTitle } from "@/utils/page-title";

import { AgentDock } from "./agent-host";
import { useAgentHost } from "./agent-host-context";
import { AgentLauncher } from "./chrome/agent-launcher";
import { PetLayer } from "./pet/pet-layer";

function CanvasAgentAssistant() {
  const agent = useAgentHost();
  const petHidden = useAgentSettings((state) => state.pet.mode === "hidden");
  return (
    <ActionContextMenu
      className="contents"
      actions={
        petHidden
          ? [
              {
                key: "show-pet",
                label: `显示${ASSISTANT_NAME}`,
                onSelect: () => useAgentSettings.getState().patchPet({ mode: "lively" }),
              },
            ]
          : []
      }
    >
      <AgentLauncher
        open={agent.open}
        available={agent.models === null ? null : agent.models.length > 0}
        running={agent.ctl.busy}
        onToggle={agent.toggle}
      />
    </ActionContextMenu>
  );
}

export function useCanvasAgentExtension(session: CanvasSession, canvasId: string) {
  const enabled = !session.state.ended && hasCanvasCapability(session, "open-agent");
  const { ctl } = useAgentHost();
  const { title } = session.state;
  usePageTitle(
    canvasPageTitle(title, enabled ? watchTitlePrefix(ctl.pending !== null, ctl.watch) : ""),
  );
  useAgentNotifications(canvasId, title, enabled);
  const { showLauncher, reserveForPet } = cornerLayout(usePetStore((state) => state.status));
  const extension: CanvasWorkbenchExtension = { id: "agent" };
  if (enabled) {
    extension.assistant = showLauncher && <CanvasAgentAssistant />;
    extension.sidePanel = <AgentDock />;
    extension.overlay = <PetLayer canvasId={canvasId} />;
  }
  return {
    extension,
    reserveForPet: enabled && reserveForPet,
  };
}
