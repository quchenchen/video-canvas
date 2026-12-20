import i18n from "i18next";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import {
  ArrowLeft,
  ArrowRight,
  Box,
  ChevronLeft,
  ChevronRight,
  Layers,
  LockKeyhole,
  Plus,
  Search,
  Workflow,
} from "lucide-react";
import { getAgentModels } from "@/api/agent";
import { createCanvas, getCanvasList } from "@/api/canvas";
import { checkSkillCanvas, directorCanvas, type DirectorOption } from "@/api/canvas/skill-target";
import { canvasSharing, type SharedDrama } from "@/api/drama/share";
import { AUDIT, STAGE } from "@/components/skills/catalog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { clearSkillDestination, stagedSkillDestination } from "@/store/skill-destination";
import { deliverSkillTo } from "@/store/skill-mount";
import { authorizeCanvasPlan, buildCanvasRequest } from "@/store/canvas-plan";
import { openCanvasWindow } from "@/utils/home/canvas-window";

type Results = { items: SharedDrama[]; total: number };
const size = 24;

/** 只在用户点击后才校验目标或新建。未完成交接时，选择和文字都留在本页。 */
export default function ChooseCanvas() {
  const [continuation] = useState(() => stagedSkillDestination("continue"));
  const currentDelivery = () => stagedSkillDestination(continuation ? "continue" : "canvas");
  const [delivery] = useState(currentDelivery);
  const [shared, setShared] = useState(false);
  const [search, setSearch] = useState("");
  const [keyword, setKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [response, setResponse] = useState<{ key: string; value: Results | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = [shared, page, retry, keyword].join(":");
  const failed = response?.key === key && !response.value;
  const results = response?.key === key ? response.value : null;
  const [error, setError] = useState("");
  const [build, setBuild] = useState(false);
  const [carry, setCarry] = useState(true);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const locked = useRef(false);
  const alive = useRef(true);
  const inspect = delivery?.skills.some((s) => s.name === AUDIT);
  const stage = delivery?.skills.some((s) => s.name === STAGE);
  const [directors, setDirectors] = useState<{
    key: string;
    target: string;
    items: DirectorOption[];
  } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!delivery || finished) return;
    let active = true;
    const request = shared
      ? canvasSharing.list(keyword, page).then((r) => ({ items: r.list ?? [], total: r.total }))
      : getCanvasList({ keyword, page, page_size: size });
    void request
      .then((value) => {
        if (active) setResponse({ key, value });
      })
      .catch(() => {
        if (active) setResponse({ key, value: null });
      });
    return () => {
      active = false;
    };
  }, [delivery, finished, keyword, page, key, shared]);
  function back() {
    const from = location.state?.from;
    if (!delivery || finished) navigate("/skills", { replace: true });
    else if (typeof from === "string" && /^\/skills(?:[/?]|$)/.test(from))
      navigate(from, { replace: true });
    else navigate("/assistant", { replace: true });
  }
  async function choose(id?: string, selectedDirector?: string) {
    if (locked.current || !delivery || (!id && (inspect || continuation))) return;
    if (currentDelivery() !== delivery) {
      setError(i18n.t("home:galleryFlow.expired"));
      return;
    }
    locked.current = true;
    setBusy(true);
    setError("");
    // 首次选择导演台时在本页直接进入工作台，多台才展开节点列表。
    const tab = continuation || (stage && id && !selectedDirector) ? null : openCanvasWindow();
    try {
      const models = await getAgentModels();
      if (!models.length) throw new Error(i18n.t("home:galleryFlow.unavailable"));
      if (!alive.current || currentDelivery() !== delivery) {
        tab?.cancel();
        return;
      }
      let target = id;
      let path: string;
      let directorNodeId = selectedDirector;
      let createDirectorIfMissing = false;
      if (target) {
        const result = await checkSkillCanvas(
          target,
          shared,
          stage ? "director" : inspect ? "inspect" : "canvas",
        );
        if (stage && !selectedDirector && result.directors.length <= 1) {
          directorNodeId = result.directors[0]?.id ?? result.newDirectorId;
          createDirectorIfMissing = result.directors.length === 0;
        } else if (stage && !result.directors.some((d) => d.id === selectedDirector)) {
          tab?.cancel();
          if (alive.current && currentDelivery() === delivery) {
            setDirectors({ key, target, items: result.directors });
            if (selectedDirector) setError(i18n.t("home:galleryFlow.changed"));
          }
          return;
        }
        path = result.path;
      } else {
        if (stage) directorNodeId = crypto.randomUUID();
        const created = await createCanvas(
          directorNodeId ? directorCanvas(directorNodeId) : undefined,
        );
        target = created.id;
        path = "/canvas/" + target;
      }
      if (!alive.current || currentDelivery() !== delivery) {
        tab?.cancel();
        return;
      }
      const batch = {
        skills: delivery.skills,
        ...(directorNodeId ? { directorNodeId } : {}),
        ...(createDirectorIfMissing ? { createDirectorIfMissing: true } : {}),
        ...(carry && delivery.text ? { text: delivery.text } : {}),
      };
      const destination = target;
      if (continuation && build && batch.text && !inspect && !stage) {
        const state = authorizeCanvasPlan(destination, {
          ...batch,
          text:
            buildCanvasRequest + "\n\n" + i18n.t("home:galleryFlow.reference") + "\n" + batch.text,
        });
        navigate(path, { replace: true, state });
      } else if (!tab?.go(path, (win) => deliverSkillTo(destination, batch, win))) {
        deliverSkillTo(destination, batch);
        navigate(path, { replace: true });
      }
      clearSkillDestination(delivery);
      setFinished(true);
    } catch (e) {
      tab?.cancel();
      if (alive.current)
        setError(e instanceof Error ? e.message : i18n.t("home:galleryFlow.accessError"));
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4 pb-20 md:px-10">
      <Button
        className="text-muted-foreground mb-6 -ml-2"
        variant="ghost"
        disabled={busy}
        onClick={back}
      >
        <ArrowLeft />
        {delivery && !finished
          ? i18n.t("home:galleryFlow.back")
          : i18n.t("home:galleryFlow.backGallery")}
      </Button>
      <h1 className="mb-3 text-[28px] font-semibold tracking-tight">
        {stage
          ? i18n.t("home:galleryFlow.chooseStage")
          : continuation
            ? i18n.t("home:galleryFlow.chooseExisting")
            : i18n.t("home:galleryFlow.chooseCanvas")}
      </h1>
      {!delivery || finished ? (
        <p role="status">
          {finished
            ? stage
              ? i18n.t("home:galleryFlow.checkDirector")
              : i18n.t("home:galleryFlow.checkDraft")
            : i18n.t("home:galleryFlow.noSelection")}
        </p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            {continuation
              ? i18n.t("home:galleryFlow.inspectHint")
              : stage
                ? i18n.t("home:galleryFlow.directorHint")
                : inspect
                  ? i18n.t("home:galleryFlow.contentRequired")
                  : i18n.t("home:galleryFlow.handoffHint")}
          </p>
          <section className="bg-card my-6 space-y-2 rounded-2xl border p-4 text-sm">
            <h2 className="font-medium">
              {delivery.skills.map((s) => s.title).join("、") || i18n.t("home:galleryFlow.plan")}
            </h2>
            {delivery.text && (
              <>
                <p className="text-muted-foreground max-h-40 overflow-y-auto break-words whitespace-pre-wrap">
                  {delivery.text}
                </p>
                {continuation && !inspect && !stage && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={build}
                      onChange={(e) => setBuild(e.target.checked)}
                    />
                    {i18n.t("home:galleryFlow.buildOnOpen")}
                  </label>
                )}
                {!continuation && delivery.skills.length > 0 && (
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={carry}
                      onChange={(e) => setCarry(e.target.checked)}
                    />
                    {i18n.t("home:galleryFlow.includeText")}
                  </label>
                )}
              </>
            )}
          </section>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={busy}
              variant={!shared ? "secondary" : "ghost"}
              aria-pressed={!shared}
              onClick={() => {
                setPage(1);
                setShared(false);
                setError("");
              }}
            >
              {i18n.t("home:galleryFlow.mine")}
            </Button>
            <Button
              disabled={busy}
              variant={shared ? "secondary" : "ghost"}
              aria-pressed={shared}
              data-testid="shared-toggle"
              onClick={() => {
                setPage(1);
                setShared(true);
                setError("");
              }}
            >
              {i18n.t("home:galleryFlow.shared")}
            </Button>
            {!inspect && !continuation && (
              <Button
                className="ml-auto"
                data-testid="new-canvas"
                disabled={busy}
                onClick={() => void choose()}
              >
                <Plus />
                {stage
                  ? i18n.t("home:galleryFlow.newDirector")
                  : i18n.t("home:galleryFlow.newCanvas")}
              </Button>
            )}
          </div>
          <label className="relative my-4 block">
            <Search aria-hidden className="text-muted-foreground absolute top-2.5 left-3 size-4" />
            <Input
              aria-label={i18n.t("home:galleryFlow.search")}
              className="bg-card pl-9"
              value={search}
              disabled={busy}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={i18n.t("home:galleryFlow.searchName")}
            />
          </label>
          {error && (
            <p className="text-destructive mb-4 text-sm" role="alert">
              {error}
            </p>
          )}
          {busy && (
            <p role="status" className="text-muted-foreground mb-3 text-sm">
              {i18n.t("home:galleryFlow.checking")}
            </p>
          )}
          {failed ? (
            <div role="alert">
              {i18n.t("home:galleryFlow.listFailed")}{" "}
              <Button variant="outline" onClick={() => setRetry((v) => v + 1)}>
                {i18n.t("home:galleryFlow.retry")}
              </Button>
            </div>
          ) : !results ? (
            <Skeleton className="h-20 rounded-xl motion-reduce:animate-none" />
          ) : !results.items.length ? (
            <p className="text-muted-foreground py-10 text-center text-sm">
              {keyword ? i18n.t("home:galleryFlow.noMatch") : i18n.t("home:galleryFlow.empty")}
            </p>
          ) : (
            <ul className="space-y-3">
              {results.items.map((item) => {
                const readOnly = shared && item.role !== "editor";
                const Icon = readOnly ? LockKeyhole : shared ? Layers : Workflow;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={busy || readOnly}
                      data-target={item.id}
                      onClick={() => void choose(item.id)}
                      className="bg-card hover:bg-muted focus-visible:ring-ring/60 flex w-full cursor-pointer items-center gap-4 rounded-xl border p-4 text-left outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Icon className="size-5 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.title}</span>
                        <span className="text-muted-foreground text-xs">
                          {readOnly
                            ? i18n.t("home:galleryFlow.readonly")
                            : shared
                              ? continuation && build
                                ? i18n.t("home:galleryFlow.collabBuild")
                                : i18n.t("home:galleryFlow.collabCheck")
                              : stage
                                ? i18n.t("home:galleryFlow.openOrCreate")
                                : continuation && build
                                  ? i18n.t("home:galleryFlow.continueHere")
                                  : i18n.t("home:galleryFlow.withDraft")}
                        </span>
                      </span>
                      {!readOnly && <ArrowRight className="size-4" />}
                    </button>
                    {stage && directors?.key === key && directors.target === item.id && (
                      <div className="mt-2 ml-4 grid gap-2 border-l pl-4">
                        {directors.items.map((d, index) => (
                          <Button
                            variant="outline"
                            className="h-auto min-h-10 justify-start"
                            key={d.id}
                            data-director={d.id}
                            disabled={busy}
                            onClick={() => void choose(item.id, d.id)}
                          >
                            <Box />
                            <span className="text-muted-foreground text-xs tabular-nums">
                              {index + 1}
                            </span>
                            <span className="min-w-0 truncate">{d.label}</span>
                            <span className="ml-auto text-xs">
                              {i18n.t("home:galleryFlow.openDirector")}
                            </span>
                            <ArrowRight />
                          </Button>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {results && results.total > size && (
            <div className="mt-5 flex items-center justify-center gap-4 text-sm tabular-nums">
              <Button
                size="icon"
                aria-label={i18n.t("home:galleryFlow.previous")}
                variant="outline"
                disabled={busy || page === 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft />
              </Button>
              {page} / {Math.ceil(results.total / size)}
              <Button
                size="icon"
                variant="outline"
                aria-label={i18n.t("home:galleryFlow.next")}
                disabled={busy || page * size >= results.total}
                onClick={() => setPage(page + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
