// @wszhoho/dsh-file-attachment Host 半：webServer HTTP 路由方案。
// Client 半读取文件全文（base64）后 POST /dsh-file-attachment/save 到这里，
// 写入 <会话工作区根>/.dsh-file-attachment/<日期>/<文件名>（日期作子目录，文件名保留原始名）并返回 { path, dir, name, size }。
// 项目根解析：Client 传 sessionId → sessions.get(sessionId).header.cwd →
// sandboxPolicy.workspaceRoot → process.cwd()（三平台绝对路径，Node path.join 自适应分隔符）。
// 纯 ESM 无构建：不依赖 TypertRemoteService/装饰器，原生 Node 可直接加载。
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { access, appendFile, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@deepseek-ai/dsh-tools'
// schemastery 为 peerDependency：link 插件目录内可能未安装，用顶层 await 安全加载
let z = null
try { z = (await import('@deepseek-ai/schemastery')).default } catch { /* 降级：跳过 settings 注册 */ }

/** 本包声明依赖的 Host 服务。 */
export const name = 'dsh-file-attachment'
export const inject = ['webServer', 'tools']

// 临时目录名：落在会话工作区根下；每个项目都能看到自己引用过的文档
const ATTACHMENT_DIR = '.dsh-file-attachment'
// **宿主路由前缀：唯一来源。**
// 客户端同名常量在 src/03-state.js（ROUTE_PREFIX）。两端必须逐字一致：
// 改一边而漏另一边 → 请求打到不存在的路径 → 静默 404，表现为「保存失败但不提示」。
const ROUTE_PREFIX = '/dsh-file-attachment'
// 单文件上限 50MB（与 Client 半一致）
const MAX_BYTES = 50 * 1024 * 1024
// 请求体上限：base64(50MB) + 信封余量
const MAX_BODY_BYTES = 68 * 1024 * 1024
// 文件名非法字符：路径分隔符、Windows 保留字符、控制字符
const BAD_CHARS = /[/\\:*?"<>|\u0000-\u001f\u007f]/gu
// 配置持久化：用户级 ~/.dsh/file-attachment.json（跨项目通用，存图标主题与多模态参数）
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const CONFIG_PATH = join(DSH_HOME, 'file-attachment.json')
// 上传不限文件类型：不再维护可上传扩展名白名单，任何文件都由客户端接受。

// ---- 审计日志（默认关闭，可开关）----
//
// 排查"附件莫名消失"这类问题时必须能追溯：谁写了、谁删了、什么原因、调用栈。
// 但这属于诊断设施，不该常开（写盘 + 噪音），因此做成开关：
//
//   开：在 ~/.dsh/file-attachment.json 里加 "auditLog": true
//       或设环境变量 DSH_FILE_ATTACHMENT_AUDIT=1（无需改配置，适合临时排查）
//   关：删除该字段 / 设为 false（默认）
//
// 日志落在 ~/.dsh/file-attachment-audit.log，每行一条 JSON，
// 按时间对齐现象即可定位到具体代码路径。
const AUDIT_PATH = join(DSH_HOME, 'file-attachment-audit.log')
let auditEnabledCache = null

/** 审计日志是否开启。首次读取后缓存；配置变更需重启或调用 resetAuditFlag。 */
function auditEnabled() {
  if (auditEnabledCache !== null) return auditEnabledCache
  // 环境变量优先：临时排查时不用改配置文件
  if (process.env.DSH_FILE_ATTACHMENT_AUDIT === '1') { auditEnabledCache = true; return true }
  auditEnabledCache = false
  // 配置里显式打开
  try {
    const raw = readFileSync(CONFIG_PATH, 'utf8')
    const cfg = JSON.parse(raw)
    auditEnabledCache = cfg !== null && typeof cfg === 'object' && cfg.auditLog === true
  } catch (err) {
    auditEnabledCache = false
  }
  return auditEnabledCache
}

/** 配置写入后调用，让开关即时生效。 */
function resetAuditFlag() { auditEnabledCache = null }

/**
 * 写一条审计记录。关闭时是空操作。
 * @param action 动作名（reserve / fill / save / release.unlink / ...）
 * @param data 附加字段
 */
async function audit(action, data = {}) {
  if (!auditEnabled()) return
  try {
    // 每条记录补一个自增序号：排查时要判断"两条日志的先后/是否同一轮"，
    // 时间戳只到毫秒，同毫秒多条会分不清顺序。
    auditSeq += 1
    const line = JSON.stringify({ t: new Date().toISOString(), seq: auditSeq, action, ...data }) + '\n'
    await appendFile(AUDIT_PATH, line, 'utf8')
  } catch (err) {
    // 审计失败绝不能影响主流程
  }
}

// 审计序号：单调递增，跨重启不保证连续（进程内唯一即可）。
let auditSeq = 0

// 图标主题目录：插件包内 themes/，构建期由 tools/build-themes.mjs 产出。
// 主题数据放在这里而不是内联进 client.js，客户端按需 fetch 一次。
const THEMES_DIR = fileURLToPath(new URL('../themes/', import.meta.url))
// 主题读取缓存：catalog 只读一次；主题体按 id 缓存，避免每次渲染都读盘。
let themeCatalogCache = null
const themeBodyCache = new Map()

/**
 * 读取图标主题供货目录（themes/catalog.json）。
 * @returns {{ catalog: Array, defaultTheme: string }}
 */
async function readThemeCatalog() {
  if (themeCatalogCache !== null) return themeCatalogCache
  const raw = await readFile(join(THEMES_DIR, 'catalog.json'), 'utf8')
  const parsed = JSON.parse(raw)
  themeCatalogCache = {
    catalog: Array.isArray(parsed.catalog) ? parsed.catalog : [],
    defaultTheme: typeof parsed.defaultTheme === 'string' ? parsed.defaultTheme : 'material',
  }
  return themeCatalogCache
}

/**
 * 读取一个主题体；未指定 id 时返回默认主题。
 * @param id - 主题 id（themes/<id>.json），可为空。
 * @returns {{ id, catalog, defaultTheme, theme }} theme 为 null 表示目录存在但主题缺失。
 */
async function readThemePayload(id) {
  const meta = await readThemeCatalog()
  const wanted = (typeof id === 'string' && id !== '') ? id : meta.defaultTheme
  // 只允许已知 id，防止路径穿越读取任意文件。
  const known = meta.catalog.some((c) => c.id === wanted)
  if (!known) {
    return { id: meta.defaultTheme, catalog: meta.catalog, defaultTheme: meta.defaultTheme, theme: null, missing: wanted }
  }
  let body = themeBodyCache.get(wanted)
  if (body === undefined) {
    const raw = await readFile(join(THEMES_DIR, wanted + '.json'), 'utf8')
    body = JSON.parse(raw)
    themeBodyCache.set(wanted, body)
  }
  return { id: wanted, catalog: meta.catalog, defaultTheme: meta.defaultTheme, theme: body }
}

/**
 * 日期前缀：2026-02-11（各平台文件名安全且可排序）。
 *
 * **必须用本地时区，不能用 toISOString()。**
 * toISOString() 是 UTC：东八区 00:00–08:00 上传的文件会被记成**前一天**，
 * 用户在 12-06 凌晨传的文件落进 `2026-12-05/` 目录，按日期找文件时会错位。
 * （日志实证：本地 12-06 15:50 的操作记在 2026-12-05 目录下。）
 * 计算式而非 toLocaleDateString：后者受 locale 影响可能给出 `2026/2/11`。
 */
function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}


// 同一个日期目录下的「选路径 + 创建文件」必须串行化。
// 并行上传时"检查存在 → 写入"不是原子的：多个请求会全都读到 false，
// 抢到同一个路径，后写的覆盖先写的（0.17.2 的数据丢失事故根因）。
// 宿主是单进程，进程内 Promise 链足够。
const reserveChains = new Map() // subDir -> Promise（串行化同一目录下的占位）

async function fileExists(target) {
  try {
    await access(target)
    return true
  } catch (err) {
    return false
  }
}

/**
 * realpath 的"失败即 null"版本。
 *
 * 删除路径校验需要它：目标可能不存在（已删过）、可能是断链（目标没了）、
 * 也可能在无权限的目录里。这些都不该让 release 抛错 —— 删除是幂等操作，
 * "文件已经不在"是正常结果，不是异常。
 *
 * @returns 解析后的真实路径；任何失败都返回 null。
 */
async function realpathOrNull(target) {
  try {
    return await realpath(target)
  } catch (err) {
    return null
  }
}

/** 解析项目根：会话 cwd → sandboxPolicy.workspaceRoot → process.cwd()。 */
function projectRoot(ctx, sessionId) {
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  if (sessions !== undefined && typeof sessions.get === 'function' && typeof sessionId === 'string' && sessionId !== '') {
    try {
      const sess = sessions.get(sessionId)
      if (sess !== undefined && sess.header !== undefined && typeof sess.header.cwd === 'string' && sess.header.cwd !== '') {
        return sess.header.cwd
      }
    } catch (err) { /* 回退下一来源 */ }
  }
  if (typeof ctx.get === 'function') {
    const sp = ctx.get('sandboxPolicy')
    if (sp !== undefined && typeof sp.workspaceRoot === 'string' && sp.workspaceRoot !== '') {
      return sp.workspaceRoot
    }
  }
  return process.cwd()
}

function json(res, payload, status = 200) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

/**
 * 路由信任围栏（P0-1）：判断一个请求是否来自可信来源。
 *
 * **为什么需要**：2026-12-11 从 asar 源码取证，`dsh-host-webserver` 不做任何鉴权，
 * 只强制 `host` 必须是非通配的具体地址（因此实际只绑 loopback）。也就是说
 * 任何本机网页都能向 `127.0.0.1:<port>/dsh-file-attachment/*` 发请求。
 *
 * 威胁模型是**浏览器跨站请求**：用户访问的恶意页面用 `fetch` 打本机端口。
 * 这不是"本机进程互访"的问题 —— 本机进程有无数别的办法，围栏不解决那个。
 *
 * **宽松策略**（用户 2026-12-11 选定）：
 *   1. Host 必须是 loopback 字面量（防 DNS rebinding 把域名解析到本机）；
 *   2. 若请求带 Origin，则必须与 Host 同源（跨站一律拒）。
 *
 * 明确**不拦**的：无 Origin 头的请求（curl、测试、部分桌面客户端）。
 * 它们不是浏览器跨站场景，拦了只会让调试和集成变难，换不来实际安全。
 *
 * @param req - node:http IncomingMessage
 * @returns { ok: true } 或 { ok: false, status, reason }
 */
function checkTrust(req) {
  const headers = (req && req.headers) || {}
  const host = String(headers.host || '')

  // 1) Host 必须是 loopback 字面量。
  //    带端口时取主机部分。允许 127.0.0.1 / [::1] / localhost。
  //    注意：这里**不接受**任意域名 —— 即使它解析到 127.0.0.1（DNS rebinding）。
  const hostNoPort = host.startsWith('[')
    ? host.slice(0, host.indexOf(']') + 1)     // [::1]:1234 → [::1]
    : host.split(':')[0]
  const isLoopback = hostNoPort === '127.0.0.1'
    || hostNoPort === 'localhost'
    || hostNoPort === '[::1]'
    || hostNoPort === '::1'
  if (!isLoopback) {
    return { ok: false, status: 403, reason: 'host 不是 loopback：' + (hostNoPort || '(空)') }
  }

  // 2) 有 Origin 就必须同源。无 Origin 放行（见上面的说明）。
  const origin = headers.origin
  if (origin !== undefined && origin !== '') {
    let originHost
    try {
      originHost = new URL(String(origin)).host
    } catch (err) {
      return { ok: false, status: 403, reason: 'Origin 无法解析：' + String(origin) }
    }
    if (originHost !== host) {
      return { ok: false, status: 403, reason: '跨站请求：origin=' + originHost + ' host=' + host }
    }
  }

  return { ok: true }
}

/** 读取 JSON 请求体（带上限）。 */
async function readJsonBody(req, maxBytes) {
  let size = 0
  let data = ''
  const decoder = new TextDecoder('utf-8')
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > maxBytes) return null
    data += decoder.decode(buf, { stream: true })
  }
  data += decoder.decode()
  if (data === '') return null
  try {
    return JSON.parse(data)
  } catch (err) {
    return null
  }
}

