// 宿主半「落盘去重 + 引用计数回收」的回归测试。
//
// 运行的时机：改了 lib/index.js 里的 handleSave / handleRelease / indexKey 之后。
//   node tools/test-host-dedupe.mjs
//
// 注意：lib/index.js 会 import '@deepseek-ai/dsh-tools' 并读取 peer 依赖，
// 在插件目录内不一定能解析。因此本测试不直接 import 宿主模块，而是把
// 被测的两个函数连同其依赖从源码里抽出来在本进程内求值——保证测的是
// 真正随包发布的代码，而不是一份复制品。
//
// 覆盖点：
//   1. 同内容 + 同文件名 → 复用同一路径（不再产生 a-1.txt）
//   2. 同内容 + 不同文件名 → 各自落盘（basename 是 chip 的显示文本，不能合并）
//   3. 同文件名 + 不同内容 → 追加序号，不覆盖
//   4. 不同工作区根 → 不复用（避免 @路径 指向别的项目）
//   5. release 仍有 refs 时保留文件；refs=0 时删除并清索引
//   6. 索引指向的文件被手工删除后，再次保存能自愈
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'

const SOURCE = new URL('../lib/index.js', import.meta.url)

// 从宿主源码里抽出需要的常量与函数（按声明顺序拼接，避开 import/export）
const raw = await readFile(SOURCE, 'utf8')
const NEEDED = [
  'const ATTACHMENT_DIR',
  'const MAX_BYTES',
  'const BAD_CHARS',
  'function stamp(',
  'async function fileExists(',
  'async function realpathOrNull(',
  'function decodeBase64(',
  'function cleanName(',
  'const cancelledPaths',
  'function markCancelled(',
  'function isCancelled(',
  'const reserveChains',
  'const saveIndex',
  'function contentHash(',
  'function indexKey(',
  'function dropIndexForPath(',
  'async function sweepIndex(',
  'async function maybeSweepIndex(',
  'async function handleRelease(',
  'async function handleSave(',
  'const PENDING_SUFFIX',
  'function pendingMarkerOf(',
  'async function handleReserve(',
  'async function handleFill(',
  'async function handlePendingState(',
]

