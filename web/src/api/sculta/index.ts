import service from "@/utils/requests/service";
import type { ScultaModelDto, ScultaStatusDto } from "./type";

/**
 * 查询当前站点的 Sculta 服务和预设。
 * @param signal 切换导演台或关闭时取消查询
 * @returns 当前能力和可选预设
 */
export async function getScultaStatus(signal: AbortSignal): Promise<ScultaStatusDto> {
  const status = await service.get<ScultaStatusDto>("/assets/sculta/status", undefined, {
    signal,
    silent: true,
  });
  return { ...status, presets: status.presets ?? [] };
}

/**
 * 仅传入服务端列出的预设，完成后由用户选择是否放入场景。
 * @param presetId 预设键
 * @param signal 取消构建的信号
 * @returns 已入库的模型和四视图
 */
export async function buildScultaModel(
  presetId: string,
  signal: AbortSignal,
): Promise<ScultaModelDto> {
  const model = await service.post<ScultaModelDto>(
    "/assets/sculta/build",
    { presetId },
    { signal, silent: true },
  );
  if (
    typeof model.assetId !== "string" ||
    !model.assetId ||
    !model.preview?.startsWith("data:image/png;base64,") ||
    !Array.isArray(model.size) ||
    model.size.length !== 3 ||
    !model.size.every((n) => Number.isFinite(n) && n > 0)
  ) {
    throw new Error("白模数据不完整，请重新生成");
  }
  return model;
}
