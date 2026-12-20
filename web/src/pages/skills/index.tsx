import i18n from "i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { ArrowLeft, ArrowRight, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkillPlaza } from "@/components/skills/skill-plaza";
import { SkillArt, SkillMeta } from "@/components/skills/skill-art";
import { RecipeForm } from "@/components/skills/recipe-form";
import {
  AUDIT,
  CASTING,
  STAGE,
  catalogEntries,
  entryPath,
  type Entry,
} from "@/components/skills/catalog";
import { useSkillCatalog } from "@/hooks/use-skill-catalog";
import { useAgentModelCatalog } from "@/hooks/use-agent-controller";
import { deliverSkillTo, getSkillOrigin, returnSkillToOrigin } from "@/store/skill-mount";
import { stageSkillDestination } from "@/store/skill-destination";
import { skillAlias } from "@/utils/agent/skills";

type BrowseState = { from?: string; offset?: number; focus?: string };
function listState(value: unknown): BrowseState {
  if (!value || typeof value !== "object") return {};
  const { from, offset, focus } = value as BrowseState;
  return {
    from: typeof from === "string" && /^\/skills(?:\?|$)/.test(from) ? from : undefined,
    offset: typeof offset === "number" ? offset : 0,
    focus: typeof focus === "string" ? focus : undefined,
  };
}

