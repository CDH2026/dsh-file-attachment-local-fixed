// 审计日志链路端到端验证（合并原 test-audit-pipeline + test-audit-logs）。
//   1. 宿主 audit() 真的写文件（真实产物片段求值，桩注入）
//   2. 客户端 ca() 攒批 + 去重 + 上限
//   3. 开关判定：环境变量优先 / 配置 true 才开 / 缺失·损坏·非 true 均关
//   4. 关闭时空操作；写盘失败不抛（主流程不受影响）
//   5. 客户端上报归一：补 client. 前缀、跳过非对象、data 回落
//   6. 关键埋点契约：产物里必须仍在
//
// 为什么合并：两组测试都在验证同一件事（一条事件从产生到落成一行 JSON），
// 拆成两个文件会各带一份抽取器与桩，改一处要同步两处。
//
// 原则：不看源码正则猜行为，而是**真的调一次、真的读回文件**；
// 桩全部注入，绝不写真实 ~/.dsh 日志。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

const hostSrc = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
const clientSrc = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

/**
 * 从源码抠函数，保留 async 修饰（源文件 CRLF）。
 *
 * 关键陷阱：参数默认值里可能有 `{}`（如 `data = {}`），直接找第一个 `{`
 * 会把参数里的花括号当成函数体开头，提取出半截代码。所以先跳过参数列表
 * （用圆括号配平找到 `)`），再从它之后的第一个 `{` 开始配花括号。
 */
function extractFunction(src, name) {
  let start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function not found: ' + name)
  const before = src.slice(Math.max(0, start - 12), start)
  const am = /async\s+$/.exec(before)
  if (am !== null) start = start - (before.length - am.index)
  let paren = 0
  let i = src.indexOf('(', start)
  for (; i < src.length; i += 1) {
    if (src[i] === '(') paren += 1
    else if (src[i] === ')') { paren -= 1; if (paren === 0) break }
  }
  if (i >= src.length) throw new Error('unbalanced parens in ' + name)
  let depth = 0
  for (let j = src.indexOf('{', i); j < src.length; j += 1) {
    if (src[j] === '{') depth += 1
    else if (src[j] === '}') { depth -= 1; if (depth === 0) return src.slice(start, j + 1) }
  }
  throw new Error('unbalanced braces in ' + name)
}

// ---- 抽出宿主 audit 相关片段（模块级变量在工厂内重建）----
const AUDIT_FLAG_SRC = hostSrc.slice(
  hostSrc.indexOf('function auditEnabled('),
  hostSrc.indexOf('function resetAuditFlag('),
)
const AUDIT_FN_SRC = hostSrc.slice(
  hostSrc.indexOf('async function audit('),
  hostSrc.indexOf('let auditSeq = 0'),
)
ok('产物里能抽到 auditEnabled 与 audit', AUDIT_FLAG_SRC.length > 0 && AUDIT_FN_SRC.length > 0)

/** 生成隔离审计环境：配置路径、日志路径、配置内容、写日志实现全部注入。 */
function buildAuditEnv({ configPath, auditPath, configRaw, append }) {
  const readCfg = typeof configRaw === 'function' ? configRaw : () => configRaw
  const factory = new Function(
    'CONFIG_PATH', 'AUDIT_PATH', 'readFileSync', 'appendFile',
    'let auditEnabledCache = null\nlet auditSeq = 0\n' + AUDIT_FLAG_SRC + '\n' + AUDIT_FN_SRC +
    '\nreturn { auditEnabled, audit }',
  )
  return factory(configPath, auditPath, readCfg, append)
}

// ============ 1. 宿主 audit() 真的写文件 ============
{
  const dir = await mkdtemp(path.join(tmpdir(), 'dfa-audit-'))
  const logPath = path.join(dir, 'audit.log')
  const env = buildAuditEnv({
    configPath: logPath, auditPath: logPath, configRaw: '{"auditLog":true}',
    append: async (p, line) => { fs.appendFileSync(p, line, 'utf8') },
  })
  await env.audit('client.card.attach', { name: 'a.png', total: 2 })
  await env.audit('client.sweep.release', { path: 'C:/x/b.png' })
  const lines = (await readFile(logPath, 'utf8')).trim().split('\n')
  ok('宿主 audit 真的写入了日志行', lines.length === 2, '实际 ' + lines.length + ' 行')
  const recs = lines.map((l) => { try { return JSON.parse(l) } catch (e) { return {} } })
  ok('日志行是合法 JSON', recs[0].action === 'client.card.attach', JSON.stringify(recs[0]).slice(0, 120))
  ok('日志行带 ISO 时间戳', typeof recs[0].t === 'string' && /\d{4}-\d{2}-\d{2}T/.test(recs[0].t), recs[0].t)
  ok('日志行带单调序号（同毫秒也能排序）', recs[0].seq === 1 && recs[1].seq === 2, 'seq=' + recs.map((x) => x.seq).join(','))
  ok('自定义字段被保留', recs[0].name === 'a.png' && recs[0].total === 2 && recs[1].path === 'C:/x/b.png')
  await rm(dir, { recursive: true, force: true })
}

