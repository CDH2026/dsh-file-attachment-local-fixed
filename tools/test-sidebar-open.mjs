// 侧边栏打开：地址构造 / 分支选择 / 排队等待。
//
// 本文件合并了原来的 test-open-in-sidebar.mjs 与 test-sidebar-queue.mjs。
// 合并原因不是"文件太多"，而是后者是**假绿**：
//   - 它把 queueOpen / flushPendingOpen / openPathInSidebar / clearPendingOpen
//     整套逻辑在测试里重写了一遍，然后测自己那份副本；
//   - 另有 5 条源码字符串断言（`src.indexOf('let pendingOpen = null')` 之类），
//     只要那行注释或空白变一下就会红，而对行为却一无所知。
// 现在改为用 harness 探针直接驱动 lib/client.js 里的**真实函数与真实闭包状态**，
// 排队状态机（单槽覆盖、超时静默放弃、订阅唤醒、失败保活）全部测实现本身。
//
// 另一半原 test-open-in-sidebar.mjs 里的地址构造质量不错，但 ASAR 路径写死成
// `D:/dsh/resources/app.asar`（实际在 `D:/Program Files/dsh/...`），导致
// loadOfficialParser() 一直返回 null，8 条用例退化成 startsWith 形状校验 ——
// 编码方式改坏了也照样全绿。这里改成多路径探测，并把"官方解析器是否真的加载"
// 本身作为一条断言，防止再次静默降级。
import fs from 'node:fs'
import path from 'node:path'
import { loadProbe } from './harness-client.mjs'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

// ============ 0. 官方 parseFileAddress（从 app.asar 读真实实现）============
const ASAR_CANDIDATES = [
  'D:/Program Files/dsh/resources/app.asar',
  'D:/dsh/resources/app.asar',
  'C:/Program Files/dsh/resources/app.asar',
]

function extractFunction(src, name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function not found: ' + name)
  let depth = 0
  let i = src.indexOf('{', start)
  for (; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces in ' + name)
}

function loadOfficialParser() {
  const asarPath = ASAR_CANDIDATES.find((p) => { try { return fs.statSync(p).size > 0 } catch (e) { return false } })
  if (asarPath === void 0) return { parser: null, reason: 'not-found' }
  try {
    const b = fs.readFileSync(asarPath)
    const hdrSize = b.readUInt32LE(12)
    const head = b.slice(16, 16 + hdrSize).toString('utf8')
    const json = JSON.parse(head.slice(head.indexOf('{'), head.lastIndexOf('}') + 1))
    const dataStart = 16 + hdrSize
    const rel = 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-files/lib/client.js'
    let node = json
    for (const seg of rel.split('/')) node = node.files[seg]
    if (node === void 0) return { parser: null, reason: 'module-missing' }
    const text = b.slice(dataStart + Number(node.offset), dataStart + Number(node.offset) + node.size).toString('utf8')
    const body = extractFunction(text, 'parseFileAddress')
    const prefixMatch = /const FILE_ADDRESS_PREFIX = "([^"]*)"/.exec(text)
    const prefix = prefixMatch === null ? 'dsh-resource://file/' : prefixMatch[1]
    return { parser: new Function('FILE_ADDRESS_PREFIX', body + '\nreturn parseFileAddress')(prefix), reason: 'ok' }
  } catch (err) {
    return { parser: null, reason: 'error: ' + err.message }
  }
}

const official = loadOfficialParser()
const parseFileAddress = official.parser

// 这条断言很关键：它把"对照实现没加载"从静默降级变成显式失败。
// 若某台机器上确实没有 dsh，可设 DFA_SKIP_ASAR=1 显式跳过（而不是悄悄降级）。
if (process.env.DFA_SKIP_ASAR === '1') {
  console.log('SKIP  官方 parser 对照（DFA_SKIP_ASAR=1）')
} else {
  ok('官方 parseFileAddress 已从 app.asar 真实加载（对照基准可用）',
    parseFileAddress !== null, 'reason=' + official.reason)
}

// ============ 1. 地址构造（对照官方解析器）============
const probe0 = loadProbe()

// 对每个用例只断言"随输入变化"的还原路径；scope/sessionId 同构，末尾抽查一次。
const cases = [
  ['工作区内绝对路径收敛为相对', 's1', 'C:\\ws', 'C:\\ws\\a.md', 'a.md'],
  ['工作区内子目录', 's1', 'C:\\ws', 'C:\\ws\\sub\\b.txt', 'sub/b.txt'],
  ['工作区外的绝对路径原样保留', 's1', 'C:\\ws', 'C:\\other\\c.html', 'C:/other/c.html'],
  ['无工作区根时保留绝对路径', 's1', void 0, 'C:\\other\\d.html', 'C:/other/d.html'],
  ['盘符冒号不被编码', 's1', void 0, 'C:\\x\\e.png', 'C:/x/e.png'],
  ['中文与空格按段编码后能还原', 's1', 'C:\\ws', 'C:\\ws\\中文 文件.md', '中文 文件.md'],
  ['正斜杠与反斜杠等价', 's1', 'C:\\ws', 'C:/ws/f.md', 'f.md'],
  ['cwd 末尾带斜杠也能收敛', 's1', 'C:\\ws\\', 'C:\\ws\\g.md', 'g.md'],
]

