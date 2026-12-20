import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  GridHelper,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  LineDashedMaterial,
  LineSegments,
  LoadingManager,
  Mesh,
  type Material,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  type PerspectiveCamera,
  PlaneGeometry,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  Vector3,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

import type {
  CameraPose,
  CharacterPose,
  DirectorScene,
  Stage3DPoseJoints,
  Stage3DVec3,
} from "@/types";

import { aspectRatioOf } from "./export";
import { createFigure, figureModelStatus } from "./figure";
import { buildPropObject } from "./prop-object";
import { DEG, sampleCamera, sampleCharacter } from "./sample";

/** 舞台的底色，主视口、小窗、导出画面共用 */
export const STAGE_BACKGROUND = 0x141417;

/** 选中、当前机位、普通机位的颜色 */
const SELECTED = 0xfbbf24;
const ACTIVE = 0xffffff;
const IDLE = 0x7c7c88;

/** 对象在某一时刻的样子：编辑器传「播放头时刻 + 临时姿态」，导出传逐帧采样 */
export type PoseLookup = (id: string) => CharacterPose | CameraPose | undefined;

/** 舞台独有视觉设置（灯光预设/主光角度/环境光/网格/背景/资产地址） */
export type StageVisuals = {
  lightingPreset?: "studio" | "cyber" | "golden";
  keyLightAngle?: number;
  ambientIntensity?: number;
  showGrid?: boolean;
  backdropUrl?: string;
  backdropAssetId?: string;
  assetUrls?: Record<string, string>;
  /** 人物关节微调（按人物 id；null/缺省表示无微调） */
  actorJoints?: Record<string, Stage3DPoseJoints | null>;
  /** 资产重试计数：变化时强制重新加载对应背景/GLB */
  retryNonce?: Record<string, number>;
  /** 背景/GLB 加载失败或成功时通知编辑器显示分区内错误与重试 */
  onAssetError?: (assetId: string, kind: "glb" | "backdrop") => void;
  onAssetReady?: (assetId: string, kind: "glb" | "backdrop") => void;
};

type GlbCacheEntry = {
  /** 每被一个舞台道具/条引用计数一次；降到 0 时释放模板并从缓存移除 */
  refs: number;
  template: Group | null;
  promise: Promise<Group | null>;
};

/** 已加载 GLB 模板缓存：按 URL 引用计数，最后一个使用者释放后连同几何体/纹理一起销毁 */
const glbCache = new Map<string, GlbCacheEntry>();

/** 释放模板自己的几何体、材质与贴图（不碰克隆实例的共享几何体标记） */
function disposeGlbResources(root: Object3D) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  root.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    for (const material of [mesh.material].flat()) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value && (value as Texture).isTexture) textures.add(value as Texture);
      }
    }
  });
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
  root.removeFromParent();
  root.clear();
}

/**
 * 测量新导入模型的三维包围盒，包含文件内的节点变换。后续仍使用场景保存的目标尺寸。
 * 仅在服务端通过 GLB 自包含校验后调用，解析期间只允许访问内嵌贴图产生的临时 blob。
 */
export async function measureGlb(file: Blob): Promise<Stage3DVec3> {
  const manager = new LoadingManager().setURLModifier((url) => {
    if (!url.startsWith("blob:")) throw new Error("GLB 不能包含外部资源");
    return url;
  });
  const { scene } = await new GLTFLoader(manager)
    .parseAsync(await file.arrayBuffer(), "")
    .catch(() => {
      throw new Error("无法解析 GLB，请检查模型和内嵌素材");
    });
  try {
    const size = new Box3().setFromObject(scene).getSize(new Vector3()).toArray();
    if (!size.every((n) => Number.isFinite(n) && n > 0)) throw new Error("GLB 模型尺寸无效");
    return size;
  } finally {
    disposeGlbResources(scene);
  }
}

