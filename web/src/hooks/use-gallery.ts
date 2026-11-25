import { useCallback, useEffect, useState } from "react";

import { getGallerySlot } from "@/api/gallery";
import type { GallerySlot, GallerySlotData } from "@/api/gallery/type";

/**
 * 整库索引的模块级缓存：一次会话里同一个库只拉一次。
 * 索引内容由后端的 revision 标识，二进制更新后前端刷新页面自然会重新拉，
 * 所以这里不做过期策略，只做去重。
 */
const cache = new Map<GallerySlot, GallerySlotData>();
/** 进行中的请求：两个槽位同时打开同一个库时不重复发 */
const inflight = new Map<GallerySlot, Promise<GallerySlotData>>();

/**
 * 取一个库的全量索引（三库各 240–825 KB，一次性拉、前端内存筛选）。
 *
 * 缓存命中在渲染期直接读，不进 effect、不额外触发一次渲染；
 * effect 只负责「没有缓存时发起请求」，结果回来后再写入 state。
 * @param slot 槽位：portrait / costume / pose
 * @returns data 索引；loading 首次加载中；error 加载失败原因；reload 丢掉缓存重试
 */
export function useGallery(slot: GallerySlot) {
  const cached = cache.get(slot) ?? null;
  // 请求结果带上槽位：切换槽位时旧结果不会被当成新槽位的
  const [remote, setRemote] = useState<{ slot: GallerySlot; data: GallerySlotData } | null>(null);
  const [failure, setFailure] = useState<{ slot: GallerySlot; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (cache.has(slot)) return;
    let alive = true;
    const request = inflight.get(slot) ?? getGallerySlot(slot);
    inflight.set(slot, request);
    request
      .then((value) => {
        cache.set(slot, value);
        if (alive) setRemote({ slot, data: value });
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setFailure({
          slot,
          message: cause instanceof Error ? cause.message : "参考库加载失败",
        });
      })
      .finally(() => {
        if (inflight.get(slot) === request) inflight.delete(slot);
      });
    return () => {
      alive = false;
    };
  }, [slot, attempt]);

  /** 重试：丢掉这个库的缓存与失败记录，重新走一遍 */
  const reload = useCallback(() => {
    cache.delete(slot);
    setFailure(null);
    setAttempt((value) => value + 1);
  }, [slot]);

  const data = cached ?? (remote?.slot === slot ? remote.data : null);
  return {
    data,
    loading: data === null && failure?.slot !== slot,
    error: failure?.slot === slot ? failure.message : null,
    reload,
  };
}
