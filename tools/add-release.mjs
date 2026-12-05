// 附件回收：宿主侧 release 路由 + 安全校验。
//
// 为什么需要回收：拷贝模式下文件落盘后永不删除，用户"拖入→删卡片→再拖入"
// 会不断堆积副本。零拷贝只覆盖桌面端，浏览器端和剪贴板内容仍会产生副本。
//
// 安全边界（宁可少删，不可误删）：
//   1. 只删 .dsh-file-attachment/ 目录内的文件，且路径必须落在此根下
//   2. 只删"未被任何会话草稿引用"的文件——由客户端声明引用集合，
//      服务端只做路径合法性校验，因为服务端看不到前端草稿状态
//   3. 目录本身不删，留作容器
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/index.js'
let s = fs.readFileSync(FILE, 'utf8')

// --- 1. 回收实现，放在 handleSave 之后 ---
const saveEnd = s.indexOf(' * 保存一个上传文件并返回落盘信息。')
if (saveEnd < 0) throw new Error('handleSave anchor not found')

const helper = `/**
 * 删除一个附件文件。
 *
 * 只接受落在 <root>/.dsh-file-attachment/ 之下、且为普通文件的路径；
 * 其他任何输入一律拒绝，避免被当作任意文件删除接口。
 *
 * @param root 工作区根（会话工作区）
 * @param target 要删除的绝对路径
 * @returns {{ removed: boolean, reason?: string }}
 */
async function handleRelease(root, target) {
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
  try {
    const st = await stat(resolved)
    // 只删普通文件；目录（含日期子目录）一律不动。
    if (!st.isFile()) return { removed: false, reason: '不是普通文件' }
    await unlink(resolved)
    return { removed: true }
  } catch (err) {
    if (err && err.code === 'ENOENT') return { removed: false, reason: '文件已不存在' }
    return { removed: false, reason: err && err.message ? err.message : '删除失败' }
  }
}

`
s = s.slice(0, saveEnd) + helper + s.slice(saveEnd)

// --- 2. 导入 stat / unlink / sep ---
s = s.replace(
  "import { access, mkdir, readFile, writeFile } from 'node:fs/promises'",
  "import { access, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'",
)
s = s.replace(
  "import { join, resolve } from 'node:path'",
  "import { join, resolve, sep } from 'node:path'",
)

// --- 3. 路由 ---
const routeAnchor = "      if (req.method === 'GET' && pathname === '/dsh-file-attachment/theme') {"
if (!s.includes(routeAnchor)) throw new Error('theme route anchor not found')
const route = `      // 回收未被引用的附件：客户端确认草稿已不再引用该文件后调用。
      // 服务端只校验路径合法性（必须在附件目录内、且是普通文件）。
      if (req.method === 'POST' && pathname === '/dsh-file-attachment/release') {
        const body = await readJsonBody(req, 64 * 1024)
        if (body === null || typeof body !== 'object') {
          json(res, { ok: false, error: '请求体必须是 JSON' }, 400)
          return
        }
        try {
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
          const root = projectRoot(ctx, sessionId)
          const value = await handleRelease(root, body.path)
          json(res, { ok: true, value })
        } catch (err) {
          json(res, { ok: false, error: err && err.message ? err.message : '回收失败' }, 400)
        }
        return
      }
`
s = s.replace(routeAnchor, route + routeAnchor)

fs.writeFileSync(FILE, s)
console.log('release route added:', {
  helper: s.includes('async function handleRelease'),
  route: s.includes("'/dsh-file-attachment/release'"),
  imports: s.includes('stat, unlink') && s.includes('resolve, sep'),
})
