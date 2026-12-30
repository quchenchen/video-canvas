import type { Input, InputAudioTrack } from "mediabunny";

import { PcmMeter, type PcmInspection } from "./pcm";

export type { PcmInspection } from "./pcm";

/** 取自容器与轨道，不从扩展名猜测。 */
type MediaDetails = {
  /** 时长，秒。无法确定时为 null。 */
  duration: number | null;
  /** 主轨道编码，未知时为 null。 */
  codec: string | null;
};

/** 主视频轨道的技术规格。 */
export type VideoInspection = MediaDetails & {
  /** 视频。 */
  kind: "video";
  /** 应用旋转后的显示宽度，像素。 */
  width: number | null;
  /** 应用旋转后的显示高度，像素。 */
  height: number | null;
  /** 约分后的显示宽高比，如 16:9。 */
  aspectRatio: string | null;
  /** 最多抽取 60 个视频包估计帧率，不能用于判定是否恒定帧率。 */
  frameRate: number | null;
  /** 有音轨不代表有可听声音，无法枚举轨道时为 null。 */
  hasAudio: boolean | null;
};

/** 主音轨的技术规格及分块解码结果。 */
export type AudioInspection = MediaDetails & {
  /** 音频。 */
  kind: "audio";
  /** 声道数。 */
  channels: number | null;
  /** 采样率，Hz。 */
  sampleRate: number | null;
  /** 仅完整解码时提供采样指标。 */
  pcm: PcmInspection | null;
  /** 分析超限、当前环境不支持解码或音轨不完整。成功时为 null。 */
  pcmIssue: "limit" | "unsupported" | "incomplete" | null;
};

/** 宿主本地测量结果，不包含原始媒体内容或访问地址。 */
export type MediaInspection = VideoInspection | AudioInspection;

const MAX_SAMPLES = 60_000_000;
const MAX_SECONDS = 600;
const CHUNK_FRAMES = 8192;

/** 单个可选字段读取失败不应抹去同一轨道已知的其他规格。 */
async function optional<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch {
    return null;
  }
}

function positive(value: number | null) {
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
}

function ratio(width: number, height: number) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

async function video(input: Input): Promise<VideoInspection> {
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error("Missing video track");
  const [duration, codec, width, height, frameRate, hasAudio] = await Promise.all([
    optional(async () =>
      positive((await input.computeDuration()) - (await input.getFirstTimestamp())),
    ),
    optional(() => track.getCodec()),
    optional(async () => positive(await track.getDisplayWidth())),
    optional(async () => positive(await track.getDisplayHeight())),
    optional(async () => positive((await track.computePacketStats(60)).averagePacketRate)),
    optional(async () => (await input.getAudioTracks()).length > 0),
  ]);
  return {
    kind: "video",
    duration,
    codec,
    width,
    height,
    frameRate,
    hasAudio,
    aspectRatio: width && height ? ratio(width, height) : null,
  };
}

/** 分块复制，拒绝帧数超出预算、格式中途变化或残缺的结果。 */
async function measure(
  track: InputAudioTrack,
  sampleRate: number,
  channels: number,
  duration: number,
  signal: AbortSignal,
): Promise<PcmInspection | AudioInspection["pcmIssue"]> {
  if (!(await track.canDecode())) return "unsupported";
  const { AudioSampleSink } = await import("mediabunny");
  const meter = new PcmMeter(sampleRate, channels);
  const buffer = new Float32Array(CHUNK_FRAMES * channels);
  let start: number | undefined;
  let lastYield = performance.now();
  for await (const sample of new AudioSampleSink(track).samples()) {
    try {
      signal.throwIfAborted();
      start ??= sample.timestamp;
      if (
        sample.numberOfChannels !== channels ||
        sample.sampleRate !== sampleRate ||
        Math.abs(sample.timestamp - start - meter.frames / sampleRate) > 0.05
      )
        return "incomplete";
      const total = meter.frames + sample.numberOfFrames;
      if (total > MAX_SECONDS * sampleRate || total * channels > MAX_SAMPLES) return "limit";
      for (let offset = 0; offset < sample.numberOfFrames; offset += CHUNK_FRAMES) {
        if (performance.now() - lastYield > 15) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          signal.throwIfAborted();
          lastYield = performance.now();
        }
        const count = Math.min(CHUNK_FRAMES, sample.numberOfFrames - offset);
        const data = buffer.subarray(0, count * channels);
        sample.copyTo(data, {
          format: "f32",
          planeIndex: 0,
          frameOffset: offset,
          frameCount: count,
        });
        meter.add(data);
      }
    } finally {
      sample.close();
    }
  }
  if (!meter.frames || Math.abs(meter.frames / sampleRate - duration) > 0.05) return "incomplete";
  return meter.finish();
}

