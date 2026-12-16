import { useEffect, useRef } from "react"
import {
  encodeGif,
  encodeMp4FromFrames,
  mp4BitrateFor,
  SAMPLE_FPS,
  MAX_FRAMES,
  safeName
} from "~lib/encoder"
import { MSG, CALIB_MARK } from "~lib/protocol"
import type { Mode, Rect, SaveOptions, SessionState } from "~lib/protocol"

type Meta = {
  tabId: number
  mode: Mode
  rect: Rect | null
  viewport: { w: number; h: number }
  mimeLabel: string
  durationMs: number
  debug?: {
    rect: Rect | null
    viewport: { w: number; h: number }
    video: { w: number; h: number }
    crop: { sx: number; sy: number; sw: number; sh: number }
    out: { w: number; h: number }
    calibrated: boolean
    map: { kx: number; ky: number; offX: number; offY: number } | null
    // 标记实测得到的映射（比 map 的模型推算可靠）
    measured?: { sX: number; sY: number; offX: number; offY: number } | null
  }
}

export default function Offscreen() {
  // 录制已取消/离屏文档重建后，旧的 begin 不得再改写状态
  const aliveRef = useRef(true)
  const stateRef = useRef<SessionState>("idle")
  const streamRef = useRef<MediaStream | null>(null)
  const displayRef = useRef<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  // 录制开始前由 popup 下发的 MP4 档位（画质/尺寸/帧率）
  const mp4Ref = useRef<{ quality: string; scale: number; fps: number } | null>(null)
  // 录制浮层在视口中的位置：绘制时把它从画面里擦掉
  const overlayRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  const framesRef = useRef<Blob[]>([])
  const drawRef = useRef(0)
  const tickRef = useRef(0)
  const sampleRef = useRef(0)
  const startRef = useRef(0)
  const metaRef = useRef<Meta>({
    tabId: 0,
    mode: "tab",
    rect: null,
    viewport: { w: 1, h: 1 },
    mimeLabel: "",
    durationMs: 0
  })

  useEffect(() => {
    const video = document.createElement("video")
    video.muted = true
    video.playsInline = true
    video.autoplay = true
    videoRef.current = video

    const stopTimers = () => {
      window.clearInterval(drawRef.current)
      window.clearInterval(tickRef.current)
      window.clearInterval(sampleRef.current)
    }

    const releaseStreams = () => {
      displayRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current?.getTracks().forEach((t) => t.stop())
      displayRef.current = null
      streamRef.current = null
      video.srcObject = null
    }

    async function init(
      mode: Mode,
      tabId: number,
      streamId: string,
      mp4?: { quality: string; scale: number; fps: number } | null
    ) {
      stopTimers()
      releaseStreams()
      if (!streamId) throw new Error("缺少标签页媒体流标识")
      mp4Ref.current = mp4 || null

      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId
          }
        } as any
      })
      streamRef.current = media
      video.srcObject = media
      await video.play().catch(() => undefined)
      if (!video.videoWidth && video.readyState < 1) {
        await new Promise<void>((resolve) => {
          video.addEventListener("loadedmetadata", () => resolve(), { once: true })
        })
      }
      if (!video.videoWidth) throw new Error("无法读取标签页画面尺寸")

      metaRef.current = {
        tabId,
        mode,
        rect: null,
        viewport: { w: 1, h: 1 },
        mimeLabel: "",
        durationMs: 0
      }
      stateRef.current = "ready"
      chrome.runtime.sendMessage({ type: MSG.READY }).catch(() => undefined)
    }

    async function begin(
      rect: Rect | null,
      viewport: { w: number; h: number },
      calibrate = false
    ) {
      if (stateRef.current !== "ready") throw new Error("录制后台尚未就绪")
      aliveRef.current = true
      overlayRef.current = null
      const v = videoRef.current!

      // ── 取景校准：一次性实测「视口 → 源帧」映射，测完立刻收工 ──
      // tabCapture 源帧的排布不遵守任何固定假设：内容可能等比铺满、可能带留边、
      // 留边可能居中也可能贴边，而且帧尺寸会在录制过程中反复跳变。
      // 用「帧宽高 ÷ 视口宽高」推算缩放与偏移必然出错 —— 这正是画面忽大忽小的根因。
      // 做法：让页面在视口左上角、右下角各显示一个品红方块，在源帧里找到它们，
      // 两点确定缩放与偏移，然后把标记从页面撤掉、整个映射冻结。
      //
      // 为什么不再「每帧跟踪」：标记只要还在页面上，就必须每帧把它从画布擦掉，
      // 而整页录制时它正好贴在画布角上，只能靠 fillStrip 沿边填色 —— 填出来的
      // 是一条与页面内容不符的色带，就是用户看到的「左上角色块」。
      // 冻结映射后标记只存在于开录前的短暂瞬间（那时还没开始编码），成片里绝不会残留。
      const probe = document.createElement("canvas")
      const pctx = probe.getContext("2d", { willReadFrequently: true })!
      type Calib = {
        sX: number
        sY: number
        offX: number
        offY: number
        p1x: number
        p1y: number
        p2x: number
        p2y: number
      }
      // 冻结的实测映射：null = 没测到，退回按帧尺寸的等比模型
      let calib: Calib | null = null
      // 实测时那一帧的尺寸：起始裁剪框要按它夹紧（videoWidth 未必等于当帧 displayWidth）
      let calibFw = 0
      let calibFh = 0
      // 取景是否精确：只用于控制台日志，不再回报到界面
      let calibOk = false
      let diagWhy = ""
      const isMark = (d: Uint8ClampedArray, i: number) =>
        d[i] > 170 && d[i + 1] < 120 && d[i + 2] > 170

      type MarkStat = { x: number; y: number; w: number; h: number; n: number }
      const statOf = (pts: { x: number; y: number }[], ox: number, oy: number): MarkStat => {
        let sx = 0
        let sy = 0
        let x0 = 1e9
        let y0 = 1e9
        let x1 = -1
        let y1 = -1
        for (const p of pts) {
          sx += p.x
          sy += p.y
          if (p.x < x0) x0 = p.x
          if (p.x > x1) x1 = p.x
          if (p.y < y0) y0 = p.y
          if (p.y > y1) y1 = p.y
        }
        const n = pts.length
        return { x: ox + sx / n, y: oy + sy / n, w: x1 - x0 + 1, h: y1 - y0 + 1, n }
      }

      // 在源帧的 (x0,y0,w,h) 窗口里找品红像素团
      const scanWindow = (
        src: CanvasImageSource,
        x0: number,
        y0: number,
        w: number,
        h: number
      ): MarkStat | null => {
        if (w < 2 || h < 2) return null
        if (probe.width !== w) probe.width = w
        if (probe.height !== h) probe.height = h
        pctx.clearRect(0, 0, w, h)
        pctx.drawImage(src, x0, y0, w, h, 0, 0, w, h)
        const d = pctx.getImageData(0, 0, w, h).data
        const pts: { x: number; y: number }[] = []
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4
            if (isMark(d, i)) pts.push({ x, y })
          }
        }
        if (pts.length < 16) return null
        return statOf(pts, x0, y0)
      }

      // 按「等比铺满 / 居中留边」估算两个标记在源帧里的位置。
      // 只是估算 —— 真正准确的位置靠 scanWindow 找到品红像素团后再反推。
      const estimateMarks = (fw: number, fh: number) => {
        const k = Math.min(fw / vpW, fh / vpH)
        const offX = (fw - vpW * k) / 2
        const offY = (fh - vpH * k) / 2
        const c1 = { x: offX + (CALIB_MARK / 2) * k, y: offY + (CALIB_MARK / 2) * k }
        const c2 = {
          x: offX + (vpW - CALIB_MARK / 2) * k,
          y: offY + (vpH - CALIB_MARK / 2) * k
        }
        return { c1, c2, k }
      }

      // 在估算位置附近的小窗口里找两个标记（快，且不受页面其它品红元素干扰）
      const findPairInWindows = (
        src: CanvasImageSource,
        fw: number,
        fh: number,
        est: { c1: { x: number; y: number }; c2: { x: number; y: number } }
      ): { p1: MarkStat; p2: MarkStat } | null => {
        const R = 90
        const win = (cx: number, cy: number) => {
          const x0 = Math.max(0, Math.round(cx - R))
          const y0 = Math.max(0, Math.round(cy - R))
          return { x0, y0, w: Math.min(fw - x0, R * 2), h: Math.min(fh - y0, R * 2) }
        }
        const w1 = win(est.c1.x, est.c1.y)
        const a = scanWindow(src, w1.x0, w1.y0, w1.w, w1.h)
        if (!a) return null
        const w2 = win(est.c2.x, est.c2.y)
        const b = scanWindow(src, w2.x0, w2.y0, w2.w, w2.h)
        if (!b) return null
        return { p1: a, p2: b }
      }

      // 全帧扫描：把品红像素按「离左上的远近」分成两簇，得到两个标记
      const scanFull = (
        src: CanvasImageSource,
        fw: number,
        fh: number
      ): { p1: MarkStat; p2: MarkStat } | null => {
        if (fw < 2 || fh < 2) return null
        if (probe.width !== fw) probe.width = fw
        if (probe.height !== fh) probe.height = fh
        pctx.clearRect(0, 0, fw, fh)
        pctx.drawImage(src, 0, 0, fw, fh)
        const d = pctx.getImageData(0, 0, fw, fh).data
        const pts: { x: number; y: number; v: number }[] = []
        for (let y = 0; y < fh; y++) {
          const row = y * fw * 4
          for (let x = 0; x < fw; x++) {
            const i = row + x * 4
            if (isMark(d, i)) pts.push({ x, y, v: x / fw + y / fh })
          }
        }
        if (pts.length < 60) return null
        pts.sort((a, b) => a.v - b.v)
        const half = Math.floor(pts.length / 2)
        return { p1: statOf(pts.slice(0, half), 0, 0), p2: statOf(pts.slice(half), 0, 0) }
      }

      // 两个标记 → 缩放与偏移（标记中心分别位于视口 (MARK/2, MARK/2) 与 (vpW-MARK/2, vpH-MARK/2)）
      const calibFrom = (p1: MarkStat, p2: MarkStat): Calib | null => {
        const sX = (p2.x - p1.x) / Math.max(1, vpW - CALIB_MARK)
        const sY = (p2.y - p1.y) / Math.max(1, vpH - CALIB_MARK)
        if (!(sX > 0.05 && sY > 0.05) || sX > 8 || sY > 8) return null
        // 交叉校验：标记在源帧里的实际边长应等于 CALIB_MARK × 缩放，否则说明扫到的不是标记
        // （比如页面上本来就有的品红元素），宁可退回模型换算也不能用错映射
        const ew = CALIB_MARK * sX
        const eh = CALIB_MARK * sY
        const tolW = Math.max(4, ew * 0.4)
        const tolH = Math.max(4, eh * 0.4)
        if (Math.abs(p1.w - ew) > tolW || Math.abs(p2.w - ew) > tolW) return null
        if (Math.abs(p1.h - eh) > tolH || Math.abs(p2.h - eh) > tolH) return null
        // 两个标记同样大小，点数应接近
        if (p1.n > p2.n * 2.5 || p2.n > p1.n * 2.5) return null
        return {
          sX,
          sY,
          offX: p1.x - (CALIB_MARK / 2) * sX,
          offY: p1.y - (CALIB_MARK / 2) * sY,
          p1x: p1.x,
          p1y: p1.y,
          p2x: p2.x,
          p2y: p2.y
        }
      }

      // 等 video 真正就绪再计算裁剪参数，否则 videoWidth 为 0 会让裁剪失效、
      // 录进框选以外的区域。设超时，避免视频一直不就绪时无限等待。
      if (!v.videoWidth || !v.videoHeight) {
        await new Promise<void>((resolve, reject) => {
          const t0 = performance.now()
          const wait = () => {
            if (v.videoWidth && v.videoHeight) return resolve()
            if (performance.now() - t0 > 6000) return reject(new Error("标签页画面未就绪，请重试"))
            window.setTimeout(wait, 50)
          }
          wait()
        })
      }

      const vpW = viewport.w || v.videoWidth
      const vpH = viewport.h || v.videoHeight

      // 自校准：标签页捕获会先以最大分辨率输出并加填充（padding），约 2 秒后才缩回原生尺寸，
      // 所以视频帧 ≠ 视口的等比映射，直接按 videoWidth/viewport 换算会把框选外区域录进去。
      // 这里用离屏文档自带的标记块实测真实映射（缩放 + 偏移）。
      let cal: {
        w: number
        h: number
        kx: number
        ky: number
        offX: number
        offY: number
      } | null = null
      if (calibrate) {
        // 等分辨率稳定，避免在跳变过程中取到过渡帧
        let lastW = 0
        let lastH = 0
        let stable = 0
        const t0 = performance.now()
        while (performance.now() - t0 < 4000) {
          await new Promise<void>((r) => window.setTimeout(r, 150))
          if (v.videoWidth && v.videoWidth === lastW && v.videoHeight === lastH) {
            stable += 150
            // tabCapture 常在开头约 2 秒才从「最大分辨率+padding」缩回原生尺寸。
            // 稳定窗口太短会在跳变之前就 break，把基准取到错误的帧尺寸上 → 之后裁剪框漂移。
            if (stable >= 1200) break
          } else {
            stable = 0
            lastW = v.videoWidth
            lastH = v.videoHeight
          }
        }
        // 离屏文档本身是隐藏的，标记元素在里面不会被画面捕获（离屏页面不参与 tab 渲染）。
        // 因此改为直接对视频帧做特征分析：用「帧中心与四角」对比，判断是否存在留边/偏移，
        // 若画面是视口等比缩放，则偏移为 0，直接用等比缩放即可——这也是浏览器最常见的行为。
        // 真正的偏移只可能来自捕获流的 padding，可通过比较帧宽高与视口宽高比来识别。
        const cw = v.videoWidth
        const ch = v.videoHeight
        const ratioDiff = Math.abs(cw / ch - vpW / vpH) / (vpW / vpH)
        if (ratioDiff > 0.01) {
          // 帧与视口宽高比不一致，说明存在留边：按居中留边推算偏移
          const k = Math.min(cw / vpW, ch / vpH)
          cal = {
            w: cw,
            h: ch,
            kx: k,
            ky: k,
            offX: (cw - vpW * k) / 2,
            offY: (ch - vpH * k) / 2
          }
        }
        console.log(
          "[recorder] 校准映射",
          cal ? "按留边推算" : "等比缩放（无留边）",
          { cw, ch, vpW, vpH, ratioDiff: ratioDiff.toFixed(4), cal }
        )
      }

      // ── 实测一次映射 ──
      // 让页面显示校准标记，等它真正渲染进捕获流后再扫帧。tabCapture 有延迟，扫一次很可能扑空，
      // 所以轮询到扫中为止，最多约 4 秒。
      chrome.runtime.sendMessage({ type: MSG.CALIB, on: true }).catch(() => undefined)
      {
        const t0 = performance.now()
        // 1.5s 足够扫中：标记是纯色实心块，第一帧渲染到就能测出来。
        // 等太久 = 品红方块在页面上多留 1.5 秒，用户会看到左上角闪一下。
        while (performance.now() - t0 < 1500) {
          await new Promise<void>((r) => window.setTimeout(r, 180))
          let frame: VideoFrame | null = null
          try {
            frame = new VideoFrame(v)
          } catch {
            frame = null
          }
          const src: CanvasImageSource = frame || v
          const fw = (frame && frame.displayWidth) || v.videoWidth
          const fh = (frame && frame.displayHeight) || v.videoHeight
          // 先按「等比铺满/居中留边」的模型估算标记在源帧里的位置，在附近小窗口里找 ——
          // 窗口扫描只读几万像素，比全帧扫描（几百万像素）快一个数量级，
          // 而且不会被页面里其它品红元素干扰。找不到再退回全帧扫描兜底。
          const est = estimateMarks(fw, fh)
          let found = findPairInWindows(src, fw, fh, est)
          if (!found) {
            const full = scanFull(src, fw, fh)
            if (full) found = full
          }
          frame?.close()
          if (found) {
            const c = calibFrom(found.p1, found.p2)
            if (c) {
              calib = c
              calibFw = fw
              calibFh = fh
              break
            }
          }
        }
      }
      // 无论成功与否，标记都必须马上从页面上撤掉 —— 它只是测量工具，
      // 留在页面里就得每帧擦，擦不干净就是成片里的色块。
      chrome.runtime.sendMessage({ type: MSG.CALIB, on: false }).catch(() => undefined)
      // 等标记真正从渲染树消失，再开始录制：否则头几帧仍带着品红方块，
      // 而那时映射已冻结、不再跟踪，方块就会原样进成片。
      await new Promise<void>((r) => window.setTimeout(r, 260))
      calibOk = !!calib
      diagWhy = calib ? "" : "未取到取景标记，按等比缩放估算（取景可能有偏差）"
      console.log("[recorder] 实测映射", calib)

      const vw = v.videoWidth
      const vh = v.videoHeight
      if (!vw || !vh) throw new Error("标签页画面尺寸无效，无法开始录制")

      // 选区（视口坐标）。整页录制时 rect 为 null，等价于整个视口 —— 同样要走映射，
      // 否则会把 tabCapture 的 padding 一起录进画面。
      const sel = (() => {
        if (!rect) return { x: 0, y: 0, w: vpW, h: vpH }
        const x = Math.max(0, Math.min(rect.x, vpW - 2))
        const y = Math.max(0, Math.min(rect.y, vpH - 2))
        return {
          x,
          y,
          w: Math.max(2, Math.min(rect.w, vpW - x)),
          h: Math.max(2, Math.min(rect.h, vpH - y))
        }
      })()

      // 视口坐标 → 当前视频帧像素坐标。
      // tabCapture 的帧尺寸会在录制中跳变（最大分辨率+padding → 原生尺寸），
      // 所以必须「每帧」按当前帧尺寸重新换算缩放与留边偏移。
      // 绝不能把某一帧的裁剪框按宽高比例硬套到另一帧上：留边偏移不是等比缩放的，
      // 那样取景框会落到错误的视口区域，表现为画面忽大忽小、还会录进选区外的内容。
      const computeCrop = (cwIn?: number, chIn?: number) => {
        const cw = cwIn || v.videoWidth || vw
        const ch = chIn || v.videoHeight || vh
        let kx: number
        let ky: number
        let offX: number
        let offY: number
        if (cal && cw === cal.w && ch === cal.h) {
          kx = cal.kx
          ky = cal.ky
          offX = cal.offX
          offY = cal.offY
        } else {
          const k = Math.min(cw / vpW, ch / vpH)
          kx = k
          ky = k
          offX = (cw - vpW * k) / 2
          offY = (ch - vpH * k) / 2
        }
        let cx = Math.round(offX + sel.x * kx)
        let cy = Math.round(offY + sel.y * ky)
        let csw = Math.round(sel.w * kx)
        let csh = Math.round(sel.h * ky)
        cx = Math.max(0, Math.min(cx, cw - 2))
        cy = Math.max(0, Math.min(cy, ch - 2))
        csw = Math.max(2, Math.min(csw, cw - cx))
        csh = Math.max(2, Math.min(csh, ch - cy))
        return { sx: cx, sy: cy, sw: csw, sh: csh }
      }

      // 实测映射优先；标记没找到才退回模型换算
      const cropFromCalib = (c: Calib) => ({
        sx: c.offX + sel.x * c.sX,
        sy: c.offY + sel.y * c.sY,
        sw: sel.w * c.sX,
        sh: sel.h * c.sY
      })
      const clampCrop = (
        c: { sx: number; sy: number; sw: number; sh: number },
        fw: number,
        fh: number
      ) => {
        const sx = Math.max(0, Math.min(Math.round(c.sx), fw - 2))
        const sy = Math.max(0, Math.min(Math.round(c.sy), fh - 2))
        const sw = Math.max(2, Math.min(Math.round(c.sw), fw - sx))
        const sh = Math.max(2, Math.min(Math.round(c.sh), fh - sy))
        return { sx, sy, sw, sh }
      }
      // 起始帧的裁剪框只用来确定输出画布尺寸（= 选区 × 起始帧像素密度），之后不再复用。
      // 夹紧必须按「实测那一帧」的尺寸算：用 videoWidth 夹会把裁剪框截短，输出画布跟着变小，
      // 之后每帧再按真实帧尺寸裁剪就会把画面拉伸变形。
      const first = calib
        ? clampCrop(cropFromCalib(calib), calibFw || vw, calibFh || vh)
        : computeCrop(vw, vh)
      const round2 = (n: number) => Math.max(2, Math.round(n / 2) * 2)
      // 输出尺寸：按原始像素输出（不再压到 960 宽——那会把 1080p/2K 画面糊掉），
      // 用户选的 MP4「尺寸」比例（50% / 75% / 100%）直接乘在原始尺寸上。
      const userScale = Math.min(1, Math.max(0.3, mp4Ref.current?.scale || 1))
      const scale = userScale
      const outW = round2(first.sw * scale)
      const outH = round2(first.sh * scale)
      // 输出尺寸只在这里定一次：之后所有帧都画进同一个画布。
      // 帧尺寸跳变时只改「从源帧哪里取」（computeCrop 每帧重算），不改「输出多大」——
      // 选区在成片里的占比因此恒定，这才是画面不忽大忽小的关键。
      const videoRatio = vw / vh
      const viewportRatio = vpW / vpH
      metaRef.current.debug = {
        rect: rect || null,
        viewport: { w: vpW, h: vpH },
        video: { w: vw, h: vh },
        crop: first,
        out: { w: outW, h: outH },
        calibrated: !!calib,
        map: cal ? { kx: cal.kx, ky: cal.ky, offX: cal.offX, offY: cal.offY } : null,
        measured: calib
          ? { sX: calib.sX, sY: calib.sY, offX: calib.offX, offY: calib.offY }
          : null
      }
      console.log(
        "[recorder] 裁剪区域",
        first,
        "输出 " + outW + "x" + outH,
        "视频 " + vw + "x" + vh,
        "视口 " + vpW + "x" + vpH,
        calib ? "标记实测" : "未校准（按等比缩放估算）",
        calib
      )
      if (!calib && Math.abs(videoRatio - viewportRatio) / viewportRatio > 0.02) {
        console.warn(
          "[recorder] 视频与视口宽高比不一致且校准失败，裁剪可能偏移",
          videoRatio.toFixed(3),
          viewportRatio.toFixed(3)
        )
      }

      const canvas = document.createElement('canvas')
      canvas.width = outW
      canvas.height = outH
      // 绘制循环不再回读像素（标记已提前撤走、边框画在选区外侧），
      // 所以不需要 willReadFrequently —— 关掉它，每帧 drawImage 走 GPU 直通。
      const ctx = canvas.getContext('2d')!
      // 离屏文档不可见，requestAnimationFrame 不触发；必须用 setInterval 驱动 canvas 绘制

      // ── 浮层修补 ──
      // 页面 DOM 会被 tabCapture 录进视频流，录制时可见的计时浮层也一定会进画面
      //（Chromium 对扩展的标签页捕获没有「排除某个元素」的机制）。只能在输出画布上把
      // 浮层所在的矩形用「四周边缘像素插值」补出来：每个像素的颜色由左、右、上、下四条
      // 边缘带按距离混合得到。纯色区域补出来看不出痕迹；跨色块区域是平滑过渡。
      // 想让成片 100% 干净，应使用「侧边栏计时」（计时显示在页面之外，根本不会被录到）。
      const PAD = 3
      const EDGE = 3
      const patchCanvas = document.createElement("canvas")
      let patchCtx: CanvasRenderingContext2D | null = null
      let patchKey = ""
      let patchTick = 0
      let flatFill = "rgb(15,14,22)"

      // 视口坐标 → 输出画布坐标（与裁剪走同一套「视口 → 视频像素」映射，再用本帧实际裁剪区换算）
      type CropRect = { sx: number; sy: number; sw: number; sh: number }
      const viewToOut = (c: CropRect, cw: number, ch: number, vx: number, vy: number) => {
        let kx: number
        let ky: number
        let offX: number
        let offY: number
        if (cal && cw === cal.w && ch === cal.h) {
          kx = cal.kx
          ky = cal.ky
          offX = cal.offX
          offY = cal.offY
        } else {
          const k = Math.min(cw / vpW, ch / vpH)
          kx = k
          ky = k
          offX = (cw - vpW * k) / 2
          offY = (ch - vpH * k) / 2
        }
        return {
          x: ((offX + vx * kx - c.sx) / Math.max(1, c.sw)) * outW,
          y: ((offY + vy * ky - c.sy) / Math.max(1, c.sh)) * outH
        }
      }

      // 浮层在输出画布上的矩形（四周外扩 PAD，盖住边框和硬阴影）
      const overlayRectOnCanvas = (c: CropRect, cw: number, ch: number) => {
        const box = overlayRef.current
        if (!box || box.w <= 0 || box.h <= 0) return null
        const p0 = viewToOut(c, cw, ch, box.x, box.y)
        const p1 = viewToOut(c, cw, ch, box.x + box.w, box.y + box.h)
        const ex = Math.min(outW, Math.max(0, Math.floor(p0.x - PAD)))
        const ey = Math.min(outH, Math.max(0, Math.floor(p0.y - PAD)))
        const ew = Math.min(outW, Math.ceil(p1.x + PAD)) - ex
        const eh = Math.min(outH, Math.ceil(p1.y + PAD)) - ey
        if (ew <= 1 || eh <= 1) return null
        return { ex, ey, ew, eh }
      }

      // 一条边缘带的中位数颜色（每 16 个像素取 1 个），用作插值失败时的纯色兜底
      const medianOf = (data: Uint8ClampedArray | null): [number, number, number] | null => {
        if (!data || !data.length) return null
        const rs: number[] = []
        const gs: number[] = []
        const bs: number[] = []
        for (let i = 0; i < data.length; i += 64) {
          rs.push(data[i])
          gs.push(data[i + 1])
          bs.push(data[i + 2])
        }
        const med = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]
        return [med(rs), med(gs), med(bs)]
      }

      // 读取浮层矩形四周（外侧 EDGE 像素处）的边缘带，按距离加权混合出补丁图
      const buildPatch = (r: { ex: number; ey: number; ew: number; eh: number }) => {
        const w = canvas.width
        const h = canvas.height
        try {
          const L = r.ex - EDGE >= 0 ? ctx.getImageData(r.ex - EDGE, r.ey, 1, r.eh).data : null
          const R = r.ex + r.ew + EDGE < w ? ctx.getImageData(r.ex + r.ew + EDGE, r.ey, 1, r.eh).data : null
          const T = r.ey - EDGE >= 0 ? ctx.getImageData(r.ex, r.ey - EDGE, r.ew, 1).data : null
          const B = r.ey + r.eh + EDGE < h ? ctx.getImageData(r.ex, r.ey + r.eh + EDGE, r.ew, 1).data : null
          const m = medianOf(L) || medianOf(R) || medianOf(T) || medianOf(B)
          if (m) flatFill = `rgb(${m[0]},${m[1]},${m[2]})`
          if (!L && !R && !T && !B) return false
          if (patchCanvas.width !== r.ew || patchCanvas.height !== r.eh) {
            patchCanvas.width = r.ew
            patchCanvas.height = r.eh
            patchCtx = patchCanvas.getContext("2d")
          }
          const pctx = patchCtx
          if (!pctx) return false
          const img = pctx.createImageData(r.ew, r.eh)
          const out = img.data
          const nX = Math.max(1, r.ew - 1)
          const nY = Math.max(1, r.eh - 1)
          for (let y = 0; y < r.eh; y++) {
            const v = y / nY
            const li = y * 4
            for (let x = 0; x < r.ew; x++) {
              const u = x / nX
              const xi = x * 4
              const wl = L ? 1 - u : 0
              const wr = R ? u : 0
              const wt = T ? 1 - v : 0
              const wb = B ? v : 0
              const sum = wl + wr + wt + wb
              const o = (y * r.ew + x) * 4
              if (sum <= 0.0001) {
                out[o] = m ? m[0] : 15
                out[o + 1] = m ? m[1] : 14
                out[o + 2] = m ? m[2] : 22
                out[o + 3] = 255
                continue
              }
              out[o] = ((L ? wl * L[li] : 0) + (R ? wr * R[li] : 0) + (T ? wt * T[xi] : 0) + (B ? wb * B[xi] : 0)) / sum
              out[o + 1] = ((L ? wl * L[li + 1] : 0) + (R ? wr * R[li + 1] : 0) + (T ? wt * T[xi + 1] : 0) + (B ? wb * B[xi + 1] : 0)) / sum
              out[o + 2] = ((L ? wl * L[li + 2] : 0) + (R ? wr * R[li + 2] : 0) + (T ? wt * T[xi + 2] : 0) + (B ? wb * B[xi + 2] : 0)) / sum
              out[o + 3] = 255
            }
          }
          pctx.putImageData(img, 0, 0)
          return true
        } catch {
          return false
        }
      }

      // 说明：这里原本有两个函数 eraseSrcRect / fillStrip，用来在录制过程中把
      // 页面上的品红取景标记从画布上擦掉。现在标记在开录前就已撤走，不再需要它们 ——
      // 而且正是它们造成了「左上角色块」：整页录制时标记贴在画布角上，
      // fillStrip 只能拿相邻一行/一列去铺，铺出来的是一条与页面内容不符的实心色带。
      // 与其擦得更精细，不如让标记根本不出现，所以整段删除。

      // ── 录制期间的选区边框：不需要任何擦除 ──
      // 边框整体画在选区**外侧**（内容脚本里 div 的 border box = 选区外扩 FRAME_OUTER），
      // 裁剪区又正好等于选区，所以边框和它的发光天然都在成片之外。
      // 这比「事后在画布上擦掉边框」可靠得多：擦除要依赖精确映射，一旦对不上就会留下红边，
      // 而且擦除带还会把边缘内容替换成色带，页面一动 GIF 就抖。
      // 整页录制（rect 为 null）时选区就是整个视口，边框无处可画（会落在视口之外），所以不显示。
      const frameVisible = !!rect
      const frameOn = async (on: boolean) => {
        await chrome.runtime.sendMessage({ type: MSG.FRAME, on }).catch(() => undefined)
      }
      const draw = () => {
        if (v.readyState < 2 || !v.videoWidth) return
        // 用 VideoFrame 取「这一帧」的真实尺寸：videoWidth 可能与当前帧不同步
        let frame: VideoFrame | null = null
        let fw = v.videoWidth
        let fh = v.videoHeight
        try {
          frame = new VideoFrame(v)
          fw = frame.displayWidth || fw
          fh = frame.displayHeight || fh
        } catch {
          frame = null
        }
        const src: CanvasImageSource = frame || v

        try {
          // ── 每帧按当前帧尺寸重算裁剪（GIF 闪烁的关键修复） ──
          // tabCapture 的帧排布会在录制中跳变（最大分辨率+padding ↔ 原生尺寸），
          // 留边偏移 offX/offY 不是等比缩放的 —— 把开录前冻结的偏移硬套到新排布的帧上，
          // 裁剪框就会落到错误的视口区域，表现为画面忽大忽小、GIF 逐帧闪。
          // 所以：帧尺寸与实测那一帧一致时用冻结的实测映射（精确），
          // 帧尺寸一变就立刻退回按当前帧尺寸的等比换算（至少取景范围稳定）。
          // 注意与「每帧跟踪标记」的区别：标记在开录前已撤走，这里只是重算裁剪框，
          // 不需要扫描、也不需要擦除任何东西 —— 不会再有色块。
          const c =
            calib && fw === calibFw && fh === calibFh
              ? clampCrop(cropFromCalib(calib), fw, fh)
              : computeCrop(fw, fh)
          ctx.drawImage(src, c.sx, c.sy, c.sw, c.sh, 0, 0, outW, outH)

          // 旧浮层修补路径（当前录制模式下页面不渲染浮层，overlayRef 恒为 null，这里不会执行）
          const r = overlayRectOnCanvas(c, fw, fh)
          if (!r) return
          const key = `${r.ex},${r.ey},${r.ew},${r.eh}`
          patchTick++
          if (key !== patchKey || patchTick % 3 === 1) {
            patchKey = key
            buildPatch(r)
          }
          if (patchCtx && patchCanvas.width === r.ew && patchCanvas.height === r.eh) {
            ctx.drawImage(patchCanvas, r.ex, r.ey)
          } else {
            ctx.fillStyle = flatFill
            ctx.fillRect(r.ex, r.ey, r.ew, r.eh)
          }
        } finally {
          frame?.close()
        }
      }
      // 页面显示选区边框（仅框选录制）。边框画在选区外侧，天然不进成片 ——
      // 所以这里**不需要**实测映射，也就不存在「校准失败 → 边框擦不掉 → 红边进成片」的问题。
      if (frameVisible) {
        await frameOn(true)
      } else {
        await frameOn(false)
      }

      draw()
      drawRef.current = window.setInterval(draw, 1000 / 30)

      framesRef.current = []
      chunksRef.current = []

      // MP4 走浏览器原生 MediaRecorder（最稳，不碰 decoderConfig）。
      // 质量档位在录制开始前就定好（popup 下发）：画质 → 码率，尺寸 → canvas 输出尺寸。
      const display = canvas.captureStream(30)
      displayRef.current = display
      const cand = [
        "video/mp4;codecs=avc1.4d0028",
        "video/mp4;codecs=avc1.42E01E",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm"
      ]
      const mimeType = cand.find((t) => MediaRecorder.isTypeSupported(t)) || ""
      if (mimeType) {
        const q = (mp4Ref.current?.quality || "high") as any
        const rec = new MediaRecorder(display, {
          mimeType,
          videoBitsPerSecond: mp4BitrateFor(q, outW, outH)
        })
        recorderRef.current = rec
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size) chunksRef.current.push(e.data)
        }
        // 不分片：只在 stop 时产出单个完整文件，最不容易拼坏
        rec.start()
        metaRef.current.mimeLabel = mimeType
      } else {
        metaRef.current.mimeLabel = ""
      }

      const small = document.createElement("canvas")
      const ss = Math.min(1, 960 / outW)
      small.width = round2(outW * ss)
      small.height = round2(outH * ss)
      // willReadFrequently：每帧都要 toBlob 回读，不开这个标志 GPU 端读回是异步的，
      // 可能拿到上一帧的过期像素 —— 抽帧错位会让 GIF 出现「跳一下」的闪烁。
      const sctx = small.getContext("2d", { willReadFrequently: true })!
      let busy = false
      sampleRef.current = window.setInterval(async () => {
        if (busy || framesRef.current.length >= MAX_FRAMES) return
        busy = true
        try {
          sctx.drawImage(canvas, 0, 0, small.width, small.height)
          const blob = await new Promise<Blob>((resolve, reject) => {
            small.toBlob(
              (b) => (b ? resolve(b) : reject(new Error("帧截图失败"))),
              "image/webp",
              0.95
            )
          })
          framesRef.current.push(blob)
        } catch {
          // 单帧失败忽略
        } finally {
          busy = false
        }
      }, 1000 / SAMPLE_FPS)

      startRef.current = performance.now()
      // 取景没测准时只报一次警告到控制台；录制窗口不再显示任何诊断条 ——
      // 那条「取景对齐 ✓ 边框擦除 ✓」是调试期的脚手架，成片正常后就是纯噪音。
      if (diagWhy) console.warn("[recorder] " + diagWhy)
      tickRef.current = window.setInterval(() => {
        const ms = performance.now() - startRef.current
        metaRef.current.durationMs = ms
        chrome.runtime.sendMessage({ type: MSG.TICK, ms }).catch(() => undefined)
      }, 200)

      if (!aliveRef.current) throw new Error("录制已取消")
      stateRef.current = "recording"
      return { crop: first, outW, outH, calibrated: !!calib }
    }

    async function stop() {
      if (stateRef.current !== "recording") throw new Error("当前没有录制任务")
      // 兜底关掉页面里的校准标记和选区边框（后台也会发一次，这里防止那条消息丢失）
      chrome.runtime.sendMessage({ type: MSG.CALIB, on: false }).catch(() => undefined)
      chrome.runtime.sendMessage({ type: MSG.FRAME, on: false }).catch(() => undefined)
      window.clearInterval(tickRef.current)
      window.clearInterval(sampleRef.current)
      // 先停 MediaRecorder，拿到完整 MP4 数据。
      // 注意：不要先 requestData() 再 stop() —— stop() 本身会触发最后一次 dataavailable，
      // 多切一段会导致 fragment 顺序错乱、拼出的 MP4 无法播放。
      const rec = recorderRef.current
      if (rec && rec.state !== "inactive") {
        const done = new Promise<void>((r) => {
          rec.onstop = () => r()
        })
        try {
          rec.stop()
        } catch {
          /* ignore */
        }
        await done
      }
      recorderRef.current = null
      // 停止 canvas 绘制，释放捕获流
      window.clearInterval(drawRef.current)
      displayRef.current?.getTracks().forEach((t) => t.stop())
      displayRef.current = null
      // 等最后一帧采样落盘
      await new Promise<void>((r) => window.setTimeout(r, 120))
      stateRef.current = "save"
      return {
        ok: true,
        durationMs: metaRef.current.durationMs,
        mimeLabel: metaRef.current.mimeLabel,
        frameCount: framesRef.current.length,
        debug: metaRef.current.debug || null
      }
    }

    async function save(options: SaveOptions) {
      // 允许重复导出：保存过一次后仍可换格式再导出
      if (stateRef.current !== "save" && stateRef.current !== "done") {
        throw new Error("请先结束录制")
      }
      let blob: Blob
      let ext: string
      if (options.format === "gif") {
        blob = await encodeGif(framesRef.current, options.gif)
        ext = ".gif"
      } else {
        // MP4 直接用 MediaRecorder 录到的原生码流 —— 这是最稳的路径，
        // 不需要碰 VideoEncoder / mp4-muxer 的 decoderConfig（之前 colorSpace 报错就出在那）。
        // 录制时已按 popup 里选定的画质/尺寸编码，导出即为该档位。
        // 若环境没有原生 MP4 码流（少数情况），才退到采样帧重编码。
        const rawOk = chunksRef.current.length > 0 && metaRef.current.mimeLabel.includes("mp4")
        if (rawOk) {
          blob = new Blob(chunksRef.current, { type: "video/mp4" })
        } else {
          try {
            blob = await encodeMp4FromFrames(framesRef.current, options.mp4)
          } catch (e) {
            console.error("[recorder] MP4 编码失败", e)
            throw new Error("MP4 导出失败：" + ((e as any)?.message || e))
          }
        }
        ext = ".mp4"
      }

      const name = safeName(options.filename) + ext
      // 始终弹出系统「另存为」对话框，由用户在对话框里选择保存位置
      const path = name

      // 离屏文档无法访问 chrome.downloads。大文件（尤其 GIF）转成 data URL 后体积膨胀约 1/3，
      // 很容易超过 runtime.sendMessage 的 64MiB 上限 —— 改为只在消息里传一个 blob: URL（几十字节），
      // 后台直接用这个 URL 调 downloads.download。后台会等下载真正落盘后再回复，届时再释放 URL。
      const blobUrl = URL.createObjectURL(blob)
      const sendDownload = (url: string) =>
        new Promise<any>((resolve) => {
          chrome.runtime.sendMessage(
            {
              type: MSG.DOWNLOAD,
              url,
              filename: path,
              saveAs: true
            },
            (r) => resolve(r)
          )
        })
      let res: any = null
      try {
        res = await sendDownload(blobUrl)
      } finally {
        // 后台的回复代表下载已完成/被取消，此时释放 blob URL 安全
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000)
      }
      if (!res?.ok) throw new Error(res?.error || "下载失败")

      stateRef.current = "done"
      return { ok: true, path }
    }

    function cancel() {
      aliveRef.current = false
      chrome.runtime.sendMessage({ type: MSG.CALIB, on: false }).catch(() => undefined)
      chrome.runtime.sendMessage({ type: MSG.FRAME, on: false }).catch(() => undefined)
      stopTimers()
      const rec = recorderRef.current
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop()
        } catch {
          /* ignore */
        }
      }
      recorderRef.current = null
      chunksRef.current = []
      framesRef.current = []
      releaseStreams()
      stateRef.current = "idle"
    }

    chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
      if (!message || message.target !== "offscreen") return false
      ;(async () => {
        try {
          switch (message.type) {
            case MSG.PING:
              sendResponse({ ok: true })
              break
            case MSG.INIT:
              await init(message.mode, message.tabId, message.streamId, message.mp4 || null)
              sendResponse({ ok: true })
              break
            case MSG.BEGIN: {
              const info = await begin(
                message.rect || null,
                message.viewport || { w: 1, h: 1 },
                !!message.calibrate
              )
              sendResponse({ ok: true, ...info })
              break
            }
            case MSG.OVERLAY:
              overlayRef.current = message.box || null
              sendResponse({ ok: true })
              break
            case MSG.STOP:
              sendResponse(await stop())
              break
            case MSG.SAVE:
              sendResponse(await save(message.options))
              break
            case MSG.STATE:
              sendResponse({
                ok: true,
                state: stateRef.current,
                ms: metaRef.current.durationMs,
                debug: metaRef.current.debug || null
              })
              break
            case MSG.CANCEL:
              cancel()
              sendResponse({ ok: true })
              break
            default:
              sendResponse({ ok: false, error: "未知消息" })
          }
        } catch (e: any) {
          sendResponse({ ok: false, error: e?.message || String(e) })
        }
      })()
      return true
    })

    // 通知后台离屏文档已可接收消息
    chrome.runtime.sendMessage({ type: MSG.READY }).catch(() => undefined)

    return () => {
      stopTimers()
      releaseStreams()
    }
  }, [])

  return null
}