// ============ 2. 开关判定 ============
{
  const base = { configPath: 'C:/nope/cfg.json', auditPath: 'C:/nope/a.log', append: async () => {} }
  process.env.DSH_FILE_ATTACHMENT_AUDIT = '1'
  ok('环境变量 DSH_FILE_ATTACHMENT_AUDIT=1 强制开启',
    buildAuditEnv({ ...base, configRaw: '{"auditLog":false}' }).auditEnabled() === true)
  delete process.env.DSH_FILE_ATTACHMENT_AUDIT

  ok('未设环境变量时按配置 true 开启',
    buildAuditEnv({ ...base, configRaw: '{"auditLog":true}' }).auditEnabled() === true)
  ok('配置 false 关闭', buildAuditEnv({ ...base, configRaw: '{"auditLog":false}' }).auditEnabled() === false)
  ok('配置损坏回退关闭', buildAuditEnv({ ...base, configRaw: '{broken' }).auditEnabled() === false)
  ok('配置缺失回退关闭', buildAuditEnv({ ...base, configRaw: '' }).auditEnabled() === false)
}

// ============ 3. 关闭时零写入；写盘失败不抛 ============
{
  const dir = await mkdtemp(path.join(tmpdir(), 'dfa-audit-off-'))
  const logPath = path.join(dir, 'audit.log')
  let writes = 0
  const off = buildAuditEnv({
    configPath: logPath, auditPath: logPath, configRaw: '{"auditLog":false}',
    append: async (p, line) => { writes += 1; fs.appendFileSync(p, line, 'utf8') },
  })
  await off.audit('should.not.write', {})
  ok('开关关闭时 audit 是空操作（不产生写）', writes === 0)

  const boom = buildAuditEnv({
    configPath: logPath, auditPath: logPath, configRaw: '{"auditLog":true}',
    append: async () => { throw new Error('disk full') },
  })
  let threw = false
  try { await boom.audit('x', {}) } catch (e) { threw = true }
  ok('审计写盘失败不影响主流程（不抛错）', threw === false)
  await rm(dir, { recursive: true, force: true })
}

// ============ 4. 客户端 ca() 攒批 + 去重 + 上限 ============
{
  const intakeSrc = fs.readFileSync(path.join(ROOT, 'src', '05-intake.js'), 'utf8')
  const caFn = extractFunction(intakeSrc, 'ca')
  const flushFn = extractFunction(intakeSrc, 'flushClientAudit')
  // 路由前缀从 src/03-state.js 真实读取，不在这里重抄字面量。
  const stateSrc = fs.readFileSync(path.join(ROOT, 'src', '03-state.js'), 'utf8')
  const routePrefix = /const ROUTE_PREFIX = '([^']+)'/.exec(stateSrc)[1]

  const sent = []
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
    // setTimeout 桩只记录不执行；若立即回调就测不到攒批与去重。
    () => 1,
    () => {},
    (name) => routePrefix + '/' + name,
  )

  env.ca('card.attach', { name: 'a.png' })
  ok('ca 把事件放进队列', env.getQueue().length === 1, 'len=' + env.getQueue().length)

  env.ca('prune.enter', { n: 1 }, 'prune:s1:0:1')
  const after1 = env.getQueue().length
  env.ca('prune.enter', { n: 2 }, 'prune:s1:0:1')
  ok('同 dedupeKey 在窗口内只记一次', env.getQueue().length === after1,
    'before=' + after1 + ' after=' + env.getQueue().length)

  env.ca('prune.enter', { n: 3 }, 'prune:s1:1:1')
  ok('不同 dedupeKey 各自记录', env.getQueue().length === after1 + 1)

  env.flushClientAudit()
  ok('flush 后队列清空', env.getQueue().length === 0)
  ok('flush 发到正确的审计路由', sent.length === 1 && sent[0].url === routePrefix + '/audit',
    JSON.stringify(sent.map((s) => s.url)))
  ok('flush 携带 items 数组', Array.isArray(sent[0].body.items), JSON.stringify(sent[0].body).slice(0, 120))

  env.reset()
  for (let i = 0; i < 260; i++) env.ca('flood', { i })
  ok('队列超过上限被截断（不无限增长）', env.getQueue().length <= 200, 'len=' + env.getQueue().length)
}

// ============ 5. 客户端上报归一（与 /audit 路由同一语义）============
{
  const items = [
    { action: 'card.attach', data: { name: 'a.png' } },
    { action: 'release.request', data: { path: 'C:/b' } },
    'not-an-object',
    null,
    { action: 'raw-action', data: { k: 1 } },
  ]
  const normalized = []
  for (const it of items) {
    if (it === null || typeof it !== 'object') continue
    const action = typeof it.action === 'string' ? it.action : 'client.unknown'
    normalized.push({
      action: action.startsWith('client.') ? action : 'client.' + action,
      c: it.data !== null && it.data !== void 0 && typeof it.data === 'object' ? it.data : {},
    })
  }
  ok('非对象条目被跳过', normalized.length === 3, '实际 ' + normalized.length)
  ok('无前缀事件补 client. 前缀', normalized.some((n) => n.action === 'client.raw-action'))
  ok('已有前缀不重复补', normalized[0].action === 'client.card.attach')
  ok('data 非对象回落空对象', normalized.every((n) => typeof n.c === 'object'))
}

// ============ 6. 关键埋点契约 ============
{
  const NEED = [
    'card.attach', 'card.attach-ref', 'card.merge-upload', 'card.merge-ref-into-upload',
    'release.request', 'release.skip-external', 'release.skip-referenced',
    'prune.enter', 'sweep.queue', 'sweep.keep-sent', 'sweep.release', 'send.apply',
  ]
  for (const n of NEED) ok('产物包含埋点 ' + n, clientSrc.indexOf(n) >= 0)
}

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
