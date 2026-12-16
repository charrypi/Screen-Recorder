import { MSG } from "~lib/protocol"
import type { Mode, SaveOptions } from "~lib/protocol"

let recordingTabId = 0
let recordingWindowId = 0
let saveTabId = 0
// 最近一次上报的录制浮层位置：离屏文档就绪前先缓存，BEGIN 成功后补发给它
let lastOverlayBox: { x: number; y: number; w: number; h: number } | null = null
// 独立录制窗口（显示计时和结束按钮；不属于被录制的标签页）
let controlWindowId = 0
let controlTabId = 0

async function openControlWindow() {
  // 已经开着就复用
  if (controlWindowId) {
    try {
      const win = await chrome.windows.get(controlWindowId)
      if (win) return
    } catch {
      controlWindowId = 0
      controlTabId = 0
    }
  }
  // 贴着被录制窗口的左下角摆放，别遮住太多页面
  let left: number | undefined
  let top: number | undefined
  try {
    const win = await chrome.windows.get(recordingWindowId)
    left = Math.max(0, (win.left ?? 0) + 40)
    top = Math.max(0, (win.top ?? 0) + (win.height ?? 640) - 130)
  } catch {
    /* 取不到就用浏览器默认位置 */
  }
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL("tabs/timer.html"),
    type: "popup",
    width: 430,
    height: 132,
    left,
    top,
    focused: true
  })
  controlWindowId = win.id || 0
  controlTabId = win.tabs?.[0]?.id || 0
}

async function closeControlWindow() {
  if (!controlWindowId) return
  const id = controlWindowId
  controlWindowId = 0
  controlTabId = 0
  try {
    await chrome.windows.remove(id)
  } catch {
    /* 已被用户关闭 */
  }
}

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === controlWindowId) {
    controlWindowId = 0
    controlTabId = 0
  }
})
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === controlTabId) {
    controlTabId = 0
    controlWindowId = 0
  }
})

async function openSaveTab() {
  const url = chrome.runtime.getURL("tabs/save.html")
  // 若已有保存页则复用并聚焦（保持在被录制的那个窗口里）
  try {
    const tab = await chrome.tabs.get(saveTabId)
    if (tab) {
      await chrome.tabs.update(saveTabId, { active: true, url })
      return
    }
  } catch {
    /* tab 已关闭 */
  }
  const tab = await chrome.tabs.create({
    url,
    active: true,
    ...(recordingWindowId ? { windowId: recordingWindowId } : {})
  })
  saveTabId = tab.id || 0
}

async function hasOffscreen() {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT" as any]
    })
    return contexts.length > 0
  } catch {
    return false
  }
}

function sendToOffscreen(message: any) {
  return new Promise<any>((resolve) => {
    chrome.runtime.sendMessage({ ...message, target: "offscreen" }, (response) => {
      if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message })
      else resolve(response)
    })
  })
}

function sendToTab(tabId: number, message: any): Promise<any> {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message })
      } else {
        resolve(res)
      }
    })
  })
}

// 用 PING 轮询确认离屏文档真正可接收消息，避免 READY 竞态导致首次录制报错
async function ensureOffscreen() {
  if (await hasOffscreen()) {
    const ping = await sendToOffscreen({ type: MSG.PING })
    if (ping?.ok) return
  } else {
    await chrome.offscreen.createDocument({
      url: chrome.runtime.getURL("tabs/offscreen.html"),
      reasons: ["USER_MEDIA"],
      justification: "录制当前标签页画面并编码为 GIF / MP4"
    })
  }
  for (let i = 0; i < 50; i++) {
    const ping = await sendToOffscreen({ type: MSG.PING })
    if (ping?.ok) return
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error("录制后台启动超时，请重试")
}

// 离屏文档失联/卡死时重置：关闭并标记销毁，后续 ensureOffscreen 会重建干净的实例
async function forceRecreateOffscreen() {
  try {
    await chrome.offscreen.closeDocument()
  } catch {
    /* 可能本来就不存在 */
  }
}

// 让一次 INIT 在固定时间内完成，避免 popup 的 MSG.START 永远等不到响应
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(msg)), ms))
  ])
}