for (const [label, sid, cwd, target, expect] of cases) {
  const addr = probe0.fileResourceAddress(sid, cwd, target)
  if (parseFileAddress === null) {
    ok(label + '（形状）', addr.startsWith('dsh-resource://file/session/' + sid + '/'), addr)
    continue
  }
  const parsed = parseFileAddress(addr)
  const got = parsed === void 0 ? '(解析失败)' : parsed.path
  ok(label, got === expect, 'addr=' + addr + '  got=' + got + '  want=' + expect)
}

if (parseFileAddress !== null) {
  const p = parseFileAddress(probe0.fileResourceAddress('s1', 'C:\\ws', 'C:\\ws\\中文 文件.md'))
  ok('地址一律落在 session 作用域', p !== void 0 && p.scope === 'session')
  ok('会话 id 可无损还原', p !== void 0 && p.sessionId === 's1', p && p.sessionId)
}

{
  // 只验"能还原"不够：盘符写成 %3A 解码后照样正确，但 sidebarRight 用地址串
  // 做 tab 去重，同一文件会开出两个 tab。必须与官方 encodeSegment 逐字一致。
  const addr = probe0.fileResourceAddress('s1', void 0, 'C:\\x\\e.png')
  ok('盘符冒号保持字面量（与官方 encodeSegment 一致）',
    addr.indexOf('C:') >= 0 && addr.indexOf('%3A') < 0, addr)
  ok('地址前缀与官方 FILE_ADDRESS_PREFIX 一致',
    addr.startsWith('dsh-resource://file/session/'), addr)
  if (parseFileAddress !== null) {
    const manual = parseFileAddress('dsh-resource://file/session/s1/C:/x/e.png')
    ok('手写同形地址与构造地址解析结果一致',
      manual !== void 0 && manual.path === 'C:/x/e.png', JSON.stringify(manual))
  }
}

// ============ 2. 分支选择（真实 openRefTarget，桩只提供宿主能力）============
function makeCtx(opts = {}) {
  const calls = { sidebar: [], system: [] }
  const ctx = {
    get(name) {
      if (name === 'sidebarRight') {
        if (opts.sidebar === false) return void 0
        return { openResource(addr) { calls.sidebar.push(addr); if (opts.throwOnOpen === true) throw new Error('boom') } }
      }
      if (name === 'sessions') {
        return { list: { getSnapshot: () => ({ byId: { s1: { cwd: opts.cwd === void 0 ? 'C:\\ws' : opts.cwd } } }) } }
      }
      if (name === 'remote.session') {
        return { openWorkspacePath: async (req) => { calls.system.push(req); return { ok: true } } }
      }
      return void 0
    },
  }
  return { calls, ctx }
}

/** 装一个干净的探针：会话 id / 宿主上下文按需注入。 */
function scene(opts = {}) {
  const probe = loadProbe()
  const env = makeCtx(opts)
  probe.setChatCtx(env.ctx)
  probe.setChatSessionId(opts.chatSid === void 0 ? 's1' : opts.chatSid)
  probe.bridge.sessionId = opts.bridgeSid === void 0 ? '' : opts.bridgeSid
  return { probe, calls: env.calls, cleanup: () => { try { probe.clearPendingOpenForTest() } catch (e) { /* 忽略 */ } } }
}

{
  const s = scene({})
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('auto + 侧边栏可用 → 走侧边栏',
    s.calls.sidebar.length === 1 && s.calls.system.length === 0,
    'sidebar=' + s.calls.sidebar.length + ' system=' + s.calls.system.length)
  ok('交给侧边栏的是可解析的资源地址',
    parseFileAddress === null || (parseFileAddress(s.calls.sidebar[0]) || {}).path === 'a.md',
    s.calls.sidebar[0])
  s.cleanup()
}

{
  const s = scene({ sidebar: false })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  // 注意：真实实现首调用是 { path }（action 缺省即 open），失败才退化为 reveal。
  // 旧测试断言 action === 'open'，那其实是在断言它自己的桩回显，不是宿主契约。
  const first = s.calls.system[0] || {}
  ok('auto + 侧边栏不可用 → 退回系统程序（缺省 action 即 open）',
    s.calls.system.length === 1 && first.path === 'C:\\ws\\a.md'
      && (first.action === void 0 || first.action === 'open'),
    JSON.stringify(s.calls.system))
  s.cleanup()
}

