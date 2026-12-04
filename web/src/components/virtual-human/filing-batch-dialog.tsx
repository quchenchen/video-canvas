import { useState } from "react";
import type { AssetDto } from "@/api/asset/type";
import { VIRTUAL_HUMAN_MAX_IMAGES } from "@/api/virtual-human";
import {
  previewFilingBatch,
  submitFilingBatch,
  type FilingBatch,
  type FilingBatchInput,
  type FilingBatchItem,
  type FilingBatchMode,
} from "@/api/virtual-human/filing-batch";
import type { VirtualHumanDto } from "@/api/virtual-human/type";
import { AssetCover } from "@/components/assets/asset-card";
import { DialogSession } from "@/components/dialog-session";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/utils/requests/request";
import {
  defaultFilingName,
  filingItemReason,
  filingSubmissionItems,
} from "@/utils/virtual-human/filing-batch";
import { validateHumanName } from "@/utils/virtual-human/virtual-human";

import type { FilingChannelOption } from "@/api/virtual-human/type";
import { FilingChannelPicker } from "./filing-channel-picker";

type FilingBatchDialogProps = {
  assets: AssetDto[] | null;
  channels?: FilingChannelOption[];
  humans: VirtualHumanDto[];
  fixedHuman?: VirtualHumanDto;
  onClose: () => void;
  onAccepted?: (batch: FilingBatch) => void;
  onDone: (batch: FilingBatch) => void;
};

