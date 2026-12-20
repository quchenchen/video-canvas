import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  Box3,
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  Vector3,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import type { DirectorScene } from "@/types";
import { loadFigureModel, resetFigureModel } from "@/utils/director/figure";
import { sampleCamera, sampleCharacter } from "@/utils/director/sample";
import { addCamera, addProp, createDefaultScene, removeObject } from "@/utils/director/scene";
import { applyCameraPose, createStage } from "@/utils/director/stage";

const scene = (): DirectorScene => {
  let n = 0;
  return createDefaultScene(() => `id${++n}`);
};

const poseAt =
  (s: DirectorScene, t = 0) =>
  (id: string) => {
    const character = s.characters.find((c) => c.id === id);
    if (character) return sampleCharacter(character, t);
    const camera = s.cameras.find((c) => c.id === id);
    return camera ? sampleCamera(camera, t) : undefined;
  };

afterEach(() => resetFigureModel());

describe("舞台同步", () => {
  test("按场景建出人物、道具和机位", () => {
    const stage = createStage({ helpers: true });
    const s = addProp(scene(), () => "p1").scene;
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("id1")).toBeDefined();
    expect(stage.objectOf("p1")).toBeDefined();
    expect(stage.objectOf("id2")).toBeDefined();
  });

  test("干净舞台（导出、缩略图用）不放机位", () => {
    const stage = createStage({ helpers: false });
    const s = scene();
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("id2")).toBeUndefined();
    expect(stage.guides.visible).toBe(false);
  });

  test("删掉的对象从舞台上移除", () => {
    const stage = createStage({ helpers: true });
    let s = addProp(scene(), () => "p1").scene;
    stage.sync(s, poseAt(s));
    s = removeObject(s, "p1");
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("p1")).toBeUndefined();
  });

  test("人物按站位摆放、按偏航转向", () => {
    const stage = createStage({ helpers: true });
    const s = scene();
    s.characters[0] = { ...s.characters[0], x: 2, z: -1, yaw: 90 };
    stage.sync(s, poseAt(s));
    const figure = stage.objectOf("id1")!;
    expect(figure.position.x).toBe(2);
    expect(figure.position.z).toBe(-1);
    // 偏航 90° 时面朝 +x：本地 -z 方向转到世界 +x
    const front = new Vector3(0, 0, -1).applyQuaternion(figure.quaternion);
    expect(front.x).toBeCloseTo(1, 6);
  });

  test("道具尺寸跟着场景变", () => {
    const stage = createStage({ helpers: true });
    const s = addProp(scene(), () => "p1").scene;
    s.props[0] = { ...s.props[0], w: 3, h: 2 };
    stage.sync(s, poseAt(s));
    const box = new Vector3();
    stage.objectOf("p1")!.updateMatrixWorld(true);
    stage.objectOf("p1")!.children[0].getWorldScale(box);
    expect(box.x).toBeCloseTo(3, 6);
    expect(box.y).toBeCloseTo(2, 6);
  });

  test("物体由多个零件拼成，尺寸跟着场景变", () => {
    const stage = createStage({ helpers: true });
    const s = addProp(scene(), () => "t1", "table").scene;
    s.props[0] = { ...s.props[0], w: 2, h: 1, d: 1 };
    stage.sync(s, poseAt(s));
    const table = stage.objectOf("t1")!;
    const box = new Box3().setFromObject(table);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(1, 6);
    expect(box.max.x - box.min.x).toBeCloseTo(2, 6);
    expect(box.max.z - box.min.z).toBeCloseTo(1, 6);
    let parts = 0;
    table.traverse((n) => (n as Mesh).isMesh && parts++);
    expect(parts).toBeGreaterThanOrEqual(5);
  });

  test("几何体立方体：底面在地上，顶面在高度处", () => {
    const stage = createStage({ helpers: true });
    const s = addProp(scene(), () => "b1").scene;
    s.props[0] = { ...s.props[0], w: 1, h: 2, d: 1 };
    stage.sync(s, poseAt(s));
    const box = new Box3().setFromObject(stage.objectOf("b1")!);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(2, 6);
  });

  test("改形状会重建道具（立方体换成桌子）", () => {
    const stage = createStage({ helpers: true });
    const s = addProp(scene(), () => "p1").scene;
    stage.sync(s, poseAt(s));
    const before = stage.objectOf("p1");
    s.props[0] = { ...s.props[0], shape: "table" };
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("p1")).not.toBe(before);
  });

  test("女性人物用女性模型：换模型会重建", async () => {
    const stage = createStage({ helpers: true });
    const s = scene();
    stage.sync(s, poseAt(s));
    const before = stage.objectOf("id1");
    s.characters[0] = { ...s.characters[0], model: "female" };
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("id1")).not.toBe(before);
  });

  test("姿势变了才重建人物", () => {
    const stage = createStage({ helpers: true });
    const s = scene();
    stage.sync(s, poseAt(s));
    const before = stage.objectOf("id1");
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("id1")).toBe(before);
    s.characters[0] = { ...s.characters[0], pose: "sit" };
    stage.sync(s, poseAt(s));
    expect(stage.objectOf("id1")).not.toBe(before);
  });

  test("人台模型加载完，已经画出来的简化形体自动换成人台", async () => {
    const stage = createStage({ helpers: true });
    const s = scene();
    stage.sync(s, poseAt(s));
    const before = stage.objectOf("id1")!;
    expect(before.getObjectByName("hand_l")).toBeUndefined();
    const bytes = readFileSync(new URL("../../../../public/director/male.glb", import.meta.url));
    await loadFigureModel(
      async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    stage.sync(s, poseAt(s));
    const after = stage.objectOf("id1")!;
    expect(after).not.toBe(before);
    expect(after.getObjectByName("hand_l")).toBeDefined();
    expect(after.position.x).toBe(0);
  });

  test("点中人物的任一部件都能反查到人物 id", () => {
    const stage = createStage({ helpers: true });
    const s = scene();
    stage.sync(s, poseAt(s));
    const part = stage.objectOf("id1")!.children[0];
    expect(stage.idOf(part)).toBe("id1");
    expect(stage.pickables()).toContain(stage.objectOf("id1")!);
  });

  test("机位的前方对准它的偏航和俯仰", () => {
    const stage = createStage({ helpers: true });
    const s = addCamera(scene(), () => "c2", {
      x: 0,
      y: 1,
      z: 0,
      yaw: 90,
      pitch: 0,
      fov: 40,
    }).scene;
    stage.sync(s, poseAt(s));
    const camera = stage.objectOf("c2")!;
    const front = new Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    expect(front.x).toBeCloseTo(1, 6);
  });
});