/** 从左侧导航进入时直接选择使用方式，从编辑器进入时回到发起请求的那次对话。 */
export default function SkillsPage() {
  const { skills, status, reload } = useSkillCatalog(true);
  const { models, failed, retry } = useAgentModelCatalog();
  const { kind, name } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const state = listState(location.state);
  const entries = useMemo(() => catalogEntries(skills), [skills]);
  // 已分享的旧版白模链接仍可直达同一张案例，但使用时必须进入导演台。
  const item = entries.find(
    (s) => s.id === name && (s.kind === kind || (kind === "skill" && s.scene === STAGE)),
  );
  const [origin] = useState(getSkillOrigin);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const loading = status === "loading";
  const unavailable = failed || !models?.length;
  const needsTarget = (s: Entry) =>
    s.scene === STAGE
      ? origin?.kind !== "director"
      : s.kind === "workflow" && origin?.kind !== "editor" && origin?.kind !== "director";
  const label = (s: Entry) => {
    if (!s.skill)
      return s.kind === "image" ? i18n.t("home:galleryFlow.apply") : i18n.t("home:galleryFlow.try");
    if (s.scene === STAGE)
      return needsTarget(s)
        ? i18n.t("home:galleryFlow.chooseDirector")
        : i18n.t("home:galleryFlow.returnDirector");
    if (needsTarget(s))
      return s.id === AUDIT
        ? i18n.t("home:galleryFlow.existing")
        : i18n.t("home:galleryFlow.chooseCanvas");
    return origin ? i18n.t("home:galleryFlow.returnChat") : i18n.t("home:galleryFlow.use");
  };
  const disabled = (s: Entry) => busy || (!!s.skill && (unavailable || status !== "ready"));
  useEffect(() => {
    if (name) {
      document.documentElement.scrollTop = 0;
      return;
    }
    if (loading) return;
    if (state.offset) document.documentElement.scrollTop = state.offset;
    if (state.focus)
      Array.from(document.querySelectorAll<HTMLElement>("[data-detail]"))
        .find((el) => el.dataset.detail === state.focus)
        ?.focus({ preventScroll: true });
  }, [name, loading, state.offset, state.focus]);
  function detail(entry: Entry) {
    setError("");
    const browse = name
      ? state
      : { from: location.pathname + location.search, offset: window.scrollY, focus: entry.id };
    navigate(entryPath(entry), { state: browse, replace: !!name });
  }
  function back() {
    setError("");
    navigate(state.from ?? "/skills", {
      state: { offset: state.offset, focus: state.focus },
      replace: true,
    });
  }
  async function useEntry(entry: Entry, example = false) {
    if (locked.current || disabled(entry)) return;
    if (!entry.skill) {
      detail(entry);
      return;
    }
    const delivery = {
      skills: [{ name: entry.id, title: entry.title }],
      ...(example && entry.example ? { text: entry.example } : {}),
    };
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (needsTarget(entry)) {
        stageSkillDestination(delivery);
        navigate("/skills/choose-canvas", { state: { from: location.pathname + location.search } });
      } else if (origin) await returnSkillToOrigin(delivery);
      else {
        deliverSkillTo("personal", delivery);
        navigate("/assistant");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : i18n.t("home:galleryFlow.addFailed"));
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  const related = item && entries.find((other) => other !== item && other.scene === item.scene);
  return (
    <div className="@container mx-auto w-full max-w-320 px-4 pt-3 pb-24 md:px-10 md:pt-5">
      {name && (
        <Button
          className="text-muted-foreground mb-5 -ml-2"
          variant="ghost"
          aria-label={i18n.t("home:galleryFlow.backGallery")}
          onClick={back}
        >
          <ArrowLeft />
          {i18n.t("home:galleryFlow.gallery")}
        </Button>
      )}
      {origin && (
        <p className="text-muted-foreground mb-3 text-sm">
          {i18n.t("home:galleryFlow.origin")}
          {origin.label}
          {i18n.t("home:galleryFlow.originHint")}
        </p>
      )}
      {status === "error" && (
        <div
          role="alert"
          className="bg-card mb-4 flex items-center justify-between gap-3 rounded-xl border p-4 text-sm"
        >
          {i18n.t("home:galleryFlow.skillError")}
          <Button data-testid="retry-catalog" variant="outline" onClick={() => void reload()}>
            <RotateCcw />
            {i18n.t("home:galleryFlow.retry")}
          </Button>
        </div>
      )}
      {(failed || models?.length === 0) && (!item || item.skill) && (
        <div
          className="bg-muted mb-4 flex items-center justify-between gap-3 rounded-xl px-4 py-2 text-sm"
          role="status"
        >
          {failed ? i18n.t("home:galleryFlow.modelsFailed") : i18n.t("home:galleryFlow.noModels")}
          <Button size="sm" variant="outline" onClick={retry}>
            {i18n.t("home:galleryFlow.recheck")}
          </Button>
        </div>
      )}
      {error && (
        <p
          role="alert"
          className="bg-card text-destructive sticky top-16 z-10 mb-4 rounded-xl border px-4 py-3 text-sm"
        >
          {error}
        </p>
      )}
      {!name ? (
        <SkillPlaza
          entries={entries}
          loading={loading}
          detail={detail}
          use={useEntry}
          disabled={disabled}
          label={label}
        />
      ) : !item ? (
        <p role="status">
          {loading
            ? i18n.t("home:galleryFlow.loading")
            : status === "error"
              ? i18n.t("home:galleryFlow.detailFailed")
              : i18n.t("home:galleryFlow.missing")}
        </p>
      ) : (
        <div
          key={entryPath(item)}
          className="grid items-start gap-7 @3xl:grid-cols-[1.25fr_1fr] @5xl:gap-10"
        >
          <div>
            <SkillArt item={item} large />
            {item.steps.length > 0 && (
              <div className="bg-card mt-5 rounded-2xl border p-5">
                <h2 className="mb-2 text-base font-semibold">
                  {item.skill
                    ? i18n.t("home:galleryFlow.exampleOutput")
                    : i18n.t("home:galleryFlow.exampleSteps")}
                </h2>
                <ol className="divide-y">
                  {item.steps.map((text, i) => (
                    <li
                      key={text}
                      className="text-foreground/75 flex items-baseline gap-4 py-3 text-sm leading-relaxed"
                    >
                      <span className="text-muted-foreground text-xs tabular-nums">0{i + 1}</span>
                      {text}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
          <div>
            <div className="flex items-center gap-3">
              <SkillMeta item={item} />
              {item.skill && (
                <code className="text-muted-foreground text-xs">
                  /{item.skill.source === "builtin" ? skillAlias(item.id) : item.id}
                </code>
              )}
            </div>
            <h1 className="my-3 text-2xl leading-tight font-semibold tracking-tight @4xl:text-[30px]">
              {item.title}
            </h1>
            <p className="text-foreground/75 text-sm leading-relaxed">{item.value}</p>
            <h2 className="mt-6 mb-1 text-sm font-semibold">
              {i18n.t("home:galleryFlow.required")}
            </h2>
            <p className="text-foreground/75 text-sm leading-relaxed">{item.need}</p>
            {item.skill ? (
              <>
                {item.example && (
                  <div className="bg-card my-6 space-y-3 rounded-2xl border p-5">
                    <h2 className="text-sm font-semibold">
                      {i18n.t("home:galleryFlow.suggestions")}
                    </h2>
                    <p className="text-sm leading-relaxed">{item.example}</p>
                    <Button
                      variant="outline"
                      disabled={disabled(item)}
                      onClick={() => void useEntry(item, true)}
                    >
                      <Plus />
                      {i18n.t("home:galleryFlow.useExample")}
                    </Button>
                  </div>
                )}
                <Button
                  size="lg"
                  data-testid="use-skill"
                  className="my-3"
                  disabled={disabled(item)}
                  onClick={() => void useEntry(item)}
                >
                  {needsTarget(item)
                    ? label(item)
                    : origin
                      ? i18n.t("home:galleryFlow.bring") + origin.label
                      : i18n.t("home:galleryFlow.useInAgent")}
                  <ArrowRight />
                </Button>
                <p className="text-muted-foreground text-xs leading-relaxed">
                  {item.id === CASTING
                    ? i18n.t("home:galleryFlow.characterHint")
                    : i18n.t("home:galleryFlow.draftOnly")}
                </p>
              </>
            ) : (
              <RecipeForm item={item} />
            )}
            {related && (
              <Button variant="link" className="mt-3 px-0" onClick={() => detail(related)}>
                {related.skill
                  ? i18n.t("home:galleryFlow.related") + related.short
                  : related.id === "costume-plate"
                    ? i18n.t("home:galleryFlow.threeViews")
                    : i18n.t("home:galleryFlow.try") + related.short}
                <ArrowRight />
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