{
  const s = scene({})
  s.probe.openRefTarget('C:\\ws\\dir', 'reveal')
  ok('reveal → 走文件管理器，不进侧边栏',
    s.calls.system.length === 1 && s.calls.system[0].action === 'reveal' && s.calls.sidebar.length === 0,
    JSON.stringify(s.calls))
  s.cleanup()
}

{
  const s = scene({})
  s.probe.openRefTarget('C:\\ws\\a.md', 'system')
  ok('system → 强制系统程序',
    s.calls.system.length === 1 && s.calls.sidebar.length === 0, JSON.stringify(s.calls))
  s.cleanup()
}

{
  // 聊天区渲染早于输入框挂载：bridge.sessionId 还没写入时靠 chatSessionId 兜底
  const s = scene({ bridgeSid: '', chatSid: 's1' })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('bridge 未就绪时用 chatSessionId 兜底 → 直接开侧边栏',
    s.calls.sidebar.length === 1 && s.probe.getPendingOpen() === null,
    JSON.stringify(s.calls))
  s.cleanup()
}

// ============ 3. 排队等待（真实状态机，0.29.4 用户要求）============
//
// 语义：侧边栏能力存在、只是会话 id 还没就绪 → 静默排队等，不提示、不回退系统程序。

{
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  const pending = s.probe.getPendingOpen()
  ok('无会话 id + 有侧边栏 → 进入排队，不提示也不回退',
    pending !== null && pending.path === 'C:\\ws\\a.md'
      && s.calls.sidebar.length === 0 && s.calls.system.length === 0,
    JSON.stringify({ pending, calls: s.calls }))
  s.cleanup()
}

{
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.openRefTarget('C:\\ws\\first.md', 'auto')
  s.probe.openRefTarget('C:\\ws\\second.md', 'auto')
  const pending = s.probe.getPendingOpen()
  ok('连点多张只保留最后一次（不刷屏侧边栏）',
    pending !== null && pending.path === 'C:\\ws\\second.md', JSON.stringify(pending))
  s.cleanup()
}

{
  // 会话就绪后补开：真实 flushPendingOpen 驱动真实 openPathInSidebar
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  s.probe.bridge.sessionId = 's1'
  const done = s.probe.flushPendingOpen()
  ok('会话就绪后 flush 补开成功', done === true && s.calls.sidebar.length === 1,
    JSON.stringify({ done, calls: s.calls }))
  ok('补开后队列清空', s.probe.getPendingOpen() === null)
  s.cleanup()
}

{
  // 会话仍未就绪：flush 应返回 false 且保留请求（等下一次唤醒）
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  const done = s.probe.flushPendingOpen()
  ok('会话仍未就绪时 flush 返回 false 且保留请求',
    done === false && s.probe.getPendingOpen() !== null && s.calls.sidebar.length === 0,
    JSON.stringify({ done, pending: s.probe.getPendingOpen() }))
  s.cleanup()
}

{
  // 侧边栏打开本身失败（openResource 抛错）：不能把请求丢掉，否则用户点了没反应
  const s = scene({ throwOnOpen: true })
  s.probe.setChatSessionId('')
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  s.probe.bridge.sessionId = 's1'
  const done = s.probe.flushPendingOpen()
  ok('侧边栏打开抛错时 flush 返回 false 且保留请求',
    done === false && s.probe.getPendingOpen() !== null,
    JSON.stringify({ done, pending: s.probe.getPendingOpen() }))
  s.cleanup()
}

{
  // 超过 8 秒静默放弃：不提示、不残留定时器
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  const pending = s.probe.getPendingOpen()
  pending.at = Date.now() - 9000
  const done = s.probe.flushPendingOpen()
  ok('超时后静默放弃（flush 返回 true、不打开、队列清空）',
    done === true && s.calls.sidebar.length === 0 && s.probe.getPendingOpen() === null,
    JSON.stringify({ done, calls: s.calls }))
  s.cleanup()
}

{
  // 订阅唤醒：会话就绪那一刻触发，而不是等 200ms 轮询
  const subs = []
  let unsubCalls = 0
  const s = scene({ bridgeSid: '', chatSid: '' })
  s.probe.bridge.shell = { state: { subscribe: (cb) => { subs.push(cb); return () => { unsubCalls += 1 } } } }
  s.probe.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('排队时优先订阅 shell.state', subs.length === 1, 'subs=' + subs.length)
  s.probe.bridge.sessionId = 's1'
  if (subs.length === 1) subs[0]()
  ok('订阅回调触发后自动补开并清队列',
    s.calls.sidebar.length === 1 && s.probe.getPendingOpen() === null,
    JSON.stringify(s.calls))
  s.probe.clearPendingOpenForTest()
  ok('清理排队时释放订阅（不留监听器泄漏）', unsubCalls === 1, 'unsub=' + unsubCalls)
  s.probe.bridge.shell = null
}

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