export function FilingBatchDialog(props: FilingBatchDialogProps) {
  const { assets, onClose } = props;
  const [shown, setShown] = useState(assets);
  if (assets && assets !== shown) setShown(assets);
  return (
    <Dialog open={assets !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-xl">
        <DialogSession open={assets !== null}>
          {shown && <FilingBatchForm {...props} assets={shown} />}
        </DialogSession>
      </DialogContent>
    </Dialog>
  );
}

function FilingBatchForm({
  assets,
  humans,
  fixedHuman,
  channels = [],
  onClose,
  onAccepted,
  onDone,
}: Omit<FilingBatchDialogProps, "assets"> & { assets: AssetDto[] }) {
  const [selectedChannels, setSelectedChannels] = useState(() => channels.map(({ key }) => key));
  const [mode, setMode] = useState<FilingBatchMode>(fixedHuman ? "existing" : "each");
  const [humanId, setHumanId] = useState(fixedHuman?.id ?? "");
  const [names, setNames] = useState(() =>
    assets.map((asset) => defaultFilingName(asset.fileName)),
  );
  const [name, setName] = useState(() => defaultFilingName(assets[0]?.fileName ?? null));
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<FilingBatchItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [result, setResult] = useState<FilingBatch | null>(null);
  const frozen = busy || requestKey !== null;
  const selectedHuman = fixedHuman ?? humans.find((human) => human.id === humanId);
  const free =
    mode === "each"
      ? null
      : Math.max(0, VIRTUAL_HUMAN_MAX_IMAGES - (selectedHuman?.images.length ?? 0));
  const canPreview =
    (channels.length < 2 || selectedChannels.length > 0) &&
    (mode === "each" || (mode === "new" ? validateHumanName(name).ok : Boolean(selectedHuman)));
  const ready = preview?.filter((item) => item.state === "ready").length ?? 0;
  const resetPreview = () => {
    setPreview(null);
    setRequestKey(null);
  };

  const run = async () => {
    const input: FilingBatchInput = {
      mode,
      channels: selectedChannels,
      human_id: mode === "existing" ? humanId : undefined,
      name: mode === "new" ? name : undefined,
      items: assets.map((asset, index) => ({
        asset_id: Number(asset.id),
        name: mode === "each" ? names[index] : undefined,
        skip: excluded.has(asset.id),
      })),
    };
    setBusy(true);
    try {
      if (!preview) {
        setPreview(await previewFilingBatch(input));
        return;
      }
      const key = requestKey ?? crypto.randomUUID();
      setRequestKey(key);
      const batch = await submitFilingBatch({
        ...input,
        items: filingSubmissionItems(input.items, preview),
        request_key: key,
      });
      setResult(batch);
      if (batch.items.some((item) => item.image_id)) onAccepted?.(batch);
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        resetPreview();
      }
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const accepted = new Set(
      result.items.filter((item) => item.state !== "skipped").map((item) => item.asset_id),
    ).size;
    return (
      <>
        <DialogTitle>
          {accepted > 0 ? `${accepted} 张已加入备案队列` : "本次没有图片入队"}
        </DialogTitle>
        <DialogDescription>关闭页面后，后台会继续处理已入队的图片。</DialogDescription>
        <ul className="max-h-52 space-y-1 overflow-auto text-sm">
          {result.items
            .filter((item) => item.reason)
            .map((item, index) => (
              <li key={`${item.asset_id}-${index}`}>
                {assets.find((asset) => asset.id === item.asset_id)?.fileName ?? item.name} ·{" "}
                {filingItemReason(item.reason!)}
              </li>
            ))}
        </ul>
        <div className="flex justify-end gap-2">
          {result.items.some((item) => item.state === "skipped") && (
            <Button
              variant="outline"
              onClick={() => {
                setResult(null);
                resetPreview();
              }}
            >
              调整选图
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            完成
          </Button>
          <Button onClick={() => onDone(result)}>查看备案进度</Button>
        </div>
      </>
    );
  }

  return (
    <>
      <DialogTitle>批量备案</DialogTitle>
      <DialogDescription>
        已选 {assets.length} 张{free === null ? "" : ` · 可用名额 ${free} 张`}
      </DialogDescription>
      <FilingChannelPicker
        channels={channels}
        selected={selectedChannels}
        disabled={frozen}
        onChange={(next) => {
          setSelectedChannels(next);
          resetPreview();
        }}
      />
      {!fixedHuman && (
        <label className="grid gap-1.5 text-sm">
          图片归属
          <select
            className="border-input bg-background rounded-md border p-2"
            disabled={frozen}
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as FilingBatchMode);
              resetPreview();
            }}
          >
            <option value="each">每张图新建一个真人</option>
            <option value="new">全部加入同一个新真人</option>
            <option value="existing">全部加入同一个已有真人</option>
          </select>
        </label>
      )}
      {!fixedHuman && mode === "existing" && (
        <select
          aria-label="已有真人"
          className="border-input bg-background rounded-md border p-2 text-sm"
          disabled={frozen}
          value={humanId}
          onChange={(event) => {
            setHumanId(event.target.value);
            resetPreview();
          }}
        >
          <option value="">选择真人</option>
          {humans.map((human) => (
            <option key={human.id} value={human.id}>
              {human.name} · 剩余 {Math.max(0, VIRTUAL_HUMAN_MAX_IMAGES - human.images.length)} 张
            </option>
          ))}
        </select>
      )}
      {fixedHuman && <p className="text-sm">加入「{fixedHuman.name}」</p>}
      {mode === "new" && (
        <Input
          aria-label="真人名称"
          value={name}
          disabled={frozen}
          placeholder="真人名称"
          onChange={(event) => {
            setName(event.target.value);
            resetPreview();
          }}
        />
      )}
      <ul className="min-h-0 divide-y overflow-auto">
        {assets.map((asset, index) => {
          const item = preview?.[index];
          return (
            <li key={asset.id} className="flex items-center gap-3 py-2 text-sm">
              <input
                type="checkbox"
                disabled={frozen}
                aria-label={`提交 ${asset.fileName ?? `图片 ${index + 1}`}`}
                checked={!excluded.has(asset.id)}
                onChange={(event) => {
                  const next = new Set(excluded);
                  if (event.target.checked) next.delete(asset.id);
                  else next.add(asset.id);
                  setExcluded(next);
                  resetPreview();
                }}
              />
              <div className="bg-muted relative size-10 shrink-0 overflow-hidden rounded">
                <AssetCover asset={asset} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate">{asset.fileName ?? `图片 ${index + 1}`}</p>
                {item && (
                  <p className="text-muted-foreground text-xs">
                    {item.reason ? filingItemReason(item.reason) : "可提交"}
                  </p>
                )}
                {item?.state === "ready" &&
                  mode === "each" &&
                  (names.some(
                    (other, position) =>
                      position !== index &&
                      other.trim() === names[index]?.trim() &&
                      !excluded.has(assets[position]!.id),
                  ) ||
                    humans.some((human) => human.name === names[index]?.trim())) && (
                    <p className="text-muted-foreground text-xs">有同名真人</p>
                  )}
              </div>
              {mode === "each" && (
                <Input
                  className="w-1/3"
                  aria-label={`第 ${index + 1} 张图的真人名称`}
                  value={names[index] ?? ""}
                  disabled={frozen}
                  onChange={(event) => {
                    const value = event.target.value;
                    setNames((current) =>
                      current.map((entry, position) => (position === index ? value : entry)),
                    );
                    resetPreview();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {requestKey && !busy && (
        <p role="status" className="text-muted-foreground text-sm">
          提交结果尚未确认。再次确认会沿用本次提交编号。
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        {preview && (
          <span aria-live="polite" className="text-muted-foreground mr-auto text-sm tabular-nums">
            可提交 {ready} · 跳过 {assets.length - ready}
          </span>
        )}
        <Button variant="outline" onClick={onClose} disabled={busy}>
          取消
        </Button>
        <Button
          onClick={() => void run()}
          disabled={busy || !canPreview || (!!preview && ready === 0)}
        >
          {busy
            ? "处理中…"
            : requestKey
              ? "确认提交结果"
              : preview
                ? `提交 ${ready} 张`
                : "检查并预览"}
        </Button>
      </div>
    </>
  );
}
