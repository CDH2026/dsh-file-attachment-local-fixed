// 宿主「配置规范化 + 读取/写入兜底」契约测试。
//
// 运行时机：改了 lib/index.js 里 normalize* / readConfig / writeConfig 之后。
//   node tools/test-config-normalize.mjs
//
// 设计约定（沿用 test-host-dedupe）：
//   - 不直接 import 宿主模块（peer 依赖在插件目录内解析不到），而是从真实产物
//     lib/index.js 抽出被测函数在本进程求值；测的是随包发布的代码，不是复制品。
//   - 断言只绑行为与结果，不重抄实现里的默认值算法；默认值从产物 VLM_DEFAULTS 取。
//   - 不硬编码：路由名、默认阈值等需要对照实现的量，都从源码/常量读取，不在测试里另写一份。
import assert from 'node:assert/strict'
import { readFile, readdir, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SOURCE = new URL('../lib/index.js', import.meta.url)
const raw = await readFile(SOURCE, 'utf8')

// 按声明顺序抽取：单行常量按行截；函数按括号/花括号配平。
function extract(startsWith) {
  const start = raw.indexOf(startsWith)
  assert.ok(start >= 0, '未找到源码片段：' + startsWith)
  if (startsWith.startsWith('const ')) {
    const nl = raw.indexOf('\n', start)
    return raw.slice(start, nl)
  }
  let depth = 0, parens = 0, begun = false
  for (let i = start; i < raw.length; i += 1) {
    const c = raw[i]
    if (c === '(') parens += 1
    else if (c === ')') parens -= 1
    else if (c === '{' && parens <= 0) { depth += 1; begun = true }
    else if (c === '}' && parens <= 0) {
      depth -= 1
      if (begun && depth === 0) return raw.slice(start, i + 1)
    }
  }
  throw new Error('花括号未配平：' + startsWith)
}

const NEEDED = [
  'const BAD_CHARS',
  'function decodeBase64(',
  'function cleanName(',
  'function normalizeIconTheme(',
  'function normalizeAttachMode(',
  'function normalizePasteThreshold(',
  'function normalizeIconVariant(',
  'function normalizeBindings(',
  'function normalizeVlm(',
  'async function readConfig(',
  'async function writeConfig(',
]
const body = NEEDED.map(extract).join('\n')

// 从产物取真实默认 VLM 参数，避免测试另写一份默认值（假绿来源）。
const vlmMatch = /const VLM_DEFAULTS = (\{[\s\S]*?\})/.exec(raw)
const VLM_DEFAULTS = vlmMatch ? (0, eval)('(' + vlmMatch[1] + ')') : {
  baseURL: '', apiKey: '', model: '', thinkingType: 'disabled', timeout: 60,
}

let failed = 0
function check(label, fn) {
  return Promise.resolve().then(fn)
    .then(() => console.log('PASS  ' + label))
    .catch((err) => { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) })
}

// readConfig / writeConfig 依赖 CONFIG_PATH 与 audit 通道；这里注入可替换的路径与空 audit。
// writeConfig 的原子写需要 rename / unlink；readConfig 的损坏备份需要 writeFile。
const env = new Function(
  'CFG_PATH', 'VLM_DEFAULTS', 'audit', 'readFile', 'writeFile', 'rename', 'unlink', 'resetAuditFlag',
  'let CONFIG_PATH = CFG_PATH\n' +
  body + '\nreturn { normalizeIconTheme, normalizeAttachMode, normalizePasteThreshold, normalizeIconVariant, normalizeBindings, normalizeVlm, readConfig, writeConfig, cleanName, decodeBase64 }',
)

// 用临时目录承载配置文件，避免污染真实 ~/.dsh/file-attachment.json。
const work = await mkdtemp(join(tmpdir(), 'dfa-cfg-'))
const cfgPath = join(work, 'file-attachment.json')
const fsPromises = await import('node:fs/promises')
const api = env(
  cfgPath, VLM_DEFAULTS, async () => {},
  fsPromises.readFile, fsPromises.writeFile, fsPromises.rename, fsPromises.unlink,
  () => {},
)

