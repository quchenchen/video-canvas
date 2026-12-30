import { expect, spyOn, test } from "bun:test";
import { Input, InputAudioTrack, type InputVideoTrack } from "mediabunny";
import { PcmMeter } from "@/product-plugins/media-inspection/pcm";
import { inspectMedia } from "@/product-plugins/media-inspection";

/** 直接生成交织的 16 位 PCM，避免测试调用编码器、音频设备或网络。 */
function wav(
  frames: number,
  channels: number,
  sample: (frame: number, channel: number) => number = () => 0,
  rate = 8000,
) {
  const data = new DataView(new ArrayBuffer(44 + frames * channels * 2));
  const text = (offset: number, value: string) =>
    Array.from(value).forEach((c, i) => data.setUint8(offset + i, c.charCodeAt(0)));
  text(0, "RIFF");
  data.setUint32(4, data.byteLength - 8, true);
  text(8, "WAVEfmt ");
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, channels, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * channels * 2, true);
  data.setUint16(32, channels * 2, true);
  data.setUint16(34, 16, true);
  text(36, "data");
  data.setUint32(40, data.byteLength - 44, true);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      data.setInt16(44 + (i * channels + c) * 2, sample(i, c), true);
    }
  }
  return new Blob([data.buffer], { type: "audio/wav" });
}

const audio = (blob: Blob) => inspectMedia(blob, "audio", new AbortController().signal);
test("左右声道分别汇总能量，首尾静音按秒计，峰值并非 LUFS", async () => {
  const blob = wav(16000, 2, (i, c) => (i < 4000 || i >= 8000 ? 0 : c ? 8192 : 16384));
  const result = await audio(blob);
  expect(result).toMatchObject({
    kind: "audio",
    channels: 2,
    sampleRate: 8000,
    duration: 2,
    pcmIssue: null,
  });
  expect(result.codec).toContain("pcm");
  expect(result.pcm?.peakDbfs).toBeCloseTo(-6.02, 2);
  expect(result.pcm?.nearClipSamples).toBe(0);
  expect(result.pcm?.silenceIntervals).toEqual([
    { start: 0, end: 0.5 },
    { start: 1, end: 2 },
  ]);
  expect(result.pcm?.silenceCount).toBe(2);
  expect(result.pcm?.channelImbalanceDb).toBeCloseTo(6.02, 2);
  expect(result.pcm).not.toHaveProperty("lufs");
});

test("仅累计逼近正负满幅的采样点，单边无声不会伪装成平衡", async () => {
  const values = [-32768, -32760, 32767, 32730, 0];
  const result = await audio(wav(8000, 2, (i, c) => (c ? 0 : (values[i] ?? 4096))));
  expect(result.pcm).toMatchObject({
    peakDbfs: 0,
    nearClipSamples: 3,
    channelImbalanceDb: Infinity,
    silenceIntervals: [],
  });
});

test("单声道及全静音不报告声道差，短于半秒的安静段不计", async () => {
  const silent = await audio(wav(4000, 2));
  expect(silent.pcm).toMatchObject({
    peakDbfs: -Infinity,
    channelImbalanceDb: null,
    silenceIntervals: [{ start: 0, end: 0.5 }],
  });
  const mono = await audio(wav(3999, 1, () => 32));
  expect(mono.pcm?.channelImbalanceDb).toBeNull();
  expect(mono.pcm?.silenceIntervals).toEqual([]);
  const above = await audio(wav(4000, 1, () => 33));
  expect(above.pcm?.silenceCount).toBe(0);
});

test("静音详情最多展示 50 段，同时保留总数和跨音频包的起止位置", async () => {
  const result = await audio(wav(4080 * 52, 1, (i) => (i % 4080 < 4000 ? 0 : 4096)));
  expect(result.pcm?.silenceCount).toBe(52);
  expect(result.pcm?.silenceIntervals).toHaveLength(50);
  expect(result.pcm?.silenceIntervals[1]).toEqual({ start: 0.51, end: 1.01 });
});

test("超出解码上限仍保留音轨规格，不能把未分析的数据当成静音", async () => {
  const result = await audio(wav(8000, 9));
  expect(result).toMatchObject({ channels: 9, sampleRate: 8000, pcm: null, pcmIssue: "limit" });
  const long = await audio(wav(601 * 1000, 1, () => 1000, 1000));
  expect(long).toMatchObject({ duration: 601, pcm: null, pcmIssue: "limit" });
});

