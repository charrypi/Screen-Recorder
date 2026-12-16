import type { PlasmoCSConfig } from "plasmo"
import { useEffect, useRef, useState } from "react"
import { MSG, CALIB_MARK, CALIB_COLOR, FRAME_BORDER, FRAME_COLOR, FRAME_OUTER } from "~lib/protocol"
import type { Mode, Rect } from "~lib/protocol"

export const config: PlasmoCSConfig = {
  matches: ["<all_urls>"],
  all_frames: false,
  run_at: "document_idle"
}

type Drag = { x0: number; y0: number; x1: number; y1: number } | null

const css = `
  .sr-root { position: fixed; inset: 0; z-index: 2147483647; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; color:#fff; pointer-events:none; }
  .sr-mask { position:absolute; inset:0; cursor:crosshair; touch-action:none; pointer-events:auto;
    background:transparent; }
  .sr-sel {
    position:absolute; border:2px solid #22d3ee; background:transparent;
    /* 只让框选之外变暗，框选内部保持原色、仅保留边框 */
    box-shadow:0 0 0 9999px rgba(8,8,16,.62), 0 0 18px rgba(34,211,238,.45); pointer-events:none;
  }
  .sr-sel::after {
    content:attr(data-size); position:absolute; left:0; top:-24px; white-space:nowrap;
    background:#22d3ee; color:#06212a; font-size:11px; font-weight:700; padding:3px 8px; border-radius:5px;
  }
  .sr-timer {
    position:fixed; left:24px; bottom:24px; z-index:3; pointer-events:auto;
    display:flex; align-items:center; gap:10px; cursor:grab; touch-action:none; user-select:none;
    background:rgba(14,13,22,.94); border:1px solid #ff4d6d; border-radius:12px;
    padding:10px 14px;
    /* 不用大范围模糊阴影：成片里这块区域会被「周边颜色」修补，阴影越大修补的面积越大越显眼 */
    box-shadow:0 2px 0 rgba(0,0,0,.55);
    font:700 20px/1 ui-monospace,SFMono-Regular,Consolas,monospace; letter-spacing:1px; color:#fff;
  }
  .sr-timer:active { cursor:grabbing; }
  .sr-timer i{width:9px;height:9px;border-radius:50%;background:#ff4d6d;box-shadow:0 0 10px #ff4d6d;animation:srpulse 1.1s infinite}
  @keyframes srpulse{50%{opacity:.3}}
  .sr-timer .sr-time{font:700 20px/1 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:1px;color:#fff}
  .sr-timer .sr-label{font-size:12px;font-weight:500;color:#ff9aa8}
  .sr-timer .sr-stop {
    font-family:inherit; font-size:12px; font-weight:650; cursor:pointer; color:#fff;
    border:1px solid #ff6b84; border-radius:8px; padding:7px 12px;
    background:linear-gradient(135deg,#ff5b78,#c92d4d);
  }
  /* 录制中：暗色遮罩固定不动，只有框选边框闪烁 */
  .sr-rec-dim {
    position:absolute; background:transparent; pointer-events:none;
    box-shadow:0 0 0 9999px rgba(8,8,16,.62);
  }
  .sr-rec-sel {
    position:absolute; box-sizing:border-box;
    border:3px solid #ff4d6d; background:transparent;
    box-shadow:0 0 18px rgba(255,77,109,.65);
    pointer-events:none;
    animation:srsrblink 1.1s ease-in-out infinite;
  }
  /* 尺寸标签：单独定位在选区之外（上方放不下就放下方），绝不进入录制范围 */
  .sr-rec-size {
    position:absolute; white-space:nowrap; pointer-events:none; z-index:4;
    background:#ff4d6d; color:#fff; font-size:11px; font-weight:700; padding:3px 8px; border-radius:5px;
    line-height:1.4;
  }
  @keyframes srsrblink{0%,100%{opacity:1}50%{opacity:.3}}
  .sr-tip {
    position:absolute; left:50%; top:22px; transform:translateX(-50%); z-index:2;
    background:rgba(16,15,26,.92); border:1px solid #3a3752; border-radius:10px;
    padding:9px 14px; font-size:12px; color:#d6d3e8; box-shadow:0 8px 28px rgba(0,0,0,.4);
    white-space:nowrap; pointer-events:auto;
  }
  .sr-tip b { color:#a791ff; }
  .sr-bar {
    position:absolute; left:50%; bottom:34px; transform:translateX(-50%); z-index:2;
    display:flex; align-items:center; gap:10px; pointer-events:auto;
    background:rgba(16,15,26,.95); border:1px solid #46405f; border-radius:14px;
    padding:10px 14px; box-shadow:0 12px 36px rgba(0,0,0,.5);
  }
  .sr-bar button {
    font-family:inherit; font-size:12.5px; font-weight:650; border-radius:9px; padding:9px 16px; cursor:pointer; color:#fff;
  }
  .sr-go { border:1px solid #9b80ff; background:linear-gradient(135deg,#8b6cff,#5c3fd4); }
  .sr-cancel { border:1px solid #4a4663; background:rgba(255,255,255,.05); color:#c9c6de; }
  .sr-note { font-size:11px; color:#9a97b2; }
  .sr-nohint {
    position:absolute; left:50%; bottom:34px; transform:translateX(-50%); z-index:2;
    background:rgba(16,15,26,.9); border:1px solid #3a3752; border-radius:10px;
    padding:9px 14px; font-size:12px; color:#8e8ca6; pointer-events:none; white-space:nowrap;
  }
  .sr-mini {
    position:absolute; right:22px; top:22px; display:flex; align-items:center; gap:9px;
    background:rgba(16,15,26,.94); border:1px solid #46405f; border-radius:12px;
    padding:9px 12px; box-shadow:0 10px 30px rgba(0,0,0,.45); font-size:12px;
  }
  .sr-mini .sr-dot { width:8px; height:8px; border-radius:50%; background:#8b6cff; box-shadow:0 0 10px #8b6cff; }
  /* 录制期间的选区边框：红色 3px + 发光，闪烁。
     边框整体画在选区**外侧**（div 的 border box = 选区外扩 FRAME_OUTER），
     所以它天然不在成片里 —— 离屏文档不需要做任何擦除，也就不会出现「红边进成片」。
     发光用 box-shadow 的 spread 抵消模糊的内向渗透：
       外阴影形状 = border box 外扩 spread(=8)，再双向高斯模糊(blur=8)，
       最内只到 border box 外沿 = 选区外侧 3px，不会渗进选区。
     线宽/偏移/发光必须与 lib/protocol.ts 的 FRAME_BORDER / FRAME_OUTER / FRAME_GLOW 一致。 */
  .sr-rec-frame {
    position:fixed; box-sizing:border-box; pointer-events:none; z-index:2147483647;
    border:3px solid #ff4d6d; background:transparent; margin:0; padding:0;
    box-shadow:0 0 8px 8px rgba(255,77,109,.7);
    animation:srsrblink 1.1s ease-in-out infinite;
  }
`

