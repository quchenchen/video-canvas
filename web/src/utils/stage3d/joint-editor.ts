// 关节微调：把 Stage3DPoseJoints 的语义角度映射到男女 GLB 共用骨骼的旋转增量，
// 叠加在 12 个姿势预设之上；纯数据模块，不依赖 Three.js。
// 骨骼映射已由测试读取 public/director/{male,female}.glb 校验：两侧骨骼命名一致。
import type { Stage3DPoseJoints } from "@/types";

type Rotation = readonly [number, number, number];
export type JointBoneRotations = Record<string, Rotation>;

/** 面板里的关节字段：标签、范围与步长（度，正值方向见各字段说明） */
export const JOINT_FIELDS: readonly {
  key: keyof Stage3DPoseJoints;
  label: string;
  min: number;
  max: number;
  step: number;
  hint: string;
}[] = [
  { key: "torsoLean", label: "躯干前倾", min: -30, max: 45, step: 1, hint: "正值前倾，负值后仰" },
  { key: "headPitch", label: "头部俯仰", min: -45, max: 45, step: 1, hint: "正值抬头，负值低头" },
  { key: "headYaw", label: "头部转向", min: -60, max: 60, step: 1, hint: "正值向左转" },
  {
    key: "leftArmRaise",
    label: "左臂抬起",
    min: -20,
    max: 140,
    step: 1,
    hint: "在姿势预设基础上抬高",
  },
  {
    key: "rightArmRaise",
    label: "右臂抬起",
    min: -20,
    max: 140,
    step: 1,
    hint: "在姿势预设基础上抬高",
  },
  { key: "leftElbow", label: "左肘弯曲", min: -10, max: 130, step: 1, hint: "正值向前屈肘" },
  { key: "rightElbow", label: "右肘弯曲", min: -10, max: 130, step: 1, hint: "正值向前屈肘" },
  { key: "leftLegSwing", label: "左腿摆动", min: -60, max: 60, step: 1, hint: "正值向前摆" },
  { key: "rightLegSwing", label: "右腿摆动", min: -60, max: 60, step: 1, hint: "正值向前摆" },
];

/** 只保留非零的关节值（空白/全 0 返回 undefined，表示没有微调） */
export function cleanJoints(
  joints: Stage3DPoseJoints | null | undefined,
): Stage3DPoseJoints | undefined {
  if (!joints) return undefined;
  const result: Stage3DPoseJoints = {};
  for (const field of JOINT_FIELDS) {
    const value = joints[field.key];
    if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) > 1e-6) {
      result[field.key] = value;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

/**
 * 关节值 → 骨骼旋转增量（度，按项目姿势约定：x 负值前倾/正值后仰、手臂绕 z 收放、肘/腿绕 x 前后）。
 * 未激活的字段不产生条目。
 */
export function jointsToBoneRotations(
  joints: Stage3DPoseJoints | null | undefined,
): JointBoneRotations {
  const cleaned = cleanJoints(joints);
  if (!cleaned) return {};
  const add = (rotations: JointBoneRotations, bone: string, delta: Rotation) => {
    const current = rotations[bone] ?? [0, 0, 0];
    rotations[bone] = [current[0] + delta[0], current[1] + delta[1], current[2] + delta[2]];
  };
  const rotations: JointBoneRotations = {};
  if (cleaned.torsoLean) {
    // 三节脊柱平分前倾，负 x 为向前
    const each = -cleaned.torsoLean / 3;
    add(rotations, "spine_01", [each, 0, 0]);
    add(rotations, "spine_02", [each, 0, 0]);
    add(rotations, "spine_03", [each, 0, 0]);
  }
  if (cleaned.headPitch) add(rotations, "Head", [cleaned.headPitch, 0, 0]);
  if (cleaned.headYaw) add(rotations, "Head", [0, cleaned.headYaw, 0]);
  if (cleaned.leftArmRaise) add(rotations, "upperarm_l", [0, 0, -cleaned.leftArmRaise]);
  if (cleaned.rightArmRaise) add(rotations, "upperarm_r", [0, 0, cleaned.rightArmRaise]);
  if (cleaned.leftElbow) add(rotations, "lowerarm_l", [cleaned.leftElbow, 0, 0]);
  if (cleaned.rightElbow) add(rotations, "lowerarm_r", [cleaned.rightElbow, 0, 0]);
  if (cleaned.leftLegSwing) add(rotations, "thigh_l", [cleaned.leftLegSwing, 0, 0]);
  if (cleaned.rightLegSwing) add(rotations, "thigh_r", [cleaned.rightLegSwing, 0, 0]);
  return rotations;
}

/** 把关节旋转增量叠加到姿势预设的骨骼旋转表上（同骨骼同轴角度相加） */
export function mergeJointRotations(
  base: Readonly<Record<string, Rotation | undefined>>,
  joints: Stage3DPoseJoints | null | undefined,
): Record<string, Rotation> {
  const deltas = jointsToBoneRotations(joints);
  const merged: Record<string, Rotation> = {};
  for (const [bone, rotation] of Object.entries(base)) {
    if (rotation) merged[bone] = rotation;
  }
  for (const [bone, delta] of Object.entries(deltas)) {
    const current = merged[bone] ?? [0, 0, 0];
    merged[bone] = [current[0] + delta[0], current[1] + delta[1], current[2] + delta[2]];
  }
  return merged;
}
