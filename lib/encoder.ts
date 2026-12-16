import { GIFEncoder, quantize, applyPalette } from "gifenc"
import { Muxer, ArrayBufferTarget } from "mp4-muxer"
import type { GifOptions, Mp4Options } from "~lib/protocol"

// 录制时按较高帧率采样，导出 GIF 时再按目标帧率抽帧，画质/流畅度都更可控
export const SAMPLE_FPS = 20
export const MAX_FRAMES = 2400
export const DEFAULT_GIF_FPS = 12

export function fmtTime(ms: number) {
  const total = Math.floor(ms / 1000)
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
}

export function safeName(s: string) {
  return (s.trim() || "recording").replace(/[\\/:*?"<>|]/g, "_").slice(0, 80)
}

// Floyd–Steinberg 抖动：先把颜色扩散到 16 级，再交给 GIF 调色板映射，
// 能明显改善渐变/截图的色带（banding）
function ditherImage(data: Uint8ClampedArray, w: number, h: number) {
  const err = new Float32Array(w * h * 3)
  const step = 255 / 15
  const put = (x: number, y: number, c: number, v: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return
    err[(y * w + x) * 3 + c] += v
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x
      const i = p * 4
      for (let c = 0; c < 3; c++) {
        const base = data[i + c] + err[p * 3 + c]
        const v = Math.max(0, Math.min(255, Math.round(base / step) * step))
        const e = base - v
        data[i + c] = v
        put(x + 1, y, c, e * (7 / 16))
        put(x - 1, y + 1, c, e * (3 / 16))
        put(x, y + 1, c, e * (5 / 16))
        put(x + 1, y + 1, c, e * (1 / 16))
      }
    }
  }
}

export async function encodeGif(blobs: Blob[], opts?: GifOptions): Promise<Blob> {
  if (!blobs.length) throw new Error("没有可编码的帧")
  const fps = opts?.fps || DEFAULT_GIF_FPS
  const scale = opts?.scale ?? 1
  const quality = opts?.quality || "high"
  const loop = opts?.loop !== false
  const gif = GIFEncoder()
  const bitmaps = await Promise.all(blobs.map((b) => createImageBitmap(b)))
  // 按目标帧率从 20fps 采样帧里等间隔取帧（支持 15fps 这类非整数倍）
  const ratio = SAMPLE_FPS / fps
  const picked: ImageBitmap[] = []
  for (let t = 0; ; t++) {
    const idx = Math.round(t * ratio)
    if (idx >= bitmaps.length) break
    picked.push(bitmaps[idx])
  }
  if (!picked.length) picked.push(bitmaps[0])

  // 采样帧来自离屏文档的固定尺寸输出画布：录制端已保证「每帧都覆盖同一块视口选区 + 输出尺寸恒定」
  // （源帧尺寸跳变时只改「从源帧哪里取」，不改「输出多大」），所以这里整幅绘制即可。
  // 不要再做二次取景 —— 那会把正常页面的留白误裁成局部特写。
  const round2 = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  const w = round2(picked[0].width * scale)
  const h = round2(picked[0].height * scale)

  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  const delay = Math.round(1000 / fps)
  const useDither = quality !== "standard"
  const useLocalPalette = quality === "ultra"
  // 调色板：从整段里等间隔抽帧拼成缩略图网格来取
  const palette = useLocalPalette ? null : (() => {
    const cols = 4
    const rows = Math.max(1, Math.ceil((quality === "high" ? 12 : 1) / cols))
    const tw = Math.max(24, Math.floor(w / 4))
    const th = Math.max(16, Math.floor(h / 4))
    const c = document.createElement("canvas")
    c.width = tw * cols
    c.height = th * rows
    const cx = c.getContext("2d", { willReadFrequently: true })!
    const n = quality === "high" ? 12 : 1
    for (let i = 0; i < n; i++) {
      const bmp = picked[Math.min(picked.length - 1, Math.floor((i * picked.length) / n))]
      cx.drawImage(bmp, 0, 0, bmp.width, bmp.height, (i % cols) * tw, Math.floor(i / cols) * th, tw, th)
    }
    return quantize(cx.getImageData(0, 0, c.width, c.height).data, 256)
  })()

  picked.forEach((bmp, i) => {
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, 0, w, h)
    const img = ctx.getImageData(0, 0, w, h)
    if (useDither) ditherImage(img.data, w, h)
    const framePalette = useLocalPalette ? quantize(img.data, 256) : palette!
    const index = applyPalette(img.data, framePalette, "rgb565")
    // 第一帧必须带调色板；逐帧调色板模式下每帧都带（local color table，颜色更准但文件更大）
    if (i === 0 || useLocalPalette) {
      gif.writeFrame(index, w, h, {
        palette: framePalette,
        delay,
        repeat: loop ? 0 : -1
      })
    } else {
      gif.writeFrame(index, w, h, { delay })
    }
  })
  bitmaps.forEach((b) => b.close())
  gif.finish()
  return new Blob([gif.bytes() as BlobPart], { type: "image/gif" })
}