function extract(startsWith) {
  const start = raw.indexOf(startsWith)
  assert.ok(start >= 0, '未找到源码片段：' + startsWith)
  // 只有 `const x = ...` 这种单行常量按行截；函数（含 async）要按花括号配平。
  if (startsWith.startsWith('const ')) {
    const nl = raw.indexOf('\n', start)
    return raw.slice(start, nl)
  }
  let depth = 0
  let parens = 0
  let begun = false
  for (let i = start; i < raw.length; i++) {
    const c = raw[i]
    // 参数列表里的默认值可能含 {}（如 opts = {}），parens>0 时不计花括号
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

const body = NEEDED.map(extract).join('\n')
const fsPromises = await import('node:fs/promises')
const pathMod = await import('node:path')
const osMod = await import('node:os')
const factory = new Function(
  'createHash', 'access', 'mkdir', 'readFile', 'stat', 'unlink', 'writeFile', 'realpath',
  'join', 'resolve', 'sep', 'basename', 'audit',
  body + '\nreturn { handleSave, handleRelease, ATTACHMENT_DIR, saveIndex, handleReserve, handleFill, handlePendingState, sweepIndex, maybeSweepIndex }',
)
const api = factory(
  (await import('node:crypto')).createHash,
  fsPromises.access,
  fsPromises.mkdir,
  fsPromises.readFile,
  fsPromises.stat,
  fsPromises.unlink,
  fsPromises.writeFile,
  fsPromises.realpath,
  pathMod.join,
  pathMod.resolve,
  pathMod.sep,
  pathMod.basename,
  async () => {}, // audit: no-op
)

let failed = 0
function check(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { console.log('PASS  ' + label) })
    .catch((err) => { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) })
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64')
const roots = []
async function mkRoot() {
  const dir = await mkdtemp(join(tmpdir(), 'dfa-dedupe-'))
  roots.push(dir)
  return dir
}

const A = await mkRoot()
const B = await mkRoot()

await check('同内容 + 同文件名 → 复用同一路径', async () => {
  const r1 = await api.handleSave(A, { name: 'note.txt', data: b64('hello') })
  const r2 = await api.handleSave(A, { name: 'note.txt', data: b64('hello') })
  assert.equal(r1.deduped, false)
  assert.equal(r2.deduped, true)
  assert.equal(r1.path, r2.path)
  // 日期目录从**返回的路径**取，不在这里重抄实现里的日期算法：
  // stamp() 已从 UTC 改为本地时区（0.29.0），测试若继续写死 toISOString()
  // 就会在东八区跨零点时假红。只断言「落盘结果」，不绑定「怎么算日期」。
  const sub = dirname(r1.path)
  const files = await readdir(sub)
  assert.deepEqual(files, ['note.txt'], '不应产生 note-1.txt，实际：' + files.join(','))
})

await check('同内容 + 不同文件名 → 各自落盘', async () => {
  const r1 = await api.handleSave(A, { name: 'x.txt', data: b64('same-body') })
  const r2 = await api.handleSave(A, { name: 'y.txt', data: b64('same-body') })
  assert.notEqual(r1.path, r2.path, '不同文件名不能合并，否则 chip 显示名会错')
  assert.equal(r2.deduped, false)
})

await check('同文件名 + 不同内容 → 追加序号不覆盖', async () => {
  const r1 = await api.handleSave(A, { name: 'dup.txt', data: b64('v1') })
  const r2 = await api.handleSave(A, { name: 'dup.txt', data: b64('v2') })
  assert.notEqual(r1.path, r2.path)
  assert.ok(r2.path.endsWith('dup-1.txt'), '实际：' + r2.path)
  assert.equal(await readFile(r1.path, 'utf8'), 'v1')
  assert.equal(await readFile(r2.path, 'utf8'), 'v2')
})

await check('不同工作区根 → 不复用', async () => {
  const r1 = await api.handleSave(A, { name: 'cross.txt', data: b64('cross') })
  const r2 = await api.handleSave(B, { name: 'cross.txt', data: b64('cross') })
  assert.notEqual(r1.path, r2.path, '跨工作区复用会让 @路径 指向别的项目')
  assert.ok(r2.path.startsWith(B), '实际：' + r2.path)
})

await check('release 传 refs>0 → 保留原文件；refs=0 → 真删除', async () => {
  const r = await api.handleSave(A, { name: 'shared.txt', data: b64('shared') })
  const kept = await api.handleRelease(A, r.path, { refs: 1 })
  assert.equal(kept.removed, false)
  assert.equal(kept.retained, true)
  assert.equal(await readFile(r.path, 'utf8'), 'shared', 'refs>0 时文件必须原样保留')
  const gone = await api.handleRelease(A, r.path, { refs: 0 })
  assert.equal(gone.removed, true)
  // 真删除：文件从盘上消失，空间被释放（回收的存在理由）
  await assert.rejects(readFile(r.path, 'utf8'), 'refs=0 必须真删除')
})

await check('回收要释放空间：release 后目录里不再有该文件', async () => {
  const r = await api.handleSave(A, { name: 'space.txt', data: b64('占空间的内容') })
  const sub = dirname(r.path)
  assert.ok((await readdir(sub)).includes('space.txt'), '保存后应当存在')
  await api.handleRelease(A, r.path, { refs: 0 })
  const left = await readdir(sub)
  assert.ok(!left.includes('space.txt'), 'release 后必须真正腾出空间，实际残留：' + left.join(','))
  // 不允许出现「软删除」的 .trash 藏匿
  const all = await readdir(join(A, api.ATTACHMENT_DIR))
  assert.ok(!all.includes('.trash'), '不应有 .trash 回收区（软删除已撤销）')
})


await check('release 之后索引不再指向该路径（重新拖入会重新落盘）', async () => {
  const r = await api.handleSave(A, { name: 'reuse.txt', data: b64('reuse') })
  await api.handleRelease(A, r.path, { refs: 0 })
  const again = await api.handleSave(A, { name: 'reuse.txt', data: b64('reuse') })
  assert.equal(again.deduped, false, '旧索引必须被清掉，不能声称"已存在"')
  assert.equal(await readFile(again.path, 'utf8'), 'reuse', '内容必须重新写回')
  // 软删除腾空了原路径，重新落盘回到同一路径是期望行为（路径稳定、chip 不会跳）。
  // 旧副本仍在 .trash 里，两份内容都在。
  assert.equal(again.path, r.path, '原路径已腾空，应复用同一路径')
})

await check('索引文件被手工删除后再次保存能自愈', async () => {
  const r = await api.handleSave(A, { name: 'heal.txt', data: b64('heal') })
  await rm(r.path)
  const again = await api.handleSave(A, { name: 'heal.txt', data: b64('heal') })
  assert.equal(again.deduped, false)
  assert.equal(await readFile(again.path, 'utf8'), 'heal')
})

await check('release 拒绝附件目录之外的路径', async () => {
  const outside = join(A, 'secret.txt')
  await writeFile(outside, 'nope')
  const res = await api.handleRelease(A, outside, { refs: 0 })
  assert.equal(res.removed, false)
  assert.equal(await readFile(outside, 'utf8'), 'nope')
})

await check('reserve 立即返回路径 + 空文件 + pending 标记', async () => {
  const r = await api.handleReserve(A, { name: 'big.bin' })
  assert.ok(r.path !== '', '必须返回路径')
  assert.equal(r.pending, true)
  assert.equal((await readFile(r.path)).length, 0, '占位必须是空文件')
  const st = await api.handlePendingState(A, [r.path])
  assert.deepEqual(st.pending, [r.path], 'pending 标记必须存在')
})

await check('fill 写入内容并清除 pending 标记', async () => {
  const r = await api.handleReserve(A, { name: 'filled.bin' })
  const res = await api.handleFill(A, { path: r.path, data: b64('真实内容') })
  assert.equal(res.filled, true)
  assert.equal(await readFile(r.path, 'utf8'), '真实内容')
  const st = await api.handlePendingState(A, [r.path])
  assert.deepEqual(st.pending, [], 'fill 后 pending 必须清除')
})

await check('占位被回收后 fill 返回 cancelled，不写回孤儿', async () => {
  const r = await api.handleReserve(A, { name: 'gone.bin' })
  await api.handleRelease(A, r.path, { refs: 0 })
  const res = await api.handleFill(A, { path: r.path, data: b64('x') })
  assert.ok(res.cancelled === true || res.missing === true, '占位已被删时应返回 cancelled/missing 而不是抛错')
})

await check('reserve 同名并发不抢同一路径', async () => {
  const r1 = await api.handleReserve(A, { name: 'conc.bin' })
  const r2 = await api.handleReserve(A, { name: 'conc.bin' })
  assert.notEqual(r1.path, r2.path, '同名占位必须各自独立，否则两个上传互相覆盖')
})

await check('并行 reserve 12 个同名文件：路径必须两两不同（0.17.2 数据丢失事故）', async () => {
  // 事故现场：用户拖入 12 个文件，客户端并行发 12 个 reserve。
  // "检查存在 → 写入"不是原子的，导致多个请求抢到同一路径，
  // 客户端去重时把那个路径回收掉，真正在用的文件被删。
  const jobs = []
  for (let i = 0; i < 12; i += 1) jobs.push(api.handleReserve(A, { name: 'same.py' }))
  const results = await Promise.all(jobs)
  const paths = results.map((r) => r.path)
  const uniq = new Set(paths)
  assert.equal(uniq.size, 12, '12 个并发占位必须拿到 12 个不同路径，实际只有 ' + uniq.size + ' 个')
})

await check('并行 handleSave 同名不同内容：互不覆盖', async () => {
  const jobs = []
  for (let i = 0; i < 8; i += 1) jobs.push(api.handleSave(A, { name: 'race.txt', data: b64('content-' + i) }))
  const results = await Promise.all(jobs)
  const paths = results.map((r) => r.path)
  assert.equal(new Set(paths).size, 8, '8 个并发保存必须各自独立')
  // 每个文件内容都必须是自己那份，没有被覆盖
  for (let i = 0; i < results.length; i += 1) {
    const got = await readFile(results[i].path, 'utf8')
    assert.ok(got.startsWith('content-'), '内容必须是写入的那份，实际：' + got)
  }
})

await check('reserve 带指纹：同内容同名第二次直接复用（0.20.1 去重回归）', async () => {
  const content = b64('dedupe-by-hash')
  const h = createHash('sha256').update(Buffer.from('dedupe-by-hash')).digest('hex')
  const r1 = await api.handleReserve(A, { name: 'hash.txt', hash: h })
  assert.equal(r1.pending, true, '首次应新建占位')
  await api.handleFill(A, { path: r1.path, data: content })
  // 第二次：同一指纹同名
  const r2 = await api.handleReserve(A, { name: 'hash.txt', hash: h })
  assert.equal(r2.deduped, true, '同指纹同名应复用，不应产生 -1 副本')
  assert.equal(r2.path, r1.path, '必须返回同一路径')
  assert.equal(r2.pending, false, '复用时不需再 fill')
})

await check('reserve 无指纹时保持旧行为（不误判重复）', async () => {
  const r1 = await api.handleReserve(A, { name: 'nohash.txt' })
  const r2 = await api.handleReserve(A, { name: 'nohash.txt' })
  assert.notEqual(r1.path, r2.path, '没有指纹就无法去重，应各自独立')
})

await check('reserve 指纹命中但文件已被删 → 重新创建', async () => {
  const h = createHash('sha256').update(Buffer.from('gone')).digest('hex')
  const r1 = await api.handleReserve(A, { name: 'gone.txt', hash: h })
  await api.handleFill(A, { path: r1.path, data: b64('gone') })
  await api.handleRelease(A, r1.path, { refs: 0 })
  const r2 = await api.handleReserve(A, { name: 'gone.txt', hash: h })
  assert.equal(r2.deduped !== true, true, '文件没了就不能复用')
  assert.equal(r2.pending, true)
})

// ---------- P1-1：saveIndex 死条目清扫 ----------
await check('sweepIndex 清掉指向已不存在文件的条目', async () => {
  const h = createHash('sha256').update(Buffer.from('sweepme')).digest('hex')
  const r = await api.handleSave(A, { name: 'sweepme.txt', data: b64('sweepme') })
  // 确认索引里有这条
  const keyBefore = [...api.saveIndex.values()].filter((v) => v === r.path).length
  assert.equal(keyBefore, 1, '保存后索引应指向该路径')

  // 模拟用户在资源管理器里手工删掉文件（不走 release，索引不会自动清）
  await rm(r.path, { force: true })
  assert.equal(api.saveIndex.size > 0, true, '手工删除后索引条目仍在（这是要清的对象）')

  const removed = await api.sweepIndex()
  assert.ok(removed >= 1, '应清掉至少 1 条，实际: ' + removed)
  const stillThere = [...api.saveIndex.values()].filter((v) => v === r.path).length
  assert.equal(stillThere, 0, '死条目应被清掉')
})

await check('sweepIndex 保留仍然存在的文件条目', async () => {
  const h = createHash('sha256').update(Buffer.from('keepme')).digest('hex')
  const r = await api.handleSave(A, { name: 'keepme.txt', data: b64('keepme') })
  const before = api.saveIndex.size
  await api.sweepIndex()
  const after = api.saveIndex.size
  assert.equal(after, before, '文件还在，条目不该被清')
  const stillIndexed = [...api.saveIndex.values()].includes(r.path)
  assert.equal(stillIndexed, true)
})

await check('maybeSweepIndex 按间隔节流，不每次都扫', async () => {
  // 重置节流状态，确保第一次一定执行
  api.maybeSweepIndex.lastAt = 0
  const first = await api.maybeSweepIndex()
  assert.equal(typeof first, 'number', '第一次应执行并返回数字')
  const lastAfterFirst = api.maybeSweepIndex.lastAt
  assert.ok(lastAfterFirst > 0, '执行后应记录时间戳')

  // 紧接着再调一次：间隔没到，应直接返回 0 且不更新时间戳
  const second = await api.maybeSweepIndex()
  assert.equal(second, 0, '间隔未到应跳过')
  assert.equal(api.maybeSweepIndex.lastAt, lastAfterFirst, '跳过时不该更新时间戳')
})

// ---------- P0-2：删除边界的 realpath 归一 ----------
await check('realpath：正常文件（无链接）照旧删除', async () => {
  const r = await api.handleSave(A, { name: 'plain-del.txt', data: b64('plain-del') })
  const out = await api.handleRelease(A, r.path, { refs: 0 })
  assert.equal(out.removed, true, '正常文件应被删除')
})

await check('realpath：符号链接指向附件目录外 → 拒删', async () => {
  // 在附件目录里建一个 junction 指向工作区外的目录，再往里放一个普通文件，
  // 然后尝试用"附件目录内"的路径删它。
  // 注意：junction 在 Windows 上创建目录链接不需要管理员权限（文件符号链接才需要）。
  const outside = join(dirname(A), 'outside-dir')
  await mkdir(outside, { recursive: true })
  const victim = join(outside, 'victim.txt')
  await writeFile(victim, 'must survive', 'utf8')

  const attDir = join(A, api.ATTACHMENT_DIR)
  await mkdir(attDir, { recursive: true })
  const linkPath = join(attDir, 'escape-link')
  let linked = false
  try {
    await symlink(outside, linkPath, 'junction')
    linked = true
  } catch (err) {
    // 无权限创建链接时跳过（不能让测试因环境失败而假红）
    console.log('SKIP  符号链接需要权限，本环境跳过：' + (err && err.code))
  }
  if (!linked) return

  const escapedPath = join(linkPath, 'victim.txt')
  // 词法上它确实在附件目录内 —— 旧实现会放行
  const out = await api.handleRelease(A, escapedPath, { refs: 0 })
  assert.equal(out.removed, false, '指向目录外的链接必须拒删')
  assert.ok(/符号链接|realpath/.test(String(out.reason)), '拒绝原因应说明是链接问题，实际: ' + out.reason)
  // 目标文件必须还在
  const stillThere = await fsPromises.access(victim).then(() => true, () => false)
  assert.equal(stillThere, true, '目录外的目标文件绝不能被删')
})

await check('realpath：链接指向附件目录内 → 允许处理', async () => {
  const attDir = join(A, api.ATTACHMENT_DIR)
  const innerDir = join(attDir, 'inner-target')
  await mkdir(innerDir, { recursive: true })
  const innerFile = join(innerDir, 'inner.txt')
  await writeFile(innerFile, 'inner', 'utf8')
  const linkPath = join(attDir, 'inner-link')
  let linked = false
  try { await symlink(innerDir, linkPath, 'junction'); linked = true } catch (err) { /* 跳过 */ }
  if (!linked) { console.log('SKIP  符号链接需要权限，本环境跳过'); return }
  // 通过链接访问附件目录内的文件 → realpath 仍在 base 内，应放行
  const viaLink = join(linkPath, 'inner.txt')
  const out = await api.handleRelease(A, viaLink, { refs: 0 })
  assert.equal(out.removed, true, '目录内链接应放行，实际 reason: ' + out.reason)
})

await check('realpath：目标不存在时返回"文件已不存在"，不抛错', async () => {
  const attDir = join(A, api.ATTACHMENT_DIR)
  await mkdir(attDir, { recursive: true })
  const ghost = join(attDir, 'never-existed.txt')
  const out = await api.handleRelease(A, ghost, { refs: 0 })
  assert.equal(out.removed, false)
  assert.ok(/不存在/.test(String(out.reason)), '应说明文件不存在，实际: ' + out.reason)
})

for (const dir of roots) await rm(dir, { recursive: true, force: true })

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