/** 把 GLB 场景整理为单位立方体模板（底面贴地、水平居中）：实例只需按宽高深缩放 */
function buildGlbTemplate(scene: Object3D): Group | null {
  const box = new Box3().setFromObject(scene);
  const extent = box.getSize(new Vector3());
  if (extent.x <= 0 || extent.y <= 0 || extent.z <= 0) return null;
  const center = box.getCenter(new Vector3());
  scene.position.set(-center.x, -box.min.y, -center.z);
  const normalized = new Group();
  normalized.add(scene);
  normalized.scale.set(1 / extent.x, 1 / extent.y, 1 / extent.z);
  const template = new Group();
  template.add(normalized);
  return template;
}

/** 读/建缓存模板并加一次引用；失败不缓存，重试时重新拉取 */
function acquireGlb(url: string): { promise: Promise<Group | null> } {
  let entry = glbCache.get(url);
  if (!entry) {
    const created: GlbCacheEntry = {
      refs: 0,
      template: null,
      promise: Promise.resolve(null),
    };
    created.promise = new GLTFLoader()
      .loadAsync(url)
      .then((gltf) => {
        const template = buildGlbTemplate(gltf.scene);
        if (!template) {
          if (glbCache.get(url) === created) glbCache.delete(url);
          return null;
        }
        // 加载期间最后一个引用已释放/缓存已被替换：直接销毁刚解析出的模板
        if (glbCache.get(url) !== created) {
          disposeGlbResources(template);
          return null;
        }
        created.template = template;
        return template;
      })
      .catch(() => {
        if (glbCache.get(url) === created) glbCache.delete(url);
        return null;
      });
    glbCache.set(url, created);
    entry = created;
  }
  entry.refs++;
  return { promise: entry.promise };
}

/** 释放一次 GLB 模板引用；最后一个引用释放后立即清理缓存与模型资源 */
function releaseGlb(url: string) {
  const entry = glbCache.get(url);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0) return;
  glbCache.delete(url);
  if (entry.template) {
    disposeGlbResources(entry.template);
    entry.template = null;
  }
}

/** 从缓存模板克隆一个独立实例：骨架安全，材质按实例独立，几何体仍共享模板 */
function cloneGlbTemplate(template: Group): Group {
  const instance = cloneSkinned(template) as Group;
  const materials = new Map<Material, Material>();
  const cloneMaterial = (material: Material): Material => {
    let next = materials.get(material);
    if (!next) {
      next = material.clone();
      materials.set(material, next);
    }
    return next;
  };
  instance.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    mesh.userData.directorSharedGeometry = true;
    const material = mesh.material;
    mesh.material = Array.isArray(material)
      ? material.map((item) => cloneMaterial(item))
      : cloneMaterial(material);
  });
  return instance;
}

type Entry = {
  key: string;
  group: Group;
  materials: MeshStandardMaterial[];
  frustum?: LineSegments;
  /** 道具的零件组：宽、高、深就是缩放它 */
  body?: Object3D;
  glbKey?: string;
  glbFailedKey?: string;
  glbGroup?: Group;
  glbLoading?: boolean;
  /** 当前持有的 GLB 模板缓存引用对应的 URL */
  glbRefUrl?: string;
  /** 最近一次同步的道具尺寸：模板加载回来时按最新尺寸缩放 */
  glbSize?: readonly [number, number, number];
};

/** 舞台：按场景数据搭灰模、道具、机位和轨迹，主视口、小窗和离屏导出共用，保证所见即所导 */
export type DirectorStage = {
  /** 挂到 three 场景里的根节点（含灯光、地面） */
  root: Group;
  /** 网格和坐标轴：导出、小窗里隐藏 */
  guides: Group;
  /** 机位模型和轨迹：只在主视口出现 */
  helpers: Group;
  /** 按场景同步舞台；每帧调用也只改变换，姿势、颜色、形状变了才重建 */
  sync: (
    scene: DirectorScene,
    poseOf: PoseLookup,
    options?: { selectedId?: string | null; visuals?: StageVisuals },
  ) => void;
  objectOf: (id: string) => Group | undefined;
  /** 从点中的网格往上找对象 id */
  idOf: (object: Object3D) => string | undefined;
  /** 能点选的对象 */
  pickables: () => Object3D[];
  /** 等背景纹理与 GLB 道具加载结束（成功或失败都算结束），离屏试拍/导出首帧前用 */
  whenReady: () => Promise<void>;
  dispose: () => void;
};

