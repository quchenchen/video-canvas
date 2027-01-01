import { createContext } from "react";

/** 当前决定与主输入框互斥，避免写着新意见又批准旧方案。 */
export const DraftGuard = createContext<{
  /** 有未发出的草稿或请求正在提交 */
  blocked: boolean;
  /** 在原地输入修改意见 */
  focus: () => void;
} | null>(null);
