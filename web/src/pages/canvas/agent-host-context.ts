import { createContext, useContext } from "react";
import type { AgentModelDto } from "@/api/agent/type";
import type { AgentController } from "@/hooks/use-agent-controller";

type AgentHost = {
  /** 可用的 Agent 模型；null 是还在加载 */
  models: AgentModelDto[] | null;
  /** 浮窗是否打开 */
  open: boolean;
  toggle: () => void;
  ctl: AgentController;
};

/** 独立于组件模块，热更新替换面板时，已挂载的工作台与新宿主仍共享同一 Context。 */
export const AgentHostContext = createContext<AgentHost | null>(null);

/** 取画布 Agent 的状态；只能在 AgentHostProvider 里用 */
export function useAgentHost(): AgentHost {
  const host = useContext(AgentHostContext);
  if (!host) throw new Error("useAgentHost 必须在 AgentHostProvider 内部使用");
  return host;
}
