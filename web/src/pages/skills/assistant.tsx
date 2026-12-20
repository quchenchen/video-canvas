import i18n from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { useNavigate } from "react-router";
import { Clapperboard, Image, Users, WandSparkles, Workflow } from "lucide-react";
import { toast } from "sonner";
import { motion, useReducedMotion } from "motion/react";
import { Logo } from "@/components/brand/logo";
import { TAP_CARD } from "@/lib/motion";

import { AUDIT, CASTING, STAGE } from "@/components/skills/catalog";
import { cases } from "@/components/skills/cases";
import { Button } from "@/components/ui/button";
import { useAgentController, useAgentModelCatalog } from "@/hooks/use-agent-controller";
import { AgentLoading } from "@/pages/canvas/agent/agent-loading";
import { AgentPanel, type AgentDraft } from "@/pages/canvas/agent/agent-panel";
import { PERSONAL_SESSION_SCOPE } from "@/store/agent";
import { stageSkillDestination } from "@/store/skill-destination";
import { readSkillDelivery, type SkillDelivery } from "@/store/skill-mount";
import { parseMessage } from "@/utils/agent/chips";
import { getCurrentUserId } from "@/utils/storage/user-id";

import { ReplyToCanvas } from "./reply-to-canvas";

const NO_NODES: never[] = [];
const starters = () => [
  {
    icon: Users,
    label: i18n.t("home:galleryFlow.design"),
    description: i18n.t("home:galleryFlow.appearance"),
    text: i18n.t("home:galleryFlow.designPrompt"),
  },
  {
    icon: Clapperboard,
    label: i18n.t("home:galleryFlow.shots"),
    description: i18n.t("home:galleryFlow.motion"),
    text: i18n.t("home:galleryFlow.shotsPrompt"),
  },
  {
    icon: WandSparkles,
    label: i18n.t("home:galleryFlow.polish"),
    description: i18n.t("home:galleryFlow.clarity"),
    text: i18n.t("home:galleryFlow.polishPrompt"),
  },
];

/** 独立对话页与首页共用品牌、页面标题和主题色。示例只是起笔，可在下方继续写。 */
function AssistantWelcome({ fill }: { fill: (text: string) => void }) {
  const reduce = useReducedMotion();
  return (
    <section
      aria-labelledby="assistant-welcome-title"
      className="agent-scroll mt-auto min-h-0 shrink px-3 py-6"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <Logo size={48} />
        <h1
          id="assistant-welcome-title"
          className="font-display text-foreground text-[26px] font-black tracking-wide md:text-[34px]"
        >
          {i18n.t("home:galleryFlow.intro")}
        </h1>
        <p className="text-muted-foreground text-sm leading-6 text-balance">
          {i18n.t("home:galleryFlow.introHint")}
        </p>
      </div>
      <div className="mt-6 grid gap-2 @min-[36rem]:grid-cols-3">
        {starters().map(({ icon: Icon, label, description, text }) => (
          <motion.button
            type="button"
            key={label}
            onClick={() => fill(text)}
            whileTap={reduce ? undefined : TAP_CARD}
            className="group bg-chrome hover:bg-chrome-hover ring-chrome-border focus-visible:ring-ring flex min-w-0 items-center gap-3 rounded-2xl p-3 text-left ring-1 outline-none focus-visible:ring-2 @min-[36rem]:flex-col @min-[36rem]:items-start @min-[36rem]:p-4"
          >
            <Icon
              aria-hidden
              className="text-muted-foreground group-hover:text-foreground size-5 shrink-0"
            />
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-foreground text-sm font-medium">{label}</span>
              <span className="text-muted-foreground text-xs leading-4">{description}</span>
            </span>
          </motion.button>
        ))}
      </div>
    </section>
  );
}

/** 临时离开独立对话选择画布或图片模板。仅本标签页、同一账号可恢复，不写进链接。 */
type ReturnDraft = {
  user: string;
  sessionId: string | null;
  draft: AgentDraft;
  expires: number;
};
let saved: ReturnDraft | undefined;

