import { useEffect, useRef, useState } from "react"
import { fmtTime } from "~lib/encoder"
import { MSG } from "~lib/protocol"
import type { GifOptions, Mode, Mp4Options, SaveOptions } from "~lib/protocol"

const css = `
  *{box-sizing:border-box} body{margin:0}
  .pop{width:340px;padding:18px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#e8e9f3;background:radial-gradient(140% 120% at 0% 0%,#242038 0%,#14131f 62%)}
  .head{display:flex;align-items:center;gap:10px;margin-bottom:16px}
  .logo{width:34px;height:34px;border-radius:10px;flex:none;background:linear-gradient(145deg,#8b6cff,#5a3fd6);display:grid;place-items:center;box-shadow:0 6px 18px rgba(124,92,255,.35)}
  .title{font-size:16px;font-weight:700}.sub{font-size:11px;color:#9694ad;margin-top:2px}
  .card{width:100%;display:flex;align-items:center;gap:12px;padding:13px 14px;margin-bottom:10px;border:1px solid #34314a;border-radius:14px;background:linear-gradient(150deg,rgba(255,255,255,.055),rgba(255,255,255,.015));color:inherit;text-align:left;cursor:pointer;transition:.16s}
  .card:hover:not(:disabled){transform:translateY(-2px);border-color:#8b6cff;background:linear-gradient(150deg,rgba(139,108,255,.18),rgba(255,255,255,.02))}
  .card:disabled{opacity:.5;cursor:wait}
  .ico{width:40px;height:40px;border-radius:12px;flex:none;display:grid;place-items:center;background:rgba(139,108,255,.14);border:1px solid rgba(139,108,255,.3)}
  .ico.area{background:rgba(34,211,238,.12);border-color:rgba(34,211,238,.3)}
  .card h3{margin:0 0 3px;font-size:13.5px}.card p{margin:0;font-size:11px;color:#9a98b2;line-height:1.5}
  .arrow{margin-left:auto;color:#7d7a96;font-size:16px}
  .timer{font:700 34px/1 ui-monospace,SFMono-Regular,Consolas,monospace;text-align:center;letter-spacing:2px;margin:12px 0 4px}
  .live{display:flex;align-items:center;justify-content:center;gap:7px;font-size:11px;color:#ff9aa8;margin-bottom:14px}
  .live i{width:8px;height:8px;border-radius:50%;background:#ff4d6d;box-shadow:0 0 10px #ff4d6d;animation:pulse 1.1s infinite}
  @keyframes pulse{50%{opacity:.3}}
  .panel{padding:14px;border-radius:14px;border:1px solid #373350;background:rgba(255,255,255,.035)}
  .panel h2{margin:0 0 12px;font-size:13px}
  .row{display:flex;align-items:center;gap:10px;margin-bottom:11px}
  .row label{width:62px;flex:none;font-size:11.5px;color:#a9a6c2}
  .seg{display:flex;gap:7px}
  .seg button{padding:8px 14px;font-size:12px;border-radius:9px;border:1px solid #3d3958;background:rgba(255,255,255,.04);color:#bdbada;cursor:pointer;font-family:inherit}
  .seg button.on{border-color:#8b6cff;color:#fff;background:linear-gradient(135deg,rgba(139,108,255,.4),rgba(92,63,212,.3))}
  .opts{margin:10px 0 4px;padding:9px 10px;border-radius:10px;border:1px solid #373350;background:rgba(255,255,255,.02)}
  .opts .row{margin-bottom:8px}
  .seg.compact button{padding:6px 8px;font-size:11px}
  .note{margin-top:6px;font-size:10px;line-height:1.5;color:#8e8ca6}
  .note b{color:#b9aeff;font-weight:600}
  input[type=text]{flex:1;min-width:0;padding:9px 11px;border-radius:9px;border:1px solid #3d3958;background:#1a1929;color:#eeeefa;font-family:inherit;font-size:12px;outline:none}
  input[type=text]:focus{border-color:#8b6cff}
  .bar{display:flex;align-items:center;gap:9px;margin-top:12px}
  button.btn{font-family:inherit;cursor:pointer;border-radius:10px;font-weight:600;padding:10px 16px;font-size:12.5px;color:#fff}
  .primary{border:1px solid #9b80ff;background:linear-gradient(135deg,#8b6cff,#5c3fd4)}
  .stop{border:1px solid #ff6b84;background:linear-gradient(135deg,#ff5b78,#c92d4d)}
  .ghost{border:1px solid #3a3752;background:rgba(255,255,255,.04);color:#c9c6de}
  button:disabled{opacity:.45;cursor:not-allowed}
  .tip{margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.04);color:#8e8ca6;font-size:10.5px;line-height:1.6}
  .tip b{color:#b9aeff;font-weight:600}
  .err{margin-top:10px;padding:9px 11px;border-radius:9px;background:rgba(255,86,110,.12);border:1px solid rgba(255,86,110,.35);color:#ff9aa8;font-size:11px;word-break:break-all}
  .done{margin-top:8px;padding:18px;text-align:center;border-radius:14px;border:1px solid rgba(80,220,170,.3);background:rgba(80,220,170,.07)}
  .done h2{margin:0 0 6px;font-size:14px}.done p{margin:0 0 12px;font-size:11px;color:#9c99b5;word-break:break-all}
  .toast{margin-top:10px;padding:8px 10px;border-radius:9px;display:flex;align-items:center;gap:8px;
    background:rgba(80,220,170,.1);border:1px solid rgba(80,220,170,.32);color:#8ff0c6;
    font-size:11px;word-break:break-all}
  .toast span{flex:1;min-width:0}
  .link{font-family:inherit;font-size:11px;color:#b9aeff;background:none;border:none;cursor:pointer;padding:0;flex:none}
  .link:hover{text-decoration:underline}
`

