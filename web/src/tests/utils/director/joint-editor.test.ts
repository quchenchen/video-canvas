import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type Group, type Object3D, Vector3 } from "three";

import type { FigureModel } from "@/types";
import { createFigure, loadFigureModel, resetFigureModel } from "@/utils/director/figure";
import {
  cleanJoints,
  jointsToBoneRotations,
  mergeJointRotations,
} from "@/utils/stage3d/joint-editor";

const readModel = async (model: FigureModel) => {
  const bytes = readFileSync(new URL(`../../../../public/director/${model}.glb`, import.meta.url));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

const positionOf = (group: Group, name: string) => {
  group.updateMatrixWorld(true);
  const found = group.getObjectByName(name) as Object3D | undefined;
  expect(found).toBeDefined();
  return found!.getWorldPosition(new Vector3());
};

beforeEach(() => resetFigureModel());
afterEach(() => resetFigureModel());

describe("关节到骨骼的映射", () => {
  test("空值/全 0 视为没有微调；只保留非零字段", () => {
    expect(cleanJoints(undefined)).toBeUndefined();
    expect(cleanJoints({})).toBeUndefined();
    expect(cleanJoints({ headYaw: 0, torsoLean: 0 })).toBeUndefined();
    expect(cleanJoints({ headYaw: 15, torsoLean: 0 })).toEqual({ headYaw: 15 });
  });

  test("九个语义字段映射到共用骨骼，并在同一骨骼上叠加角度", () => {
    const rotations = jointsToBoneRotations({
      headYaw: 20,
      headPitch: 10,
      torsoLean: 30,
      leftArmRaise: 40,
      rightArmRaise: 50,
      leftElbow: 30,
      rightElbow: 40,
      leftLegSwing: 25,
      rightLegSwing: -15,
    });
    expect(rotations.Head).toEqual([10, 20, 0]);
    expect(rotations.spine_01).toEqual([-10, 0, 0]);
    expect(rotations.spine_02).toEqual([-10, 0, 0]);
    expect(rotations.spine_03).toEqual([-10, 0, 0]);
    expect(rotations.upperarm_l).toEqual([0, 0, -40]);
    expect(rotations.upperarm_r).toEqual([0, 0, 50]);
    expect(rotations.lowerarm_l).toEqual([30, 0, 0]);
    expect(rotations.lowerarm_r).toEqual([40, 0, 0]);
    expect(rotations.thigh_l).toEqual([25, 0, 0]);
    expect(rotations.thigh_r).toEqual([-15, 0, 0]);
  });

  test("叠加姿势预设旋转：同骨骼同轴相加，不修改原预设表", () => {
    const base = { upperarm_l: [0, 0, 82] as const, spine_01: [0, 0, 0] as const };
    const merged = mergeJointRotations(base, { leftArmRaise: 30, rightLegSwing: 20 });
    expect(merged.upperarm_l).toEqual([0, 0, 52]);
    expect(merged.spine_01).toEqual([0, 0, 0]);
    expect(merged.upperarm_r).toBeUndefined();
    expect(base.upperarm_l).toEqual([0, 0, 82]);
  });
});

describe("男女 GLB 骨骼映射验证与关节渲染", () => {
  for (const model of ["male", "female"] as const) {
    test(`${model}：骨骼命名齐全，关节增量改变对应肢体位置`, async () => {
      expect(await loadFigureModel(readModel, model)).toBe(true);
      const make = (joints?: Parameters<typeof createFigure>[0]["joints"]) =>
        createFigure({ pose: "stand", color: "#ffffff", model, joints }).group;
      const stand = make();
      for (const bone of [
        "Head",
        "neck_01",
        "spine_01",
        "spine_02",
        "spine_03",
        "upperarm_l",
        "upperarm_r",
        "lowerarm_l",
        "lowerarm_r",
        "thigh_l",
        "thigh_r",
      ]) {
        expect(stand.getObjectByName(bone)).toBeDefined();
      }

      // 抬左臂：左手明显升高
      const raised = make({ leftArmRaise: 70 });
      expect(positionOf(raised, "hand_l").y).toBeGreaterThan(positionOf(stand, "hand_l").y + 0.2);
      // 抬右臂只影响右侧
      expect(positionOf(raised, "hand_r").y).toBeCloseTo(positionOf(stand, "hand_r").y, 2);

      // 躯干前倾（人物面朝 -z）：头部向前（-z）且略低
      const leaning = make({ torsoLean: 35 });
      expect(positionOf(leaning, "Head").z).toBeLessThan(positionOf(stand, "Head").z - 0.1);
      expect(positionOf(leaning, "Head").y).toBeLessThan(positionOf(stand, "Head").y);

      // 左腿前摆：左脚向前（-z）
      const kicking = make({ leftLegSwing: 45 });
      expect(positionOf(kicking, "foot_l").z).toBeLessThan(positionOf(stand, "foot_l").z - 0.15);
      expect(positionOf(kicking, "foot_r").z).toBeCloseTo(positionOf(stand, "foot_r").z, 2);

      // 屈肘：左前臂向前（-z）
      const bending = make({ leftElbow: 60 });
      expect(positionOf(bending, "hand_l").z).toBeLessThan(positionOf(stand, "hand_l").z - 0.05);
      expect(positionOf(bending, "hand_r").z).toBeCloseTo(positionOf(stand, "hand_r").z, 2);
    });
  }
});