/** 把一棵子树从父节点摘下并释放几何体和材质 */
function disposeTree(object: Object3D) {
  object.removeFromParent();
  object.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.userData?.directorSharedGeometry) mesh.geometry?.dispose();
    const material = mesh.material;
    if (material) for (const item of [material].flat()) item.dispose();
  });
}

/** 放下一个道具/机位条目：释放它可能持有的 GLB 模板引用与克隆实例 */
function disposeEntry(entry: Entry) {
  if (entry.glbRefUrl) releaseGlb(entry.glbRefUrl);
  entry.glbRefUrl = undefined;
  entry.glbLoading = false;
  disposeTree(entry.group);
}

/** 机位模型：机身 + 镜头 + 视锥线框，前方是本地 -z */
function createCameraModel() {
  const group = new Group();
  group.rotation.order = "YXZ";
  const material = new MeshStandardMaterial({ color: 0xd4d4d8, roughness: 0.5 });
  const body = new Mesh(new BoxGeometry(0.24, 0.17, 0.32), material);
  body.position.z = 0.14;
  const lens = new Mesh(new CylinderGeometry(0.06, 0.075, 0.12, 18), material);
  lens.rotation.x = Math.PI / 2;
  lens.position.z = -0.06;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(16 * 3), 3));
  const frustum = new LineSegments(
    geometry,
    new LineBasicMaterial({ color: ACTIVE, transparent: true, opacity: 0.75 }),
  );
  group.add(body, lens, frustum);
  return { group, materials: [material], frustum, body };
}

/** 视锥线框：从镜头到 1.5 米外的取景框 */
function updateFrustum(frustum: LineSegments, fov: number, aspect: number, length = 1.5) {
  const h = Math.tan((fov / 2) * DEG) * length;
  const w = h * aspect;
  const corners = [
    [-w, h, -length],
    [w, h, -length],
    [w, -h, -length],
    [-w, -h, -length],
  ];
  const position = frustum.geometry.attributes.position as BufferAttribute;
  const array = position.array as Float32Array;
  let i = 0;
  const put = (p: number[]) => {
    array[i++] = p[0];
    array[i++] = p[1];
    array[i++] = p[2];
  };
  for (let k = 0; k < 4; k++) {
    put([0, 0, 0]);
    put(corners[k]);
  }
  for (let k = 0; k < 4; k++) {
    put(corners[k]);
    put(corners[(k + 1) % 4]);
  }
  position.needsUpdate = true;
  frustum.geometry.computeBoundingSphere();
}

