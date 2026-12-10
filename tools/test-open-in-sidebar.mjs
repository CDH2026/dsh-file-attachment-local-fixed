// 回归测试：chip / 文件卡点击 → dsh-resource 地址 → 侧边栏打开
//
// 为什么要有这套测试：0.22.x 把「点击」直接接到系统默认程序（openWorkspacePath），
// 结果点 .html 弹出外部 Edge。0.23.0 改成先走 ctx.sidebarRight.openResource(地址)，
// 而地址必须能被官方 parseFileAddress 正确还原成路径 —— 猜错一个编码细节就会
// 静默打开错文件或什么都不打开。
//
// 本测试做两件事：
//   1) 用 app.asar 里**真实的** parseFileAddress 校验我们构造的地址能还原原路径
//   2) 用打桩的 sidebarRight / remote.session 校验打开的分支选择正确
//
// 查找 app.asar 失败时跳过第一项（不让测试因为环境缺失而假红）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'src')
const ASAR = 'D:/dsh/resources/app.asar'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

// ---- 从源码抽出被测函数（与 test-host-dedupe.mjs 同一套做法：不 import 宿主包）----
const chatSrc = fs.readFileSync(path.join(SRC, '09-chat-render.js'), 'utf8')

function extractFunction(src, name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function not found: ' + name)
  let depth = 0
  let i = src.indexOf('{', start)
  const bodyStart = i
  for (; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced braces in ' + name + ' (bodyStart ' + bodyStart + ')')
}

// fileResourceAddress 是纯函数，单独求值即可
const fileResourceAddress = new Function(
  extractFunction(chatSrc, 'fileResourceAddress') + '\nreturn fileResourceAddress'
)()

// ---- 官方 parseFileAddress：从 app.asar 读真实实现 ----
function loadOfficialParser() {
  try {
    const b = fs.readFileSync(ASAR)
    const hdrSize = b.readUInt32LE(12)
    const head = b.slice(16, 16 + hdrSize).toString('utf8')
    const json = JSON.parse(head.slice(head.indexOf('{'), head.lastIndexOf('}') + 1))
    const dataStart = 16 + hdrSize
    // 找到含 parseFileAddress 定义的那个文件
    const rel = 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-files/lib/client.js'
    let node = json
    for (const seg of rel.split('/')) node = node.files[seg]
    if (node === void 0) return null
    const text = b.slice(dataStart + Number(node.offset), dataStart + Number(node.offset) + node.size).toString('utf8')
    const body = extractFunction(text, 'parseFileAddress')
    const prefixMatch = /const FILE_ADDRESS_PREFIX = "([^"]*)"/.exec(text)
    const prefix = prefixMatch === null ? 'dsh-resource://file/' : prefixMatch[1]
    return new Function('FILE_ADDRESS_PREFIX', body + '\nreturn parseFileAddress')(prefix)
  } catch (err) {
    return null
  }
}
const parseFileAddress = loadOfficialParser()

// ============ 1. 地址构造（对照官方解析器）============
//
// 每个用例只断言**随输入变化**的那一项（还原出的路径）。
// scope 恒为 session、sessionId 恒等于入参 —— 逐个用例重复断言
// 只是把 8 条用例膨胀成 24 条，不增加任何覆盖，收拢到末尾抽查一次。
const cases = [
  // [说明, sessionId, cwd, 目标路径, 期望还原出的路径]
  ['工作区内绝对路径收敛为相对',
    's1', 'C:\\ws', 'C:\\ws\\a.md', 'a.md'],
  ['工作区内子目录',
    's1', 'C:\\ws', 'C:\\ws\\sub\\b.txt', 'sub/b.txt'],
  ['工作区外的绝对路径原样保留',
    's1', 'C:\\ws', 'C:\\other\\c.html', 'C:/other/c.html'],
  ['无工作区根时保留绝对路径',
    's1', void 0, 'C:\\other\\d.html', 'C:/other/d.html'],
  ['盘符冒号不被编码',
    's1', void 0, 'C:\\x\\e.png', 'C:/x/e.png'],
  ['中文与空格按段编码后能还原',
    's1', 'C:\\ws', 'C:\\ws\\中文 文件.md', '中文 文件.md'],
  ['正斜杠与反斜杠等价',
    's1', 'C:\\ws', 'C:/ws/f.md', 'f.md'],
  ['cwd 末尾带斜杠也能收敛',
    's1', 'C:\\ws\\', 'C:\\ws\\g.md', 'g.md'],
]

for (const [label, sid, cwd, target, expect] of cases) {
  const addr = fileResourceAddress(sid, cwd, target)
  if (parseFileAddress === null) {
    // 没有官方实现就只做形状校验
    ok(label + '（形状）', addr.startsWith('dsh-resource://file/session/' + sid + '/'), addr)
    continue
  }
  const parsed = parseFileAddress(addr)
  const got = parsed === void 0 ? '(解析失败)' : parsed.path
  ok(label, got === expect, 'addr=' + addr + '  got=' + got + '  want=' + expect)
}

