import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { testChannelFiling } from "@/api/admin/ai";
import type {
  ChannelFilingGroup,
  ChannelFilingInitializeResult,
  ChannelFilingQuery,
  ChannelFilingTestResult,
  ChannelFilingView,
} from "@/api/admin/ai/type.d";
import { FormField } from "@/components/admin-ui/form-field";
import { Notice } from "@/components/admin-ui/notice";
import { Tag } from "@/components/admin-ui/tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  filingSiteOf,
  isOfficialFilingHost,
  type ChannelFormState,
} from "@/utils/admin/channel-form";
import { errorMessage } from "@/utils/admin/errors";

import {
  FilingDiagnosticFeedback,
  FilingGroupPicker,
  filingGroupTypeLabel,
} from "./filing-group-picker";

type FilingSectionProps = {
  channelKey: string;
  form: ChannelFormState;
  filing?: ChannelFilingView;
  savedBaseUrl?: string;
  accessKey: string;
  secretKey: string;
  errors: Record<string, string>;
  disabled: boolean;
  hasChanges: boolean;
  initializing: boolean;
  initialization?: ChannelFilingInitializeResult;
  onInitialize: () => void;
  onPatch: (next: Partial<ChannelFormState>) => void;
  onAccessKey: (value: string) => void;
  onSecretKey: (value: string) => void;
};