// ---------- 文件名清洗 ----------
await check('cleanName 取最后一段并替换非法字符', () => {
  assert.equal(api.cleanName('a/b/c.txt'), 'c.txt')
  assert.equal(api.cleanName('D:\\x\\y.png'), 'y.png')
  const unsafe = api.cleanName('a:b*c?.txt')
  assert.ok(!/[/\\:*?"<>|]/.test(unsafe), '非法字符应被替换：' + unsafe)
})
await check('cleanName 空名回退 file', () => {
  assert.equal(api.cleanName(''), 'file')
  assert.equal(api.cleanName(null), 'file')
})

// ---------- base64 解码严格性 ----------
await check('decodeBase64 拒绝畸形 base64', () => {
  assert.equal(api.decodeBase64(''), undefined)
  assert.equal(api.decodeBase64('!!!'), undefined)
  assert.equal(api.decodeBase64('abc'), undefined) // 长度非 4 倍数
  const ok = api.decodeBase64(Buffer.from('hello').toString('base64'))
  assert.deepEqual(Buffer.from(ok).toString('utf8'), 'hello')
})

// ---------- 主题/模式/变体规范化 ----------
await check('iconTheme 空值回退默认 material', () => {
  assert.equal(api.normalizeIconTheme(''), 'material')
  assert.equal(api.normalizeIconTheme(undefined), 'material')
})
await check('attachMode 非 copy 一律 zero-copy', () => {
  assert.equal(api.normalizeAttachMode('copy'), 'copy')
  assert.equal(api.normalizeAttachMode('zero-copy'), 'zero-copy')
  assert.equal(api.normalizeAttachMode('weird'), 'zero-copy')
})
await check('iconVariant 仅 light/highContrast 合法，其余回 default', () => {
  assert.equal(api.normalizeIconVariant('light'), 'light')
  assert.equal(api.normalizeIconVariant('highContrast'), 'highContrast')
  assert.equal(api.normalizeIconVariant('x'), 'default')
  assert.equal(api.normalizeIconVariant(''), 'default')
})

// ---------- 粘贴阈值：0 是合法值，不能被 || 改回默认 ----------
await check('pasteTextThreshold 显式 0 保留为 0（不回退默认）', () => {
  assert.equal(api.normalizePasteThreshold(0), 0)
  assert.equal(api.normalizePasteThreshold('0'), 0)
})
await check('pasteTextThreshold 非法值回退默认，有限值夹上限', () => {
  const d = api.normalizePasteThreshold(undefined)
  assert.ok(typeof d === 'number' && d > 0, '缺省应是正数默认值，got=' + d)
  assert.equal(api.normalizePasteThreshold(Number.NaN), d)
  assert.equal(api.normalizePasteThreshold(-5), d)
  // 极大值被夹到上限，不允许无限大
  assert.ok(api.normalizePasteThreshold(10 ** 12) < 10 ** 12)
})

// ---------- 绑定规范化：键小写、去前导点、非法条目丢弃 ----------
await check('bindings 规范化：ext 去前导点、键小写，非字符串值丢弃', () => {
  const out = api.normalizeBindings({ ext: { '.PNG': 'vscode', TXT: 'x' }, name: { 'A.md': 'y' } })
  assert.equal(out.ext.png, 'vscode')
  assert.equal(out.ext.txt, 'x')
  assert.equal(out.name['a.md'], 'y')
})
await check('bindings 非对象/数组回退空表', () => {
  assert.deepEqual(api.normalizeBindings(null), { ext: {}, name: {} })
  assert.deepEqual(api.normalizeBindings([]), { ext: {}, name: {} })
})

// ---------- VLM 规范化：空串回默认，超时夹 1~600 ----------
await check('vlm 空字符串回退默认，缺省取 VLM_DEFAULTS', () => {
  const v = api.normalizeVlm({})
  assert.equal(v.baseURL, VLM_DEFAULTS.baseURL)
  assert.equal(v.model, VLM_DEFAULTS.model)
  assert.equal(v.thinkingType, VLM_DEFAULTS.thinkingType)
  assert.equal(v.timeout, VLM_DEFAULTS.timeout)
})
await check('vlm 超时非法回默认，合法值保留', () => {
  assert.equal(api.normalizeVlm({ timeout: 0 }).timeout, VLM_DEFAULTS.timeout)
  assert.equal(api.normalizeVlm({ timeout: 9999 }).timeout, VLM_DEFAULTS.timeout)
  assert.equal(api.normalizeVlm({ timeout: 30 }).timeout, 30)
})

// ---------- readConfig：文件缺失/损坏回退默认，不抛错 ----------
await check('readConfig 配置文件缺失时回退默认且不抛错', async () => {
  const cfg = await api.readConfig()
  assert.equal(cfg.auditLog, false)
  assert.ok(typeof cfg.pasteTextThreshold === 'number')
  assert.ok(cfg.bindings && typeof cfg.bindings === 'object')
})
await check('readConfig 损坏 JSON 回退默认', async () => {
  await writeFile(cfgPath, '{ not json', 'utf8')
  const cfg = await api.readConfig()
  assert.equal(cfg.iconTheme, 'material')
})
await check('writeConfig 全量规范化后落盘，读回一致', async () => {
  const saved = await api.writeConfig({
    iconTheme: '  ', attachMode: 'copy', pasteTextThreshold: 0,
    vlm: { timeout: 45 },
  })
  assert.equal(saved.attachMode, 'copy')
  assert.equal(saved.pasteTextThreshold, 0)
  // 落盘文件必须是合法 JSON 且含规范化结果
  const onDisk = JSON.parse(await readFile(cfgPath, 'utf8'))
  assert.equal(onDisk.attachMode, 'copy')
  assert.equal(onDisk.vlm.timeout, 45)
  // 再读一遍应与落盘一致
  const again = await api.readConfig()
  assert.deepEqual(again, saved)
})

// ---------- P2-4：原子写与损坏备份 ----------
await check('writeConfig 用 tmp + rename 原子写，不留下临时文件', async () => {
  // 关键：必须**观测写入过程**，不能只看结果。
  // 直写 writeFile 也能通过"目录里没有 .tmp 残留"——那种断言对非原子实现是假绿。
  // 这里用探针版 env：记录 writeFile 与 rename 的调用序列。
  const trace = []
  const probeEnv = new Function(
    'CFG_PATH', 'VLM_DEFAULTS', 'audit', 'readFile', 'writeFile', 'rename', 'unlink', 'resetAuditFlag',
    'let CONFIG_PATH = CFG_PATH\n' +
    body + '\nreturn { writeConfig }',
  )
  const probePath = join(work, 'probe.json')
  const apiProbe = probeEnv(
    probePath, VLM_DEFAULTS, async () => {},
    fsPromises.readFile,
    async (p, data, enc) => { trace.push(['writeFile', p]); return fsPromises.writeFile(p, data, enc) },
    async (from, to) => { trace.push(['rename', from, to]); return fsPromises.rename(from, to) },
    async (p) => { trace.push(['unlink', p]); return fsPromises.unlink(p) },
    () => {},
  )
  await apiProbe.writeConfig({ iconTheme: 'seti' })

  const writes = trace.filter((t) => t[0] === 'writeFile')
  const renames = trace.filter((t) => t[0] === 'rename')
  assert.equal(writes.length, 1, '应只写一次文件')
  assert.notEqual(writes[0][1], probePath, '必须先写临时文件，不能直接写正式文件')
  assert.ok(writes[0][1].includes('.tmp-'), '临时文件名应含 .tmp-，实际: ' + writes[0][1])
  assert.equal(renames.length, 1, '必须用 rename 落定')
  assert.equal(renames[0][1], writes[0][1], 'rename 的源应是刚写的临时文件')
  assert.equal(renames[0][2], probePath, 'rename 的目标应是正式文件')

  // 顺带确认正式文件内容正确、目录无残留
  const entries = await readdir(work)
  const leftovers = entries.filter((n) => n.includes('.tmp-'))
  assert.deepEqual(leftovers, [], '不应残留临时文件，实际: ' + leftovers.join(','))
  const onDisk = JSON.parse(await readFile(probePath, 'utf8'))
  assert.equal(onDisk.iconTheme, 'seti')
})

await check('writeConfig 写入失败时清掉临时文件且抛出', async () => {
  // 让 rename 失败：注入一个抛错的 rename 无法做到（env 已绑定），改用
  // 不可写的目标路径来触发失败 —— 直接把 CONFIG_PATH 指向一个目录名。
  const dirAsFile = join(work, 'a-directory')
  await mkdir(dirAsFile, { recursive: true })
  const env2 = new Function(
    'CFG_PATH', 'VLM_DEFAULTS', 'audit', 'readFile', 'writeFile', 'rename', 'unlink', 'resetAuditFlag',
    'let CONFIG_PATH = CFG_PATH\n' +
    body + '\nreturn { writeConfig }',
  )
  const api2 = env2(
    dirAsFile, VLM_DEFAULTS, async () => {},
    fsPromises.readFile, fsPromises.writeFile, fsPromises.rename, fsPromises.unlink,
    () => {},
  )
  let threw = false
  try { await api2.writeConfig({ iconTheme: 'seti' }) } catch (err) { threw = true }
  assert.equal(threw, true, '写入失败应抛出，不能静默')
  const entries = await readdir(work)
  const leftovers = entries.filter((n) => n.startsWith('a-directory.tmp-'))
  assert.deepEqual(leftovers, [], '失败后不应残留临时文件')
})

await check('readConfig 遇到损坏 JSON 会把原文备份到 .corrupt', async () => {
  const corruptPath = cfgPath + '.corrupt'
  // 先清掉上一次可能留下的备份
  try { await fsPromises.unlink(corruptPath) } catch (err) { /* 本来就没有 */ }
  const broken = '{ "iconTheme": "seti", broken here'
  await writeFile(cfgPath, broken, 'utf8')
  await api.readConfig()
  const backedUp = await readFile(corruptPath, 'utf8')
  assert.equal(backedUp, broken, '备份必须是损坏原文，不是错误消息')
})

await check('readConfig 文件不存在时不产生 .corrupt 备份', async () => {
  const corruptPath = cfgPath + '.corrupt'
  try { await fsPromises.unlink(corruptPath) } catch (err) { /* 本来就没有 */ }
  try { await fsPromises.unlink(cfgPath) } catch (err) { /* 本来就没有 */ }
  const cfg = await api.readConfig()
  assert.equal(cfg.iconTheme, 'material')
  let exists = true
  try { await fsPromises.access(corruptPath) } catch (err) { exists = false }
  assert.equal(exists, false, 'ENOENT 是正常情况，不该写 .corrupt')
})

await rm(work, { recursive: true, force: true })
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
