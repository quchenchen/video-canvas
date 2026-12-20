import { useState } from "react";
import { useNavigate } from "react-router";
import { ArrowRight } from "lucide-react";
import { GenerationFields } from "@/components/home/composer-params";
import { openParams, paramSummary } from "@/utils/tasks/capabilities";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useRemoteModels } from "@/hooks/use-models";
import { useComposerStore } from "@/store/composer";
import { stagedSkillDestination, clearSkillDestination } from "@/store/skill-destination";
import { matchesSeries, series } from "./ark-examples";
import { compatible, CASTING, type Recipe } from "./catalog";

/** 显式套用到已有的创作表单。这里只设置草稿，上传、估价和提交仍走原有创作流程。 */
export function RecipeForm({ item }: { item: Recipe }) {
  const navigate = useNavigate();
  const { models, status, reload } = useRemoteModels(item.kind);
  const remembered = useComposerStore((s) => s.modelByMode[item.kind]);
  const previous = useComposerStore((s) => s.text);
  const refs = useComposerStore((s) => s.refs);
  const sending = useComposerStore((s) => s.sending);
  const [carry] = useState(() => (item.scene === CASTING ? stagedSkillDestination("image") : null));
  const [text, setText] = useState(() =>
    carry?.skills.some((s) => s.name === CASTING) && carry.text?.trim()
      ? carry.text.trim() +
        "\n中性背景，左侧头像，右侧依次为正面、侧面、背面全身三视图。身高、服装、配饰保持一致，完整保留鞋子。"
      : item.example,
  );
  const [choice, setChoice] = useState<string>();
  const options = models.filter((m) => compatible(item, m));
  const family = item.family;
  // 先按实际能力过滤，再用公开名称推荐型号。自定义名称的接入点也允许用户自行选择。
  const suggested = family ? options.find((m) => matchesSeries(family, m)) : undefined;
  const selected = choice
    ? options.find((m) => m.key === choice)
    : (options.find((m) => m.key === remembered && (!family || matchesSeries(family, m))) ??
      suggested ??
      options.find((m) => m.key === remembered) ??
      options[0]);
  const [overrides, setOverrides] = useState<Record<string, Record<string, unknown>>>({});
  const saved = useComposerStore((s) => selected && s.paramsByModel[selected.key]);
  const ratio = selected?.capabilities.params?.aspect_ratio;
  // 只预填模型开放的枚举。用户在详情页手动调整的值优先。
  const preset =
    item.preferredRatio &&
    ratio?.open &&
    ratio.type === "enum" &&
    ratio.options?.includes(item.preferredRatio)
      ? { aspect_ratio: item.preferredRatio }
      : {};
  const preview = { ...saved, ...preset, ...(selected && overrides[selected.key]), op: item.op };
  const [replace, setReplace] = useState(false);
  const append = !!previous.trim() && !replace && !previous.includes(text.trim());
  const ready = status === "ready" && !!selected && !sending && !!text.trim();
  const apply = () => {
    if (!ready || !selected) return;
    const state = useComposerStore.getState();
    if (state.sending) return;
    const params = {
      ...state.paramsByModel[selected.key],
      ...preset,
      ...overrides[selected.key],
      op: item.op,
    };
    const prompt = append
      ? [state.text, text.trim()].join("\n")
      : !replace && state.text.includes(text.trim())
        ? state.text
        : text.trim();
    state.restore({
      mode: item.kind,
      modelId: selected.key,
      params,
      text: prompt,
      refs: state.refs,
      recipe: { title: item.title, op: item.op, imageCount: item.imageCount },
    });
    clearSkillDestination(carry);
    navigate("/");
  };
  return (
    <div className="mt-6 space-y-4">
      <label className="block space-y-2">
        <span className="text-sm font-medium">生成提示词</span>
        <Textarea
          value={text}
          rows={5}
          onChange={(e) => setText(e.target.value)}
          className="bg-card min-h-32 resize-y text-sm leading-relaxed"
        />
      </label>
      {status === "error" ? (
        <div role="alert" className="flex items-center gap-2 text-sm">
          模型加载失败
          <Button variant="outline" size="sm" onClick={() => void reload()}>
            重试
          </Button>
        </div>
      ) : status !== "ready" ? (
        <p role="status">正在检查模型…</p>
      ) : !options.length ? (
        <p role="status" className="text-muted-foreground text-sm">
          没有支持“{item.mode}”的可用模型，请检查模型配置。
        </p>
      ) : (
        <label className="flex flex-wrap items-center gap-3 text-sm">
          <span>生成模型</span>
          <select
            value={selected?.key ?? ""}
            onChange={(e) => setChoice(e.target.value)}
            className="border-input bg-card h-10 min-w-0 flex-1 rounded-lg border px-3"
          >
            {!selected && (
              <option disabled value="">
                请重选模型
              </option>
            )}
            {options.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {family && (
        <p className="text-muted-foreground text-xs leading-relaxed">
          推荐 {series[family].label}。
          {selected && !matchesSeries(family, selected)
            ? "当前按生成方式匹配，请核对模型名称和参数。"
            : "可用参数以所选模型为准。"}
        </p>
      )}
      {selected && openParams(selected.capabilities).length > 0 && (
        <details className="bg-card rounded-xl border px-4 text-sm">
          <summary className="focus-visible:ring-ring/60 cursor-pointer rounded py-3 outline-none focus-visible:ring-2">
            生成参数
            <span className="text-muted-foreground ml-2 text-xs">
              {paramSummary(selected.capabilities, preview)}
            </span>
          </summary>
          <div className="mb-4">
            <GenerationFields
              model={selected}
              params={preview}
              onChange={(key, value) =>
                setOverrides((prev) => ({
                  ...prev,
                  [selected.key]: { ...prev[selected.key], [key]: value },
                }))
              }
            />
          </div>
        </details>
      )}
      {(previous.trim() || refs.length > 0) && (
        <div className="bg-muted space-y-2 rounded-xl px-4 py-3 text-sm">
          <p>
            创作页已有{previous.trim() ? "未发送的文字" : ""}
            {refs.length ? " " + refs.length + " 份参考素材" : ""}。原有参考会保留。
          </p>
          {previous.trim() && (
            <>
              <p className="text-muted-foreground line-clamp-3 break-words">{previous}</p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={replace}
                  onChange={(e) => setReplace(e.target.checked)}
                />
                用模板替换原文
              </label>
            </>
          )}
        </div>
      )}
      <Button size="lg" disabled={!ready} data-testid="apply-recipe" onClick={apply}>
        {append ? "追加到创作草稿" : "带入" + (item.kind === "video" ? "视频" : "图片") + "生成"}
        <ArrowRight />
      </Button>
      <p className="text-muted-foreground text-xs leading-relaxed">
        只填入草稿。请在创作页核对素材、生成参数和预计积分后再提交。
      </p>
    </div>
  );
}