export function FilingSection({
  channelKey,
  form,
  filing,
  savedBaseUrl,
  accessKey,
  secretKey,
  errors,
  disabled,
  hasChanges,
  initializing,
  initialization,
  onInitialize,
  onPatch,
  onAccessKey,
  onSecretKey,
}: FilingSectionProps) {
  const keysSet = !!filing?.access_key_set && !!filing.secret_key_set;
  const { filingEnabled, filingProjectName } = form;
  const groupId = form.filingGroupId.trim();
  const baseUrl = form.baseUrl.trim();
  const project = filingProjectName.trim() || "default";
  const access = accessKey.trim();
  const secret = secretKey.trim();
  const query: ChannelFilingQuery = {
    base_url: baseUrl,
    project_name: project,
    ...(access && secret ? { access_key: access, secret_key: secret } : {}),
  };
  const keysReady = access || secret ? !!access && !!secret : keysSet;
  const supportedSite = isOfficialFilingHost(baseUrl);
  const setupHint = !supportedSite
    ? "请先填写方舟或 BytePlus 的官方 Base URL。"
    : !keysReady
      ? "请先填写一对完整的 IAM 密钥。"
      : "";
  const site = filingSiteOf(baseUrl);
  const [showKeys, setShowKeys] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickedGroup, setPickedGroup] = useState<{ group: ChannelFilingGroup; site: string }>();
  const savedBinding =
    filingEnabled &&
    !!filing?.enabled &&
    !!groupId &&
    groupId === filing.group_id &&
    baseUrl === savedBaseUrl &&
    project === (filing.project_name.trim() || "default") &&
    !access &&
    !secret &&
    !setupHint;
  const { result, error, testing, verify } = useFilingGroupVerification({
    channelKey,
    baseUrl,
    project,
    access,
    secret,
    groupId,
    filingEnabled,
    keysSet,
    autoVerify: savedBinding && !initialization?.group,
  });
  const selected =
    result?.group ??
    initialization?.group ??
    (pickedGroup?.group.id === groupId &&
    pickedGroup.group.project === project &&
    pickedGroup.site === site
      ? pickedGroup.group
      : undefined);
  const disabledGroupActions = disabled || !!setupHint;

  return (
    <section className="divide-border divide-y rounded-lg border px-3" aria-label="虚拟人像库">
      <div className="flex flex-wrap items-center gap-2 py-3 text-sm">
        <Switch
          id="channel-filing"
          checked={filingEnabled}
          disabled={disabled}
          onCheckedChange={(enabled) => onPatch({ filingEnabled: enabled })}
        />
        <Label htmlFor="channel-filing">虚拟人像库</Label>
        {filingEnabled && (
          <Tag tone={groupId ? "neutral" : "warning"} className="ml-auto">
            {groupId ? "已选素材组" : "待设置素材组"}
          </Tag>
        )}
      </div>
      {filingEnabled && (
        <>
          <div className="space-y-3 py-3">
            <h3 className="text-sm font-medium">方舟配置</h3>
            <FormField label="项目名" htmlFor="channel-filing-project">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="channel-filing-project"
                  className="min-w-36 flex-1"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="default"
                  value={filingProjectName}
                  disabled={disabled}
                  onChange={(event) => onPatch({ filingProjectName: event.target.value })}
                />
                {supportedSite && <Tag tone="neutral">{site}</Tag>}
              </div>
            </FormField>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium">IAM 密钥</span>
              <Tag tone={keysSet ? "success" : "warning"}>{keysSet ? "密钥已配置" : "未配置"}</Tag>
              {keysSet && !accessKey && !secretKey && (
                <Button
                  className="ml-auto"
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-expanded={showKeys}
                  disabled={disabled}
                  onClick={() => setShowKeys((shown) => !shown)}
                >
                  {showKeys ? "收起" : "更换密钥"}
                </Button>
              )}
            </div>
            {(!keysSet || showKeys || accessKey || secretKey) && (
              <FilingKeysFields
                {...{ accessKey, secretKey, onAccessKey, onSecretKey, disabled }}
                replacing={keysSet}
                error={errors.filingKeys}
              />
            )}
          </div>
          <div className="space-y-3 py-3">
            <h3 className="text-sm font-medium">素材组</h3>
            {groupId && <FilingGroupSummary groupId={groupId} group={selected} />}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={groupId ? "outline" : "secondary"}
                aria-expanded={pickerOpen}
                disabled={disabled}
                onClick={() => setPickerOpen((open) => !open)}
              >
                {pickerOpen ? "收起素材组选项" : groupId ? "更换素材组" : "选择已有素材组"}
              </Button>
              {groupId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabledGroupActions || testing}
                  onClick={() => void verify()}
                >
                  {testing ? "校验中…" : "校验素材组"}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabledGroupActions}
                  onClick={onInitialize}
                >
                  {initializing
                    ? "正在初始化…"
                    : hasChanges
                      ? "保存并初始化 AIGC 素材组"
                      : "初始化 AIGC 素材组"}
                </Button>
              )}
            </div>
            {setupHint && <p className="text-muted-foreground text-xs">{setupHint}</p>}
            {!groupId && hasChanges && !setupHint && !initializing && (
              <p className="text-muted-foreground text-xs">初始化前会保存本弹窗中的修改。</p>
            )}
            {pickerOpen && (
              <FilingGroupPicker
                channelKey={channelKey}
                query={query}
                groupId={groupId}
                keyError={setupHint}
                disabled={disabled}
                onSelect={(value, group) => {
                  setPickedGroup(group ? { group, site } : undefined);
                  onPatch({ filingGroupId: value });
                  if (group) setPickerOpen(false);
                }}
              />
            )}
            {errors.filingGroupId && <Notice tone="danger">{errors.filingGroupId}</Notice>}
            <FilingFeedback {...{ result, error, testing, initialization }} />
          </div>
        </>
      )}
    </section>
  );
}

function FilingKeysFields({
  accessKey,
  secretKey,
  onAccessKey,
  onSecretKey,
  disabled,
  replacing,
  error,
}: Pick<
  FilingSectionProps,
  "accessKey" | "secretKey" | "onAccessKey" | "onSecretKey" | "disabled"
> & {
  replacing: boolean;
  error?: string;
}) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <FormField label="Access Key" htmlFor="channel-filing-ak">
          <Input
            id="channel-filing-ak"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={accessKey}
            disabled={disabled}
            aria-invalid={!!error}
            onChange={(event) => onAccessKey(event.target.value)}
          />
        </FormField>
        <FormField label="Secret Key" htmlFor="channel-filing-sk">
          <Input
            id="channel-filing-sk"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            value={secretKey}
            disabled={disabled}
            aria-invalid={!!error}
            onChange={(event) => onSecretKey(event.target.value)}
          />
        </FormField>
      </div>
      {error ? (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : replacing ? (
        <p className="text-muted-foreground text-xs">
          两项一起填写。都留空会继续使用已保存的密钥。
        </p>
      ) : null}
    </div>
  );
}