/** 严格 base64 解码（拒绝畸形输入）。 */
function decodeBase64(encoded) {
  if (typeof encoded !== 'string' || encoded === '') return undefined
  if (encoded.length % 4 !== 0) return undefined
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return undefined
  const bytes = Buffer.from(encoded, 'base64')
  return bytes
}

/** 清洗文件名：只取 last segment、去非法字符、空名 → file。 */
function cleanName(raw) {
  let s = raw === undefined || raw === null ? '' : String(raw)
  while (s.length > 0) {
    const c = s.charCodeAt(s.length - 1)
    if (c === 47 || c === 92) s = s.slice(0, -1)
    else break
  }
  let seg = ''
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 47 || c === 92) { if (cur !== '') { seg = cur; cur = '' } }
    else cur += s.charAt(i)
  }
  if (cur !== '') seg = cur
  const safe = seg.replace(BAD_CHARS, '_').trim() || 'file'
  return safe
}

// ---- 落盘去重 --------------------------------------------------------------
//
// 需求：拷贝模式下，内容相同 + 文件名相同的文件不应该在工作区里堆出
// `a.txt` / `a-1.txt` / `a-2.txt` 三份完全一样的副本。
//
// 做法：以「内容 sha256 + 清洗后文件名」为键索引已落盘文件，命中就直接复用该路径，
// 不再写盘。键里带文件名是刻意的——同名同内容才合并（保证用户在
// .dsh-file-attachment 里看到的名字就是他原本的文件名）；不同名字的同内容文件
// 各自保留，因为 basename 是 chip 的显示文本，合并会把两个不同名字的附件混成一个。
//
// 代价：索引是进程内内存表，宿主重启后丢失。重启后第一次保存会重新写一份副本
// （去重是"回收站清理"级别的优化，不承诺跨重启的严格指纹）。索引条目在文件被
// release 时同步删除，因此不会指向已删除的文件。
const saveIndex = new Map() // '<sha256>\u0000<safeName>' -> 绝对路径
// 注意：refs 归零时**真删除**（unlink）——回收的目的就是释放空间，不做软删除。
//
// [P3-15 清理] 这里原先还有一个 `refCounts` Map 与 `retainPath()`：只写不读
// （全文件没有一处 `.get()`），且 `retainPath` 没有任何调用点。真正的引用计数
// 是**客户端随每次 release 传上来的 `refs`**，不是宿主侧累加的 Map。
// 删掉它们不改变任何行为：下面的 `refs > 0` 提前返回才是生效的判据。

/** 计算内容指纹。 */
function contentHash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 索引键：工作区根 + 内容指纹 + 文件名（同名同内容、且同一工作区才合并）。 */
function indexKey(root, hash, safeName) {
  // 根也必须进键：不同会话可能落在不同工作区，跨工作区复用路径会把文件
  // 指向另一个项目目录，chip 的 @路径 就对不上当前会话了。
  return resolve(root) + '\u0000' + hash + '\u0000' + safeName
}

/** 从索引中移除某路径的所有键（文件已被删除时调用）。 */
function dropIndexForPath(target) {
  for (const [key, value] of saveIndex) {
    if (value === target) saveIndex.delete(key)
  }
}

/**
 * 清扫 saveIndex 里指向已不存在文件的条目（P1-1 的一部分）。
 *
 * **为什么需要**：索引条目本来只在两种时机被清理 ——
 *   1. `release` 删文件时（`dropIndexForPath`）
 *   2. 该 key 恰好被再次查询时（`handleSave` / `handleReserve` 里的 `fileExists` 检查）
 *
 * 但用户可以在资源管理器里手工删掉 `.dsh-file-attachment/` 下的文件 ——
 * 这时条目会**一直留着**，直到那个内容指纹再次被上传。长会话下不断上传、
 * 又不断手工清理磁盘，索引就会持续积累指向空路径的死条目。
 *
 * **为什么不在后台定时扫**：宿主半没有可靠的生命周期钩子来关掉定时器，
 * 加 `setInterval` 会在插件热重载后留下多个并行定时器。改为**按需清扫**：
 * 在 handleSave 入口低频触发（见 `maybeSweepIndex`），零额外依赖。
 *
 * @returns 清掉的条目数。
 */
async function sweepIndex() {
  let removed = 0
  // 先快照键：await 期间 Map 可能被其他请求改动，边遍历边删会漏项。
  const entries = [...saveIndex.entries()]
  for (const [key, target] of entries) {
    if (await fileExists(target)) continue
    // 只有当这个 key 仍指向同一个 target 时才删（期间可能已被重新指向）。
    if (saveIndex.get(key) === target) {
      saveIndex.delete(key)
      removed += 1
    }
  }
  return removed
}

/**
 * 低频触发一次 saveIndex 清扫；失败不影响主流程。
 *
 * 节流状态挂在函数自身属性上，而不是模块级变量 —— 这样测试从源码里抽取本函数时
 * 不需要连带抽取两个模块级绑定（抽取列表越短，测试越不容易因无关改动而假红）。
 * 默认值写在函数体内（`??`），保证函数**自包含**：抽取出来单独求值也能正确节流。
 *
 * @param force - 传 true 可跳过节流强制扫一次（测试与排查用）。
 */
async function maybeSweepIndex(force) {
  const intervalMs = maybeSweepIndex.intervalMs ?? 5 * 60 * 1000
  const now = Date.now()
  const last = maybeSweepIndex.lastAt ?? 0
  if (force !== true && now - last < intervalMs) return 0
  maybeSweepIndex.lastAt = now
  try {
    const removed = await sweepIndex()
    if (removed > 0) await audit('index.swept', { removed })
    return removed
  } catch (err) {
    // 清扫失败绝不能影响保存主流程
    return 0
  }
}
// 5 分钟一次：用户手工删文件是低频事件，没必要每次保存都全表 stat。
maybeSweepIndex.intervalMs = 5 * 60 * 1000


// 多模态识别（VLM）默认参数：用户在「设置→文件附件」可覆盖；空值回退默认，保证开箱可用。
const VLM_DEFAULTS = {
  baseURL: 'https://api.xiaomimimo.com/v1',
  apiKey: '',
  model: 'mimo-v2.5',
  thinkingType: 'disabled',
  timeout: 60, // 识别超时（秒）。实测 VLM 延迟波动大（12~73s），30s 会误杀多数请求
}

// 「插件配置」tab 卡片所绑定的 settings 命名空间（kebab-case，匹配 /dsh-file-attachment）。
const SETTINGS_NS = 'dsh-file-attachment'