describe("相机套用机位状态", () => {
  test("位置、朝向、视场角和画幅", () => {
    const camera = new PerspectiveCamera();
    applyCameraPose(camera, { x: 1, y: 2, z: 3, yaw: -90, pitch: 30, fov: 35 }, 16 / 9);
    const front = new Vector3();
    camera.getWorldDirection(front);
    expect(camera.position.toArray()).toEqual([1, 2, 3]);
    expect(front.x).toBeCloseTo(-Math.cos(Math.PI / 6), 6);
    expect(front.y).toBeCloseTo(0.5, 6);
    expect(camera.fov).toBe(35);
    expect(camera.aspect).toBeCloseTo(16 / 9, 6);
  });
});

describe("GLB 道具模板缓存", () => {
  test("不同舞台拿到独立模型实例，互不抢占父节点", async () => {
    const modelScene = new Group();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    mesh.name = "glb-mesh";
    modelScene.add(mesh);
    const load = spyOn(GLTFLoader.prototype, "loadAsync").mockResolvedValue({
      scene: modelScene,
    } as never);
    const url = `https://cdn.test/${crypto.randomUUID()}.glb`;
    try {
      const s = addProp(scene(), () => "p1").scene;
      const glb = { ...s.props[0], shape: "glb" as const, glbAssetId: "asset-1" };
      s.props[0] = glb;
      const visuals = { assetUrls: { "asset-1": url } };
      const first = createStage({ helpers: true });
      const second = createStage({ helpers: true });
      first.sync(s, poseAt(s), { visuals });
      await first.whenReady();
      second.sync(s, poseAt(s), { visuals });
      await second.whenReady();
      const nodeA = first.objectOf("p1")!.getObjectByName("glb-mesh");
      const nodeB = second.objectOf("p1")!.getObjectByName("glb-mesh");
      expect(load).toHaveBeenCalledTimes(1);
      expect(nodeA).toBeDefined();
      expect(nodeB).toBeDefined();
      expect(nodeA).not.toBe(nodeB);
      expect(nodeA?.parent?.parent?.parent?.parent).toBe(first.objectOf("p1"));
      expect(nodeB?.parent?.parent?.parent?.parent).toBe(second.objectOf("p1"));
      // 第三个舞台继续加载后，前两个舞台模型仍在各自根下
      const third = createStage({ helpers: true });
      third.sync(s, poseAt(s), { visuals });
      await third.whenReady();
      expect(nodeA?.parent?.parent?.parent?.parent).toBe(first.objectOf("p1"));
      expect(nodeB?.parent?.parent?.parent?.parent).toBe(second.objectOf("p1"));
      first.dispose();
      expect(second.objectOf("p1")!.getObjectByName("glb-mesh")).toBeDefined();
      second.dispose();
      third.dispose();
    } finally {
      load.mockRestore();
    }
  });

  test("同一模板挂到多个舞台时材质独立，释放一个舞台不毁掉另一个的材料", async () => {
    const modelScene = new Group();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    mesh.name = "shared-material-mesh";
    modelScene.add(mesh);
    const load = spyOn(GLTFLoader.prototype, "loadAsync").mockResolvedValue({
      scene: modelScene,
    } as never);
    const url = `https://cdn.test/${crypto.randomUUID()}.glb`;
    try {
      const s = addProp(scene(), () => "p1").scene;
      s.props[0] = { ...s.props[0], shape: "glb", glbAssetId: "asset-2" };
      const visuals = { assetUrls: { "asset-2": url } };
      const first = createStage({ helpers: true });
      const second = createStage({ helpers: true });
      first.sync(s, poseAt(s), { visuals });
      await first.whenReady();
      second.sync(s, poseAt(s), { visuals });
      await second.whenReady();
      const meshA = first.objectOf("p1")!.getObjectByName("shared-material-mesh") as Mesh;
      const meshB = second.objectOf("p1")!.getObjectByName("shared-material-mesh") as Mesh;
      expect(meshA.material).not.toBe(meshB.material);
      expect(meshA.geometry).toBe(meshB.geometry);
      first.dispose();
      const disposed = spyOn(meshB.material as MeshStandardMaterial, "dispose");
      second.dispose();
      expect(disposed).toHaveBeenCalled();
      disposed.mockRestore();
    } finally {
      load.mockRestore();
    }
  });
});