// MP4 码率档位（bps，以 1080p ≈ 2.07M 像素为基准标定，实际按输出像素数折算）
export const MP4_BITRATE: Record<Mp4Options["quality"], number> = {
  low: 2_500_000,
  medium: 5_000_000,
  high: 10_000_000,
  ultra: 20_000_000
}

// 按输出尺寸与档位计算码率：以 1080p 为基准线性缩放像素数。
// 系数上限 3（约到 4K），下限 0.25（小尺寸时不至于太低）。
export function mp4BitrateFor(q: Mp4Options["quality"], w: number, h: number) {
  const base = MP4_BITRATE[q] || MP4_BITRATE.high
  const REF = 1920 * 1080
  const factor = Math.max(0.25, Math.min(3, (w * h) / REF))
  return Math.round(base * factor)
}

export async function encodeMp4FromFrames(
  blobs: Blob[],
  opts?: Mp4Options
): Promise<Blob> {
  if (!blobs.length) throw new Error("没有可编码的帧")
  const scale = opts?.scale ?? 1
  const fps = opts?.fps || SAMPLE_FPS
  const quality = opts?.quality || "high"
  const bitmaps = await Promise.all(blobs.map((b) => createImageBitmap(b)))
  // 按目标帧率从 20fps 采样帧里等间隔抽帧
  const ratio = SAMPLE_FPS / fps
  const picked: ImageBitmap[] = []
  for (let t = 0; ; t++) {
    const idx = Math.round(t * ratio)
    if (idx >= bitmaps.length) break
    picked.push(bitmaps[idx])
  }
  if (!picked.length) picked.push(bitmaps[0])
  const round2 = (n: number) => Math.max(2, Math.round(n / 2) * 2)
  const w = round2(picked[0].width * scale)
  const h = round2(picked[0].height * scale)

  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext("2d")!

  // ── 第一阶段：先把整段视频编码成 chunk 收集起来 ──
  // 关键：mp4-muxer 在 finalize() 时会读 track.info.decoderConfig.colorSpace，
  // 如果那时 decoderConfig 还是 null 就会报 "Cannot read properties of null"。
  // 先编码完再建 muxer，可以保证写入时一定已拿到（或已兜底出）decoderConfig。
  const chunks: { chunk: EncodedVideoChunk; meta?: any }[] = []
  let cfg: any = null
  let encErr: any = null
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const m = meta as any
      if (m?.decoderConfig) {
        if (!cfg) cfg = { ...m.decoderConfig }
        chunks.push({ chunk, meta: m })
      } else {
        chunks.push({ chunk })
      }
    },
    error: (e) => {
      encErr = e
      console.error("[encoder]", e)
    }
  })
  encoder.configure({
    codec: "avc1.4d0028",
    width: w,
    height: h,
    bitrate: mp4BitrateFor(quality, w, h),
    framerate: fps
  })

  for (let i = 0; i < picked.length; i++) {
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(picked[i], 0, 0, w, h)
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps) })
    encoder.encode(frame, { keyFrame: i % fps === 0 })
    frame.close()
    if (encoder.encodeQueueSize > 8) {
      await new Promise<void>((r) => setTimeout(r, 4))
    }
  }
  await encoder.flush()
  encoder.close()
  bitmaps.forEach((b) => b.close())
  if (encErr) throw new Error("视频编码失败：" + (encErr?.message || encErr))
  if (!chunks.length) throw new Error("视频编码没有产出任何数据")

  // decoderConfig 兜底：浏览器没给就自造一份合法配置，保证 muxer 不会读到 null
  if (!cfg) {
    cfg = {
      codec: "avc1.4d0028",
      codedWidth: w,
      codedHeight: h,
      description: new Uint8Array(0),
      colorSpace: {
        primaries: "bt709",
        transfer: "bt709",
        matrix: "bt709",
        fullRange: false
      }
    }
  }
  if (!cfg.colorSpace || typeof cfg.colorSpace !== "object") {
    cfg.colorSpace = {
      primaries: "bt709",
      transfer: "bt709",
      matrix: "bt709",
      fullRange: false
    }
  } else {
    // 归一化到 mp4-muxer 认可的枚举，未知值回落 bt709
    cfg.colorSpace = {
      primaries:
        cfg.colorSpace.primaries === "bt470bg" || cfg.colorSpace.primaries === "smpte170m"
          ? cfg.colorSpace.primaries
          : "bt709",
      transfer:
        cfg.colorSpace.transfer === "smpte170m" || cfg.colorSpace.transfer === "iec61966-2-1"
          ? cfg.colorSpace.transfer
          : "bt709",
      matrix:
        cfg.colorSpace.matrix === "rgb" ||
        cfg.colorSpace.matrix === "bt470bg" ||
        cfg.colorSpace.matrix === "smpte170m"
          ? cfg.colorSpace.matrix
          : "bt709",
      fullRange: !!cfg.colorSpace.fullRange
    }
  }
  if (!cfg.description || !(cfg.description as any).byteLength) {
    // 没有 avcC 描述时 mp4-muxer 会写空 avcC，播放器可能不认；这里尽量保留真实值
    console.warn("[encoder] decoderConfig 缺少 description（avcC）")
  }

  // ── 第二阶段：配置齐了再建 muxer 写入 ──
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: "avc", width: w, height: h },
    fastStart: "in-memory"
  })
  for (const item of chunks) {
    muxer.addVideoChunk(item.chunk, { decoderConfig: cfg })
  }
  // 兜底修补：mp4-muxer 内部用 Object.assign 合并 decoderConfig，
  // 若某次合并把 colorSpace 覆盖成 undefined，finalize() 写 moov 时就会读到 null。
  // 这里在 finalize 前直接确保内部 track 的配置齐全。
  const fixTrack = (t: any) => {
    if (!t || !t.info) return
    if (!t.info.decoderConfig || typeof t.info.decoderConfig !== "object") {
      t.info.decoderConfig = { ...cfg }
    } else {
      const dc = t.info.decoderConfig
      if (!dc.colorSpace || typeof dc.colorSpace !== "object") {
        dc.colorSpace = { ...cfg.colorSpace }
      }
      if (!dc.description || !dc.description.byteLength) {
        dc.description = cfg.description || new Uint8Array(0)
      }
      if (!dc.codec) dc.codec = cfg.codec
    }
  }
  const anyMuxer = muxer as any
  try {
    fixTrack(anyMuxer.videoTrack || anyMuxer._videoTrack)
  } catch {
    /* 私有字段不保证存在，忽略 */
  }
  try {
    for (const key of Object.getOwnPropertyNames(anyMuxer)) {
      const v = anyMuxer[key]
      if (v && typeof v === "object" && v.info && v.info.type === "video") fixTrack(v)
    }
  } catch {
    /* ignore */
  }
  muxer.finalize()
  return new Blob([muxer.target.buffer as BlobPart], { type: "video/mp4" })
}