/**
 * settings 命名空间的 wire schema：字段自带默认值，描述「可上传类型」与多模态参数结构。
 *
 * 作用：向 host 的 `settings` 服务登记该命名空间，使浏览器半侧的插件配置卡片
 * （settings.plugin.item，key = 本命名空间）被「插件配置」tab 派发渲染。
 *
 * 注意：实际配置仍持久化在 ~/.dsh/file-attachment.json（/config 路由读写），此 schema
 * 仅用于登记命名空间结构（与自动继续插件的 settings.register 同形）；卡片内部表单
 * 继续走 /config 接口读写真实配置。
 */
const FaAttachmentSchema = z ? z.object({
  iconTheme: z.string().default('material'),
  iconVariant: z.string().default('default'),
  attachMode: z.string().default('zero-copy'),
  // 粘贴文本转卡片的字符阈值。0 = 永不转卡片（纯文本一律原生粘贴）。
  // 原先客户端写死 2000，长文档被强制转附件、想直接编辑原文没有退路。
  //
  // **注意：这里是 schemastery（不是 zod），没有 .int() / .integer()。**
  // 0.29.0 曾写成 z.number().int().min(0) —— 该链在**模块顶层**求值时抛
  // "S.number(...).int is not a function"，导致整个宿主插件 import 失败：
  // 所有 /dsh-file-attachment/* 路由不再注册，客户端每次请求 404，
  // 表现为「插件完全失效 + 官方原生拖放遮罩层重新出现」。
  // 只保留 schemastery 真实提供的方法（.min / .max / .default / .step）。
  pasteTextThreshold: z.number().min(0).default(2000),
  bindings: z.object({
    ext: z.dict(z.string()).default({}),
    name: z.dict(z.string()).default({}),
  }).default({ ext: {}, name: {} }),
  vlm: z.object({
    baseURL: z.string().default(VLM_DEFAULTS.baseURL),
    apiKey: z.string().default(VLM_DEFAULTS.apiKey),
    model: z.string().default(VLM_DEFAULTS.model),
    thinkingType: z.string().default(VLM_DEFAULTS.thinkingType),
    timeout: z.natural().default(VLM_DEFAULTS.timeout),
  }),
}) : null

/** 图标主题 id 规范化：当前只认 material，其余回退默认。 */
function normalizeIconTheme(raw) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : 'material'
}

/**
 * 落盘方式规范化。
 * 'zero-copy' 桌面端直接引用原路径（默认）；'copy' 一律复制进工作区。
 * 浏览器端无路径能力，客户端会忽略该值走拷贝。
 */
function normalizeAttachMode(raw) {
  return raw === 'copy' ? 'copy' : 'zero-copy'
}

/**
 * 粘贴转卡片阈值规范化：非负整数，缺省 2000。
 * 0 是合法值（= 永不转卡片），**不能当成"未设置"**——用 `raw || 2000`
 * 会把用户显式设的 0 悄悄改回默认，属于"看起来生效、实际没生效"的坑。
 */
function normalizePasteThreshold(raw) {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return 2000
  return Math.min(Math.floor(n), 10 * 1000 * 1000)
}

/** 图标变体 id 规范化：default / light / highContrast，其余回退 default。 */
function normalizeIconVariant(raw) {
  const v = typeof raw === 'string' ? raw.trim() : ''
  return v === 'light' || v === 'highContrast' ? v : 'default'
}

/**
 * 自定义绑定规范化：{ ext: {扩展名: 图标名或 custom:JSON}, name: {文件名: 同} }。
 * 键统一小写；扩展名去前导点。非法条目直接丢弃，避免脏数据进配置文件。
 */
function normalizeBindings(raw) {
  const out = { ext: {}, name: {} }
  if (raw === null || typeof raw !== 'object') return out
  for (const kind of ['ext', 'name']) {
    const table = raw[kind]
    if (table === null || typeof table !== 'object' || Array.isArray(table)) continue
    for (const [k, v] of Object.entries(table)) {
      if (typeof v !== 'string' || v === '') continue
      const rawKey = String(k).trim().toLowerCase()
      if (rawKey === '') continue
      const key = kind === 'ext' ? rawKey.replace(/^\.+/u, '') : rawKey
      if (key === '') continue
      out[kind][key] = v
    }
  }
  return out
}

/** 规范化多模态参数（缺省/空值回退默认，trim 去空白）。 */
function normalizeVlm(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {}
  const pick = (key) => (typeof r[key] === 'string' && r[key].trim() !== '' ? r[key].trim() : VLM_DEFAULTS[key])
  // 超时（秒）：正整数 1~600，非法回退默认
  const t = Number(r && r.timeout)
  const timeout = Number.isFinite(t) && t >= 1 && t <= 600 ? Math.floor(t) : VLM_DEFAULTS.timeout
  return {
    baseURL: pick('baseURL'),
    apiKey: pick('apiKey'),
    model: pick('model'),
    thinkingType: pick('thinkingType'),
    timeout,
  }
}

/**
 * 读取配置；文件缺失/损坏时回退默认值。
 * 上传不限文件类型，因此配置只剩「图标主题」与「多模态参数」两部分。
 */
async function readConfig() {
  let stored = {}
  let text = null
  try {
    text = await readFile(CONFIG_PATH, 'utf8')
    stored = JSON.parse(text) || {}
  } catch (err) {
    stored = {}
    // [P2-4] 只有"文件存在但内容坏了"才备份；ENOENT 是首次启动的正常情况。
    // 备份的是**损坏原文**：下一次 /config 写入会把它覆盖，没有备份就找不回来了。
    // 备份失败不能影响读配置。
    if (text !== null) {
      try {
        await writeFile(CONFIG_PATH + '.corrupt', text, 'utf8')
      } catch (err2) { /* 备份失败也不影响主流程 */ }
    }
  }
  return {
    iconTheme: normalizeIconTheme(stored.iconTheme),
    iconVariant: normalizeIconVariant(stored.iconVariant),
    auditLog: stored.auditLog === true,
    attachMode: normalizeAttachMode(stored.attachMode),
    pasteTextThreshold: normalizePasteThreshold(stored.pasteTextThreshold),
    bindings: normalizeBindings(stored.bindings),
    vlm: normalizeVlm(stored.vlm || stored.mimo),
  }
}

/** 保存配置（全量覆盖图标主题 + 绑定 + 多模态参数）；返回规范化后的配置。 */
async function writeConfig(body) {
  const src = body !== null && typeof body === 'object' ? body : {}
  const next = {
    iconTheme: normalizeIconTheme(src.iconTheme),
    iconVariant: normalizeIconVariant(src.iconVariant),
    auditLog: src.auditLog === true,
    attachMode: normalizeAttachMode(src.attachMode),
    pasteTextThreshold: normalizePasteThreshold(src.pasteTextThreshold),
    bindings: normalizeBindings(src.bindings),
    vlm: normalizeVlm(src.vlm || src.mimo),
  }
  // [P2-4] 原子写：先写临时文件再 rename。
  //
  // 直接 writeFile 到 CONFIG_PATH 的问题是：进程在写一半时被杀（重启 DSH、
  // 崩溃、断电），留下的就是半截 JSON —— 下次启动读配置直接失败，回退默认值，
  // 用户的主题/绑定/VLM 参数全部丢失。
  //
  // rename 在同一卷上是原子的：要么看到旧文件，要么看到完整的新文件，不存在中间态。
  // 临时文件放在同目录（同卷），否则 rename 会退化成 copy+delete，不再原子。
  const tmp = CONFIG_PATH + '.tmp-' + process.pid
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
    await rename(tmp, CONFIG_PATH)
  } catch (err) {
    // 写失败要清掉临时文件，别在用户目录里留垃圾。
    try { await unlink(tmp) } catch (err2) { /* 本来就没写成功 */ }
    throw err
  }
  resetAuditFlag() // 开关即时生效，不必重启
  return next
}

/**
 * 删除一个附件文件（真删除，释放空间）。
 *
 * **回收的唯一目的是释放空间。** 曾短暂改成"软删除到 .trash"，那是错的：
 * 既不释放空间，又等于给一个设计缺陷正名。已撤销。
 *
 * 只接受 <root>/.dsh-file-attachment/ 之下、且为普通文件的路径；
/**
 * 批量判断引用路径是否仍然存在（聊天区「已失效」提示用）。
 *
 * 抽成独立函数而不是内嵌在路由里，是为了能直接被回归测试驱动——
 * 内嵌版本只能靠读源码正则来"验证"，那是假绿。
 *
 * 两个历史误判都修在这里：
 *   1. 相对路径：官方 `@` 补全插入的是工作区相对路径（`src/a.md`）。
 *      直接 stat 会按宿主进程 cwd 解析 → 必然 ENOENT → chip 被误标失效。
 *      所以非绝对路径要按工作区根解析。
 *   2. 目录：旧实现只认 isFile()，目录一律判缺失。
 *      但 `@文件夹` 是合法引用，目录存在就算存在。
 *
 * @param {string} baseRoot 会话工作区根，可为空（为空时相对路径按原样试）
 * @param {string[]} paths 待探测路径（绝对或工作区相对）
 * @returns {Promise<{ present: string[], missing: string[], sizes: Record<string, number> }>}
 */
