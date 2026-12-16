import { useEffect, useRef, useState } from "react"
import { fmtTime } from "~lib/encoder"
import { MSG } from "~lib/protocol"
import type { GifOptions, SaveOptions } from "~lib/protocol"

const css = `
  *{box-sizing:border-box}
  body{margin:0;display:flex;align-items:flex-start;justify-content:center;min-height:100vh;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    background:radial-gradient(120% 90% at 8% 0%,#242038 0%,#11111b 58%);color:#e8e9f3;padding:48px 16px}
  .card{width:460px;padding:26px;border-radius:18px;border:1px solid #373350;
    background:rgba(255,255,255,.035);box-shadow:0 20px 60px rgba(0,0,0,.35)}
  .head{display:flex;align-items:center;gap:11px;margin-bottom:8px}
  .logo{width:38px;height:38px;border-radius:11px;flex:none;background:linear-gradient(145deg,#8b6cff,#5a3fd6);
    display:grid;place-items:center;box-shadow:0 6px 18px rgba(124,92,255,.35)}
  h1{font-size:18px;margin:0;font-weight:700}
  .sub{font-size:12px;color:#9694ad;margin:4px 0 20px}
  h2{font-size:14px;margin:0 0 14px}
  .row{display:flex;align-items:center;gap:12px;margin-bottom:13px}
  .row label{width:74px;flex:none;font-size:12px;color:#a9a6c2}
  .seg{display:flex;gap:8px}
  .seg button{padding:9px 18px;font-size:12.5px;border-radius:9px;border:1px solid #3d3958;
    background:rgba(255,255,255,.04);color:#bdbada;cursor:pointer;font-family:inherit}
  .seg button.on{border-color:#8b6cff;color:#fff;background:linear-gradient(135deg,rgba(139,108,255,.4),rgba(92,63,212,.3))}
  .opts{margin:12px 0 4px;padding:11px 12px;border-radius:11px;border:1px solid #373350;background:rgba(255,255,255,.02)}
  .opts .row{margin-bottom:9px}
  .seg.compact button{padding:7px 10px;font-size:11.5px}
  .note{margin-top:8px;font-size:10.5px;line-height:1.6;color:#8e8ca6}
  input[type=text]{flex:1;min-width:0;padding:10px 12px;border-radius:9px;border:1px solid #3d3958;
    background:#1a1929;color:#eeeefa;font-family:inherit;font-size:12.5px;outline:none}
  input[type=text]:focus{border-color:#8b6cff}
  .bar{display:flex;align-items:center;gap:10px;margin-top:18px}
  button.btn{font-family:inherit;cursor:pointer;border-radius:10px;font-weight:600;padding:11px 18px;font-size:13px;color:#fff}
  .primary{border:1px solid #9b80ff;background:linear-gradient(135deg,#8b6cff,#5c3fd4)}
  .ghost{border:1px solid #3a3752;background:rgba(255,255,255,.04);color:#c9c6de}
  button:disabled{opacity:.45;cursor:not-allowed}
  .tip{margin-top:16px;padding:11px 13px;border-radius:10px;background:rgba(255,255,255,.04);
    color:#8e8ca6;font-size:11px;line-height:1.7}
  .err{margin-top:12px;padding:10px 12px;border-radius:9px;background:rgba(255,86,110,.12);
    border:1px solid rgba(255,86,110,.35);color:#ff9aa8;font-size:11.5px;word-break:break-all}
  .done{text-align:center;padding:10px 0}
  .done .tick{font-size:34px;color:#5ce0a8}
  .done h2{margin:10px 0 6px;font-size:16px}
  .done p{margin:0 0 18px;font-size:12px;color:#9c99b5;word-break:break-all}
  .toast{margin-top:12px;padding:9px 12px;border-radius:9px;display:flex;align-items:center;gap:10px;
    background:rgba(80,220,170,.1);border:1px solid rgba(80,220,170,.32);color:#8ff0c6;
    font-size:11.5px;word-break:break-all}
  .toast span{flex:1;min-width:0}
  .link{font-family:inherit;font-size:11.5px;color:#b9aeff;background:none;border:none;cursor:pointer;padding:0;flex:none}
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

export default function SavePage() {
  const [phase, setPhase] = useState<"loading" | "save">("loading")
  const [ms, setMs] = useState(0)
  const [format, setFormat] = useState<"gif" | "mp4">("mp4")
  const [gifFps, setGifFps] = useState<GifOptions["fps"]>(12)
  const [gifScale, setGifScale] = useState<GifOptions["scale"]>(1)
  const [gifQuality, setGifQuality] = useState<GifOptions["quality"]>("high")
  const [gifLoop, setGifLoop] = useState(true)
  const [filename, setFilename] = useState("")
  const [error, setError] = useState("")
  const [toast, setToast] = useState("")
  const [saving, setSaving] = useState(false)
  const toastTimer = useRef<number>(0)

  useEffect(() => {
    document.title = "保存录制 · 录屏助手"
    setFilename(`recording-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`)
    send({ type: MSG.ASK_STATE }).then((res) => {
      if (!res?.ok) {
        setError("录制后台未就绪，请重新录制。")
        return
      }
      // save = 已结束待保存；done = 已导出过一次，仍可继续换格式再导出
      if (res.state === "save" || res.state === "done") {
        setMs(res.ms || 0)
        setPhase("save")
      } else {
        setError("当前没有待保存的录制，请先在页面上开始并结束录制。")
      }
    })
  }, [])

  function showToast(text: string) {
    setToast(text)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(""), 5000)
  }

  async function save() {
    setSaving(true)
    setError("")
    try {
      const options: SaveOptions = {
        format,
        filename,
        gif: { fps: gifFps, scale: gifScale, quality: gifQuality, loop: gifLoop },
      }
      const res = await send({ type: MSG.ASK_SAVE, options })
      if (!res?.ok) throw new Error(res?.error || "保存失败")
      // 不跳转「已完成」界面，留在当前页继续导出，只给一条轻提示
      showToast("已完成")
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  async function finish() {
    await send({ type: MSG.ASK_CANCEL })
    window.close()
  }

  return (
    <div className="card">
      <style>{css}</style>
      <div className="head">
        <div className="logo">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 19h14" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <h1>保存录制</h1>
          <div className="sub">录制已结束 · 时长 {fmtTime(ms)}</div>
        </div>
      </div>

      {phase === "loading" && <div className="tip">正在读取录制结果…</div>}

      {phase === "save" && (
        <>
          <h2>保存设置</h2>
          <div className="row">
            <label>格式</label>
            <div className="seg">
              <button className={format === "mp4" ? "on" : ""} onClick={() => setFormat("mp4")}>MP4 视频</button>
              <button className={format === "gif" ? "on" : ""} onClick={() => setFormat("gif")}>GIF 动图</button>
            </div>
          </div>
          <div className="row">
            <label>文件名</label>
            <input type="text" value={filename} onChange={(e) => setFilename(e.target.value)} />
          </div>
          {format === "mp4" && (
            <div className="opts">
              <div className="note">
                MP4 画质已按录制时选定的档位编码，这里直接导出即可。想换清晰度可在下次录制前于插件弹窗里调整。
              </div>
            </div>
          )}
          {format === "gif" && (
            <div className="opts">
              <div className="row">
                <label>帧率</label>
                <div className="seg compact">
                  {([10, 12, 15, 20] as const).map((f) => (
                    <button key={f} className={gifFps === f ? "on" : ""} onClick={() => setGifFps(f)}>{f} fps</button>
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
              <div className="note">高清＝跨帧调色板＋抖动，颜色更顺滑；极致＝逐帧调色板＋抖动，最清晰但文件更大。</div>
            </div>
          )}
          <div className="bar">
            <button className="btn primary" disabled={saving} onClick={save}>
              {saving ? "编码中…" : "保存文件"}
            </button>
            <button className="btn ghost" disabled={saving} onClick={finish}>完成</button>
          </div>
          {toast && <div className="toast">✓ {toast}</div>}
          <div className="tip">
            点击「保存文件」后会弹出系统保存对话框，可在对话框中自由选择保存位置。
            导出后不会离开本页，可切换格式继续导出。GIF 以 12 fps 编码；MP4 优先使用浏览器原生 H.264。
          </div>
        </>
      )}

      {error && <div className="err">{error}</div>}
    </div>
  )
}