async function audio(input: Input, bytes: number, signal: AbortSignal): Promise<AudioInspection> {
  const track = await input.getPrimaryAudioTrack();
  if (!track) throw new Error("Missing audio track");
  const [duration, codec, channels, sampleRate] = await Promise.all([
    optional(async () =>
      positive((await track.computeDuration()) - (await track.getFirstTimestamp())),
    ),
    optional(() => track.getCodec()),
    optional(async () => positive(await track.getNumberOfChannels())),
    optional(async () => positive(await track.getSampleRate())),
  ]);
  const details = { kind: "audio" as const, duration, codec, channels, sampleRate };
  signal.throwIfAborted();
  if (!duration || !sampleRate || !channels || !Number.isSafeInteger(channels) || sampleRate < 100)
    return { ...details, pcm: null, pcmIssue: "incomplete" };
  if (
    bytes > 128 * 1024 * 1024 ||
    duration > MAX_SECONDS ||
    channels > 8 ||
    sampleRate > 192000 ||
    duration * sampleRate * channels > MAX_SAMPLES
  )
    return { ...details, pcm: null, pcmIssue: "limit" };
  const measured = await optional(() => measure(track, sampleRate, channels, duration, signal));
  signal.throwIfAborted();
  if (!measured || typeof measured === "string")
    return { ...details, pcm: null, pcmIssue: measured ?? "incomplete" };
  return { ...details, pcm: measured, pcmIssue: null };
}

export function inspectMedia(
  blob: Blob,
  kind: "audio",
  signal: AbortSignal,
): Promise<AudioInspection>;
export function inspectMedia(
  blob: Blob,
  kind: "video",
  signal: AbortSignal,
): Promise<VideoInspection>;
export function inspectMedia(
  blob: Blob,
  kind: MediaInspection["kind"],
  signal: AbortSignal,
): Promise<MediaInspection>;
/** 只读取现有 Blob，禁用可能请求外部片段的播放清单。取消和超时都会释放输入。 */
export async function inspectMedia(
  blob: Blob,
  kind: MediaInspection["kind"],
  signal: AbortSignal,
): Promise<MediaInspection> {
  signal.throwIfAborted();
  if (!blob.size || blob.size > 512 * 1024 * 1024) throw new RangeError("Media size out of range");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let input: Input | undefined;
  const inspect = async () => {
    const { Input, BlobSource, ALL_FORMATS, HLS } = await import("mediabunny");
    deadline.throwIfAborted();
    input = new Input({
      formats: ALL_FORMATS.filter((f) => f !== HLS),
      source: new BlobSource(blob, { maxCacheSize: 4 * 1024 * 1024 }),
    });
    return kind === "video" ? video(input) : audio(input, blob.size, deadline);
  };
  let abort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(deadline.reason);
    deadline.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([inspect(), cancelled]);
    deadline.throwIfAborted();
    return result;
  } finally {
    deadline.removeEventListener("abort", abort!);
    input?.dispose();
  }
}