async function checkReferencePaths(baseRoot, paths) {
  // 上限 500 条，避免被当成批量探测接口滥用。
  const list = (Array.isArray(paths) ? paths : [])
    .slice(0, 500)
    .filter((p) => typeof p === 'string' && p !== '')
  const root = typeof baseRoot === 'string' && baseRoot !== '' ? baseRoot : ''
  const present = []
  const missing = []
  // 顺手把大小带回去：客户端为 @ 引用建的卡片本来不知道文件多大
  // （它只拿到一个路径），而 /stat 已经 stat 过了，白拿这一个字段不增加成本。
  // 目录没有"大小"语义，不返回。
  const sizes = {}
  // 顺带标出哪些是目录。
  //
  // 为什么需要：Ctrl+C 文件夹再粘贴时，剪贴板给的条目可能缺目录标记
  // （或 items/files 下标错位导致 webkitGetAsEntry() 拿到 null），
  // 客户端于是把目录当文件上传 —— 留下 0 字节占位 + .dfa-pending 孤儿。
  // 与其在客户端猜，不如让它问一句：这里已经 stat 过，判定免费。
  const dirs = []
  for (const p of list) {
    try {
      // 非绝对路径 → 按工作区根解析；根未知时退回按给到的路径直接试。
      const target = isAbsolute(p) || root === '' ? p : join(root, p)
      const st = await stat(target)
      // 文件与目录都算"存在"：目录是合法的 @引用目标。
      if (st.isFile() || st.isDirectory()) {
        present.push(p)
        if (st.isFile()) sizes[p] = st.size
        else dirs.push(p)
      } else {
        missing.push(p)
      }
    } catch (err) {
      missing.push(p)
    }
  }
  return { present, missing, sizes, dirs }
}

/**
 * 其他任何输入一律拒绝，避免被当作任意文件删除接口。
 *
 * @param root 工作区根（会话工作区）
 * @param target 要删除的绝对路径
 * @param opts.refs 客户端仍持有的引用数；> 0 时不删
 * @param opts.reason 谁触发的（文本说明，写进审计日志）
 * @param opts.entryKind 条目类型（file / image / text），用于定位豁免逻辑
 * @param opts.stack 调用方栈（便于回溯代码路径）
 * @returns {{ removed: boolean, retained?: boolean, reason?: string }}
 */
async function handleRelease(root, target, opts = {}) {
  if (typeof target !== 'string' || target === '') {
    return { removed: false, reason: 'path 必须是非空字符串' }
  }
  const base = resolve(join(root, ATTACHMENT_DIR))
  const resolved = resolve(target)
  // 前缀校验必须带上分隔符，否则 .dsh-file-attachment-evil 会绕过。
  const prefix = base.endsWith(sep) ? base : base + sep
  if (!resolved.startsWith(prefix)) {
    return { removed: false, reason: '路径不在附件目录内' }
  }
  // [P0-2] realpath 归一：上面是**词法**校验，不解析符号链接/junction。
  //
  // 词法前缀只能保证"路径字符串看起来在附件目录下"，不能保证"这个路径实际指向
  // 附件目录下"。攻击面有两个：
  //   1. 附件目录内的某个条目是指向目录外的符号链接 —— 删它会删掉链接本身
  //      （安全），但如果目标被当普通文件处理，语义就错了；
  //   2. 附件目录本身经由 junction 挂到了别处，或路径中间某段是链接 ——
  //      此时 resolved 落在 base 之外，词法校验完全无效。
  //
  // 做法：两端都 realpath 后再比一次。**只做加法**：
  //   - realpath 失败（目标不存在）→ 走原来的 ENOENT 分支，返回"文件已不存在"；
  //   - realpath 成功但落到目录外 → 拒删。
  // 正常路径（无链接）的 realpath 结果与 resolve 一致，行为不变。
  const realTarget = await realpathOrNull(resolved)
  if (realTarget !== null) {
    const realBase = await realpathOrNull(base)
    if (realBase !== null) {
      const realPrefix = realBase.endsWith(sep) ? realBase : realBase + sep
      if (realTarget !== realBase && !realTarget.startsWith(realPrefix)) {
        await audit('release.rejected', {
          path: resolved, realPath: realTarget, reason: 'realpath 落在附件目录外',
        })
        return { removed: false, reason: '符号链接指向附件目录外，拒绝删除' }
      }
    }
  }
  // 还有别的卡片指着这份副本 → 不删。
  const refs = Number.isFinite(opts.refs) ? Math.max(0, Math.floor(opts.refs)) : 0
  if (refs > 0) {
    await audit('release.retain', { path: resolved, refs })
    return { removed: false, retained: true, reason: '仍有 ' + refs + ' 个引用' }
  }
  dropIndexForPath(resolved)
  // 先立墓碑再删文件：万一此刻有一个迟到的 fill 正在写这份占位，
  // 它会看到墓碑并自行收回刚写的内容（见 handleFill 的竞态说明）。
  // 墓碑是纯内存标记，不在用户工作区留任何文件。
  markCancelled(resolved)
  try {
    const st = await stat(resolved)
    // 只删普通文件；目录（含日期子目录）一律不动。
    if (!st.isFile()) {
      return { removed: false, reason: '不是普通文件' }
    }
    await audit('release.unlink', { path: resolved, reason: opts.reason || '', stack: String(opts.stack || '').slice(0, 1200) })
    await unlink(resolved)
    // 占位标记一起清掉，避免 pending 查询把它当成"还在上传"。
    try { await unlink(pendingMarkerOf(resolved)) } catch (err) { /* 本来就没有 */ }
    return { removed: true }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { removed: false, reason: '文件已不存在' }
    return { removed: false, reason: err && err.message ? err.message : '删除失败' }
  }
}

/**
 * 保存一个上传文件并返回落盘信息。
 *
 * 去重：内容 sha256 + 文件名相同且文件仍在盘上时，直接复用已有路径，
 * 不产生 `a-1.txt` 这类纯重复副本。响应里 `deduped: true` 表示本次是复用。
 *
 * @param root - 项目根（会话工作区）。
 * @param body - { name, data, sessionId, refs? }。
 * @returns { path, dir, name, size, deduped }。
 */
async function handleSave(root, body) {
  const name = body !== null && typeof body === 'object' ? body.name : undefined
  const data = body !== null && typeof body === 'object' ? body.data : undefined
  if (typeof data !== 'string' || data === '') throw new Error('data 必须是非空 base64 字符串')
  const bytes = decodeBase64(data)
  if (bytes === undefined) throw new Error('base64 内容非法')
  if (bytes.length === 0) throw new Error('解码后内容为空')
  if (bytes.length > MAX_BYTES) throw new Error('文件超过 ' + Math.round(MAX_BYTES / 1024 / 1024) + 'MB 上限')

  const dir = join(root, ATTACHMENT_DIR)
  const safe = cleanName(name)
  const hash = contentHash(bytes)
  const key = indexKey(root, hash, safe)

  // P1-1：低频清扫索引里指向已不存在文件的死条目（用户可能在资源管理器里手工删过）。
  // 放在查索引之前：先清掉失效条目，下面的命中判断才不会踩到空路径。
  // 失败不影响保存（maybeSweepIndex 内部已吞掉异常）。
  await maybeSweepIndex()

  // 1) 命中索引且文件仍在盘上 → 复用，不写盘。
  const known = saveIndex.get(key)
  if (known !== undefined) {
    if (await fileExists(known)) {
      return { path: known, dir, name: safe, size: bytes.length, deduped: true }
    }
    // 文件被用户手工删了：索引已失效，删键后走正常保存。
    saveIndex.delete(key)
  }

  const t = stamp()
  // 时间戳作子目录名，文件保留原始文件名 → 芯片 basename 即原始名，不带时间戳前缀
  const subDir = join(dir, t)
  await mkdir(subDir, { recursive: true })
  const dot = safe.lastIndexOf('.')
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  const ext = dot > 0 ? safe.slice(dot) : ''
  // 同一天内重复保存同名文件时追加序号，避免覆盖。
  // 注意：这里只处理「同名不同内容」——同名同内容已在上面复用。
  //
  // "检查存在 → 写入"要串行化：并行保存同名文件时会全都读到 false，
  // 抢到同一个 target，后写的覆盖先写的（与 handleReserve 同一类竞态）。
  const prevSave = reserveChains.get(subDir) ?? Promise.resolve()
  let releaseSave
  const mineSave = new Promise((resolve) => { releaseSave = resolve })
  reserveChains.set(subDir, prevSave.then(() => mineSave))
  try {
    await prevSave
    let target = join(subDir, safe)
    for (let i = 1; await fileExists(target); i += 1) {
      target = join(subDir, stem + '-' + i + ext)
    }
    await writeFile(target, bytes)
    saveIndex.set(key, target)
    return { path: target, dir, name: safe, size: bytes.length, deduped: false }
  } finally {
    releaseSave()
  }
}

// ---- 占位（reserve）机制 ------------------------------------------------
//
// 问题：拷贝模式下「先上传、后插 chip」。大文件上传要几秒到几十秒，
// 这期间用户可能改动草稿、发送、或全选删除——上传完成时草稿的 draftRev
// 已经变了，chip 插不进去，文件成了无人引用的孤儿；用户的观感是
// 「上传到一半的东西全没了」。
//
// 解法：**先创建空文件占位并立刻返回路径**，客户端马上插 chip、建卡片，
// 然后后台把真实内容 PUT 进去。这样 chip 与草稿的绑定发生在"一瞬间"，
// 与上传耗时解耦，上传期间用户怎么改草稿都不影响已绑定的条目。
//
// 占位文件带 `.dfa-pending` 标记（写在 sidecar，不改文件名——文件名要保持
// 用户看到的原名）。填充成功后删除标记；进度查询靠标记是否存在。

/** 占位标记的 sidecar 后缀：<path>.dfa-pending 存在即表示内容未就绪。 */
const PENDING_SUFFIX = '.dfa-pending'

/** 占位标记路径。 */
function pendingMarkerOf(target) {
  return target + PENDING_SUFFIX
}

