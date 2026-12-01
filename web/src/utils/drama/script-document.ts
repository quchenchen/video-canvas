import { createContext } from "react";
import type { CanvasNodeData } from "@/types";
import type { ScriptDoc } from "./stages";

/** 短剧文稿绑定；复制到别处时按普通文本处理。 */
export interface ScriptDocumentBinding {
  key: string;
  doc: ScriptDoc | "episode";
  episode: number;
  locked: boolean;
  sections?: { key: string; label: string; start: number; end: number }[];
  scene?: string;
}

export function boundScriptDocument(id: string, data: CanvasNodeData) {
  const binding = data.drama?.scriptDocument;
  return binding && data.kind === "script" && id === "script_" + binding.key ? binding : undefined;
}

export const OpenScriptDocument = createContext<((binding: ScriptDocumentBinding) => void) | null>(
  null,
);