function FilingGroupSummary({ groupId, group }: { groupId: string; group?: ChannelFilingGroup }) {
  return (
    <div className="bg-muted/45 space-y-1 rounded-md px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="min-w-0 font-medium break-all">{group?.name || "当前素材组"}</span>
        {group && <Tag tone="neutral">{filingGroupTypeLabel(group.type)}</Tag>}
      </div>
      <p className="text-muted-foreground font-mono text-xs break-all">{groupId}</p>
    </div>
  );
}

function FilingFeedback({
  result,
  error,
  testing,
  initialization,
}: {
  result?: ChannelFilingTestResult;
  error: string;
  testing: boolean;
  initialization?: ChannelFilingInitializeResult;
}) {
  const group = result?.group ?? initialization?.group;
  const diagnostic = result?.diagnostic ?? initialization?.diagnostic;
  const supported = group?.type === "AIGC" || group?.type === "LivenessFace";
  return (
    <div className="space-y-2 text-xs break-words" role="status">
      {initialization?.group && (
        <p className="font-medium">
          {initialization.created ? "已创建并绑定 AIGC 素材组" : "已复用并绑定 AIGC 素材组"}
        </p>
      )}
      {testing && <p className="text-muted-foreground">正在读取素材组信息…</p>}
      {error ? (
        <p className="text-destructive">{error}</p>
      ) : diagnostic ? (
        <div className="space-y-1">
          {initialization && !initialization.group && <p>配置已保存，素材组尚未绑定。</p>}
          <FilingDiagnosticFeedback diagnostic={diagnostic} />
        </div>
      ) : group && !testing ? (
        <div className="text-muted-foreground space-y-1">
          <p>
            {supported
              ? "素材组可读取。上传权限和入库状态需提交备案验证。"
              : "此组类型不支持备案，请另选私域素材组。"}
          </p>
          {group.type === "LivenessFace" && <p>请提交该组认证真人的授权图片。</p>}
          {group.request_id && <p className="break-all">Request ID {group.request_id}</p>}
        </div>
      ) : null}
    </div>
  );
}

function useFilingGroupVerification({
  channelKey,
  baseUrl,
  project,
  access,
  secret,
  groupId,
  filingEnabled,
  keysSet,
  autoVerify,
}: {
  channelKey: string;
  baseUrl: string;
  project: string;
  access: string;
  secret: string;
  groupId: string;
  filingEnabled: boolean;
  keysSet: boolean;
  autoVerify: boolean;
}) {
  const [result, setResult] = useState<ChannelFilingTestResult>();
  const [error, setError] = useState("");
  const [testing, setTesting] = useState(false);
  const request = useRef(0);
  const verify = useCallback(async () => {
    const id = ++request.current;
    setTesting(true);
    setError("");
    try {
      const response = await testChannelFiling(channelKey, {
        base_url: baseUrl,
        project_name: project,
        group_id: groupId,
        ...(access && secret ? { access_key: access, secret_key: secret } : {}),
      });
      if (id === request.current) setResult(response);
    } catch (cause) {
      if (id !== request.current) return;
      setResult(undefined);
      setError(errorMessage(cause, "校验失败，请检查项目、素材组 ID 和 IAM 权限后重试。"));
    } finally {
      if (id === request.current) setTesting(false);
    }
  }, [channelKey, baseUrl, project, groupId, access, secret]);

  useLayoutEffect(() => {
    setResult(undefined);
    setError("");
    setTesting(false);
    return () => {
      request.current += 1;
    };
  }, [verify, filingEnabled, keysSet]);

  useEffect(() => {
    if (autoVerify) void verify();
  }, [autoVerify, verify]);

  return { result, error, testing, verify };
}