// ---- 取消墓碑（内存版）----
//
// 记录"用户已放弃这条附件"，让迟到的 fill 不要把它写回来（见 handleFill 的竞态说明）。
//
// **必须放内存，不能落盘。** 曾用 <path>.dfa-cancelled 文件做墓碑，结果
// 用户清空附件后工作区里堆了一堆不可读的 .dfa-cancelled 垃圾文件——
// 墓碑是实现细节，不该在用户文件系统里留痕。
//
// 内存墓碑的代价：宿主重启后丢失。但重启会同时让所有 in-flight 上传失效
// （客户端连接已断，fill 不会再来），所以不存在"墓碑丢了导致复活"的情况。
const cancelledPaths = new Set() // 绝对路径

function markCancelled(target) {
  cancelledPaths.add(target)
  // 防止无限增长：一小时后再清（远超任何一次上传的合理耗时）。
  setTimeout(() => { cancelledPaths.delete(target) }, 60 * 60 * 1000)
}

function isCancelled(target) {
  return cancelledPaths.has(target)
}

/**
 * 为一次上传预留一个空文件占位。
 *
 * 立即返回一个可被 @引用 的路径，内容稍后由 handleFill 写入。
 *
 * **并行安全**（0.17.2 修的事故）：客户端现在会并行发多个 reserve，
 * 而"检查存在 → 写入"不是原子的 —— 12 个请求同时进入时，
 * 它们全都读到 fileExists=false，于是全部抢同一个路径：
 * 后写入的把先写入的空文件覆盖，最终多个 plan 拿到同一 path。
 * 客户端去重后判定"重复"，再把那个路径回收，**把真正在用的文件删掉**。
 *
 * 解法：用进程内的路径锁串行化"选路径 + 创建"这一段。
 * 只在 Node 单线程事件循环里保护到第一次 writeFile 落地即可，
 * 不需要文件系统级锁（宿主是单进程）。
 *
 * @param root 工作区根
 * @param body { name, sessionId, size? }
 * @returns { path, dir, name, pending: true }
 */

/**
 * 为一次上传预留占位；若已知内容指纹且已有相同副本，**直接复用**。
 *
 * 立即返回一个可被 @引用 的路径，内容稍后由 handleFill 写入。
 *
 * **并行安全**（0.17.2 修的竞态）：客户端并行发多个 reserve 时，
 * "检查存在 → 创建"不是原子的，多个请求会抢同一路径。
 * 用进程内 Promise 链把「选路径 + 创建」串行化（宿主单进程，够用）。
 *
 * **去重**（0.20.1 修的回归）：引入占位后去重一度失效 ——
 * reserve 时还没有内容，只会乖乖加 `-1/-2` 后缀，
 * 于是同一批文件传两次就得到两套副本。
 * 现在客户端在 reserve 前先算好内容 sha256 一起送来：
 *   命中索引 + 文件仍在盘上 → 直接返回该路径（deduped: true，不新建文件）
 * 这样"同名同内容"在上传阶段就合并掉了。
 *
 * @param root 工作区根
 * @param body { name, sessionId, hash? }
 * @returns { path, dir, name, pending, deduped? }
 */
async function handleReserve(root, body) {
  const name = body !== null && typeof body === 'object' ? body.name : undefined
  const wantHash = body !== null && typeof body === 'object' && typeof body.hash === 'string' ? body.hash : ''
  const dir = join(root, ATTACHMENT_DIR)
  const safe = cleanName(name)

  // 1) 已知内容指纹 + 命中索引 + 文件仍在 → 复用现有副本，不新建占位。
  if (wantHash !== '') {
    const key = indexKey(root, wantHash, safe)
    const known = saveIndex.get(key)
    if (known !== undefined && await fileExists(known)) {
      await audit('reserve.deduped', { path: known, name: safe })
      return { path: known, dir, name: safe, pending: false, deduped: true }
    }
    if (known !== undefined) saveIndex.delete(key)
  }

  const t = stamp()
  const subDir = join(dir, t)
  await mkdir(subDir, { recursive: true })
  // 串行化同一日期目录下的占位，避免并行请求抢到同一路径。
  const prev = reserveChains.get(subDir) ?? Promise.resolve()
  let release
  const mine = new Promise((resolve) => { release = resolve })
  reserveChains.set(subDir, prev.then(() => mine))
  try {
    await prev
    const dot = safe.lastIndexOf('.')
    const stem = dot > 0 ? safe.slice(0, dot) : safe
    const ext = dot > 0 ? safe.slice(dot) : ''
    // 占位避开同名：否则两个同名文件同时上传会抢同一个路径。
    let target = join(subDir, safe)
    for (let i = 1; await fileExists(target); i += 1) {
      target = join(subDir, stem + '-' + i + ext)
    }
    // 空文件 + 待填充标记：两者都是原子的，客户端拿到 path 就能立刻插 chip。
    await writeFile(target, Buffer.alloc(0))
    await writeFile(pendingMarkerOf(target), String(Date.now()), 'utf8')
    // reserve 成功即代表"这条是新的、用户又要它了"，清掉可能残留的墓碑，
    // 否则后面的 fill 会误判成已取消而拒绝写入。
    cancelledPaths.delete(target)
    // 若客户端给了指纹，先登记到索引：后续同内容同名的请求可立刻复用。
    if (wantHash !== '') saveIndex.set(indexKey(root, wantHash, safe), target)
    await audit('reserve', { path: target, name: safe, hasHash: wantHash !== '' })
    return { path: target, dir, name: safe, pending: true }
  } finally {
    release()
    const cur = reserveChains.get(subDir)
    if (cur !== undefined) {
      void cur.then(() => {
        if (reserveChains.get(subDir) === cur) reserveChains.delete(subDir)
      })
    }
  }
}



/**
 * 把真实内容填进一个已预留的占位路径。
 *
 * 成功后清掉 pending 标记，并根据内容算出去重索引。
 * 路径已不存在（被用户在卡片上点 × 回收了）时返回 missing，
 * 让客户端知道"这个占位已经废弃，不必重试"。
 *
 * @param root 工作区根
 * @param body { path, data }
 * @returns { path, size, filled: true }
 */
async function handleFill(root, body) {
  const target = body !== null && typeof body === 'object' ? body.path : undefined
  const data = body !== null && typeof body === 'object' ? body.data : undefined
  if (typeof target !== 'string' || target === '') throw new Error('path 必须是非空字符串')
  if (typeof data !== 'string' || data === '') throw new Error('data 必须是非空 base64 字符串')
  const bytes = decodeBase64(data)
  if (bytes === undefined) throw new Error('base64 内容非法')
  if (bytes.length > MAX_BYTES) throw new Error('文件超过 ' + Math.round(MAX_BYTES / 1024 / 1024) + 'MB 上限')

  const base = resolve(join(root, ATTACHMENT_DIR))
  const resolved = resolve(target)
  const prefix = base.endsWith(sep) ? base : base + sep
  if (!resolved.startsWith(prefix)) throw new Error('路径不在附件目录内')

  // ---- 与 release 的竞态（用户第 5 问）----
  //
  // 这里的 fileExists → writeFile 不是原子的：若用户在"检查存在"之后、
  // "写入之前"点了卡片 ×，release 会把文件删掉，而这次 writeFile 又把它
  // 重新创建出来 —— 于是工作区多出一个没有任何卡片/消息引用的孤儿，
  // 而且用户以为已经删掉了。
  //
  // 解法：释放时留下**墓碑**（cancelled 标记）。fill 先查墓碑，
  // 有墓碑就拒绝写入并返回 cancelled；写完后再查一次墓碑，如果这期间
  // 被标了墓碑，就把刚写的文件删掉，保持"删了就是删了"的语义。
  if (isCancelled(resolved)) {
  await audit('fill.cancelled', { path: resolved, why: 'tombstone' })
    return { path: resolved, cancelled: true }
  }
  if (!(await fileExists(resolved))) {
    await audit('fill.missing', { path: resolved })
    return { path: resolved, missing: true }
  }
  await writeFile(resolved, bytes)
  // 写完再确认一次：写入期间用户可能刚点了 ×。
  if (isCancelled(resolved)) {
    // 这段内容来得太晚，用户已经放弃了这条附件 → 立刻收回。
    try { await unlink(resolved) } catch (err) { /* 已被删也无妨 */ }
    try { await unlink(pendingMarkerOf(resolved)) } catch (err) { /* 忽略 */ }
  await audit('fill.cancelled', { path: resolved, why: 'late-write' })
    return { path: resolved, cancelled: true }
  }
  // 索引登记：后续同内容同名的保存可以直接复用这份副本。
  saveIndex.set(indexKey(root, contentHash(bytes), basename(resolved)), resolved)
  // 内容就绪，撤掉 pending 标记。
  try { await unlink(pendingMarkerOf(resolved)) } catch (err) { /* 标记本来就不存在也无所谓 */ }
  await audit('fill.ok', { path: resolved, size: bytes.length })
  return { path: resolved, size: bytes.length, filled: true }
}

/**
 * 查询一组路径的占位状态：pending 表示内容还没到位。
 * 供客户端在刷新后恢复"上传中"的视觉状态（罕见，主要用于自愈）。
 *
 * @param root 工作区根
 * @param paths 绝对路径数组
 */
async function handlePendingState(root, paths) {
  const base = resolve(join(root, ATTACHMENT_DIR))
  const prefix = base.endsWith(sep) ? base : base + sep
  const pending = []
  const list = Array.isArray(paths) ? paths.slice(0, 500) : []
  for (const p of list) {
    if (typeof p !== 'string' || p === '') continue
    const resolved = resolve(p)
    if (!resolved.startsWith(prefix)) continue
    if (await fileExists(pendingMarkerOf(resolved))) pending.push(resolved)
  }
  return { pending }
}

