import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router";

import { getAgentModels } from "@/api/agent";
import type { AgentModelDto } from "@/api/agent/type";
import { useAdminConfigChanged } from "@/hooks/use-admin-config-changed";
import { useAdminStore } from "@/store/admin";
import { CHANNELS_PAGE, channelsPagePath } from "@/utils/admin/channel-route";

import {
  guideStep,
  readGuideProgress,
  writeGuideProgress,
  type Availability,
  type ChannelGuide,
  type GuideProgress,
} from "./steps";

const AdminTour = lazy(() => import("@/components/admin-ui/agent-onboarding-tour"));
const OVERVIEW = "/admin/ai/overview";

/** 引导和小镜共用的模型清单状态。 */
type AgentModels = {
  /** 最近一次请求的状态。 */
  availability: Availability;
  /** 用户发起的复查尚未结束。 */
  checking: boolean;
  /** 最近一次成功取得的清单，首次加载前为 null。 */
  models: AgentModelDto[] | null;
};

/** 小镜与新手导航共用的后台数据和动作。 */
type OnboardingContext = AgentModels & {
  /** 当前是否正在引导。 */
  active: boolean;
  /** 当前管理员是否已经打开过小镜。 */
  progress: GuideProgress;
  /** 从当前页面开始或继续引导。 */
  start: (origin: HTMLElement) => void;
  /** 打开小镜并把焦点交给对话区。 */
  openAssistant: () => void;
  /** 刷新小镜用的模型清单。 */
  refreshModels: (showChecking?: boolean) => void;
  /** 渠道页加载完后提供下一步。 */
  setChannelGuide: (guide: ChannelGuide | null) => void;
  /** 重新读取渠道和模型配置。 */
  setChannelRetry: (reload: (() => void) | null) => void;
};

const Context = createContext<OnboardingContext | null>(null);

/** 访问后台外壳提供的引导和可用模型。 */
export function useAdminOnboarding() {
  const context = useContext(Context);
  if (!context) throw new Error("AdminOnboardingProvider is missing");
  return context;
}

/** 在后台路由之间保留引导，和小镜共用同一份服务端模型清单。 */
export function AdminOnboardingProvider({
  children,
  revealed,
  userId,
}: {
  /** 后台内容。 */
  children: ReactNode;
  /** 后台入场遮罩是否已经结束。 */
  revealed: boolean;
  /** 进度归属的当前管理员。 */
  userId: number | null;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const assistantOpen = useAdminStore((state) => state.assistantOpen);
  const setAssistantOpen = useAdminStore((state) => state.setAssistantOpen);
  const [{ availability, checking, models }, setModels] = useState<AgentModels>({
    availability: "loading",
    checking: false,
    models: null,
  });
  const [active, setActive] = useState(false);
  const [progress, setProgress] = useState(() => readGuideProgress(userId));
  const [channel, setChannelGuide] = useState<ChannelGuide | null>(null);
  const request = useRef(0);
  const originRef = useRef<HTMLElement | null>(null);
  const channelRetry = useRef<(() => void) | null>(null);
  const setChannelRetry = useCallback((reload: (() => void) | null) => {
    channelRetry.current = reload;
  }, []);
  const onOverview = pathname === OVERVIEW;
  const onChannels = pathname === CHANNELS_PAGE;

  const refreshModels = useCallback((showChecking = false) => {
    const current = ++request.current;
    if (showChecking) setModels((last) => ({ ...last, checking: true }));
    void getAgentModels()
      .then((list) => {
        if (current !== request.current) return;
        setModels({ availability: list.length ? "ready" : "empty", checking: false, models: list });
      })
      .catch(() => {
        if (current === request.current)
          setModels((last) => ({ ...last, availability: "error", checking: false }));
      });
  }, []);

  useEffect(() => {
    refreshModels();
    return () => {
      request.current += 1;
    };
  }, [refreshModels]);
  useEffect(() => {
    if (assistantOpen) refreshModels();
  }, [assistantOpen, refreshModels]);
  useAdminConfigChanged("model", refreshModels);
  useAdminConfigChanged("channel", refreshModels);
  useAdminConfigChanged("plugin", refreshModels);

  const record = useCallback(
    (next: Exclude<GuideProgress, "unseen">) => {
      writeGuideProgress(userId, next);
      setProgress(next);
    },
    [userId],
  );

  useEffect(() => {
    if (
      !revealed ||
      !onOverview ||
      assistantOpen ||
      availability !== "empty" ||
      progress !== "unseen"
    )
      return;
    record("started");
    setActive(true);
  }, [assistantOpen, availability, onOverview, progress, record, revealed]);

  useEffect(() => {
    if (assistantOpen && availability === "ready" && progress !== "completed") record("completed");
  }, [assistantOpen, availability, progress, record]);

  useEffect(() => {
    if (assistantOpen) setActive(false);
  }, [assistantOpen]);

  useEffect(() => {
    if (!onOverview && !onChannels) setActive(false);
  }, [onChannels, onOverview, pathname]);

  const start = (origin: HTMLElement) => {
    originRef.current = origin;
    setAssistantOpen(false);
    if (availability !== "ready" && progress !== "started") record("started");
    if (!onOverview && !onChannels) void navigate(OVERVIEW);
    refreshModels(true);
    setActive(true);
  };

  const dismiss = () => {
    setActive(false);
    const origin = originRef.current;
    const fallback = document.querySelector<HTMLElement>('[data-admin-tour="guide"]');
    (origin?.getClientRects().length ? origin : fallback)?.focus();
  };

  const openAssistant = () => {
    setActive(false);
    setAssistantOpen(true);
    requestAnimationFrame(() => {
      const drawer = document.getElementById("admin-assistant");
      (
        drawer?.querySelector<HTMLElement>("textarea") ??
        drawer?.querySelector<HTMLElement>("button")
      )?.focus();
    });
  };

  const step =
    active && revealed && !checking && (onOverview || onChannels)
      ? guideStep(availability, onChannels, channel)
      : null;

  return (
    <Context
      value={{
        availability,
        checking,
        models,
        active,
        progress,
        start,
        openAssistant,
        refreshModels,
        setChannelGuide,
        setChannelRetry,
      }}
    >
      {children}
      {step && (
        <Suspense>
          <AdminTour
            step={step}
            onDismiss={dismiss}
            onRetry={() => refreshModels(true)}
            onRetryChannels={() => channelRetry.current?.()}
            onChannels={(options) => void navigate(channelsPagePath(options))}
            onOpenAssistant={openAssistant}
          />
        </Suspense>
      )}
    </Context>
  );
}
