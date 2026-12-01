import { useMemo } from "react";
import {
  hasCanvasCapability,
  useOptionalCanvasSession,
  type CanvasGenerationAdapter,
} from "@/components/canvas-workbench/canvas-session";

export const personalCanvasGeneration: CanvasGenerationAdapter = {
  prepare: async () => ({}),
};

const unavailable = async () => null;

export function useCanvasGeneration() {
  const session = useOptionalCanvasSession();
  const adapter = session ? session.generation : personalCanvasGeneration;
  const canGenerate =
    !!adapter && (!session || (!session.state.ended && hasCanvasCapability(session, "generate")));
  return useMemo(
    () => ({
      canGenerate,
      epoch: adapter?.epoch,
      prepare: canGenerate && adapter ? adapter.prepare : unavailable,
    }),
    [adapter, canGenerate],
  );
}
