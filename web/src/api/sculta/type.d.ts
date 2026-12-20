import type { Stage3DVec3 } from "@/types";

/** 建模服务提供的参数化道具。 */
export interface ScultaPresetDto {
  /** 服务端登记的预设键。 */
  id: string;
  /** 面向创作者的名称。 */
  name: string;
  /** 默认宽、高、深，单位米。 */
  size: Stage3DVec3;
}

/** 当前站点的白模构建能力。 */
export interface ScultaStatusDto {
  /** 能否使用。 */
  available: boolean;
  /** 小镜能否按用户描述组合基础几何体。旧服务未返回时只提供预设。 */
  customAvailable?: boolean;
  /** 当前引擎版本。 */
  version: string;
  /** 服务不可用时的原因。 */
  reason: string;
  /** 本次允许构建的预设。 */
  presets: ScultaPresetDto[];
}

/** 已经存入个人素材库的 GLB，预览、地址仅在当前编辑会话使用。 */
export interface ScultaModelDto {
  /** 素材编号，保持字符串精度。 */
  assetId: string;
  /** 签名访问地址。 */
  url: string;
  /** 道具名。 */
  name: string;
  /** 实际宽、高、深，单位米。 */
  size: Stage3DVec3;
  /** 四视图 PNG 的 data URL。 */
  preview: string;
}
