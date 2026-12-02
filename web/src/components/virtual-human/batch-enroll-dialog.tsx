import { useRef, useState, type FormEvent } from "react";
import { Loader2, X } from "lucide-react";

import type { AssetDto } from "@/api/asset/type";
import { batchCreateVirtualHumans, VIRTUAL_HUMAN_BATCH_MAX } from "@/api/virtual-human";
import type {
  BatchEnrollResultDto,
  FilingChannelDto,
  VirtualHumanDto,
} from "@/api/virtual-human/type";
import { AssetCover } from "@/components/assets/asset-card";
import { AssetPickerDialog } from "@/components/assets/asset-picker-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  channelTitle,
  defaultHumanName,
  pickerCloseAction,
  validateHumanName,
} from "@/utils/virtual-human/virtual-human";

/** 待提交的一行：素材 + 可改的名称 */
type BatchItem = { asset: AssetDto; name: string };

/**
 * 批量加入真人库：从个人资产库 / 生成历史一次选最多 20 张图片，每张图新建一个真人，
 * 提交到勾选的备案渠道（默认全选，方舟与 BytePlus 各自备案、互不顶掉）。
 * 单张失败不影响其余：提交后由调用方统一提示成功与失败的数量，失败的图片仍在资产库里，可以单独再试。
 * @param open 是否打开
 * @param humans 已有的真人，用来标出已在真人库的图片
 * @param channels 可备案的渠道
 * @param onOpenChange 打开状态变化
 * @param onDone 提交完成，拿到成功创建的真人
 */
export function BatchEnrollDialog({
  open,
  humans,
  channels,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  humans: VirtualHumanDto[];
  channels: FilingChannelDto[];
  onOpenChange: (open: boolean) => void;
  onDone: (result: BatchEnrollResultDto) => void;
}) {
  /** null 表示还在选图那一步 */
  const [items, setItems] = useState<BatchItem[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  /**
   * 选图弹窗确认后会先 onConfirm 再 onOpenChange(false)：两个回调都在同一次点击里。
   * 用这个标记区分「确认后关闭（要进第二步）」和「用户取消（整个关掉）」，
   * 否则取消逻辑会把刚填好的第二步数据清掉，表现成点了没反应。
   */
  const confirmed = useRef(false);

  const close = () => {
    if (saving) return;
    setItems(null);
    onOpenChange(false);
  };

  const start = (assets: AssetDto[]) => {
    confirmed.current = true;
    setItems(assets.map((asset) => ({ asset, name: defaultHumanName(asset.fileName) })));
    setPicked(channels.map((c) => c.key));
  };

  const onPickerOpenChange = (next: boolean) => {
    if (next) return;
    const action = pickerCloseAction(confirmed.current);
    confirmed.current = false;
    if (action === "advance") return; // 确认导致的关闭：留在第二步
    close();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!items || saving || picked.length === 0) return;
    const valid = items.flatMap((it) => {
      const result = validateHumanName(it.name);
      return result.ok ? [{ assetId: it.asset.id, name: result.name }] : [];
    });
    if (valid.length === 0) return;
    setSaving(true);
    try {
      const result = await batchCreateVirtualHumans(
        valid,
        picked.length === channels.length ? undefined : picked,
      );
      onDone(result);
      setItems(null);
      onOpenChange(false);
    } catch {
      // 提示由请求层统一弹，留在弹窗里让用户改完再试
    } finally {
      setSaving(false);
    }
  };

  const owner = new Set(
    humans.flatMap((h) => h.images.flatMap((img) => (img.asset ? [img.asset.id] : []))),
  );
  const validCount = (items ?? []).filter((it) => validateHumanName(it.name).ok).length;

  return (
    <>
      <AssetPickerDialog
        open={open && items === null}
        onOpenChange={onPickerOpenChange}
        kind="image"
        limit={VIRTUAL_HUMAN_BATCH_MAX}
        title="选择要加入真人库的图片"
        confirmLabel="下一步"
        reasonOf={(asset) => (owner.has(asset.id) ? "已在真人库" : null)}
        onConfirm={start}
      />

      <Dialog open={open && items !== null} onOpenChange={(next) => !next && close()}>
        <DialogContent className="flex max-h-[min(88svh,44rem)] flex-col sm:max-w-lg">
          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
            <DialogHeader>
              <DialogTitle>批量加入真人库（{items?.length ?? 0} 张）</DialogTitle>
              <DialogDescription>
                每张图片新建一个真人，名称默认取文件名；名称不合法的图片不会提交。
              </DialogDescription>
            </DialogHeader>

            {channels.length > 1 && (
              <div className="grid gap-1.5">
                <span className="text-muted-foreground text-xs">备案渠道</span>
                <ul className="flex flex-wrap gap-1.5">
                  {channels.map((c) => {
                    const on = picked.includes(c.key);
                    return (
                      <li key={c.key}>
                        <button
                          type="button"
                          aria-pressed={on}
                          title={channelTitle(c)}
                          onClick={() =>
                            setPicked((prev) =>
                              prev.includes(c.key)
                                ? prev.filter((k) => k !== c.key)
                                : [...prev, c.key],
                            )
                          }
                          className={cn(
                            "focus-visible:ring-ring/60 h-6 rounded-full px-2.5 text-[11px] outline-none focus-visible:ring-3",
                            on
                              ? "bg-primary text-primary-foreground"
                              : "bg-chrome-hover ring-chrome-border text-muted-foreground ring-1",
                          )}
                        >
                          {c.siteLabel}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {picked.length === 0 && (
                  <span role="alert" className="text-destructive text-xs">
                    至少选择一个渠道
                  </span>
                )}
              </div>
            )}

            <ul className="min-h-0 flex-1 divide-y overflow-y-auto rounded-lg border">
              {items?.map((it, i) => {
                const result = validateHumanName(it.name);
                return (
                  <li key={it.asset.id} className="flex items-center gap-3 px-3 py-2">
                    <div className="bg-muted relative size-10 shrink-0 overflow-hidden rounded-md">
                      <AssetCover asset={it.asset} />
                    </div>
                    <div className="grid min-w-0 flex-1 gap-1">
                      <Input
                        value={it.name}
                        aria-label={`第 ${i + 1} 张的名称`}
                        aria-invalid={!result.ok}
                        placeholder="名称"
                        disabled={saving}
                        onChange={(event) =>
                          setItems((prev) =>
                            prev
                              ? prev.map((row, j) =>
                                  j === i ? { ...row, name: event.target.value } : row,
                                )
                              : prev,
                          )
                        }
                      />
                      {!result.ok && (
                        <span role="alert" className="text-destructive text-[11px]">
                          {result.message}
                        </span>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`移除第 ${i + 1} 张`}
                      disabled={saving || (items?.length ?? 0) <= 1}
                      onClick={() => setItems((prev) => prev?.filter((_, j) => j !== i) ?? prev)}
                    >
                      <X />
                    </Button>
                  </li>
                );
              })}
            </ul>

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setItems(null)}
              >
                重新选择
              </Button>
              <Button type="button" variant="outline" onClick={close} disabled={saving}>
                取消
              </Button>
              <Button type="submit" disabled={saving || validCount === 0 || picked.length === 0}>
                {saving && <Loader2 className="animate-spin" />}
                {saving ? "正在提交备案…" : `提交 ${validCount} 个`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
