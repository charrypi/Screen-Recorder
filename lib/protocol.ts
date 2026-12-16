export type Mode = "tab" | "area"
export type Rect = { x: number; y: number; w: number; h: number }
export type SessionState = "idle" | "ready" | "recording" | "save" | "done"

// 录制浮层的位置信息（视口坐标）：离屏文档据此在输出画面上修补这块区域
export type OverlayBox = { x: number; y: number; w: number; h: number }

export const MSG = {
  // popup -> background
  START: "sr:start",
  PREPARE: "sr:prepare",
  PING: "sr:ping",
  ASK_STATE: "sr:ask-state",
  ASK_STOP: "sr:ask-stop",
  ASK_SAVE: "sr:ask-save",
  ASK_CANCEL: "sr:ask-cancel",
  DOWNLOAD: "sr:download",
  // background -> offscreen
  INIT: "sr:init",
  STOP: "sr:stop",
  SAVE: "sr:save",
  CANCEL: "sr:cancel",
  STATE: "sr:state",
  // content -> offscreen
  BEGIN: "sr:begin",
  // content -> background -> offscreen：告诉离屏文档录制浮层在哪，绘制时擦掉
  OVERLAY: "sr:overlay",
  // offscreen -> background -> content：开关页面里的取景校准标记（离屏文档靠它实测「视口 → 源帧」的映射）
  CALIB: "sr:calib",
  // offscreen -> background -> content：开关录制期间的选区边框。
  // 只有离屏文档握有实测映射时才打开 —— 那样它才能把边框从成片里精确擦掉。
  FRAME: "sr:frame",
  // offscreen -> everyone
  READY: "sr:ready",
  TICK: "sr:tick",
  // background -> content
  ACTIVATE: "sr:activate",
  CANCELLED: "sr:cancelled"
} as const

export type GifOptions = {
  // 目标帧率（从录制时的高帧率采样帧中抽帧）
  fps: 10 | 12 | 15 | 20
  // 输出尺寸相对录制尺寸的比例
  scale: 0.5 | 0.75 | 1
  // 标准=跨帧调色板；高清=跨帧调色板+抖动；极致=逐帧调色板+抖动
  quality: "standard" | "high" | "ultra"
  // 无限循环
  loop: boolean
}

export type Mp4Options = {
  // 输出尺寸相对录制尺寸的比例
  scale: 0.5 | 0.75 | 1
  // 码率档位：决定清晰度与文件大小
  quality: "low" | "medium" | "high" | "ultra"
  // 目标帧率：录制采样为 20fps，低于该值会抽帧
  fps: 15 | 20 | 30
}

export type SaveOptions = {
  format: "gif" | "mp4"
  filename: string
  gif?: GifOptions
  mp4?: Mp4Options
}

// 录制期间的取景标记（页面左上角、右下角各一个方块）。
// 它只是「测量工具」：离屏文档靠它实测视口 → 源帧的映射，实测完成就立刻移除。
// 尺寸必须小 —— 以前取 20px，实测后还要靠 fillStrip 擦除，擦不干净就在左上角留一个色块。
export const CALIB_MARK = 8
export const CALIB_COLOR = "#ff00ff"


// 录制期间选区边框的线宽（CSS px）与颜色。
export const FRAME_BORDER = 3
export const FRAME_COLOR = "#ff4d6d"
// 边框整体相对选区向外偏移的距离（CSS px）。
// 关键：边框要画在选区**外侧**，这样它天然就不在成片里 —— 不需要任何事后擦除。
// 取值等于线宽：div 的 border box = 选区外扩 3px，border（border-box 模式）就落在
// [选区边缘-3, 选区边缘] 这一圈，正好紧贴选区外沿。
export const FRAME_OUTER = FRAME_BORDER
// 发光的模糊半径与扩散量（CSS px，两者相同）。
// box-shadow 的外阴影形状 = border box 外扩 spread，再做双向高斯模糊。
// 取 spread = blur = 8 时，光晕最内只到 border box 外沿（即选区外侧 3px），
// 向内绝不会渗透进选区 —— 这是「边框不进成片」的关键。
export const FRAME_GLOW = 8
