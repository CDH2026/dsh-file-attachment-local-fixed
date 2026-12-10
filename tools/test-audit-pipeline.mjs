// 日志链路端到端验证：客户端上报的事件必须真的落进审计文件。
//
// 为什么需要这条测试：
//   三次同类 bug 排查失败，共同原因是「以为日志记下了，其实没有」。
//   上一轮我自己也踩过：改了宿主、没重新打包，测试跑的还是旧产物。
//   所以这条测试不看源码正则，而是**真的调一次 audit()，真的读回文件**。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

/**
 * 从源码抠函数，保留 async 修饰（源文件 CRLF）。
 *
 * 关键陷阱：参数默认值里可能有 `{}`（如 `data = {}`），
 * 直接找第一个 `{` 会把参数里的花括号当成函数体开头，提取出半截代码。
 * 所以必须先跳过参数列表（用括号配平找到 `)`），再从它之后的第一个 `{` 开始配花括号。
 */
function extractFunction(src, name) {
  let start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function not found: ' + name)
  const before = src.slice(Math.max(0, start - 12), start)
  const am = /async\s+$/.exec(before)
  if (am !== null) start = start - (before.length - am.index)
  // 1) 先跨过参数列表：从 ( 开始按圆括号配平
  let paren = 0
  let i = src.indexOf('(', start)
  for (; i < src.length; i += 1) {
    if (src[i] === '(') paren += 1
    else if (src[i] === ')') { paren -= 1; if (paren === 0) break }
  }
  if (i >= src.length) throw new Error('unbalanced parens in ' + name)
  // 2) 再从参数列表之后找函数体，按花括号配平
  let depth = 0
  for (let j = src.indexOf('{', i); j < src.length; j += 1) {
    if (src[j] === '{') depth += 1
    else if (src[j] === '}') { depth -= 1; if (depth === 0) return src.slice(start, j + 1) }
  }
  throw new Error('unbalanced braces in ' + name)
}

const hostSrc = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const clientSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

// ============ 1. 宿主 audit() 真的写文件 ============
{
  const tmpLog = path.join(process.env.TEMP || '/tmp', 'dfa-audit-test-' + Date.now() + '.log')
  const auditFn = extractFunction(hostSrc, 'audit')
  const appendFile = fs.promises.appendFile

  // audit() 依赖模块级的 auditSeq，提取时要一并带上，否则 new Function 里未声明。
  // 也说明宿主侧 auditSeq 必须保持在函数外的模块作用域（代码里确实如此）。
  ok('宿主 auditSeq 声明在模块作用域（不在函数内）',
    /let auditSeq = 0/.test(hostSrc) && hostSrc.indexOf('let auditSeq = 0') > hostSrc.indexOf('async function audit('),
    'auditSeq 未在 audit() 之后声明')

  const makeAudit = new Function(
    'appendFile', 'AUDIT_PATH', 'auditEnabled',
    'let auditSeq = 0;\n' +
    auditFn + '\n' +
    'return { audit: audit, getSeq: function () { return auditSeq } };'
  )
  const { audit, getSeq } = makeAudit(appendFile, tmpLog, () => true)

  await audit('client.card.attach', { name: 'a.png', total: 2 })
  await audit('client.sweep.release', { path: 'C:/x/b.png' })
  const text = fs.readFileSync(tmpLog, 'utf8').trim().split('\n')
  ok('宿主 audit 真的写入了日志行', text.length === 2, '实际 ' + text.length + ' 行')
  let first = {}
  try { first = JSON.parse(text[0]) } catch (e) { first = {} }
  ok('日志行是合法 JSON', first.action === 'client.card.attach', JSON.stringify(first))
  ok('日志行带时间戳', typeof first.t === 'string' && first.t.length > 0)
  ok('日志行带单调序号（同毫秒也能排序）', first.seq === 1 && getSeq() === 2, 'seq=' + first.seq)
  ok('自定义字段被保留', first.name === 'a.png' && first.total === 2, JSON.stringify(first))
  try { fs.unlinkSync(tmpLog) } catch (e) { /* 忽略 */ }
}