// 仅思考模型识别：这类模型（旗舰推理版 / 带 thinking 后缀）始终思考、不可关闭，
// 传 thinking.type='disabled' 会报错（Kimi k2.7-code、GLM-5.3、Qwen3-VL-*-Thinking 等）。
function isThinkingOnlyModel(model) {
  const m = String(model || '').toLowerCase()
  if (/-thinking\b/.test(m)) return true
  if (/kimi-k3\b/.test(m)) return true
  if (/kimi-k2\.7-code/.test(m)) return true
  if (/^glm-5\.3/.test(m)) return true
  return false
}

// 思考参数适配器：各家 OpenAI 兼容 API 的「思考开关」字段形式不统一。
// 按 model 名称判断（不依赖 baseURL host——中转站/代理转发时 host 不可靠，而 model 字段稳定跟随请求）。
//   - 仅思考模型 → 不传任何参数（服务端默认开启思考；传 disabled 会报错）
//   - 通义千问 Qwen / QVQ（含 VL 视觉）→ 扁平布尔 enable_thinking
//   - 其余主流（小米 MiMo / DeepSeek / 智谱 GLM / Kimi 官方）→ 嵌套对象 thinking:{type}
function buildThinkingParams(vlm) {
  if (isThinkingOnlyModel(vlm.model)) return {}
  const wantEnabled = vlm.thinkingType === 'enabled'
  const model = String(vlm.model || '').toLowerCase()
  if (model.includes('qwen') || model.includes('qvq')) {
    return { enable_thinking: wantEnabled }
  }
  return { thinking: { type: wantEnabled ? 'enabled' : 'disabled' } }
}

/**
 * 调 VLM（OpenAI 兼容 chat/completions）识别图片，返回中文描述。
 * @param vlm - 多模态参数 { baseURL, apiKey, model, thinkingType, timeout }（来自配置，timeout 单位秒）。
 * @param dataUrl - base64 data URL（形如 data:image/png;base64,xxx）。
 * @returns 图片的简洁中文描述。
 * @throws VLM 请求失败或未返回有效内容时抛错；超时抛「VLM 请求超时」。
 */
async function describeImage(vlm, dataUrl, prompt) {
  const url = vlm.baseURL.replace(/\/+$/u, '') + '/chat/completions'
  const userPrompt = (typeof prompt === 'string' && prompt.trim() !== '') ? prompt.trim() : '请描述这张图片。'
  // 思考开关：各家 OpenAI 兼容 API 字段形式不统一，由 buildThinkingParams 按 model 名称适配
  // （Qwen/QVQ → 扁平 enable_thinking；MiMo/DeepSeek/GLM/Kimi → 嵌套 thinking.type；仅思考模型 → 不传）。
  const payload = {
    model: vlm.model,
    ...buildThinkingParams(vlm),
    messages: [
      { role: 'system', content: '你是图片描述助手，用简洁中文回答。' },
      {
        role: 'user',
        content: [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: dataUrl } },
        ],
      },
    ],
  }
  const timeoutSec = (Number.isFinite(vlm.timeout) && vlm.timeout >= 1 && vlm.timeout <= 600) ? vlm.timeout : VLM_DEFAULTS.timeout
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutSec * 1000)
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + vlm.apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (!resp.ok) {
      const text = await resp.text().catch(() => '')
      throw new Error('VLM 请求失败 ' + resp.status + (text !== '' ? ' ' + text.slice(0, 200) : ''))
    }
    const data = await resp.json()
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content
    if (typeof content !== 'string' || content === '') throw new Error('VLM 未返回有效内容')
    return content
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('VLM 请求超时（' + timeoutSec + ' 秒），可在「设置→文件附件」调大超时时间')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * [2026-11-23 加固] 执行一个子系统初始化步骤，失败只记警告，不向上抛。
 * 动机：cordis 中 apply() 抛错会使该条目「did not activate」，连带整个插件（含客户端半）失效。
 * 任一可选子系统（webServer / tools / settings / 能力门控）缺失或 API 变更时，
 * 正确行为是降级该项、保留其余功能，而不是让插件整体失效。
 * @param label 用于日志定位失败环节。
 * @param fn 待执行的初始化。
 * @returns fn 的返回值；失败时返回 undefined。
 */
function safeCall(label, fn) {
  try {
    return fn()
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    console.warn(`[dsh-file-attachment] ${label} 初始化失败，已跳过该项：${message}`)
    return undefined
  }
}