function saveReturnDraft(user: string, sessionId: string | null, draft: AgentDraft) {
  if (!draft.text.trim() && !draft.items.length && !sessionId) {
    saved = undefined;
    return;
  }
  saved = {
    user,
    sessionId,
    draft: {
      text: draft.text,
      items: draft.items
        .filter((item) => item.status === "done")
        .map((item) => ({
          ...item,
          previewUrl: item.kind === "document" ? "" : (item.asset?.url ?? ""),
        })),
    },
    expires: Date.now() + 15 * 60 * 1000,
  };
}

function readStart(): {
  sessionId?: string | null;
  transfer?: ReturnType<typeof readSkillDelivery>;
  draft?: AgentDraft;
} {
  const transfer = readSkillDelivery(PERSONAL_SESSION_SCOPE);
  const remembered =
    saved && saved.expires > Date.now() && saved.user === getCurrentUserId() ? saved : undefined;
  if (transfer)
    return {
      sessionId: null,
      transfer,
      draft: remembered?.sessionId === null ? remembered.draft : undefined,
    };
  return remembered ?? {};
}

/** 只带入当前输入框里的技能和文字。附件与对话历史留在小镜。 */
function selection(text: string): SkillDelivery {
  const parts = parseMessage(text);
  const skills = parts.flatMap((part) =>
    part.kind === "chip" && part.chip.type === "skill"
      ? [{ name: part.chip.id, title: part.chip.name }]
      : [],
  );
  return {
    skills,
    text: parts
      .map((part) => (part.kind === "text" ? part.text : ""))
      .join("")
      .trim(),
  };
}

