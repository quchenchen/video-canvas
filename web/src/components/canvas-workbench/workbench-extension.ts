import { createContext, createElement, Fragment, useContext, type ReactNode } from "react";
import type { CanvasButtonAction } from "./canvas-actions";

export type CanvasWorkbenchExtension = {
  id: string;
  actions?: readonly CanvasButtonAction[];
  header?: ReactNode;
  utility?: ReactNode;
  assistant?: ReactNode;
  sidePanel?: ReactNode;
  overlay?: ReactNode;
  dialogs?: ReactNode;
};

const WorkbenchSlotsContext = createContext<{ overlay?: ReactNode; sidePanel?: ReactNode }>({});

export function CanvasWorkbenchExtensions({
  extensions,
  overlay,
  children,
}: {
  extensions: readonly CanvasWorkbenchExtension[];
  overlay: ReactNode;
  children: ReactNode;
}) {
  const sidePanel = extensions.map(({ id, sidePanel }) =>
    createElement(Fragment, { key: id }, sidePanel),
  );
  return createElement(WorkbenchSlotsContext.Provider, { value: { overlay, sidePanel } }, children);
}

export function CanvasWorkbenchOverlay() {
  return useContext(WorkbenchSlotsContext).overlay;
}

export function CanvasWorkbenchSidePanel() {
  return useContext(WorkbenchSlotsContext).sidePanel;
}