chrome.runtime.onMessage.addListener((message: any, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false

  if (message.type === MSG.READY) {
    sendResponse({ ok: true })
    return false
  }

  // 离屏文档无法访问 chrome.downloads，由后台执行实际下载
  if (message.type === MSG.DOWNLOAD) {
    ;(async () => {
      let settled = false
      const reply = (payload: any) => {
        if (settled) return
        settled = true
        sendResponse(payload)
      }
      const timer = setTimeout(() => reply({ ok: false, error: "下载超时" }), 120_000)
      try {
        // 优先用离屏文档创建的 blob: URL（消息体只有几十字节，大 GIF 也能下载）；
        // dataUrl 分支保留兼容旧版本。
        const url: string = message.url || message.dataUrl
        if (!url) throw new Error("下载链接无效")
        // download 的回调只代表"已开始"，需监听 onChanged 等真正完成
        const downloadId = await new Promise<number>((resolve, reject) => {
          chrome.downloads.download(
            {
              url,
              filename: message.filename || "recording.mp4",
              saveAs: !!message.saveAs
            },
            (id) => {
              if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message))
              else resolve(id)
            }
          )
        })
        // 等文件真正落盘（complete）再回复，避免"还没导出就显示已保存"
        await new Promise<void>((resolve) => {
          const onChange = (delta: any) => {
            if (delta.id !== downloadId || !delta.state) return
            if (delta.state.current === "complete") {
              chrome.downloads.onChanged.removeListener(onChange)
              resolve()
            } else if (delta.state.current === "interrupted") {
              chrome.downloads.onChanged.removeListener(onChange)
              resolve() // 用户取消保存对话框，视为结束，不误报成功
            }
          }
          chrome.downloads.onChanged.addListener(onChange)
        })
        clearTimeout(timer)
        reply({ ok: true })
      } catch (e: any) {
        clearTimeout(timer)
        reply({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  // 计时心跳：转发给录制页内容脚本显示时长（侧边栏计时页和 popup 作为扩展页面会直接收到）；不写工具栏徽标
  if (message.type === MSG.TICK) {
    if (recordingTabId) void sendToTab(recordingTabId, { type: MSG.TICK, ms: message.ms || 0 })
    sendResponse({ ok: true })
    return false
  }

  // Popup 打开时预创建离屏文档，解决首次进入报错
  if (message.type === MSG.PREPARE) {
    ;(async () => {
      try {
        await ensureOffscreen()
        sendResponse({ ok: true })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  if (message.type === MSG.START) {
    ;(async () => {
      try {
        await ensureOffscreen()
        recordingTabId = message.tabId
        lastOverlayBox = null
        // 记住被录制标签页所在的窗口：录制窗口开在这里，保存页也回到这里
        try {
          const tab = await chrome.tabs.get(message.tabId)
          recordingWindowId = tab.windowId
        } catch {
          recordingWindowId = 0
        }
        // INIT 加超时并允许失败后重建一次：否则 popup 的弹窗会永远停在「启动中」
        let res: any = null
        try {
          res = await withTimeout(
            sendToOffscreen({
              type: MSG.INIT,
              mode: message.mode as Mode,
              tabId: message.tabId,
              streamId: message.streamId,
              mp4: message.mp4 || null
            }),
            6000,
            "录制后台响应超时"
          )
        } catch {
          res = { ok: false, error: "录制后台无响应，已重建" }
        }
        if (!res?.ok) {
          // 重建一次再试
          await forceRecreateOffscreen()
          await ensureOffscreen()
          res = await withTimeout(
            sendToOffscreen({
              type: MSG.INIT,
              mode: message.mode as Mode,
              tabId: message.tabId,
              streamId: message.streamId,
              mp4: message.mp4 || null
            }),
            6000,
            "录制后台响应超时"
          )
        }
        if (!res?.ok) throw new Error(res?.error || "录制后台初始化失败")
        await sendToTab(message.tabId, { type: MSG.ACTIVATE, mode: message.mode })
        sendResponse({ ok: true })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  // 内容脚本发起的 BEGIN 必须由后台转发给离屏文档：
  // 内容脚本直接 sendMessage({target:"offscreen"}) 没有接收方时会报
  // "Could not establish connection"，且离屏文档重建时更会直接失败 → 界面永远卡在「启动中」。
  if (message.type === MSG.BEGIN) {
    ;(async () => {
      try {
        await ensureOffscreen()
        const res = await sendToOffscreen({
          type: MSG.BEGIN,
          rect: message.rect || null,
          viewport: message.viewport || { w: 1, h: 1 },
          calibrate: !!message.calibrate
        })
        // 录制窗口模式：页面内不显示状态栏，离屏文档不做任何修补；成片天然干净
        if (res?.ok) {
          await sendToOffscreen({ type: MSG.OVERLAY, box: null })
          lastOverlayBox = null
          // 录制真正开始后才打开独立录制窗口
          await openControlWindow()
        }
        sendResponse(res || { ok: false, error: "录制后台无响应" })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  // 内容脚本把录制浮层的位置报上来，转给离屏文档，绘制时把浮层从画面里擦掉。
  if (message.type === MSG.OVERLAY) {
    ;(async () => {
      try {
        if (message.box && message.box.w > 0 && message.box.h > 0) {
          lastOverlayBox = message.box
        } else if (message.box === null) {
          lastOverlayBox = null
        }
        // 直接发给离屏文档；它若还没创建好会返回失败，位置已缓存，BEGIN 成功后会补发
        const res = await sendToOffscreen({ type: MSG.OVERLAY, box: lastOverlayBox })
        sendResponse(res || { ok: false })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  // 离屏文档请求开/关页面里的取景校准标记：转给被录制的标签页
  if (message.type === MSG.CALIB) {
    ;(async () => {
      try {
        if (!recordingTabId) {
          sendResponse({ ok: false, error: "当前没有录制标签页" })
          return
        }
        const r = await sendToTab(recordingTabId, { type: MSG.CALIB, on: !!message.on })
        sendResponse({ ok: r ? r.ok !== false : true, error: r?.error })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  // 离屏文档请求开/关录制期间的选区边框：转给被录制的标签页
  if (message.type === MSG.FRAME) {
    ;(async () => {
      try {
        if (!recordingTabId) {
          sendResponse({ ok: false, error: "当前没有录制标签页" })
          return
        }
        const r = await sendToTab(recordingTabId, { type: MSG.FRAME, on: !!message.on })
        sendResponse({ ok: r ? r.ok !== false : true, error: r?.error })
      } catch (e: any) {
        sendResponse({ ok: false, error: e?.message || String(e) })
      }
    })()
    return true
  }

  if (message.type === MSG.ASK_STATE) {
    ;(async () => {
      if (!(await hasOffscreen())) {
        sendResponse({ ok: true, state: "idle", ms: 0 })
        return
      }
      const res = await sendToOffscreen({ type: MSG.STATE })
      sendResponse(res?.ok ? res : { ok: true, state: "idle", ms: 0 })
    })()
    return true
  }

  if (message.type === MSG.ASK_STOP || message.type === MSG.ASK_SAVE || message.type === MSG.ASK_CANCEL) {
    const type =
      message.type === MSG.ASK_STOP ? MSG.STOP : message.type === MSG.ASK_SAVE ? MSG.SAVE : MSG.CANCEL
    ;(async () => {
      if (!(await hasOffscreen())) {
        sendResponse({ ok: false, error: "录制后台未运行" })
        return
      }
      const payload: any = { type }
      if (type === MSG.SAVE) payload.options = message.options as SaveOptions
      const res = await sendToOffscreen(payload)
      // 结束或放弃录制：通知页面清掉浮层和校准标记，关掉独立录制窗口
      if (type === MSG.CANCEL || type === MSG.STOP) {
        void sendToTab(recordingTabId, { type: MSG.CANCELLED })
        void sendToTab(recordingTabId, { type: MSG.CALIB, on: false })
        void sendToTab(recordingTabId, { type: MSG.FRAME, on: false })
        await closeControlWindow()
      }
      if (type === MSG.STOP && res?.ok && message.openSaveTab) {
        // 先关录制窗口，再在被录制的那个窗口里打开保存页
        await openSaveTab()
      }
      if (type === MSG.CANCEL) {
        recordingTabId = 0
        recordingWindowId = 0
      }
      sendResponse(res)
    })()
    return true
  }

  return false
})
