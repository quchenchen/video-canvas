import service from "@/utils/requests/service";
import type { BackendCanvasProjectDto, CreateCanvasDto } from "./type";
import type { CollaborationRole } from "./collaboration";
import { mapCanvasProject } from "./index";
import { createDefaultScene } from "@/utils/director/scene";

export type DirectorOption = { id: string; label: string };
type Requirement = "canvas" | "inspect" | "director";

/** 新建带导演台的画布时一次写入起始节点，避免创建了空画布却没有可打开的导演台。 */
export function directorCanvas(nodeId: string): CreateCanvasDto {
  return {
    title: "3D 场景预演",
    graph: {
      nodes: [
        {
          id: nodeId,
          type: "canvas",
          position: { x: 80, y: 80 },
          data: { kind: "director", label: "导演台 1", scene: createDefaultScene() },
        },
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
  };
}

function destination(path: string, canvas: BackendCanvasProjectDto, requirement: Requirement) {
  const raw = canvas?.payload_json;
  if (
    requirement === "director" &&
    (!raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      (!Array.isArray((raw as { nodes?: unknown }).nodes) && Object.keys(raw).length !== 0))
  ) {
    throw new Error("没有读到完整画布内容，请重试");
  }
  const { nodes } = mapCanvasProject(canvas).graph;
  if (requirement === "inspect" && !nodes.some((node) => node.type !== "group"))
    throw new Error("这张画布还没有节点，请选择有内容的画布");
  const directors: DirectorOption[] = [];
  if (requirement === "director") {
    for (const node of nodes) {
      if (node.type === "canvas" && node.data?.kind === "director" && node.id)
        directors.push({ id: node.id, label: node.data.label || "未命名导演台" });
    }
  }
  // 同一张协作画布同一版的并发创建共用节点编号，提交时由既有节点唯一性校验去重。
  const newDirectorId =
    requirement === "director" && directors.length === 0
      ? "director-" + canvas.id + "-" + (canvas.revision ?? crypto.randomUUID())
      : undefined;
  return { path, directors, newDirectorId };
}

/** 仅在用户选择目标时读取权限。巡检与导演台要核对节点，协作列表里的角色不足以证明有生成权。 */
export async function checkSkillCanvas(id: string, shared: boolean, requirement: Requirement) {
  const path = "/canvas/" + encodeURIComponent(id);
  const config = { silent: true };
  const metadata = { view: "metadata" };
  if (!shared) {
    const personal = await service.get<BackendCanvasProjectDto>(path, metadata, config);
    if (!personal.collaboration_active) return destination(path, personal, requirement);
  }
  const access = await service.get<{
    role: CollaborationRole;
    canGenerate?: boolean;
    canvas: BackendCanvasProjectDto;
  }>(path + "/collaboration", requirement === "canvas" ? metadata : undefined, config);
  if (access.role !== "owner" && !(access.role === "editor" && access.canGenerate === true))
    throw new Error("缺少该协作画布的生成权限，请联系所有者或更换画布");
  return destination(path + "/collaboration", access.canvas, requirement);
}
