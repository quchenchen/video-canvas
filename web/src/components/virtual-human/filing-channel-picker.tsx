import type { FilingChannelOption } from "@/api/virtual-human/type";

/** 以服务端站点标识显示渠道，保留自定义渠道键以区分同站点账号。 */
export function filingChannelLabel(site: string, key: string) {
  const name = site === "cn-beijing" ? "方舟" : site === "ap-southeast-1" ? "BytePlus" : "";
  return name ? `${name} · ${key}` : key;
}

/** 在选图和批量预检中使用同一组渠道选项。 */
export function FilingChannelPicker({
  channels,
  selected,
  disabled,
  onChange,
}: {
  channels: FilingChannelOption[];
  selected: string[];
  disabled: boolean;
  onChange: (channels: string[]) => void;
}) {
  if (channels.length < 2) return null;
  return (
    <fieldset disabled={disabled} className="grid gap-1 text-sm">
      <legend className="mb-1">备案渠道</legend>
      {channels.map(({ key, site }) => (
        <label key={key} className="flex min-h-8 items-center gap-2">
          <input
            type="checkbox"
            checked={selected.includes(key)}
            onChange={(event) =>
              onChange(
                event.target.checked ? [...selected, key] : selected.filter((id) => id !== key),
              )
            }
          />
          {filingChannelLabel(site, key)}
        </label>
      ))}
    </fieldset>
  );
}