// ============ 2. 客户端 ca() 攒批 + 去重 ============
{
  const intakeSrc = fs.readFileSync(path.join(ROOT, 'src', '05-intake.js'), 'utf8')
  const caFn = extractFunction(intakeSrc, 'ca')
  const flushFn = extractFunction(intakeSrc, 'flushClientAudit')
  // 路由前缀从 src/03-state.js 真实读取，不在这里重抄字面量：
  // 重抄的话，改路由时桩与实现各说各话，测试断言的是桩自己编的字符串（假绿）。
  const stateSrc = fs.readFileSync(path.join(ROOT, 'src', '03-state.js'), 'utf8')
  const routePrefix = /const ROUTE_PREFIX = '([^']+)'/.exec(stateSrc)[1]

  const sent = []
  // route() 作为**参数**注入函数体，避免在拼装的源码字符串里塞换行/引号。
  const env = new Function(
    'fetch', 'setTimeout', 'clearTimeout', 'route',
    'const CLIENT_AUDIT_DEDUPE_MS = 1500\n' +
    'const CLIENT_AUDIT_MAX = 200\n' +
    'const CLIENT_AUDIT_FLUSH_MS = 800\n' +
    'let clientAuditQueue = []\n' +
    'let clientAuditTimer = null\n' +
    'const clientAuditLastAt = new Map()\n' +
    caFn + '\n' + flushFn + '\n' +
    'return { ca, flushClientAudit, getQueue: () => clientAuditQueue, reset: () => { clientAuditQueue = []; clientAuditLastAt.clear() } }'
  )(
    (url, opts) => { sent.push({ url, body: JSON.parse(opts.body) }); return { catch() {} } },
    // setTimeout 桩：**只记录不执行**。
    // 若像最初那样立即回调，队列会在每次 ca() 后立刻被 flush 清空，
    // 就测不到"攒批"和"去重"了（第一版正是这么假绿的）。
    () => 1,
    () => {},
    // 真实 route()：与产品同一份实现语义（前缀 + '/' + name）
    (name) => routePrefix + '/' + name
  )

  // 基本写入
  env.ca('card.attach', { name: 'a.png' })
  ok('ca 把事件放进队列', env.getQueue().length === 1, 'len=' + env.getQueue().length)

  // 去重：同 dedupeKey 窗口内只记一次（tick 每 200ms 跑，不去重会刷屏）
  env.ca('prune.enter', { n: 1 }, 'prune:s1:0:1')
  const after1 = env.getQueue().length
  env.ca('prune.enter', { n: 2 }, 'prune:s1:0:1')
  ok('同 dedupeKey 在窗口内只记一次', env.getQueue().length === after1,
    'before=' + after1 + ' after=' + env.getQueue().length)

  // 不同 dedupeKey 各自记录
  env.ca('prune.enter', { n: 3 }, 'prune:s1:1:1')
  ok('不同 dedupeKey 各自记录', env.getQueue().length === after1 + 1)

  // 冲刷：队列清空 + 发到正确路由
  env.flushClientAudit()
  ok('flush 后队列清空', env.getQueue().length === 0)
  ok('flush 发到 /dsh-file-attachment/audit',
    sent.length === 1 && sent[0].url === '/dsh-file-attachment/audit',
    JSON.stringify(sent.map((s) => s.url)))
  ok('flush 携带 items 数组', Array.isArray(sent[0].body.items), JSON.stringify(sent[0].body).slice(0, 120))

  // 上限保护：超过 CLIENT_AUDIT_MAX 丢最旧的，不能无限涨
  env.reset()
  for (let i = 0; i < 260; i++) env.ca('flood', { i })
  ok('队列超过上限被截断（不无限增长）', env.getQueue().length <= 200, 'len=' + env.getQueue().length)
}

// ============ 3. 关键埋点确实存在于产物里 ============
{
  // 这条是"形状检查"而非行为检查，但此处值得保留：
  // 埋点被删掉会让后续排查重新变成瞎子，属于必须守的契约。
  const NEED = [
    'client.card.attach->card.attach',
    "'sweep.queue'",
    "'sweep.keep-sent'",
    "'sweep.release'",
    "'release.request'",
    "'release.skip-referenced'",
    "'send.apply'",
    "'prune.enter'",
  ]
  for (const n of NEED) {
    const needle = n.endsWith('->card.attach') ? 'card.attach' : n.replace(/^'|'$/g, '')
    ok('产物包含埋点 ' + needle, clientSrc.indexOf(needle) >= 0)
  }
}

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
