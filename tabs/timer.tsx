import { useEffect, useRef, useState } from "react"
import { fmtTime } from "~lib/encoder"
import { MSG } from "~lib/protocol"

// 独立录制窗口：显示录制时长和结束按钮。它不属于被录制的标签页，
// 计时和按钮永远不会出现在成片里；录制结束后由后台关闭本窗口并打开保存页。
// 窗口标题栏显示名字（Plasmo 生成的 HTML 里 <title> 默认是 undefined）
document.title = "录制中 · 录屏助手"
const css = `
  *{box-sizing:border-box}
  html,body{margin:0;height:100%;background:transparent}
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;
    -webkit-user-select:none;user-select:none;color:#fff;
    background:radial-gradient(130% 130% at 0% 0%,#26213c 0%,#14131f 70%)}
  .tp{height:100vh;display:flex;align-items:center;gap:14px;padding:26px 14px 12px}
  .dot{width:9px;height:9px;border-radius:50%;background:#ff4d6d;box-shadow:0 0 10px #ff4d6d;
    animation:tpulse 1.1s infinite;flex:none}
  .dot.idle{background:#8b6cff;box-shadow:none;animation:none}
  @keyframes tpulse{50%{opacity:.3}}
  .time{font:700 30px/1 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:1.5px;min-width:92px}
  .btns{display:flex;gap:8px;margin-left:auto}
  .btns button{font-family:inherit;font-size:12.5px;font-weight:650;border-radius:9px;padding:9px 14px;
    cursor:pointer;color:#fff;white-space:nowrap}
  .stop{border:1px solid #ff6b84;background:linear-gradient(135deg,#ff5b78,#c92d4d)}
  .drop{border:1px solid #4a4663;background:rgba(255,255,255,.05);color:#c9c6de}
  .btns button:disabled{opacity:.45;cursor:not-allowed}
  .err{position:absolute;left:14px;right:14px;bottom:6px;margin:0;padding:6px 9px;border-radius:7px;
    background:rgba(255,86,110,.14);border:1px solid rgba(255,86,110,.35);color:#ff9aa8;
    font-size:10.5px;word-break:break-all}
`

export default function TimerPanel() {
  const [ms, setMs] = useState(0)
  const [live, setLive] = useState(false)
  const [busy, setBusy] = useState<"stop" | "cancel" | "">("")
  const [error, setError] = useState("")
  const lastTickRef = useRef(0)

  useEffect(() => {
    const onMsg = (m: any) => {
      if (m?.type === MSG.TICK) {
        lastTickRef.current = performance.now()
        setMs(m.ms || 0)
        setLive(true)
        setBusy("")
      }
    }
    chrome.runtime.onMessage.addListener(onMsg)
    // 心跳停止（录制已结束）就回到未录制状态
    const wd = window.setInterval(() => {
      if (lastTickRef.current && performance.now() - lastTickRef.current > 4000) {
        lastTickRef.current = 0
        setLive(false)
        setBusy("")
      }
    }, 1000)
    return () => {
      chrome.runtime.onMessage.removeListener(onMsg)
      window.clearInterval(wd)
    }
  }, [])

  const send = (message: any) =>
    new Promise<any>((resolve) => {
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message })
        else resolve(res)
      })
    })

  async function stop() {
    setBusy("stop")
    setError("")
    const res = await send({ type: MSG.ASK_STOP, openSaveTab: true })
    if (!res?.ok) {
      setError(res?.error || "结束录制失败")
      setBusy("")
    }
  }

  async function cancel() {
    setBusy("cancel")
    setError("")
    const res = await send({ type: MSG.ASK_CANCEL })
    if (!res?.ok) {
      setError(res?.error || "操作失败")
      setBusy("")
    }
  }

  return (
    <div className="tp">
      <style>{css}</style>
      <span className={"dot" + (live ? "" : " idle")} />
      <span className="time">{fmtTime(ms)}</span>
      <span className="btns">
        <button className="stop" disabled={!live || !!busy} onClick={stop}>■ 结束录制</button>
        <button className="drop" disabled={!live || !!busy} onClick={cancel}>放弃</button>
      </span>
      {error && <div className="err">{error}</div>}
    </div>
  )
}