describe("GLB 尺寸同步、缓存释放与背景色彩空间", () => {
  test("已加载的 GLB 改宽高深后实例跟着缩放，不重复加载模型", async () => {
    const modelScene = new Group();
    const mesh = new Mesh(new BoxGeometry(2, 2, 2), new MeshStandardMaterial());
    mesh.name = "glb-resize-mesh";
    modelScene.add(mesh);
    const load = spyOn(GLTFLoader.prototype, "loadAsync").mockResolvedValue({
      scene: modelScene,
    } as never);
    const url = `https://cdn.test/${crypto.randomUUID()}.glb`;
    try {
      const s = addProp(scene(), () => "p1").scene;
      s.props[0] = {
        ...s.props[0],
        shape: "glb",
        glbAssetId: "asset-resize",
        w: 2,
        h: 3,
        d: 4,
      };
      const visuals = { assetUrls: { "asset-resize": url } };
      const stage = createStage({ helpers: true });
      stage.sync(s, poseAt(s), { visuals });
      await stage.whenReady();
      const instanceOf = () => {
        const found = stage.objectOf("p1")!.getObjectByName("glb-resize-mesh")!;
        let current = found;
        while (current.parent && current.parent !== stage.objectOf("p1")) current = current.parent;
        return current;
      };
      let size = new Box3().setFromObject(instanceOf()).getSize(new Vector3());
      expect([size.x, size.y, size.z]).toEqual([2, 3, 4]);
      expect(new Box3().setFromObject(instanceOf()).min.y).toBeCloseTo(0, 6);

      s.props[0] = { ...s.props[0], w: 1, h: 2, d: 5 };
      stage.sync(s, poseAt(s), { visuals });
      await stage.whenReady();
      expect(load).toHaveBeenCalledTimes(1);
      size = new Box3().setFromObject(instanceOf()).getSize(new Vector3());
      expect(size.x).toBeCloseTo(1, 5);
      expect(size.y).toBeCloseTo(2, 5);
      expect(size.z).toBeCloseTo(5, 5);
      stage.dispose();
    } finally {
      load.mockRestore();
    }
  });

  test("移除 GLB 道具后模板缓存释放资源，再次使用会重新加载", async () => {
    const load = spyOn(GLTFLoader.prototype, "loadAsync").mockImplementation(
      async () =>
        ({
          scene: new Group().add(
            Object.assign(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()), {
              name: "glb-release-mesh",
            }),
          ),
        }) as never,
    );
    const url = `https://cdn.test/${crypto.randomUUID()}.glb`;
    try {
      const s = addProp(scene(), () => "p1").scene;
      s.props[0] = { ...s.props[0], shape: "glb", glbAssetId: "asset-release" };
      const visuals = { assetUrls: { "asset-release": url } };
      const stage = createStage({ helpers: true });
      stage.sync(s, poseAt(s), { visuals });
      await stage.whenReady();
      const loadedGeometry = stage.objectOf("p1")!.getObjectByName("glb-release-mesh") as Mesh;
      const dispose = spyOn(loadedGeometry.geometry, "dispose");
      s.props = [];
      stage.sync(s, poseAt(s), { visuals });
      expect(dispose).toHaveBeenCalled();
      dispose.mockRestore();

      const s2 = addProp(scene(), () => "p2").scene;
      s2.props[0] = { ...s2.props[0], shape: "glb", glbAssetId: "asset-release" };
      const stage2 = createStage({ helpers: true });
      stage2.sync(s2, poseAt(s2), { visuals });
      await stage2.whenReady();
      expect(load).toHaveBeenCalledTimes(2);
      stage2.dispose();
      stage.dispose();
    } finally {
      load.mockRestore();
    }
  });

  test("上传的背景图纹理按 sRGB 解码后再作为颜色贴图", async () => {
    const texture = new Texture();
    const load = spyOn(TextureLoader.prototype, "load").mockImplementation(((
      _url: string,
      onLoad?: (texture: Texture) => void,
    ) => {
      onLoad?.(texture);
      return texture;
    }) as never);
    try {
      const s = scene();
      const stage = createStage({ helpers: true });
      stage.sync(s, poseAt(s), {
        visuals: { backdropUrl: "https://cdn.test/bg.jpg", backdropAssetId: "bg" },
      });
      await stage.whenReady();
      expect(texture.colorSpace).toBe(SRGBColorSpace);
      stage.dispose();
    } finally {
      load.mockRestore();
    }
  });
});