function send(message: any): Promise<any> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (res) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message })
      else resolve(res)
    })
  })
}

export default function Popup() {
  const [phase, setPhase] = useState<"idle" | "starting" | "recording" | "save">("idle")
  const [ms, setMs] = useState(0)
  const [error, setError] = useState("")
  const [format, setFormat] = useState<"gif" | "mp4">("mp4")
  const [gifFps, setGifFps] = useState<GifOptions["fps"]>(12)
  const [gifScale, setGifScale] = useState<GifOptions["scale"]>(1)
  const [gifQuality, setGifQuality] = useState<GifOptions["quality"]>("high")
  const [gifLoop, setGifLoop] = useState(true)
  const [mp4Quality, setMp4Quality] = useState<Mp4Options["quality"]>("high")
  const [mp4Scale, setMp4Scale] = useState<Mp4Options["scale"]>(1)
  const [mp4Fps, setMp4Fps] = useState<Mp4Options["fps"]>(20)
  const [filename, setFilename] = useState("")
  const [toast, setToast] = useState("")
  const [saving, setSaving] = useState(false)
  const toastTimer = useRef<number>(0)

  useEffect(() => {
    setFilename(`recording-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`)
    // 预创建离屏文档，避免首次点击录制时报「后台未就绪」
    void send({ type: MSG.PREPARE })
    send({ type: MSG.ASK_STATE }).then((res) => {
      if (!res?.ok) return
      if (res.state === "recording" || res.state === "ready") {
        setMs(res.ms || 0)
        setPhase("recording")
      } else if (res.state === "save" || res.state === "done") {
        // done = 已导出过一次，仍留在保存面板以便换格式继续导出
        setMs(res.ms || 0)
        setPhase("save")
      }
    })
    const onMsg = (m: any) => {
      if (m?.type === MSG.TICK) setMs(m.ms || 0)
    }
    chrome.runtime.onMessage.addListener(onMsg)
    return () => chrome.runtime.onMessage.removeListener(onMsg)
  }, [])

  function showToast(text: string) {
    setToast(text)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(""), 5000)
  }

  async function start(mode: Mode) {
    setPhase("starting")
    setError("")
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (!tab?.id) throw new Error("无法获取当前标签页")
      // 上一轮可能停在「已结束待保存/已导出」状态（录制数据还在离屏文档里），
      // 这时再点录制会直接把上一轮结束掉的流重新绑上，看起来像"直接开录没提示框选"。
      // 先重置一次离屏状态，保证新一轮从干净的 idle 开始。
      try {
        await send({ type: MSG.ASK_CANCEL })
      } catch {
        /* 首次录制时离屏文档可能还不存在，忽略 */
      }
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })
      // 超时保护：后台/离屏文档卡死时不让界面永远停在「启动中」
      const res = await Promise.race([
        send({
          type: MSG.START,
          mode,
          tabId: tab.id,
          streamId,
          // MP4 档位随录制启动一起下发：录制时就按该档位编码（码率/尺寸）
          mp4: { quality: mp4Quality, scale: mp4Scale, fps: mp4Fps }
        }),
        new Promise<any>((resolve) =>
          setTimeout(() => resolve({ ok: false, error: "启动录制超时，请重试" }), 20000)
        )
      ])
      if (!res?.ok) throw new Error(res?.error || "启动录制失败")
      window.close()
    } catch (e: any) {
      setError(e?.message || String(e))
      setPhase("idle")
    }
  }

  async function stop() {
    setError("")
    const res = await send({ type: MSG.ASK_STOP })
    if (!res?.ok) {
      setError(res?.error || "结束录制失败")
      return
    }
    setMs(res.durationMs || 0)
    setPhase("save")
  }

  async function save() {
    setSaving(true)
    setError("")
    try {
      const options: SaveOptions = {
        format,
        filename,
        gif: { fps: gifFps, scale: gifScale, quality: gifQuality, loop: gifLoop },
        mp4: { quality: mp4Quality, scale: mp4Scale, fps: mp4Fps }
      }
      const res = await send({ type: MSG.ASK_SAVE, options })
      if (!res?.ok) throw new Error(res?.error || "保存失败")
      // 不跳转「已完成」界面，留在当前面板继续导出，只给一条轻提示
      showToast("已完成")
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  async function cancel() {
    await send({ type: MSG.ASK_CANCEL })
    setPhase("idle")
  }

  return (
    <div className="pop">
      <style>{css}</style>
      <div className="head">
        <div className="logo">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="8.5" stroke="white" strokeWidth="1.8" />
            <path d="M10.2 8.6L16 12l-5.8 3.4V8.6Z" fill="white" />
          </svg>
        </div>
        <div>
          <div className="title">录屏助手</div>
          <div className="sub">当前标签页 · 无弹窗录制</div>
        </div>
      </div>

      {(phase === "idle" || phase === "starting") && (
        <>
          <div className="opts" style={{ marginBottom: 12 }}>
            <div className="row">
              <label>画质</label>
              <div className="seg compact">
                {([
                  ["low", "省空间"],
                  ["medium", "标准"],
                  ["high", "高清"],
                  ["ultra", "超清"]
                ] as const).map(([q, label]) => (
                  <button key={q} className={mp4Quality === q ? "on" : ""} onClick={() => setMp4Quality(q)}>{label}</button>
                ))}
              </div>
            </div>
            <div className="row">
              <label>尺寸</label>
              <div className="seg compact">
                {([1, 0.75, 0.5] as const).map((s) => (
                  <button key={s} className={mp4Scale === s ? "on" : ""} onClick={() => setMp4Scale(s)}>
                    {s === 1 ? "原始" : `${Math.round(s * 100)}%`}
                  </button>
                ))}
              </div>
            </div>
            <div className="note"><b>MP4 录制画质</b>：以上设置仅对 MP4 输出生效（GIF 可在保存页单独设置）。录制时按所选档位实时编码，导出即为该档位；越低越省磁盘与体积。</div>
            <div className="note">
              <b>录制控制窗口</b>：点「开始录制」后会另开一个小窗口，显示时长和结束按钮。
              它不属于被录制的页面，<b>成片里不会有任何状态栏</b>；结束后该窗口自动关闭并跳到保存页。
            </div>
          </div>
          <button className="card" disabled={phase === "starting"} onClick={() => start("tab")}>
            <span className="ico">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <rect x="2.8" y="4.5" width="18.4" height="14" rx="2.4" stroke="#b9a6ff" strokeWidth="1.7" />
                <path d="M2.8 9h18.4" stroke="#b9a6ff" strokeWidth="1.5" />
              </svg>
            </span>
            <span><h3>录制当前标签页</h3><p>直接捕获当前页面，不弹任何选择框</p></span>
            <span className="arrow">›</span>
          </button>
          <button className="card" disabled={phase === "starting"} onClick={() => start("area")}>
            <span className="ico area">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path d="M4 9V5.8C4 4.8 4.8 4 5.8 4H9M15 4h3.2c1 0 1.8.8 1.8 1.8V9M20 15v3.2c0 1-.8 1.8-1.8 1.8H15M9 20H5.8C4.8 20 4 19.2 4 18.2V15" stroke="#7ee7f5" strokeWidth="1.7" strokeLinecap="round" />
                <path d="M9.5 12h5M12 9.5v5" stroke="#7ee7f5" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </span>
            <span><h3>自定义区域录制</h3><p>页面变暗后拖拽框选，再点录制按钮</p></span>
            <span className="arrow">›</span>
          </button>
          <div className="tip">
            点击后当前页面会出现操作浮层；选择录制范围并点「开始录制」后即开始计时。
            录制中随时点插件图标即可结束并保存。
          </div>
        </>
      )}

      {phase === "recording" && (
        <>
          <div className="live" style={{ marginTop: 16 }}><i />正在录制当前标签页</div>
          <div className="bar">
            <button className="btn stop" onClick={stop}>■ 结束录制</button>
            <button className="btn ghost" onClick={cancel}>放弃</button>
          </div>
          <div className="tip">
            录制时长和结束按钮显示在独立的小窗口里（不会进入成片）。结束录制后小窗口自动关闭，并跳到保存页。
          </div>
        </>
      )}

      {phase === "save" && (
        <div className="panel">
          <h2>保存设置</h2>
          <div className="row">
            <label>格式</label>
            <div className="seg">
              <button className={format === "mp4" ? "on" : ""} onClick={() => setFormat("mp4")}>MP4</button>
              <button className={format === "gif" ? "on" : ""} onClick={() => setFormat("gif")}>GIF</button>
            </div>
          </div>
          <div className="row">
            <label>文件名</label>
            <input type="text" value={filename} onChange={(e) => setFilename(e.target.value)} />
          </div>
          {format === "mp4" && (
            <div className="opts">
              <div className="row">
                <label>画质</label>
                <div className="seg compact">
                  {([
                    ["low", "省空间"],
                    ["medium", "标准"],
                    ["high", "高清"],
                    ["ultra", "超清"]
                  ] as const).map(([q, label]) => (
                    <button key={q} className={mp4Quality === q ? "on" : ""} onClick={() => setMp4Quality(q)}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>尺寸</label>
                <div className="seg compact">
                  {([1, 0.75, 0.5] as const).map((s) => (
                    <button key={s} className={mp4Scale === s ? "on" : ""} onClick={() => setMp4Scale(s)}>
                      {s === 1 ? "原始" : `${Math.round(s * 100)}%`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>帧率</label>
                <div className="seg compact">
                  {([15, 20, 30] as const).map((f) => (
                    <button key={f} className={mp4Fps === f ? "on" : ""} onClick={() => setMp4Fps(f)}>{f}fps</button>
                  ))}
                </div>
              </div>
              <div className="note">画质档决定码率（以 1080p 为基准）：省空间≈2.5Mbps、标准 5、高清 10、超清 20。</div>
            </div>
          )}
          {format === "gif" && (
            <div className="opts">
              <div className="row">
                <label>帧率</label>
                <div className="seg compact">
                  {([10, 12, 15, 20] as const).map((f) => (
                    <button key={f} className={gifFps === f ? "on" : ""} onClick={() => setGifFps(f)}>{f}fps</button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>尺寸</label>
                <div className="seg compact">
                  {([1, 0.75, 0.5] as const).map((s) => (
                    <button key={s} className={gifScale === s ? "on" : ""} onClick={() => setGifScale(s)}>
                      {s === 1 ? "原始" : `${Math.round(s * 100)}%`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>画质</label>
                <div className="seg compact">
                  {([["standard", "标准"], ["high", "高清"], ["ultra", "极致"]] as const).map(([q, label]) => (
                    <button key={q} className={gifQuality === q ? "on" : ""} onClick={() => setGifQuality(q)}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="row">
                <label>循环</label>
                <div className="seg compact">
                  <button className={gifLoop ? "on" : ""} onClick={() => setGifLoop(true)}>无限</button>
                  <button className={!gifLoop ? "on" : ""} onClick={() => setGifLoop(false)}>一次</button>
                </div>
              </div>
              <div className="note">高清＝跨帧调色板＋抖动；极致＝逐帧调色板＋抖动，最清晰但文件更大。</div>
            </div>
          )}
          <div className="bar">
            <button className="btn primary" disabled={saving} onClick={save}>
              {saving ? "编码中…" : "保存文件"}
            </button>
            <button className="btn ghost" disabled={saving} onClick={cancel}>完成</button>
          </div>
          {toast && <div className="toast">✓ {toast}</div>}
          <div className="tip">时长 {fmtTime(ms)}。点击保存后会弹出系统对话框选择位置，导出后可换格式继续导出。GIF 以 12 fps 编码；MP4 优先使用浏览器原生 H.264。</div>
        </div>
      )}

      {error && <div className="err">{error}</div>}
    </div>
  )
}