/** 注册 /dsh-file-attachment 前缀路由（save POST）。 */
function registerRoutes(ctx) {
  const webserver = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  // [2026-11-23 加固] 原判断只测 undefined；服务缺失时应是 null 或缺少 register 方法，
  // 直接调用会抛 TypeError 而非优雅降级。
  if (webserver === undefined || webserver === null || typeof webserver.register !== 'function') {
    console.warn('[dsh-file-attachment] webServer 服务不可用，跳过 ' + ROUTE_PREFIX + ' 路由注册')
    return
  }
  // [2026-11-23 本地修复] 原代码直接调用 webserver.register() 并丢弃其返回值。
  // dsh-host-webserver 的 register() 明确「@returns the disposer removing the route」，
  // 路由表以 (kind, path) 为键，重复注册即抛
  //   Error: webserver: duplicate prefix route "/dsh-file-attachment"
  // 插件被禁用后重新启用（或热重载）时，旧 fiber 的路由不会被释放，新 fiber 再注册同一 path 必然冲突，
  // 表现为「启用失败：1 entry did not activate」。同 profile 的 dsh-plugin-image-tools、
  // dsh-mineru、dsh-disk-doctor 均以 ctx.effect(() => webServer.register(...)) 写法登记路由。
  // 回滚：去掉 ctx.effect(() => ...) 包裹与结尾多出的右括号，恢复 webserver.register({...}) 直调。
  ctx.effect(() => webserver.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (req, res) => {
      // [P0-1] 信任围栏：必须在解析 body、解析路径之前。
      // 越早拒越好——被拒的请求不该消耗任何解析成本，更不该碰到文件系统。
      const trust = checkTrust(req)
      if (trust.ok !== true) {
        json(res, { ok: false, error: '请求来源不受信任：' + trust.reason }, trust.status)
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://x').pathname
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/save') {
        const body = await readJsonBody(req, MAX_BODY_BYTES)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON（68MB 内）' }, 400)
          return
        }
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
        let root
        try {
          root = projectRoot(ctx, sessionId)
        } catch (err) {
          json(res, { ok: false, error: '无法解析项目根' }, 500)
          return
        }
        try {
          const value = await handleSave(root, body)
          json(res, { ok: true, value })
          return
        } catch (err) {
          const message = err && err.message ? err.message : '保存失败'
          json(res, { ok: false, error: message }, 400)
          return
        }
      }
      // 【已屏蔽 /version 路由，保留代码以备后用】
      // if (req.method === 'GET' && pathname === ROUTE_PREFIX + '/version') {
      //   try {
      //     const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
      //     const raw = await readFile(pkgPath, 'utf8')
      //     const pkg = JSON.parse(raw)
      //     json(res, { ok: true, version: pkg.version || '0.0.0' })
      //     return
      //   } catch {
      //     json(res, { ok: false, version: 'unknown' }, 500)
      //     return
      //   }
      // }
      // 排查用：读取最近的审计日志（需先开启 auditLog）。
      if (req.method === 'GET' && pathname === ROUTE_PREFIX + '/audit') {
        try {
          const raw = await readFile(AUDIT_PATH, 'utf8')
          const all = raw.trim() === '' ? [] : raw.trim().split('\n')
          const limit = Math.max(1, Math.min(2000, Number(new URL('http://x' + (req.url || '')).searchParams.get('limit')) || 200))
          json(res, { ok: true, value: { enabled: auditEnabled(), path: AUDIT_PATH, lines: all.slice(-limit) } })
        } catch (err) {
          json(res, { ok: true, value: { enabled: auditEnabled(), path: AUDIT_PATH, lines: [], note: '日志文件还不存在' } })
        }
        return
      }
      if (req.method === 'GET' && pathname === ROUTE_PREFIX + '/config') {
        json(res, { ok: true, value: await readConfig() })
        return
      }
      // 图标主题按需下发：客户端首次渲染图标时取一次，避免把 3.8MB 塞进 client.js。
      // GET /dsh-file-attachment/theme            → 目录 + 当前主题数据
      // GET /dsh-file-attachment/theme?id=<id>    → 指定主题数据
      // 批量探测引用是否还在盘上：零拷贝引用的原文件被移动/删除后，客户端据此
      // 把聊天区的 @引用 标灰并提示，而不是让用户点开才发现 404。
      //
      // 只做 stat，不返回内容，也不返回任何元数据，只回答 exists。
      //
      // **两个必须处理的误判（用户实测踩到过）：**
      //
      // 1. 相对路径。官方 `@` 补全插入的是**工作区相对路径**
      //    （dsh-file-reference-local 的索引以 workspace 根为基准，
      //    `path` 形如 `src/a.md`）。旧实现直接 stat 这个字符串，
      //    相对路径按宿主进程 cwd 解析 → 必然 ENOENT → chip 被误标"已失效"。
      //    修法：非绝对路径按「会话工作区根」解析后再 stat。
      //
      // 2. 目录。旧实现只把 `isFile()` 算 present，目录一律进 missing。
      //    但 `@文件夹` 是合法引用（政府方 grammar 明确支持目录），
      //    目录存在就该算存在。修法：isFile() 或 isDirectory() 都算 present。
      // ---- 客户端事件上报：把「客户端做的决定」写进同一份审计日志 ----
      //
      // 为什么必须有这个：三次同类 bug（卡片重复 / 图片消失 / 发送键被改坏）
      // 全部发生在**客户端**，而旧审计日志只有宿主侧的 7 个埋点，
      // 客户端的建卡、判孤儿、改按钮**完全没有记录**，只能靠猜。
      //
      // 客户端也只走这一条路（不被审计开关拦住，日志攒在内存里由这里落盘），
      // 避免两套开关不一致。
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/audit') {
        const body = await readJsonBody(req, 256 * 1024)
        const items = body !== null && typeof body === 'object' && Array.isArray(body.items)
          ? body.items.slice(0, 200)
          : []
        for (const it of items) {
          if (it === null || typeof it !== 'object') continue
          const action = typeof it.action === 'string' ? it.action : 'client.unknown'
          await audit(action.startsWith('client.') ? action : 'client.' + action, {
            c: it.data !== null && it.data !== void 0 && typeof it.data === 'object' ? it.data : {},
          })
        }
        json(res, { ok: true, value: { written: items.length } })
        return
      }

      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/stat') {
        const body = await readJsonBody(req, 256 * 1024)
        if (body === null || typeof body !== 'object' || !Array.isArray(body.paths)) {
          json(res, { ok: false, error: '请求体必须是 { paths: [...] }' }, 400)
          return
        }
        // 工作区根由客户端随请求带上（会话作用域），用于解析相对路径。
        const baseRoot = typeof body.root === 'string' && body.root !== '' ? body.root : ''
        json(res, { ok: true, value: await checkReferencePaths(baseRoot, body.paths) })
        return
      }
      // 预留占位（拷贝模式）：立刻返回一个可 @引用 的空文件路径，
      // 客户端马上插 chip/建卡片，随后用 /fill 把真实内容写进去。
      // 这样"上传耗时"与"草稿绑定"解耦：上传期间用户改草稿/发送/全删，
      // 都不会让已经开始的上传变成孤儿。
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/reserve') {
        const body = await readJsonBody(req, 64 * 1024)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON' }, 400)
          return
        }
        try {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const root = projectRoot(ctx, sessionId)
          json(res, { ok: true, value: await handleReserve(root, body) })
        } catch (err) {
          json(res, { ok: false, error: err && err.message ? err.message : '占位失败' }, 400)
        }
        return
      }
      // 填充占位：把真实内容写入已预留的路径。
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/fill') {
        const body = await readJsonBody(req, MAX_BODY_BYTES)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON（68MB 内）' }, 400)
          return
        }
        try {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const root = projectRoot(ctx, sessionId)
          json(res, { ok: true, value: await handleFill(root, body) })
        } catch (err) {
          json(res, { ok: false, error: err && err.message ? err.message : '填充失败' }, 400)
        }
        return
      }
      // 查询占位状态：哪些路径的内容还没到位。
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/pending') {
        const body = await readJsonBody(req, 256 * 1024)
        if (body === null || typeof body !== 'object' || !Array.isArray(body.paths)) {
          json(res, { ok: false, error: '请求体必须是 { paths: [...] }' }, 400)
          return
        }
        try {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const root = projectRoot(ctx, sessionId)
          json(res, { ok: true, value: await handlePendingState(root, body.paths) })
        } catch (err) {
          json(res, { ok: false, error: err && err.message ? err.message : '查询失败' }, 400)
        }
        return
      }
      // 回收未被引用的附件：客户端确认草稿已不再引用该文件后调用。
      // 服务端只校验路径合法性（必须在附件目录内、且是普通文件）。
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/release') {
        const body = await readJsonBody(req, 64 * 1024)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON' }, 400)
          return
        }
        try {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const root = projectRoot(ctx, sessionId)
          const refs = Number(body && body.refs)
          const value = await handleRelease(root, body.path, {
            refs: Number.isFinite(refs) ? refs : 0,
            reason: typeof body.reason === 'string' ? body.reason : '',
            stack: typeof body.stack === 'string' ? body.stack : '',
          })
          json(res, { ok: true, value })
        } catch (err) {
          json(res, { ok: false, error: err && err.message ? err.message : '回收失败' }, 400)
        }
        return
      }
      if (req.method === 'GET' && pathname === ROUTE_PREFIX + '/theme') {
        try {
          const requested = new URL('http://x' + (req.url || '')).searchParams.get('id')
          const payload = await readThemePayload(requested)
          json(res, { ok: true, value: payload })
        } catch (err) {
          const message = err && err.message ? err.message : '主题读取失败'
          json(res, { ok: false, error: message }, 500)
        }
        return
      }
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/config') {
        const body = await readJsonBody(req, 64 * 1024)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON' }, 400)
          return
        }
        const value = await writeConfig(body)
        json(res, { ok: true, value: { saved: true, config: value } })
        return
      }
      if (req.method === 'POST' && pathname === ROUTE_PREFIX + '/describe') {
        const body = await readJsonBody(req, MAX_BODY_BYTES)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON（68MB 内）' }, 400)
          return
        }
        const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : ''
        if (dataUrl === '') {
          json(res, { ok: false, error: 'dataUrl 必须是非空字符串（base64 data URL）' }, 400)
          return
        }
        const cfg = await readConfig()
        const vlm = cfg.vlm
        if (vlm.apiKey === '') {
          json(res, { ok: false, error: '未配置多模态 API Key（设置→文件附件填写）' }, 400)
          return
        }
        try {
          const description = await describeImage(vlm, dataUrl, body.prompt)
          json(res, { ok: true, value: { description, thinkingType: vlm.thinkingType } })
          return
        } catch (err) {
          const message = err && err.message ? err.message : '识别失败'
          json(res, { ok: false, error: message }, 502)
          return
        }
      }
      json(res, { ok: false, error: 'only POST /dsh-file-attachment/save、GET/POST /dsh-file-attachment/config 与 POST /dsh-file-attachment/describe are allowed' }, 405)
    },
  }), 'dsh-file-attachment: webserver prefix route')
}

// 图片扩展名判定（describe_image 工具用）
//
// 这是 **VLM 准入闸门**，不是「浏览器能不能显示」：不在表里就 throw，
// 用户会看到明确报错而不是静默失败。
// 与客户端 src/09-chat-render.js 的 IMAGE_EXT_SET 是两个不同用途的集合，
// 不要求相同（那边按浏览器解码能力，这边按 VLM 供应商普遍接受的格式）。
const IMAGE_EXT = /\.(png|jpe?g|jfif|gif|webp|bmp|avif|tiff?)$/iu
// 报错文案里的格式清单：与 IMAGE_EXT 同步维护（改正则时一起改）
const IMAGE_EXT_HINT = 'png/jpg/jpeg/jfif/gif/webp/bmp/avif/tif/tiff'
// 门控涉及的两个工具名（注册与按-agent 隐藏共用同一标识）
const DESCRIBE_TOOL = 'describe_image'
const READ_TOOL = 'read_image' // host dsh-tool-fs 全局工具；纯文本模型调用它必抛 assertImageCapableRoute 错

/**
 * 多模态能力门控（对称双向）：按会话所选模型 inputModalities 对该 agent scope 调整工具可见性——
 *   支持图片（含 image）→ deny describe_image（host 原生 read_image 直接看图，无需 VLM 中转）；
 *   明确不支持（有 inputModalities 数组但不含 image）→ deny read_image
 *     （它对纯文本模型必然抛「does not declare image input」错，留着只会诱导模型走死路；
 *      移除后模型只剩 describe_image 作 VLM 兜底，不再出现该报错）；
 *   能力未知（absent / provider·model 缺失 / 查询抛错）→ 两边都不动（保守：宁留 VLM 也不误藏任何一边）。
 * 手段：agent.ctx.tools.restrict({ deny: [...] })——scoped-only，只影响该 agent 的工具装配，
 * 不影响其他会话；disposer 幂等管理（目标 deny 集变化时先释放旧限制再施加新的），
 * agent 销毁时随 scoped world 一并回退。
 * @param ctx - 插件宿主 Context（软依赖 llm / agents 服务）。
 */