// ── 取景校准标记 ──
// 不能放进 React 树：录制阶段浮层整体 return null，而标记必须在录制期间一直存在，
// 离屏文档要靠它在源帧里实测「视口 → 源帧」的映射。标记本身会被录进源帧，
// 离屏文档绘制时会按实测位置把它从输出画布上擦掉。
let calibRoot: HTMLDivElement | null = null

function setCalibMarkers(on: boolean) {
  if (!on) {
    calibRoot?.remove()
    calibRoot = null
    return
  }
  if (calibRoot) return
  const root = document.createElement("div")
  root.setAttribute("data-sr-calib", "1")
  root.style.cssText =
    "position:fixed;left:0;top:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none;margin:0;padding:0;border:0;"
  const mk = (x: number, y: number) => {
    const d = document.createElement("div")
    d.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${CALIB_MARK}px;height:${CALIB_MARK}px;background:${CALIB_COLOR};`
    root.appendChild(d)
  }
  // 左上角 + 右下角：两点确定缩放与偏移
  mk(0, 0)
  mk(Math.max(0, window.innerWidth - CALIB_MARK), Math.max(0, window.innerHeight - CALIB_MARK))
  document.documentElement.appendChild(root)
  calibRoot = root
}

export default function Overlay() {
  const [active, setActive] = useState(false)
  const [mode, setMode] = useState<Mode>("tab")
  const [drag, setDrag] = useState<Drag>(null)
  const [selection, setSelection] = useState<Rect | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [recording, setRecording] = useState(false)
  // 录制期间是否显示选区边框：由离屏文档决定（它有实测映射时才让显示，否则边框会进成片）
  const [showFrame, setShowFrame] = useState(false)
  const [cropInfo, setCropInfo] = useState("")
  const [ms, setMs] = useState(0)
  // 独立录制窗口模式：页面内不再渲染状态栏（计时和结束按钮都在单独的浏览器窗口里）
  const [timerPanel] = useState(true)
  // 计时浮层位置（拖拽后的左上角），null = 用默认左下角
  const [timerPos, setTimerPos] = useState<{ x: number; y: number } | null>(null)
  const dragRef = useRef<Drag>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const timerRef = useRef<HTMLDivElement>(null)
  const timerDragRef = useRef<{
    startX: number
    startY: number
    origX: number
    origY: number
  } | null>(null)
  // 同步镜像：TICK 等异步消息要用最新值判断，不能依赖闭包里的旧 state
  const activeRef = useRef(false)
  const recordingRef = useRef(false)
  const modeRef = useRef<Mode>("tab")
  const timerPosRef = useRef<{ x: number; y: number } | null>(null)
  // 同步镜像：上报轮询的 effect 依赖它判断是否需要上报
  const timerPanelRef = useRef(true)
  // 上一次已上报的浮层矩形（去重用）：尺寸/位置没变就不重复发
  const lastBoxRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null)
  // 最近一次收到计时心跳的时间：用于录制结束后自动清理浮层（消息丢失时的兜底）
  const tickSeenRef = useRef(0)
  activeRef.current = active
  recordingRef.current = recording
  modeRef.current = mode
  timerPosRef.current = timerPos
  timerPanelRef.current = timerPanel

  useEffect(() => {
    const handler = (message: any, _sender: any, sendResponse: (r: any) => void) => {
      if (message?.type === MSG.ACTIVATE) {
        const m = message.mode === "tab" ? "tab" : "area"
        setMode(m)
        if (m === "tab") {
          setSelection({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight })
        } else {
          setSelection(null)
        }
        setDrag(null)
        setError("")
        // 新一轮录制：必须把上一轮遗留的状态清干净，否则会直接进入录制中画面
        setRecording(false)
        setBusy(false)
        setCropInfo("")
        setMs(0)
        setTimerPos(null)
        tickSeenRef.current = 0
        setShowFrame(false)
        setActive(true)
      } else if (message?.type === MSG.TICK) {
        tickSeenRef.current = performance.now()
        // 只在「框选完成后、已点开始」的录制阶段才按 TICK 进入录制中画面；
        // 若浮层处于选择界面（active 且非 recording）却收到上一轮残留的 TICK，
        // 绝不能被它带进录制中状态（否则再次打开时直接显示录制中、没有框选提示）
        if (activeRef.current && recordingRef.current) {
          setMs(message.ms || 0)
        }
      } else if (message?.type === MSG.CANCELLED) {
        tickSeenRef.current = 0
        setRecording(false)
        setBusy(false)
        setShowFrame(false)
        setActive(false)
      } else if (message?.type === MSG.CALIB) {
        // 离屏文档请求开/关取景校准标记
        setCalibMarkers(!!message.on)
        sendResponse?.({ ok: true })
      } else if (message?.type === MSG.FRAME) {
        // 离屏文档请求开/关录制期间的选区边框
        setShowFrame(!!message.on)
        sendResponse?.({ ok: true })
      }
    }
    chrome.runtime.onMessage.addListener(handler)
    // 兜底：录制结束会停发 TICK。若 CANCELLED 因切换标签/打开保存页而丢失，
    // 心跳停超过 1.5 秒后也自动卸载浮层，避免红色闪烁的选区边框一直留在页面上。
    const watchdog = window.setInterval(() => {
      if (recordingRef.current && tickSeenRef.current > 0 && performance.now() - tickSeenRef.current > 1500) {
        tickSeenRef.current = 0
        setRecording(false)
        setBusy(false)
        setShowFrame(false)
        setActive(false)
        setCalibMarkers(false)
      }
    }, 500)
    return () => {
      chrome.runtime.onMessage.removeListener(handler)
      window.clearInterval(watchdog)
      setCalibMarkers(false)
    }
  }, [])

  function pos(e: React.PointerEvent) {
    return { x: Math.max(0, Math.min(window.innerWidth, e.clientX)), y: Math.max(0, Math.min(window.innerHeight, e.clientY)) }
  }

  function onDown(e: React.PointerEvent) {
    if (busy) return
    const p = pos(e)
    const d = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }
    dragRef.current = d
    setDrag(d)
    setSelection(null)
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  function onMove(e: React.PointerEvent) {
    if (!dragRef.current) return
    const p = pos(e)
    const d = { ...dragRef.current, x1: p.x, y1: p.y }
    dragRef.current = d
    setDrag(d)
  }

  function onUp() {
    const d = dragRef.current
    dragRef.current = null
    setDrag(null)
    if (!d) return
    const w = Math.abs(d.x1 - d.x0)
    const h = Math.abs(d.y1 - d.y0)
    if (w > 8 && h > 8) {
      setSelection({
        x: Math.round(Math.min(d.x0, d.x1)),
        y: Math.round(Math.min(d.y0, d.y1)),
        w: Math.round(w),
        h: Math.round(h)
      })
    }
  }

  async function start() {
    setBusy(true)
    setError("")
    try {
      // 带超时：离屏文档若重建/未响应，不能一直卡在「启动中」
      const response = await new Promise<any>((resolve) => {
        const timer = window.setTimeout(() => resolve({ ok: false, error: "录制后台响应超时，请重试" }), 15000)
        chrome.runtime.sendMessage(
          {
            target: "offscreen",
            type: MSG.BEGIN,
            rect: selection,
            viewport: { w: window.innerWidth, h: window.innerHeight },
            calibrate: true
          },
          (res) => {
            window.clearTimeout(timer)
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message })
            } else {
              resolve(res)
            }
          }
        )
      })
      if (!response?.ok) throw new Error(response?.error || "开始录制失败")
      // 记录实际裁剪尺寸，录制中显示出来，便于核对是否只录了框选区域
      setCropInfo(
        response.outW && response.outH ? `${response.outW}×${response.outH}` : ""
      )
      // 保留浮层：由 TICK 消息切换到左下角计时浮层
      setMs(0)
      setRecording(true)
    } catch (e: any) {
      setError(e?.message || String(e))
      setBusy(false)
    }
  }

  function cancel() {
    chrome.runtime.sendMessage({ type: MSG.ASK_CANCEL }).catch(() => undefined)
    setActive(false)
  }

  function stopRecording() {
    // 结束录制并请求后台打开保存标签页
    chrome.runtime.sendMessage({ type: MSG.ASK_STOP, openSaveTab: true }).catch(() => undefined)
    setRecording(false)
    setShowFrame(false)
    setActive(false)
  }

  // ── 计时浮层拖拽 ──
  function timerDown(e: React.PointerEvent) {
    // 点在「结束」按钮上不触发拖拽
    if ((e.target as HTMLElement).closest(".sr-stop")) return
    const el = timerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    timerDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: r.left,
      origY: r.top
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    e.stopPropagation()
  }

  function timerMove(e: React.PointerEvent) {
    const d = timerDragRef.current
    if (!d) return
    e.stopPropagation()
    const el = timerRef.current
    const w = el ? el.offsetWidth : 0
    const h = el ? el.offsetHeight : 0
    const nx = Math.max(0, Math.min(window.innerWidth - w, d.origX + (e.clientX - d.startX)))
    const ny = Math.max(0, Math.min(window.innerHeight - h, d.origY + (e.clientY - d.startY)))
    setTimerPos({ x: Math.round(nx), y: Math.round(ny) })
  }

  function timerUp(e: React.PointerEvent) {
    if (!timerDragRef.current) return
    timerDragRef.current = null
    e.stopPropagation()
    // 拖拽结束：位置变了，重新上报，让离屏文档更新擦除区域
    window.setTimeout(reportOverlayBox, 30)
  }

  // 计时浮层的位置：录制开始后持续上报，拖拽时即时上报，
  // 离屏文档据此把这块区域从录制画面里擦掉（两种录制模式都适用）。
  // 去重：位置和尺寸没变就不发，避免无谓刷消息（计时数字每秒变化会改宽度 → 宽变了也会补报，
  // 这样擦除区域能跟着数字宽度走）。
  function reportOverlayBox() {
    // 侧边栏模式：页面内没有状态栏，不需要上报（后台已把离屏文档的修补区域清空）
    if (timerPanelRef.current) return
    const el = timerRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    const box = {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height)
    }
    const prev = lastBoxRef.current
    if (prev && prev.x === box.x && prev.y === box.y && prev.w === box.w && prev.h === box.h) {
      return
    }
    lastBoxRef.current = box
    chrome.runtime
      .sendMessage({ type: MSG.OVERLAY, box })
      .catch(() => undefined)
  }

  // 录制开始时上报（此时 DOM 已提交，timerRef 有效）。
  // 不能只报一次：浮层刚挂载时可能还没完成布局（rect 为 0），或首报时离屏文档尚未就绪被丢弃，
  // 所以持续上报：rapid 阶段快速几次后，改成每 300ms 追踪（覆盖拖拽/布局变化），
  // 一旦位置变了立刻补报——拖拽的时候状态栏也要跟着擦。
  useEffect(() => {
    if (!recording) return
    lastBoxRef.current = null
    let alive = true
    let tries = 0
    let timer = 0
    const tick = () => {
      if (!alive) return
      reportOverlayBox()
      tries++
      const delay = tries < 3 ? 80 : 300
      timer = window.setTimeout(tick, delay)
    }
    timer = window.setTimeout(tick, 30)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [recording])

  // 拖拽即时上报：每次 pointermove 后都补报（用 rAF 限流，避免每像素发消息）
  useEffect(() => {
    if (!recording) return
    let raf = 0
    const onMove = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        reportOverlayBox()
      })
    }
    window.addEventListener("pointermove", onMove, true)
    return () => {
      window.removeEventListener("pointermove", onMove, true)
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [recording])

  if (!active) return null

  // 录制阶段：计时和结束按钮都在独立录制窗口里，页面只保留一条选区边框 ——
  // 暗化遮罩、尺寸标签、提示条、按钮全部不显示。
  // 边框画在选区外侧（整体外移 FRAME_OUTER），所以它不会进成片，离屏文档无需擦除。
  // active 仍保持 true，结束录制时由 CANCELLED（或心跳看门狗）归位。
  if (recording) {
    if (!showFrame || !selection) return null
    return (
      <>
        <style>{css}</style>
        <div
          className="sr-rec-frame"
          style={{
            left: selection.x - FRAME_OUTER,
            top: selection.y - FRAME_OUTER,
            width: selection.w + FRAME_OUTER * 2,
            height: selection.h + FRAME_OUTER * 2,
            borderStyle: "solid",
            borderWidth: FRAME_BORDER,
            borderColor: FRAME_COLOR
          }}
        />
      </>
    )
  }

  const current = drag || (selection
    ? { x0: selection.x, y0: selection.y, x1: selection.x + selection.w, y1: selection.y + selection.h }
    : null)
  const boxStyle: React.CSSProperties | undefined = current
    ? {
        left: Math.min(current.x0, current.x1),
        top: Math.min(current.y0, current.y1),
        width: Math.abs(current.x1 - current.x0),
        height: Math.abs(current.y1 - current.y0)
      }
    : undefined

  return (
    <div className="sr-root" ref={rootRef}>
      <style>{css}</style>

      {/* 选择界面同样只让框选外变暗：整层透明，暗色由 .sr-sel 的 9999px 扩散阴影承担 */}
      <div className="sr-mask" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}>
        {boxStyle && (
          <div
            className="sr-sel"
            style={boxStyle}
            data-size={`${Math.round(Number(boxStyle.width) || 0)} × ${Math.round(Number(boxStyle.height) || 0)}`}
          />
        )}
      </div>

      <div className="sr-tip">
        {mode === "area"
          ? <>在页面上<b>拖拽框选</b>要录制的区域</>
          : <>已选中<b>整个标签页</b>，可拖拽框选缩小范围</>}
      </div>

      {selection && (
        <div className="sr-bar">
          <button className="sr-go" disabled={busy} onClick={start}>
            {busy ? "启动中…" : "● 开始录制"}
          </button>
          <button className="sr-cancel" disabled={busy} onClick={cancel}>取消</button>
        </div>
      )}
      {/* 提示条高亮：明确告诉用户当前是在框选选择阶段而不是录制中 */}
      {!selection && (
        <div className="sr-nohint">在页面上按住鼠标拖拽，框选要录制的区域</div>
      )}

      {error && <div className="sr-tip" style={{ top: 70, color: "#ff9aa8" }}>{error}</div>}
    </div>
  )
}
