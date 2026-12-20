import i18n from "i18next";
import { useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Layers, Plus } from "lucide-react";
import { toast } from "sonner";
import { getAgentModels } from "@/api/agent";
import { createCanvas } from "@/api/canvas";
import { AUDIT, STAGE } from "@/components/skills/catalog";
import { Button } from "@/components/ui/button";
import { authorizeCanvasPlan, buildCanvasRequest } from "@/store/canvas-plan";
import { stageSkillDestination } from "@/store/skill-destination";
import { parseMessage } from "@/utils/agent/chips";
import type { CompletedReply } from "@/utils/agent/run-footer";
import { getCurrentUserId } from "@/utils/storage/user-id";

/** 只把用户本轮选的技能带过去。模型写出的引用只保留可见名称，不解析成工具或素材。 */
function planFor(reply: CompletedReply) {
  const skills = parseMessage(reply.userText).flatMap((part) =>
    part.kind === "chip" && part.chip.type === "skill"
      ? [{ name: part.chip.id, title: part.chip.name }]
      : [],
  );
  const text = parseMessage(reply.text)
    .map((part) => (part.kind === "text" ? part.text : part.chip.name))
    .join("")
    .replaceAll("@[", "＠[")
    .trim();
  return { skills, text };
}

/** 返回同一条答复时重新打开已建的画布，避免重复建画布或重复发起对话。不缓存正文。 */
const created = new Map<string, string>();

export function ReplyToCanvas({
  reply,
  owner,
  sessionId,
  blocked,
}: {
  reply: CompletedReply;
  owner: string | null;
  sessionId: string;
  blocked: boolean;
}) {
  const navigate = useNavigate();
  const key = JSON.stringify([owner, sessionId, reply.runId]);
  const [opened, setOpened] = useState(() => created.get(key));
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const plan = planFor(reply);
  const audit = plan.skills.some((s) => s.name === AUDIT);
  const stage = plan.skills.some((s) => s.name === STAGE);
  if (!plan.text) return null;
  const current = () => !!owner && owner === getCurrentUserId() && live.current;
  async function next(create: boolean) {
    if (locked.current || blocked || !current()) return;
    const known = created.get(key);
    if (create && known) {
      void navigate("/canvas/" + encodeURIComponent(known));
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      if (!create) {
        stageSkillDestination(plan, stage || audit ? "canvas" : "continue");
        void navigate("/skills/choose-canvas", { state: { from: "/assistant" } });
        return;
      }
      const models = await getAgentModels();
      if (!current()) return;
      if (!models.length) throw new Error(i18n.t("home:galleryFlow.noCanvasCreated"));
      const board = await createCanvas({
        title: plan.skills[0]?.title?.slice(0, 40) || i18n.t("home:galleryFlow.planTitle"),
        graph: {
          nodes: [
            {
              id: crypto.randomUUID(),
              type: "canvas",
              position: { x: 80, y: 80 },
              data: {
                kind: "script",
                label: i18n.t("home:galleryFlow.plan"),
                status: "done",
                text: plan.text,
              },
            },
          ],
          edges: [],
          viewport: { x: 0, y: 0, zoom: 1 },
        },
      });
      if (!board.id || board.id === "undefined" || board.id === "null")
        throw new Error(i18n.t("home:galleryFlow.missingId"));
      created.set(key, board.id);
      if (!current()) return;
      setOpened(board.id);
      const state = authorizeCanvasPlan(board.id, {
        skills: plan.skills,
        text: buildCanvasRequest + i18n.t("home:galleryFlow.reuse"),
      });
      void navigate("/canvas/" + encodeURIComponent(board.id), { state });
    } catch (error) {
      if (current())
        toast.error(error instanceof Error ? error.message : i18n.t("home:galleryFlow.openFailed"));
    } finally {
      locked.current = false;
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      {!audit && !stage && (
        <Button
          size="xs"
          variant="outline"
          disabled={busy || blocked}
          onClick={() => void next(true)}
        >
          <Plus />
          {busy
            ? i18n.t("home:galleryFlow.opening")
            : opened
              ? i18n.t("home:galleryFlow.openCreated")
              : i18n.t("home:galleryFlow.createContinue")}
        </Button>
      )}
      <Button size="xs" variant="ghost" disabled={busy || blocked} onClick={() => void next(false)}>
        <Layers />
        {stage
          ? i18n.t("home:galleryFlow.chooseDirector")
          : i18n.t("home:galleryFlow.chooseExisting")}
      </Button>
      {!audit && !stage && (
        <span className="text-muted-foreground w-full text-xs">
          {opened ? i18n.t("home:galleryFlow.saved") : i18n.t("home:galleryFlow.billing")}
        </span>
      )}
    </div>
  );
}