/** 把机位状态套到 three 相机上 */
export function applyCameraPose(camera: PerspectiveCamera, pose: CameraPose, aspect: number) {
  camera.position.set(pose.x, pose.y, pose.z);
  camera.rotation.set(pose.pitch * DEG, -pose.yaw * DEG, 0, "YXZ");
  camera.fov = pose.fov;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

/**
 * 建一个舞台。
 * @param options.helpers 主视口要机位模型、轨迹和网格；导出、缩略图、小窗用的干净舞台不要
 */
export function createStage(options: { helpers: boolean }): DirectorStage {
  const root = new Group();
  const hemi = new HemisphereLight(0xe4e8ff, 0x1c1c20, 1.15);
  root.add(hemi);
  const sun = new DirectionalLight(0xffffff, 1.7);
  sun.position.set(5, 10, 6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, {
    left: -12,
    right: 12,
    top: 12,
    bottom: -12,
    near: 1,
    far: 35,
  });
  root.add(sun);
  const ground = new Mesh(
    new PlaneGeometry(80, 80),
    new MeshStandardMaterial({ color: 0x1b1b20, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  root.add(ground);

  const guides = new Group();
  const grid = new GridHelper(24, 24, 0x3b3b46, 0x2a2a31);
  grid.position.y = 0.003;
  guides.add(grid);
  const axis = (to: [number, number, number], color: number) => {
    const line = new Line(
      new BufferGeometry().setFromPoints([
        new Vector3(-to[0], 0, -to[2]),
        new Vector3(to[0], 0, to[2]),
      ]),
      new LineBasicMaterial({ color }),
    );
    line.position.y = 0.006;
    guides.add(line);
  };
  axis([12, 0, 0], 0xc0392b);
  axis([0, 0, 12], 0x3557d6);
  guides.visible = options.helpers;

  const content = new Group();
  const helpers = new Group();
  helpers.visible = options.helpers;
  const backdrop = new Mesh(new PlaneGeometry(48, 28), new MeshBasicMaterial({ color: 0x25252e }));
  backdrop.position.set(0, 9, -12);
  backdrop.visible = false;
  root.add(backdrop, guides, content, helpers);
  let backdropKey = "";
  const textureLoader = new TextureLoader();
  const applyVisuals = (visuals?: StageVisuals) => {
    const preset = visuals?.lightingPreset ?? "studio";
    const table = {
      studio: { hemi: 0xe4e8ff, sun: 0xffffff, hemiI: 1.15, sunI: 1.7 },
      cyber: { hemi: 0xbfd4ff, sun: 0x9fd8ff, hemiI: 0.75, sunI: 1.35 },
      golden: { hemi: 0xffe8c8, sun: 0xffd3a0, hemiI: 0.95, sunI: 1.55 },
    }[preset];
    hemi.color.setHex(table.hemi);
    sun.color.setHex(table.sun);
    hemi.intensity = table.hemiI * (visuals?.ambientIntensity ?? 1);
    sun.intensity = table.sunI;
    const angle = ((visuals?.keyLightAngle ?? 40) * Math.PI) / 180;
    sun.position.set(Math.sin(angle) * 12, 10, Math.cos(angle) * 12);
    grid.visible = options.helpers && visuals?.showGrid !== false;
    const url = visuals?.backdropUrl ?? "";
    const backdropId = visuals?.backdropAssetId;
    const nonce = backdropId ? (visuals?.retryNonce?.[backdropId] ?? 0) : 0;
    const nextKey = url ? `${url}|${nonce}` : "";
    if (nextKey !== backdropKey) {
      backdropKey = nextKey;
      const material = backdrop.material as MeshBasicMaterial;
      material.map?.dispose();
      material.map = null;
      material.needsUpdate = true;
      backdrop.visible = false;
      if (url) {
        const loading = new Promise<void>((resolve) => {
          textureLoader.load(
            url,
            (texture) => {
              if (backdropKey !== nextKey) {
                texture.dispose();
                resolve();
                return;
              }
              texture.colorSpace = SRGBColorSpace;
              const mat = backdrop.material as MeshBasicMaterial;
              mat.map = texture;
              mat.color.setHex(0xffffff);
              mat.needsUpdate = true;
              backdrop.visible = true;
              if (backdropId) visuals?.onAssetReady?.(backdropId, "backdrop");
              resolve();
            },
            undefined,
            () => {
              if (backdropKey === nextKey) {
                backdrop.visible = false;
                if (backdropId) visuals?.onAssetError?.(backdropId, "backdrop");
              }
              resolve();
            },
          );
        });
        track(loading);
      }
    }
  };

  const entries = new Map<string, Entry>();
  const trails = new Map<string, { key: string; line: Line }>();
  /** 进行中的背景纹理与 GLB 加载：离屏试拍/导出在首帧前等它们结束 */
  const pendingAssets = new Set<Promise<unknown>>();
  const track = <T>(promise: Promise<T>): Promise<T> => {
    pendingAssets.add(promise);
    void promise.finally(() => pendingAssets.delete(promise));
    return promise;
  };

  const put = (id: string, key: string, parent: Group, build: () => Omit<Entry, "key">) => {
    let entry = entries.get(id);
    if (!entry || entry.key !== key) {
      if (entry) disposeEntry(entry);
      entry = { key, ...build() };
      entry.group.userData.directorId = id;
      parent.add(entry.group);
      entries.set(id, entry);
    }
    return entry;
  };

  const syncTrails = (scene: DirectorScene) => {
    const wanted = new Set<string>();
    for (const item of [...scene.cameras, ...scene.characters]) {
      if (item.keys.length < 2) continue;
      wanted.add(item.id);
      const key = JSON.stringify(item.keys) + scene.duration;
      const existing = trails.get(item.id);
      if (existing?.key === key) continue;
      if (existing) disposeTree(existing.line);
      const isCamera = "fov" in item;
      const points: Vector3[] = [];
      for (let i = 0; i <= 60; i++) {
        const t = (scene.duration * i) / 60;
        if (isCamera) {
          const p = sampleCamera(item, t);
          points.push(new Vector3(p.x, p.y, p.z));
        } else {
          const p = sampleCharacter(item, t);
          points.push(new Vector3(p.x, 0.03, p.z));
        }
      }
      const line = new Line(
        new BufferGeometry().setFromPoints(points),
        new LineDashedMaterial({
          color: isCamera ? ACTIVE : new Color(item.color),
          dashSize: 0.18,
          gapSize: 0.1,
          transparent: true,
          opacity: 0.8,
        }),
      );
      line.computeLineDistances();
      helpers.add(line);
      trails.set(item.id, { key, line });
    }
    for (const [id, trail] of trails) {
      if (wanted.has(id)) continue;
      disposeTree(trail.line);
      trails.delete(id);
    }
  };

  const sync: DirectorStage["sync"] = (scene, poseOf, opts = {}) => {
    const seen = new Set<string>();
    for (const character of scene.characters) {
      seen.add(character.id);
      const joints = opts.visuals?.actorJoints?.[character.id] ?? undefined;
      const jointsKey = joints && Object.keys(joints).length ? JSON.stringify(joints) : "";
      // 人台模型加载好之前画的是简化形体，状态进 key，加载完下一帧就换成人台
      const entry = put(
        character.id,
        `${character.pose}|${character.color}|${character.model ?? "male"}|${figureModelStatus(character.model)}|${jointsKey}`,
        content,
        () => {
          const figure = createFigure({
            pose: character.pose,
            color: character.color,
            model: character.model,
            joints,
          });
          figure.group.rotation.order = "YXZ";
          return { group: figure.group, materials: [figure.material] };
        },
      );
      const pose = (poseOf(character.id) ?? character) as CharacterPose;
      entry.group.position.set(pose.x, 0, pose.z);
      entry.group.rotation.set(0, -pose.yaw * DEG, 0);
      entry.group.scale.setScalar(character.scale || 1);
      entry.group.visible = !character.hidden;
    }
    for (const prop of scene.props) {
      seen.add(prop.id);
      const glbAssetId = prop.shape === "glb" ? prop.glbAssetId : undefined;
      const glbUrl = glbAssetId ? (opts.visuals?.assetUrls?.[glbAssetId] ?? "") : "";
      const glbNonce = glbAssetId ? (opts.visuals?.retryNonce?.[glbAssetId] ?? 0) : 0;
      const glbKey = glbUrl ? `${glbUrl}|${glbNonce}` : "";
      const entry = put(prop.id, `${prop.shape}|${glbUrl}|${glbNonce}`, content, () => {
        const material = new MeshStandardMaterial({ color: 0x8796a8, roughness: 0.85 });
        const body = buildPropObject(prop.shape, material);
        const group = new Group();
        group.rotation.order = "YXZ";
        group.add(body);
        return { group, materials: [material], body };
      });
      entry.group.position.set(prop.x, 0, prop.z);
      entry.group.rotation.set(0, -prop.yaw * DEG, 0);
      if (prop.shape === "glb") {
        entry.glbSize = [prop.w, prop.h, prop.d];
        if (glbUrl && entry.glbRefUrl && entry.glbRefUrl !== glbUrl) {
          releaseGlb(entry.glbRefUrl);
          entry.glbRefUrl = undefined;
        }
        if (
          glbUrl &&
          glbKey !== entry.glbKey &&
          glbKey !== entry.glbFailedKey &&
          !entry.glbLoading
        ) {
          entry.glbLoading = true;
          entry.glbKey = glbKey;
          const requestedKey = glbKey;
          const requestedUrl = glbUrl;
          const { promise } = acquireGlb(requestedUrl);
          if (entry.glbRefUrl) releaseGlb(entry.glbRefUrl);
          entry.glbRefUrl = requestedUrl;
          track(
            promise.then((template) => {
              entry.glbLoading = false;
              if (entry.glbKey !== requestedKey) return;
              if (!template) {
                if (entry.glbRefUrl === requestedUrl) {
                  releaseGlb(requestedUrl);
                  entry.glbRefUrl = undefined;
                }
                entry.glbFailedKey = requestedKey;
                if (glbAssetId) opts.visuals?.onAssetError?.(glbAssetId, "glb");
                return;
              }
              if (entries.get(prop.id) !== entry) return;
              if (entry.glbGroup) disposeTree(entry.glbGroup);
              entry.glbGroup = cloneGlbTemplate(template);
              const size = entry.glbSize ?? [prop.w, prop.h, prop.d];
              entry.glbGroup.scale.set(size[0], size[1], size[2]);
              entry.body!.visible = false;
              entry.group.add(entry.glbGroup);
              if (glbAssetId) opts.visuals?.onAssetReady?.(glbAssetId, "glb");
            }),
          );
        }
        if (!glbUrl) {
          if (entry.glbRefUrl) {
            releaseGlb(entry.glbRefUrl);
            entry.glbRefUrl = undefined;
          }
          if (entry.glbGroup) disposeTree(entry.glbGroup);
          entry.glbGroup = undefined;
          entry.glbKey = undefined;
          entry.glbFailedKey = undefined;
          entry.glbLoading = false;
          entry.body!.visible = true;
        }
        if (entry.glbGroup) {
          entry.glbGroup.scale.set(prop.w, prop.h, prop.d);
          entry.body!.visible = false;
        }
        if (entry.body!.visible) entry.body!.scale.set(prop.w, prop.h, prop.d);
      } else {
        // 零件组占满单位立方体（y 从地面起），按宽、高、深拉伸即可，不用再抬高
        entry.body!.scale.set(prop.w, prop.h, prop.d);
      }
      entry.group.visible = !prop.hidden;
    }
    applyVisuals(opts.visuals);
    if (options.helpers) {
      for (const camera of scene.cameras) {
        seen.add(camera.id);
        const entry = put(camera.id, "camera", helpers, createCameraModel);
        const pose = (poseOf(camera.id) ?? camera) as CameraPose;
        entry.group.position.set(pose.x, pose.y, pose.z);
        entry.group.rotation.set(pose.pitch * DEG, -pose.yaw * DEG, 0);
        updateFrustum(entry.frustum!, pose.fov, aspectRatioOf(camera.aspect));
        const active = camera.id === scene.activeCameraId;
        const color = opts.selectedId === camera.id ? SELECTED : active ? ACTIVE : IDLE;
        (entry.frustum!.material as LineBasicMaterial).color.setHex(color);
        entry.materials[0].color.setHex(active ? 0xe4e4e7 : 0x8a8a94);
      }
      syncTrails(scene);
    }
    for (const [id, entry] of entries) {
      if (seen.has(id)) continue;
      disposeEntry(entry);
      entries.delete(id);
    }
    for (const [id, entry] of entries) {
      for (const material of entry.materials) {
        material.emissive.setHex(opts.selectedId === id ? 0x5a3a00 : 0x000000);
      }
    }
  };

  return {
    root,
    guides,
    helpers,
    sync,
    objectOf: (id) => entries.get(id)?.group,
    idOf: (object) => {
      for (let node: Object3D | null = object; node; node = node.parent) {
        const id = node.userData.directorId;
        if (typeof id === "string") return id;
      }
      return undefined;
    },
    pickables: () => [...entries.values()].map((entry) => entry.group).filter((g) => g.visible),
    whenReady: async () => {
      while (pendingAssets.size > 0) await Promise.all([...pendingAssets]);
    },
    dispose: () => {
      const mat = backdrop.material as MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
      backdrop.geometry.dispose();
      for (const entry of entries.values()) disposeEntry(entry);
      for (const trail of trails.values()) disposeTree(trail.line);
      entries.clear();
      trails.clear();
      disposeTree(root);
    },
  };
}
