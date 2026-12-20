import { inspectStoredStage3D } from "@/utils/stage3d/migrate";
/** 只有无法打开的存档提示只读。已支持的版本交给编辑器读取和升级。 */
export function storedStageNotice(value: unknown) {
  if (inspectStoredStage3D(value).kind !== "unsupported") return;
  if (
    value &&
    typeof value === "object" &&
    "version" in value &&
    typeof value.version === "number" &&
    Number.isSafeInteger(value.version) &&
    value.version > 2
  )
    return "nodeBody.unsupported" as const;
  return "nodeBody.unreadable" as const;
}
