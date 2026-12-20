import { createContext, type ComponentType } from "react";
import type { AgentModelDto } from "@/api/agent/type";
import type { AgentController } from "@/hooks/use-agent-controller";

export type ConversationProps = {
  nodeId: string;
  label: string;
  send: AgentController["send"];
  onClose: () => void;
};

/** 由画布注入已授权的同一个会话，导演台自身不创建会话，也不依赖画布页面。 */
export type DirectorAgentBridge = {
  canvasId: string;
  enabled: boolean;
  /** 来自技能广场的一次性导演台目标。 */
  deliveryDirectorNodeId?: string;
  models: AgentModelDto[] | null;
  ctl: Pick<
    AgentController,
    "send" | "busy" | "pending" | "opening" | "openFailed" | "sending" | "session" | "activeRun"
  >;
  saveNow: () => Promise<boolean>;
  Panel: ComponentType<ConversationProps>;
};
export const DirectorAgentContext = createContext<DirectorAgentBridge | null>(null);