/** 视频轨道用测试替身提供元数据，不需要外部样片或编码器。 */
async function videoReport(missingRate = false) {
  const track = {
    getCodec: async () => "avc",
    getDisplayWidth: async () => 1280,
    getDisplayHeight: async () => 720,
    computePacketStats: async (limit: number) => {
      if (missingRate || limit !== 60) throw new Error("unknown");
      return { averagePacketRate: 24 };
    },
  } as unknown as InputVideoTrack;
  const video = spyOn(Input.prototype, "getPrimaryVideoTrack").mockResolvedValue(track);
  const tracks = spyOn(Input.prototype, "getAudioTracks").mockResolvedValue([]);
  const duration = spyOn(Input.prototype, "computeDuration").mockResolvedValue(1.2);
  const start = spyOn(Input.prototype, "getFirstTimestamp").mockResolvedValue(0.2);
  try {
    return await inspectMedia(new Blob(["fixture"]), "video", new AbortController().signal);
  } finally {
    start.mockRestore();
    duration.mockRestore();
    tracks.mockRestore();
    video.mockRestore();
  }
}

test("从视频轨道读取画幅、编码、估计帧率和缺失音轨", async () => {
  expect(await videoReport()).toMatchObject({
    kind: "video",
    width: 1280,
    height: 720,
    aspectRatio: "16:9",
    codec: "avc",
    hasAudio: false,
    duration: 1,
    frameRate: 24,
  });
});

test("拒绝空文件、错误格式、错误目标轨道和需要外部资源的 HLS 清单", async () => {
  await expect(audio(new Blob())).rejects.toThrow();
  await expect(audio(new Blob(["unreadable"]))).rejects.toThrow();
  await expect(audio(new Blob(["#EXTM3U\n#EXTINF:2,\nclip.ts\n#EXT-X-ENDLIST"]))).rejects.toThrow();
  await expect(inspectMedia(wav(8000, 1), "video", new AbortController().signal)).rejects.toThrow();
});

test("未开始和读取中都响应取消，不把取消包装成无数据", async () => {
  const blob = wav(8000, 1);
  const controller = new AbortController();
  const pending = inspectMedia(blob, "audio", controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(inspectMedia(blob, "video", controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});

test("缺失视频帧率时不猜测帧率，保留可读取的信息", async () => {
  expect(await videoReport(true)).toMatchObject({ width: 1280, height: 720, frameRate: null });
});

test("无法解码或采样率丢失时仅返回已有元数据", async () => {
  const canDecode = spyOn(InputAudioTrack.prototype, "canDecode").mockResolvedValue(false);
  try {
    expect(await audio(wav(8000, 1))).toMatchObject({
      duration: 1,
      channels: 1,
      pcm: null,
      pcmIssue: "unsupported",
    });
  } finally {
    canDecode.mockRestore();
  }
  const sampleRate = spyOn(InputAudioTrack.prototype, "getSampleRate").mockResolvedValue(0);
  try {
    expect(await audio(wav(8000, 1))).toMatchObject({
      sampleRate: null,
      pcm: null,
      pcmIssue: "incomplete",
    });
  } finally {
    sampleRate.mockRestore();
  }
});

test("在读取阻塞时立即超时并释放输入", async () => {
  const timer = new AbortController();
  const deadline = spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
  const dispose = spyOn(Input.prototype, "dispose");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<null>();
  const track = spyOn(Input.prototype, "getPrimaryAudioTrack").mockImplementation(async () => {
    entered.resolve();
    return release.promise;
  });
  try {
    const task = audio(wav(8000, 1));
    await entered.promise;
    timer.abort(new DOMException("超时", "TimeoutError"));
    await expect(task).rejects.toMatchObject({ name: "TimeoutError" });
    expect(deadline).toHaveBeenCalledWith(15000);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve(null);
    track.mockRestore();
    deadline.mockRestore();
    dispose.mockRestore();
  }
});

test("浮点 PCM 在 -60 dBFS 边界仍计入安静窗口，拒绝损坏帧", () => {
  const meter = new PcmMeter(8000, 1);
  meter.add(new Float32Array(4000).fill(0.001));
  expect(meter.finish().silenceCount).toBe(1);
  expect(() => new PcmMeter(8000, 2).add(new Float32Array(1))).toThrow();
  expect(() => new PcmMeter(8000, 1).add(new Float32Array([NaN]))).toThrow();
});

test("超出输入大小上限时不启动媒体解析", async () => {
  const blob = wav(8000, 1);
  Object.defineProperty(blob, "size", { value: 512 * 1024 * 1024 + 1 });
  await expect(audio(blob)).rejects.toThrow(RangeError);
});
