import { useLayoutEffect, useRef, useState } from "react";

import { listChannelFilingGroups } from "@/api/admin/ai";
import type {
  ChannelFilingGroup,
  ChannelFilingDiagnostic,
  ChannelFilingGroupListResult,
  ChannelFilingGroupType,
  ChannelFilingQuery,
} from "@/api/admin/ai/type.d";
import { FormField } from "@/components/admin-ui/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errorMessage } from "@/utils/admin/errors";

const groupTypes = { AIGC: "虚拟人像", LivenessFace: "活体真人" };

export const filingGroupTypeLabel = (type: string) =>
  type === "AIGC" || type === "LivenessFace" ? groupTypes[type] : type;

export function FilingGroupPicker({
  channelKey,
  query,
  groupId,
  keyError,
  disabled,
  onSelect,
}: {
  channelKey: string;
  query: ChannelFilingQuery;
  groupId: string;
  keyError: string;
  disabled: boolean;
  onSelect: (id: string, group?: ChannelFilingGroup) => void;
}) {
  const [groupType, setGroupType] = useState<ChannelFilingGroupType>("AIGC");
  const [page, setPage] = useState<ChannelFilingGroupListResult>();
  const [failure, setFailure] = useState<ChannelFilingDiagnostic>();
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const { base_url, project_name, access_key, secret_key } = query;

  useLayoutEffect(() => {
    setPage(undefined);
    setFailure(undefined);
    setLoading(false);
    return () => {
      request.current += 1;
    };
  }, [channelKey, base_url, project_name, access_key, secret_key, keyError, groupType]);

  async function loadGroups(nextToken?: string) {
    if (keyError) {
      setFailure({ message: keyError });
      return;
    }
    const id = ++request.current;
    setLoading(true);
    setFailure(undefined);
    if (!nextToken) setPage(undefined);
    try {
      const result = await listChannelFilingGroups(channelKey, {
        ...query,
        group_type: groupType,
        next_token: nextToken,
      });
      if (id !== request.current) return;
      if (result.diagnostic) {
        setFailure(result.diagnostic);
        return;
      }
      setPage((previous) => ({
        ...result,
        items: Array.from(
          new Map(
            [...(nextToken ? (previous?.items ?? []) : []), ...result.items].map((group) => [
              group.id,
              group,
            ]),
          ).values(),
        ),
      }));
    } catch (cause) {
      if (id === request.current)
        setFailure({ message: errorMessage(cause, "查询素材组列表失败") });
    } finally {
      if (id === request.current) setLoading(false);
    }
  }

  const selected = page?.items.find((group) => group.id === groupId);
  return (
    <div className="bg-muted/30 flex flex-col gap-2 rounded-md p-3">
      <FormField label="素材组类型" htmlFor="channel-filing-group-type">
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={groupType}
            disabled={disabled}
            onValueChange={(value) => value && setGroupType(value)}
          >
            <SelectTrigger id="channel-filing-group-type">
              <SelectValue>{groupTypes[groupType]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="AIGC">{groupTypes.AIGC}</SelectItem>
              <SelectItem value="LivenessFace">{groupTypes.LivenessFace}</SelectItem>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || loading || !!keyError}
            onClick={() => void loadGroups()}
          >
            {loading ? "查询中…" : "查询素材组"}
          </Button>
        </div>
      </FormField>
      {!!page?.items.length && (
        <FormField label="查询结果" htmlFor="channel-filing-group-picker">
          <Select
            value={groupId || null}
            disabled={disabled || !page?.items.length}
            onValueChange={(value) => {
              const group = page?.items.find((item) => item.id === value);
              if (group) onSelect(group.id, group);
            }}
          >
            <SelectTrigger id="channel-filing-group-picker" className="w-full min-w-0">
              <SelectValue placeholder="请选择素材组">
                {selected
                  ? `${selected.name || selected.id} · ${selected.id}`
                  : groupId || undefined}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {page?.items.map((group) => (
                <SelectItem key={group.id} value={group.id}>
                  <span className="min-w-0 break-all">
                    {group.name ? `${group.name} · ${group.id}` : group.id}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
      )}
      {(failure || page || loading) && (
        <div role="status" className="text-muted-foreground text-xs break-words">
          {failure ? (
            <FilingDiagnosticFeedback diagnostic={failure} />
          ) : loading ? (
            <p>正在查询素材组…</p>
          ) : (
            page && (
              <p>
                {page.items.length
                  ? `${project_name} · ${groupTypes[groupType]} · 已查到 ${page.items.length} 组`
                  : `${project_name} 项目下暂无可选的${groupTypes[groupType]}素材组，已有组 ID 时可手动填写并测试。`}
                {page.request_id && ` · RequestId ${page.request_id}`}
              </p>
            )
          )}
        </div>
      )}
      {page?.next_token && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={disabled || loading}
          onClick={() => void loadGroups(page.next_token)}
        >
          加载更多素材组
        </Button>
      )}
      <details>
        <summary className="text-muted-foreground hover:text-foreground cursor-pointer text-xs">
          高级设置 · 手动填写素材组 ID
        </summary>
        <div className="mt-2">
          <FormField label="素材组 ID" htmlFor="channel-filing-group">
            <Input
              id="channel-filing-group"
              autoComplete="off"
              spellCheck={false}
              value={groupId}
              disabled={disabled}
              onChange={(event) => onSelect(event.target.value)}
            />
          </FormField>
        </div>
      </details>
    </div>
  );
}

export function FilingDiagnosticFeedback({ diagnostic }: { diagnostic: ChannelFilingDiagnostic }) {
  const details = [diagnostic.code, diagnostic.request_id && `RequestId ${diagnostic.request_id}`]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="space-y-1 text-destructive">
      <p>{diagnostic.message}</p>
      {details && <p className="text-xs break-all">{details}</p>}
    </div>
  );
}
