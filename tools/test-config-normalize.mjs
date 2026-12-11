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
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
const env = new Function(
  'CFG_PATH', 'VLM_DEFAULTS', 'audit', 'readFile', 'writeFile', 'resetAuditFlag',
  'let CONFIG_PATH = CFG_PATH\n' +
  body + '\nreturn { normalizeIconTheme, normalizeAttachMode, normalizePasteThreshold, normalizeIconVariant, normalizeBindings, normalizeVlm, readConfig, writeConfig, cleanName, decodeBase64 }',
)

// 用临时目录承载配置文件，避免污染真实 ~/.dsh/file-attachment.json。
const work = await mkdtemp(join(tmpdir(), 'dfa-cfg-'))
const cfgPath = join(work, 'file-attachment.json')
const fsPromises = await import('node:fs/promises')
const api = env(cfgPath, VLM_DEFAULTS, async () => {}, fsPromises.readFile, fsPromises.writeFile, () => {})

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

await rm(work, { recursive: true, force: true })
console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