/** 与小镜的独立对话。进入时仅预填草稿，首次发送才创建会话。 */
export default function PersonalAssistant() {
  const navigate = useNavigate();
  const [start] = useState(readStart);
  const [owner] = useState(getCurrentUserId);
  const workspace = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState("");
  useEffect(() => {
    const update = () => {
      const selected = window.getSelection();
      const inside =
        selected &&
        workspace.current?.contains(selected.anchorNode) &&
        workspace.current.contains(selected.focusNode);
      setHighlight(inside ? selected.toString().trim() : "");
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  const { models, failed, retry } = useAgentModelCatalog();
  const ctl = useAgentController({
    canvasId: PERSONAL_SESSION_SCOPE,
    mode: "personal",
    models: models ?? [],
    enabled: !!models?.length,
    initialSessionId: start.sessionId,
  });
  useEffect(() => {
    if (!ctl.opening && !ctl.openFailed) saved = undefined;
  }, [ctl.opening, ctl.openFailed]);

  const go = (path: string, delivery: SkillDelivery, draft?: AgentDraft) => {
    if (ctl.sending || draft?.items.some((item) => item.status !== "done")) {
      toast.info(i18n.t("home:galleryFlow.wait"));
      return;
    }
    try {
      const user = getCurrentUserId();
      if (!user) throw new Error(i18n.t("home:galleryFlow.login"));
      stageSkillDestination(delivery, path === "/skills/image/costume-plate" ? "image" : "canvas");
      void navigate(path, { state: { from: "/assistant" } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : i18n.t("home:galleryFlow.draftFailed"));
    }
  };
  // 对话结束后仍可带着上一轮技能继续，举例与交接均不自动复制那一轮的内容。
  const lastSkills = useMemo(() => {
    const message = ctl.timeline.findLast((item) => item.type === "user");
    return message?.type === "user" ? selection(message.text).skills : [];
  }, [ctl.timeline]);
  const actions = (draft: AgentDraft) => {
    const delivery = selection(draft.text);
    const skill = delivery.skills[0];
    if (!skill && !lastSkills.length && !highlight) return null;
    if (!skill) delivery.skills = lastSkills;
    const sample = skill ? cases.get(skill.name) : undefined;
    const canUseImage = delivery.skills.some((item) => item.name === CASTING);
    const carried = { ...delivery, text: highlight || delivery.text };
    return {
      sample: delivery.text ? undefined : sample,
      links: (
        <>
          {highlight && (
            <span className="text-muted-foreground max-w-40 truncate text-xs" title={highlight}>
              {i18n.t("home:galleryFlow.selection")}
              {highlight}」
            </span>
          )}
          <div className="flex-1" />
          {canUseImage && (
            <Button
              size="xs"
              variant="outline"
              title={
                highlight
                  ? i18n.t("home:galleryFlow.onlySelection")
                  : i18n.t("home:galleryFlow.selectPrompt")
              }
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                go(
                  "/skills/image/costume-plate",
                  { skills: delivery.skills, text: highlight || undefined },
                  draft,
                )
              }
            >
              <Image />
              {i18n.t("home:galleryFlow.threeViews")}
            </Button>
          )}
          {(skill || carried.text) && (
            <Button
              size="xs"
              variant="outline"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => go("/skills/choose-canvas", carried, draft)}
            >
              <Workflow />
              {i18n.t("home:galleryFlow.continueCanvas")}
            </Button>
          )}
        </>
      ),
    };
  };
  const delivery = start.transfer?.delivery;
  return (
    <div
      ref={workspace}
      className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-1 pb-2 md:px-5 md:pb-6"
    >
      {failed || models?.length === 0 ? (
        <div
          role="status"
          className="m-auto flex max-w-sm flex-col items-center gap-3 px-5 text-center"
        >
          <Logo size={40} />
          <h1 className="text-base font-semibold">
            {failed ? i18n.t("home:galleryFlow.modelError") : i18n.t("home:galleryFlow.noAgent")}
          </h1>
          <p className="text-muted-foreground text-sm">
            {failed ? i18n.t("home:galleryFlow.network") : i18n.t("home:galleryFlow.contact")}
            {delivery && i18n.t("home:galleryFlow.retained")}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button size="sm" variant="outline" onClick={retry}>
              {i18n.t("home:galleryFlow.retry")}
            </Button>
            {delivery?.skills.some((item) => item.name === CASTING) && (
              <Button
                size="sm"
                onClick={() => go("/skills/image/costume-plate", { skills: delivery.skills })}
              >
                <Image />
                {i18n.t("home:galleryFlow.threeViews")}
              </Button>
            )}
          </div>
        </div>
      ) : !models ? (
        <AgentLoading failed={false} onRetry={retry} />
      ) : (
        // 复用的工具记录与结论卡依赖 React Flow 上下文，不创建实际画布。
        <ReactFlowProvider>
          <AgentPanel
            ctl={ctl}
            models={models}
            selection={NO_NODES}
            nodes={NO_NODES}
            refNodes={NO_NODES}
            variant="embedded"
            branded
            Welcome={AssistantWelcome}
            placeholder={i18n.t("home:galleryFlow.placeholder")}
            features={{ mentions: false, models: false }}
            deliveryTarget={PERSONAL_SESSION_SCOPE}
            initialDraft={start.draft}
            onLeave={(draft) => {
              if (owner && owner === getCurrentUserId())
                saveReturnDraft(owner, ctl.session?.id ?? null, draft);
            }}
            renderSkillActions={actions}
            renderReplyActions={(reply, draft) =>
              ctl.session && (
                <ReplyToCanvas
                  key={reply.runId}
                  reply={reply}
                  owner={owner}
                  sessionId={ctl.session.id}
                  blocked={
                    ctl.busy || ctl.sending || draft.items.some((item) => item.status !== "done")
                  }
                />
              )
            }
            onChooseSkill={(chip, draft) => {
              if (chip.id !== "director" && chip.id !== AUDIT && chip.id !== STAGE) return false;
              go(
                "/skills/choose-canvas",
                { skills: [{ name: chip.id, title: chip.name }], text: selection(draft.text).text },
                draft,
              );
              return true;
            }}
          />
        </ReactFlowProvider>
      )}
    </div>
  );
}