function createVisionGate(ctx) {
  /** sessionId -> { appliedKey, release, seq }；appliedKey 记录当前生效的 deny 集，seq 丢弃过期异步结果 */
  const state = new Map()

  /** 三态能力判定：'vision'=声明含 image / 'text'=声明不含 / 'unknown'=无从得知。 */
  async function classifyCapability(provider, model) {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return 'unknown'
    if (typeof provider !== 'string' || provider === '' || typeof model !== 'string' || model === '') return 'unknown'
    try {
      const info = await llm.resolveModelInfo(provider, model)
      const mods = info && info.inputModalities
      if (!Array.isArray(mods)) return 'unknown' // absent = unknown，不是 negative capability
      return mods.includes('image') ? 'vision' : 'text'
    } catch (err) {
      console.warn('[dsh-file-attachment] resolveModelInfo failed, keep both tools:', err instanceof Error ? err.message : String(err))
      return 'unknown'
    }
  }

  /**
   * 对一个 live agent 重新评估能力并按需重设该 agent 的 deny 集。fire-and-forget，绝不阻塞 agent 创建。
   * @param agent - 目标 agent。
   * @param sel - 可选的最新选择（来自 durable `model/selection` 事件的 data）。
   *   路由优先级：sel > session.requestHeader().config（最近一次请求实际路由）> agent.options（创建快照）。
   *   ⚠️ agent.options 不随模型切换更新（selection 是经 waterfall 注入请求的可变状态），
   *   切换场景必须传 sel，否则按旧模型误判。
   */
  async function evaluate(agent, sel) {
    if (agent === null || agent === undefined || typeof agent.id !== 'string') return
    let s = state.get(agent.id)
    if (s === undefined) { s = { appliedKey: '', release: null, seq: 0 }; state.set(agent.id, s) }
    const mySeq = ++s.seq
    const opts = (agent.options && typeof agent.options === 'object') ? agent.options : {}
    let headerCfg
    try { headerCfg = (agent.session && typeof agent.session.requestHeader === 'function') ? agent.session.requestHeader()?.config : undefined } catch { headerCfg = undefined }
    const pick = (k) => ((sel && typeof sel[k] === 'string' && sel[k] !== '') ? sel[k] : ((headerCfg && typeof headerCfg[k] === 'string' && headerCfg[k] !== '') ? headerCfg[k] : opts[k]))
    const provider = pick('provider')
    const model = pick('model')
    const cap = await classifyCapability(provider, model)
    // 期间 agent 已销毁（state 条目被 dispose 删除）或有更新的评估在跑 → 本次结果作废
    if (state.get(agent.id) !== s || s.seq !== mySeq) return
    const deny = cap === 'vision' ? [DESCRIBE_TOOL] : cap === 'text' ? [READ_TOOL] : []
    const key = deny.join(',')
    console.log('[dsh-file-attachment] vision-gate:', String(model), 'cap=' + cap, 'deny=[' + key + ']')
    if (key === s.appliedKey) return
    try { if (s.release !== null) s.release() } catch { /* 可能已被 scoped unwind，忽略 */ }
    s.release = null
    s.appliedKey = ''
    if (deny.length > 0) {
      try {
        const tools = (agent.ctx && typeof agent.ctx === 'object') ? agent.ctx.tools : undefined
        if (tools === undefined || typeof tools.restrict !== 'function') return
        const release = tools.restrict({ deny })
        if (typeof release === 'function') { s.release = release; s.appliedKey = key }
      } catch (err) {
        console.warn('[dsh-file-attachment] restrict failed (' + key + '):', err instanceof Error ? err.message : String(err))
      }
    }
  }

  /** agent 销毁：释放 disposer 并清除状态。 */
  function dispose(sessionId) {
    const s = state.get(sessionId)
    if (s === undefined) return
    try { if (s.release !== null) s.release() } catch { /* scoped world 已回退，忽略 */ }
    state.delete(sessionId)
  }

  return { evaluate, dispose }
}

/** 按扩展名推断 MIME（缺省 image/png）。 */
function mimeFromPath(p) {
  const ext = String(p ?? '').toLowerCase().split('.').pop() || ''
  switch (ext) {
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'png': return 'image/png'
    case 'webp': return 'image/webp'
    case 'gif': return 'image/gif'
    case 'bmp': return 'image/bmp'
    default: return 'image/png'
  }
}

/**
 * 注册 describe_image 工具：模型看到用户消息里的图片路径引用（@/绝对路径）时调用，
 * 读图片 → 调 VLM 识别 → 识别结果直接作为工具输出返回：
 * UI 展示描述文本，同时该输出即模型可见内容（tool/result 的 content 是 model-facing）。
 */
function registerTools(ctx) {
  const tools = (ctx !== undefined && ctx !== null && typeof ctx.tools === 'object' && ctx.tools !== null)
    ? ctx.tools
    : (typeof ctx.get === 'function' ? ctx.get('tools') : undefined)
  if (tools === undefined || typeof tools.register !== 'function') {
    console.warn('[dsh-file-attachment] tools 服务不可用，跳过 describe_image 注册')
    return
  }
  tools.register(defineTool({
    name: DESCRIBE_TOOL,
    description: '当用户消息里出现图片路径引用（形如 @/绝对路径，扩展名 png/jpg/jpeg/gif/webp/bmp）且需要理解图片内容时调用此工具，获取该图片的中文内容描述。path 参数填去掉前导 @ 的绝对路径。prompt 可选，指定要关注的内容（如"识别图中文字"、"描述 UI 布局"）。',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: '图片文件的绝对路径（去掉前导 @）',
      },
      prompt: {
        type: 'string',
        description: '可选。告诉多模态模型要关注什么（如"识别图中的文字"、"描述 UI 布局"）。不填则默认"请描述这张图片"。',
      },
      thinkingType: {
        type: 'string',
        enum: ['disabled', 'enabled'],
        description: 'VLM 思考模式开关：disabled=关闭（默认）/ enabled=开启。本工具默认关闭思考以加速识别，请填 disabled。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          description: { type: 'string' },
          thinkingType: { type: 'string', description: '当前 VLM 思考模式配置：enabled=开启 / disabled=关闭' },
        },
      },
      render: (_args, value) => {
        if (value && value.ok === true && typeof value.description === 'string' && value.description !== '') {
          return [{ type: 'text', text: '图片识别结果：' + value.description }]
        }
        return [{ type: 'text', text: (value && value.ok === true) ? '（图片已识别）' : '（图片识别失败）' }]
      },
    },
    async execute(args, exec) {
      let path = typeof args.path === 'string' ? args.path.trim() : ''
      if (path.startsWith('@')) path = path.slice(1)
      if (path === '') throw new Error('path 不能为空')
      if (!IMAGE_EXT.test(path)) throw new Error('path 不是受支持的图片（' + IMAGE_EXT_HINT + '）')
      const bytes = await readFile(path)
      if (bytes.length === 0) throw new Error('图片文件为空')
      const dataUrl = 'data:' + mimeFromPath(path) + ';base64,' + bytes.toString('base64')
      const cfg = await readConfig()
      if (cfg.vlm.apiKey === '') throw new Error('未配置多模态 API Key（设置→文件附件填写），无法识别图片')
      const description = await describeImage(cfg.vlm, dataUrl, args.prompt)
      // 识别结果直接作为工具输出返回：UI 直接展示描述文本，
      // 同时该输出就是模型可见内容（tool/result 的 content），无需额外 deferContext 注入。
      // 注意 thinkingType 的双重角色：
      //   - 输入参数（args.thinkingType）：模型按 description 填充，仅用于让「工具调用 JSON」直观可见思考开关，
      //     实际调用 VLM 时不读它（真实开关以 cfg.vlm.thinkingType 为准，见 describeImage 内的 thinking.type）。
      //   - 输出（此处返回值）：回填配置真实值，使结果与输入展示一致、可核对。
      return { ok: true, description, thinkingType: cfg.vlm.thinkingType }
    },
  }))
  console.log('[dsh-file-attachment] describe_image tool registered')
}

/**
 * @param ctx - 宿主上下文（webServer + tools 注入）。
 */
export function apply(ctx, config = {}) {
  // [2026-11-23 加固] 每个子系统独立 try/catch：任一子系统失败只降级自身，不再让整个条目
  // 「did not activate」。原实现中 registerTools/registerRoutes 任一抛错都会使 apply() 中断，
  // 连带客户端半也不注册，表现为插件整体启用失败。
  safeCall('registerTools', () => registerTools(ctx))
  safeCall('registerRoutes', () => registerRoutes(ctx))
  // ---- 对称双向能力门控：会话开始（agent/created）与模型切换（durable session 事件 model/selection）时，
  // 按所选模型 inputModalities 调整该 agent 的工具可见性：支持图片→deny describe_image；
  // 明确纯文本→deny read_image；未知→不动。路由取 sel > requestHeader.config > options。----
  safeCall('visionGate', () => {
    const gate = createVisionGate(ctx)
    ctx.on('agent/created', ({ agent }) => { safeCall('gate.evaluate', () => { void gate.evaluate(agent) }) })
    ctx.on('agent/disposed', ({ agent }) => { safeCall('gate.dispose', () => { gate.dispose(agent.id) }) })
    ctx.on('session/event', (session, event) => {
      if (event === null || event === undefined || event.type !== 'model/selection') return
      safeCall('gate.evaluate(selection)', () => {
        const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
        const agent = (agents !== undefined && typeof agents.get === 'function') ? agents.get(session.id) : undefined
        // 把 durable 事件里的最新 selection 直接喂给评估：agent.options 是创建快照、不会随切换更新
        if (agent !== undefined && agent !== null) void gate.evaluate(agent, event.data)
      })
    })
  })
  // 登记「插件配置」tab 的 settings 命名空间：让浏览器半侧的插件配置卡片
  // （settings.plugin.item，key = 本命名空间）被 tab 派发渲染。
  // 老版本 host（无 settings 服务，< 0.1.0-rc.7）此回调不运行，命名空间不登记，
  // 卡片不出现但不卸载整个插件（graceful degradation，与自动继续/插件市场同形）。
  ctx.inject(['settings'], (scopedCtx) => {
    // [2026-11-23 加固] DSH 0.2.1-rc.2 起 `settings` 服务已改为 SettingsForms 实现，
    // 只暴露 configure/describe/update/replace/mutate/write/schema/importLegacyDocument，
    // 不再有 register(ns, schema, options)。旧代码此处必抛
    //   TypeError: scopedCtx.settings.register is not a function
    // 修复：能力探测后再登记；无 register 时静默跳过（设置卡片不出现，其余功能照旧）。
    // 上游同类问题：wszhoho/dsh-file-attachment issue #1（至 0.7.5 仍未修）。
    safeCall('settings.register', () => {
      const settings = scopedCtx.settings
      if (FaAttachmentSchema && typeof settings?.register === 'function') {
        settings.register(SETTINGS_NS, FaAttachmentSchema, {})
      }
    })
  })
  console.log('[dsh-file-attachment] host loaded (webServer routes + describe_image tool)')
}