// scope 与 sessionId 对所有用例同构，抽覆盖最广的一例（中文+空格）验一次即可
if (parseFileAddress !== null) {
  const probe = parseFileAddress(fileResourceAddress('s1', 'C:\\ws', 'C:\\ws\\中文 文件.md'))
  ok('地址一律落在 session 作用域', probe !== void 0 && probe.scope === 'session')
  ok('会话 id 可无损还原', probe !== void 0 && probe.sessionId === 's1', probe && probe.sessionId)
}

// ============ 1b. 地址串必须与官方逐字一致 ============
// 只验「能还原」是不够的：encodeURIComponent 会把盘符冒号编码成 %3A，
// 解码后照样能还原出正确路径，功能上看不出问题。但 sidebarRight 用地址串
// 做 tab 去重，我们这边写成 C%3A、官方写成 C:，同一个文件就会开出两个 tab。
// 官方的 encodeSegment 明确保留冒号：`encodeURIComponent(s).replace(/%3A/gi, ":")`。
{
  const addr = fileResourceAddress('s1', void 0, 'C:\\x\\e.png')
  ok('盘符冒号保持字面量（与官方 encodeSegment 一致）', addr.indexOf('C:') >= 0 && addr.indexOf('%3A') < 0, addr)
  ok('地址前缀与官方 FILE_ADDRESS_PREFIX 一致', addr.startsWith('dsh-resource://file/session/'), addr)
}

// ============ 2. 分支选择（打桩）============
function makeEnv(opts) {
  const calls = { sidebar: [], system: [] }
  const ctx = {
    get(name) {
      if (name === 'sidebarRight') return opts.sidebar === false ? void 0 : {
        openResource(addr) { calls.sidebar.push(addr) },
      }
      if (name === 'sessions') return {
        list: { getSnapshot: () => ({ byId: { s1: { cwd: opts.cwd === void 0 ? 'C:\\ws' : opts.cwd } } }) },
      }
      if (name === 'remote.session') return {
        openWorkspacePath: async (req) => { calls.system.push(req); return { ok: true } },
      }
      return void 0
    },
  }
  return { calls, ctx }
}

// 把 openPathInSystem 打桩成记录器，再求值三个函数
function buildOpeners(env) {
  const fns = ['currentWorkspaceRoot', 'fileResourceAddress', 'resolveSidebarSessionId', 'openPathInSidebar', 'sidebarUnavailable', 'openRefTarget']
    .map((n) => extractFunction(chatSrc, n))
    .join('\n')
  return new Function(
    'chatCtxRef', 'chatSessionId', 'bridge', 'openPathInSystem', 'announce', 'queueOpen',
    'let chatCtxRefLocal = chatCtxRef\n' +
    fns.replace(/chatCtxRef/g, 'chatCtxRefLocal') + '\n' +
    'return { openRefTarget, openPathInSidebar, fileResourceAddress }'
  )(env.ctx, env.sid === void 0 ? 's1' : env.sid, { sessionId: env.bridgeSid === void 0 ? '' : env.bridgeSid },
    (p, action) => { env.calls.system.push({ path: p, action }) },
    () => {},
    (p) => { env.calls.queued = (env.calls.queued || []).concat(p) })
}

{
  const env = makeEnv({})
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('auto + 侧边栏可用 → 走侧边栏', env.calls.sidebar.length === 1 && env.calls.system.length === 0,
    'sidebar=' + env.calls.sidebar.length + ' system=' + env.calls.system.length)
}

{
  const env = makeEnv({ sidebar: false })
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('auto + 侧边栏不可用 → 退回系统程序', env.calls.system.length === 1 && env.calls.system[0].action === 'open',
    JSON.stringify(env.calls.system))
}

{
  const env = makeEnv({})
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\dir', 'reveal')
  ok('reveal → 走文件管理器，不进侧边栏', env.calls.system.length === 1 && env.calls.system[0].action === 'reveal'
    && env.calls.sidebar.length === 0, JSON.stringify(env.calls))
}

{
  const env = makeEnv({})
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\a.md', 'system')
  ok('system → 强制系统程序', env.calls.system.length === 1 && env.calls.sidebar.length === 0,
    JSON.stringify(env.calls))
}

{
  // 聊天区渲染早于输入框挂载：bridge.sessionId 为空时仍要能打开
  const env = makeEnv({})
  env.sid = 's1'
  env.bridgeSid = ''
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\a.md', 'auto')
  ok('bridge 未就绪时用 chatSessionId 兜底', env.calls.sidebar.length === 1, JSON.stringify(env.calls))
}

{
  // 两者都空 → 不能瞎构造地址，应退回系统
  const env = makeEnv({})
  env.sid = ''
  env.bridgeSid = ''
  const api = buildOpeners(env)
  api.openRefTarget('C:\\ws\\a.md', 'auto')
  // **0.29.4 行为变更（用户明确要求）**：侧边栏能力存在、只是会话还没就绪时，
  // 应当**排队等待**，既不提示失败、也不回退系统程序。
  // 旧断言（退回系统程序）描述的是被用户否掉的旧行为。
  ok('无会话 id → 进入排队等待（不提示、不回退系统程序）',
    env.calls.sidebar.length === 0 && env.calls.system.length === 0
      && Array.isArray(env.calls.queued) && env.calls.queued.length === 1,
    JSON.stringify(env.calls))
}

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }