import { toast } from "sonner";

import { useDirectorStore } from "@/store/director";

/**
 * 删除导演台对象；删除机位时同时移除引用它的快照并提醒（同一笔可撤销事务）。
 * @param id 要删除的对象 ID
 */
export function removeDirectorObject(id: string) {
  const removedSnapshots = useDirectorStore.getState().removeObject(id);
  if (removedSnapshots > 0) {
    toast.warning(`已同时移除 ${removedSnapshots} 张引用该机位的快照，可用撤销恢复`, {
      id: "director-remove-snapshots",
    });
  }
}
