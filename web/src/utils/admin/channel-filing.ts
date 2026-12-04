import type {
  ChannelFilingInitializeResult,
  ChannelFilingView,
  ChannelUpdateRequest,
  ChannelView,
} from "@/api/admin/ai/type.d";

import { filingSiteOf } from "./channel-form";

type FilingKeys = { access: string; secret: string };
type ChannelEditActions = {
  update: (key: string, input: ChannelUpdateRequest) => Promise<ChannelView>;
  saveKeys: (key: string, access: string, secret: string) => Promise<unknown>;
  initialize: (key: string) => Promise<ChannelFilingInitializeResult>;
  onPersisted: (view: ChannelView, keysSaved: boolean) => void;
};

function filingView(channel: ChannelView): ChannelFilingView {
  return (
    channel.filing ?? {
      enabled: false,
      group_id: "",
      project_name: "",
      site: filingSiteOf(channel.base_url),
      access_key_set: false,
      secret_key_set: false,
    }
  );
}

export async function persistChannelEdit(
  channel: ChannelView,
  update: ChannelUpdateRequest,
  keys: FilingKeys | undefined,
  initialize: boolean,
  actions: ChannelEditActions,
) {
  let saved = channel;
  if (Object.keys(update).length > 0) {
    saved = await actions.update(channel.key, update);
    actions.onPersisted(saved, false);
  }
  if (keys) {
    await actions.saveKeys(channel.key, keys.access, keys.secret);
    saved = {
      ...saved,
      filing: { ...filingView(saved), access_key_set: true, secret_key_set: true },
    };
    actions.onPersisted(saved, true);
  }
  if (!initialize) return;

  const result = await actions.initialize(channel.key);
  if (result.group) {
    const filing = {
      ...filingView(saved),
      group_id: result.group.id,
      project_name: result.group.project || filingView(saved).project_name || "default",
      site: result.site,
    };
    actions.onPersisted({ ...saved, filing }, false);
  }
  return result;
}
