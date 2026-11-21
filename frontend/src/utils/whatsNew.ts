export interface WhatsNewEntry {
  version: string
  date: string
  features: { zh: string; en: string }[]
  fixes: { zh: string; en: string }[]
}

const entries: WhatsNewEntry[] = [
  {
    version: '2.5.13', date: '2026-10-18',
    features: [
      { zh: '会议背景和专属术语改为跟随主题维护：子主题有值用子主题，否则继承最近的父主题；多主题自动合并，共享的父级内容只取一份', en: 'Meeting backgrounds and specialized terms now live on topics: a child uses its own value or inherits the nearest ancestor, and multiple topics combine with shared data included once' },
      { zh: '全局术语表继续用于跨主题通用词（如姓名、产品名），主题术语用于专属词汇；术语仍优先发送给 Soniox 识别，不发送误识别形式和备注', en: 'The global glossary keeps covering shared words such as names and product terms, while topic terms cover specialized vocabulary. Only target terms reach Soniox, never source forms or notes' },
      { zh: '录制页和文件转写页改为只读上下文预览，显示将使用的背景、术语数量和冲突提示，不再需要单次手动填写', en: 'Recording and file-transcription screens now show a read-only context preview with the backgrounds, term count and conflict warnings instead of a one-shot editor' },
      { zh: '摘要页默认展开「会话概览」和「AI 纠错」，默认折叠「AI 分析」', en: 'Summary now opens Overview and AI Correction by default, with AI Analysis collapsed' },
    ],
    fixes: [
      { zh: 'ASR 上下文在任务开始时冻结，重连不改变；新一轮 AI 纠错改用会话当前关联主题和当前内容，会后补挂主题再点「重新检测」即可生效', en: 'ASR context freezes when a task starts and survives reconnects. A new AI correction run uses the current topic links and content, so linking a topic after the meeting takes effect on Redetect' },
      { zh: '旧全局背景保留在设置中并提供复制入口，方便迁移到对应主题；历史会话和旧纠错草稿继续可读。主题背景不出现在 REST/MCP 主题列表中', en: 'The legacy global background stays in Settings with a copy action for migration, and existing sessions and drafts remain readable. Topic backgrounds are excluded from REST/MCP listings' },
      { zh: '修复启动包体积问题：拆分第三方依赖并按需加载审阅台与文件转写，入口文件由约 932 kB 降到约 329 kB', en: 'Reduce startup bundle size by splitting vendor code and lazy-loading the review desk and file transcription, cutting the entry file from about 932 kB to about 329 kB' },
    ],
  },
  {
    version: '2.5.12', date: '2026-10-06', features: [],
    fixes: [
      { zh: '修复不变文件状态重复写整库、编辑单条记录重建其他记录引发的卡顿，避免重复标题文件同步', en: 'Skip unchanged file-state writes and preserve unrelated records on metadata edits; avoid duplicate saved-title file synchronization' },
      { zh: '设置 → 数据管理新增录音恢复项确认；手动迁移的项目可逐项标记不再提醒，文件保留，新变化仍提示', en: 'Review recovery items in Settings → Data Management; acknowledge manually moved items without deleting files, while new evidence remains visible' },
      { zh: '增加默认关闭的脱敏性能诊断和较大资料库界面回归，用于进一步定位真实环境中的卡顿', en: 'Add opt-in redacted performance diagnostics and larger-library UI regressions to investigate remaining environment-specific stalls' },
    ],
  },
  {
    version: '2.5.11',
    date: '2026-10-06',
    features: [
      { zh: '回顾统一管理主题文件夹，支持层级、多主题关联、未分类、归档恢复及搜索、日期、标签组合筛选；所有记录仍保留在全部历史', en: 'Review now manages hierarchical topic folders, multiple links, unclassified records, archive/restore, and combined search, date and tag filters without removing records from all history' },
      { zh: '音频存储与自动导出分开设置，可仅更改新音频位置，旧音频保留原位置；历史音频迁移预览涵盖全部托管来源', en: 'Audio storage is separate from automatic text export. Change the location for new audio only while preserving old registrations, or preview all managed sources for an explicit migration' },
    ],
    fixes: [
      { zh: '打开和切换记录默认进入摘要，未生成、生成中和失败状态不再跳到转录；浏览主题不会改变全局录音或导入归属', en: 'Opening or switching records defaults to Summary, including empty, pending and failed states. Browsing topics does not assign global recordings or imports' },
      { zh: '本机文件登记升级为版本 2，保留旧目录授权与资产位置；旧安装版不能直接读取新版登记，不支持直接降级', en: 'Local file registrations use version 2 to preserve old directory permissions and asset locations. Older installations cannot read this registry; direct downgrade is unsupported' },
    ],
  },
  {
    version: '2.5.10',
    date: '2026-08-27',
    features: [],
    fixes: [
      {
        zh: '实时转录重连会同时重建音频采集管线，确保新的 Soniox 连接收到完整 WebM 初始化数据',
        en: 'Realtime reconnects now rebuild the audio capture pipeline so new Soniox sessions receive valid WebM initialization data',
      },
      {
        zh: '新增实时链路看门狗，可自动恢复音频块停滞及有声音但识别结果长期不更新的问题，同时保留完整源录音',
        en: 'A realtime health watchdog now recovers stalled capture or Provider progress while preserving the complete source recording',
      },
      {
        zh: '加强 AI 纠错备份凭据隔离、SSE 心跳兼容性、响应大小限制和增量解析',
        en: 'Improved AI correction credential isolation, SSE heartbeat compatibility, response limits, and incremental parsing',
      },
    ],
  },
  {
    version: '2.5.6',
    date: '2026-07-28',
    features: [
      {
        zh: '完整自动 AI 后处理可在标题完成后，将纠错稿 Markdown 自动写入用户选择的目录',
        en: 'The full automatic AI workflow can write corrected Markdown to a user-selected folder after the title step',
      },
      {
        zh: '会话 AI 页持久显示实际导出路径，支持在文件夹中显示和仅重试失败的导出步骤',
        en: 'The session AI page persists the actual export path, reveals the file, and retries only failed exports',
      },
    ],
    fixes: [
      {
        zh: '同名自动导出文件会追加数字序号，不再覆盖已有文件',
        en: 'Automatic exports append a numeric suffix on name collisions instead of overwriting existing files',
      },
    ],
  },
  {
    version: '2.5.5',
    date: '2026-07-23',
    features: [
      {
        zh: '录制暂停与恢复：在同一会话内暂停音频保存、上传和转写，恢复后继续且暂停时间不计入时长',
        en: 'Recording pause and resume: pause audio storage, upload, and transcription within the same session, then resume without counting paused time',
      },
      {
        zh: '会议上下文可全局配置或单次覆盖，并锁定到会话供 Soniox context 和 AI 纠错使用',
        en: 'Meeting context can be configured globally or overridden per task, then locked to the session for Soniox context and AI correction',
      },
      {
        zh: 'Provider 配置按功能分组和条件显示，补充校验、Soniox 高级端点设置与运行时代理地址',
        en: 'Provider settings now use grouped, conditional fields with validation, advanced Soniox endpoint controls, and runtime proxy URLs',
      },
      {
        zh: '火山实时转写支持服务端多人聚类、Token 时间戳和嵌套 speaker ID；仅在服务返回多个 ID 时分人',
        en: 'Volcengine realtime transcription supports server-side speaker clustering, token timestamps, and nested speaker IDs; speakers split only when the service returns multiple IDs',
      },
    ],
    fixes: [
      {
        zh: '本地代理端口被占用时会依次回退，并让 Electron Open API 与 Renderer 使用实际运行端口',
        en: 'The local proxy now falls back across reserved ports and exposes the actual runtime port to Electron Open API and renderer clients',
      },
      {
        zh: '加强配置、备份和会话 schema 的规范化与凭据隔离，并将火山诊断限制为安全摘要',
        en: 'Improved config, backup, and session schema normalization with credential isolation, while limiting Volcengine diagnostics to safe summaries',
      },
    ],
  },
  {
    version: '2.5.4',
    date: '2026-07-18',
    features: [
      {
        zh: '自动 AI 后处理：转录完成后按 Quick 或 Review 模式衔接纠错、摘要和安全标题更新',
        en: 'Automatic AI post-processing: chain correction, briefing, and safe title updates after transcription in Quick or Review mode',
      },
      {
        zh: '会话导出文件名统一使用本地创建时间和清理后的标题，覆盖 TXT、Markdown、SRT 与 VTT',
        en: 'Session exports now use local creation time and sanitized titles consistently across TXT, Markdown, SRT, and VTT',
      },
    ],
    fixes: [],
  },
  {
    version: '2.5.3',
    date: '2026-07-16',
    features: [
      {
        zh: 'AI 严格纠错 Patch 引擎 — 分片检测、本地校验、Review 批量选择、暂停续跑与单条撤销',
        en: 'Strict AI correction Patch engine — shard detection, local validation, Review bulk selection, resumable tasks, and per-patch revert',
      },
    ],
    fixes: [
      {
        zh: '修复纠错降级时说话人和时间消失的问题；跨说话人修正会标为 S?，损坏分段会保留原分段并附完整修正稿',
        en: 'Fixed speakers and timestamps disappearing during correction fallback; cross-speaker edits are marked S?, while damaged segmentation preserves original segments plus the complete correction',
      },
    ],
  },
  {
    version: '2.2.4',
    date: '2026-05-21',
    features: [
      {
        zh: '越南语翻译目标 — 翻译语言下拉菜单和 Soniox 支持语言新增越南语',
        en: 'Vietnamese translation target — Vietnamese added to translation language dropdown and Soniox supported languages',
      },
      {
        zh: '文件转录国际化 — 文件上传/转录界面全面支持中英双语',
        en: 'File transcription i18n — file upload/transcription UI fully supports bilingual display',
      },
    ],
    fixes: [
      {
        zh: '修复 macOS 托盘图标过大的问题，使用 16×16 模板图像并正确缩放',
        en: 'Fixed macOS tray icon appearing oversized by using 16×16 template image with proper resize',
      },
      {
        zh: '修复托盘菜单在切换语言后不更新的问题，现在动态重建',
        en: 'Fixed tray menu not updating after language change — now dynamically rebuilds',
      },
      {
        zh: 'Electron 语言持久化从不可靠的 LevelDB 切换到 prefs.json',
        en: 'Electron language persistence switched from unreliable LevelDB to prefs.json',
      },
      {
        zh: '修复文件转录组件中函数类型 i18n key 可能导致的运行时错误',
        en: 'Fixed potential runtime errors from function-valued i18n keys in file transcription components',
      },
    ],
  },
  {
    version: '2.1.1',
    date: '2026-05-01',
    features: [],
    fixes: [
      {
        zh: '修复回顾页面所有标签页（转录文本、AI 纠错、概览等）内容过长时无法滚动的问题',
        en: 'Fixed all review tabs (Transcript, AI Correction, Overview, etc.) unable to scroll when content exceeds visible area',
      },
      {
        zh: '修复测试文件中未使用变量导致的 TypeScript 构建失败',
        en: 'Fixed TypeScript build errors caused by unused variable declarations in test files',
      },
    ],
  },
  {
    version: '2.1.0',
    date: '2026-04-28',
    features: [
      {
        zh: 'Cloudflare Workers AI 提供商 — 基于 Whisper 的新 ASR 提供商，价格低廉且有免费额度',
        en: 'Cloudflare Workers AI provider — new ASR provider based on Whisper, with low cost and free tier',
      },
      {
        zh: 'AI 后处理智能文本源选择 — 纠错完成后，后续 AI 功能自动使用纠错文本；可配置偏好',
        en: 'AI post-processing smart text-source selection — AI features auto-use corrected text; configurable preference',
      },
      {
        zh: '文本源状态横幅 — AI 分析、对话、思维导图标签页显示当前使用的文本源',
        en: 'Text-source status banners — AI Analysis, Chat, and Mind Map tabs show which text source is in use',
      },
      {
        zh: 'Windowed batch 转录重构 — LocalAgreement 策略 + 词级时间戳，输出更稳定',
        en: 'Windowed batch transcription refactored — LocalAgreement strategy with word-level timestamps for stable output',
      },
    ],
    fixes: [
      {
        zh: '修复 Cloudflare 词级时间戳解析错误',
        en: 'Fixed Cloudflare word timestamp extraction from segments[].words[]',
      },
      {
        zh: '启用 Cloudflare 反幻觉参数（VAD filter、hallucination_silence_threshold）',
        en: 'Enabled Cloudflare anti-hallucination params (vad_filter, hallucination_silence_threshold)',
      },
      {
        zh: '修复静音检测 — 只检查最近 3 秒而非整个窗口',
        en: 'Fixed silence detection — now checks only last 3 seconds instead of entire window',
      },
      {
        zh: '移除 Cloudflare 不正确的实时翻译标志',
        en: 'Removed incorrect Cloudflare supportsTranslation capability',
      },
    ],
  },
  {
    version: '2.0.2',
    date: '2026-04-25',
    features: [
      {
        zh: 'AI 转录纠错 — 支持「直接纠错」和「先检测后纠错」两种模式，流式输出纠正结果',
        en: 'AI Transcript Correction — Quick Fix and Review & Fix modes with streaming output',
      },
      {
        zh: 'AI 设置重构 — 获取模型列表、为不同 AI 功能分配指定模型、设置默认模型',
        en: 'AI Settings revamp — fetch model list, assign models per AI feature, set default model',
      },
      {
        zh: '纠错后内容支持导出为 TXT 和 Markdown 格式',
        en: 'Export corrected transcript as TXT or Markdown',
      },
      {
        zh: '录制中热切换 — 录制过程中无需停止即可切换翻译和发言人识别（Soniox）',
        en: 'Live config hot-switch — Toggle translation and speaker diarization during active recording (Soniox)',
      },
      {
        zh: '录制控件中新增快捷设置面板，一键切换功能',
        en: 'Quick Settings panel in recording controls for one-tap feature toggles',
      },
    ],
    fixes: [
      {
        zh: '修复纠错数据在应用重启后丢失的问题',
        en: 'Fixed correction data lost on app restart (normalize round-trip)',
      },
      {
        zh: '修复配置切换时 408 超时错误（WebM 文件头时序问题）',
        en: 'Fixed 408 timeout on config switch (WebM header timing)',
      },
      {
        zh: '修复蓝牙设备切换时转录意外停止的问题',
        en: 'Fixed Bluetooth device switch causing recording to stop',
      },
      {
        zh: '修复音频设备切换后 408 超时错误',
        en: 'Fixed device-change 408 timeout (correct WebM header sequence)',
      },
    ],
  },
  {
    version: '2.0.1',
    date: '2026-04-21',
    features: [
      {
        zh: 'Electron 主进程 i18n 模块，托盘菜单、快捷键、更新对话框跟随语言设置',
        en: 'Electron main process i18n — tray menu, shortcuts, and update dialogs follow language setting',
      },
      {
        zh: 'Provider 名称、描述和配置字段完全可翻译',
        en: 'Provider names, descriptions, and config fields are fully translatable',
      },
    ],
    fixes: [
      {
        zh: '21 个文件中 150+ 处硬编码中文替换为 i18n key',
        en: 'Replaced 150+ hardcoded Chinese strings across 21 files with proper i18n keys',
      },
    ],
  },
]

export function getWhatsNewForVersion(version: string): WhatsNewEntry | undefined {
  const major = version.replace(/-.*$/, '')
  return entries.find((e) => e.version === major)
}

export function getAllWhatsNew(): WhatsNewEntry[] {
  return entries
}
