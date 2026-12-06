// 引用体系边界回归测试（0.24.0，2026-12-06 精简重写）
//
// 覆盖用户明确要求的四条：
//   1. @ 引用来的文件也要有卡片
//   2. 「已失效」不能误判（相对路径 / 目录）
//   3. 会话、子智能体的 chip **绝不能**归本插件
//   4. 文件夹 chip 要预留，不能堵死
//
// 设计原则（2026-12-06 重写时定下）：
//   **只断言行为，不断言源码文本。**
//   旧版有 17 项形如 `/root:\s*currentWorkspaceRoot/.test(源码)` 的断言——
//   改个变量名就假红，把逻辑改坏却可能假绿，等于摆设。全部删掉，
//   换成"真调用一遍、看结果对不对"。
//
// 本文件分两层：
//   A. 纯函数层：scanRefTokens 直接求值（无副作用，够快）
//   B. 闭包层：把 lib/client.js 求值出来，用探针取内部函数真调用
//      真调用能覆盖到"源码正则"覆盖不到的东西——比如 referenced 卡
//      在真实 pruneAttached 流程里到底会不会被推进删除队列。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')
const SRC = path.join(ROOT, 'src')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

/** 从源码里抠出一个函数，保留 `async` 修饰（否则函数体里的 await 非法）。 */
function extractFunction(src, name) {
  let start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function not found: ' + name)
  // 往前看是否紧邻 `async `，是则把 async 一起带上（注意源文件是 CRLF）
  const before = src.slice(Math.max(0, start - 12), start)
  const am = /async\s+$/.exec(before)
  if (am !== null) start = start - (before.length - am.index)
  let depth = 0
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(start, i + 1) }
  }
  throw new Error('unbalanced braces in ' + name)
}

const chatSrc = fs.readFileSync(path.join(SRC, '09-chat-render.js'), 'utf8')

// ============================================================
// A. 纯函数层：引用分词
// ============================================================
const scanRefTokens = new Function(
  extractFunction(chatSrc, 'scanRefTokens') + '\nreturn scanRefTokens'
)()

// ---- A1. 会话 / 子智能体引用不归插件（要求 3）----
{
  const wire = '@[上一个会话](dsh-session:dsh-session://session/abc-123)'
  const t = scanRefTokens(wire)
  ok('会话引用判为 kind=session', t.length === 1 && t[0].kind === 'session', JSON.stringify(t))
  ok('会话引用不产生文件路径', t.length === 1 && t[0].path === '', JSON.stringify(t))

  const mixed = '看 @[子智能体A](dsh-session:dsh-session://session/x) 和 @C:/ws/a.md'
  const tokens = scanRefTokens(mixed)
  const sess = tokens.filter((x) => x.kind === 'session')
  const files = tokens.filter((x) => x.kind !== 'session')
  ok('混合文本：会话与文件各归各', sess.length === 1 && files.length === 1,
    JSON.stringify(tokens.map((x) => x.kind)))
  ok('混合文本：文件路径未被会话污染', files.length === 1 && files[0].path === 'C:/ws/a.md',
    files.length === 1 ? files[0].path : '(none)')
}

// ---- A2. 带空格的目录（官方开引号形态，要求 4）----
{
  // 官方 formatFileMention 对带空格目录返回 `@"C:/ws/my dir`（无收尾引号）
  const t = scanRefTokens('@"C:/ws/my dir')
  ok('开引号目录不截断', t.length === 1 && t[0].path === 'C:/ws/my dir',
    JSON.stringify(t.map((x) => x.path)))
  ok('开引号不残留引号字符', t.length === 1 && t[0].path.indexOf('"') < 0,
    t.length === 1 ? t[0].path : '')

  const t2 = scanRefTokens('@"C:/ws/my dir/')
  ok('开引号目录（带尾斜杠）判为 folder', t2.length === 1 && t2[0].kind === 'folder',
    JSON.stringify(t2.map((x) => x.kind)))

  const t3 = scanRefTokens('@"C:/ws/my file.md"')
  ok('闭合引号文件正常解析',
    t3.length === 1 && t3[0].path === 'C:/ws/my file.md' && t3[0].kind === 'file',
    JSON.stringify(t3))
}

// ---- A3. 文件夹识别（要求 4）----
{
  const t = scanRefTokens('看 @C:/ws/mydir/ 里的东西')
  ok('目录引用判为 folder', t.length === 1 && t[0].kind === 'folder', JSON.stringify(t))
  ok('目录路径保留尾斜杠', t.length === 1 && t[0].path === 'C:/ws/mydir/', JSON.stringify(t))
}

// ============================================================
// B. 闭包层：把真实产物求值出来
// ============================================================
const clientRaw = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

function makeReact() {
  return {
    createElement(type, props, ...children) { return { type, props, children } },
    Fragment: 'Fragment',
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
    useEffect() {},
    useRef(v) { return { current: v } },
    useMemo(fn) { return fn() },
  }
}

/**
 * 求值 lib/client.js 并取出内部函数。
 * 探针列表就是本测试真正要用到的那些——不多挂，避免耦合。
 */
function loadClientProbe(fetchLog) {
  const start = clientRaw.indexOf('window.__ModuleLoader__.load(')
  assert.ok(start >= 0, 'client.js 不是预期的模块包装')
  const tail = clientRaw.slice(start)
  const probe =
    '\n\t\tglobalThis.__DFA_PROBE__ = { attached, attachFile, attachReferencedPath, detachFile, ' +
    'requestRelease, findAttachedByPath, pruneAttached, queueSweep, syncReferencedCards, ' +
    'isManagedCopy, emitAttached, bridge, refBasename, scanRefTokens, probeMissingRefs, ' +
    'runPendingSweep, probedAt, pendingProbeReset };\n\t\t'
  const marker = '\n\t\texports.apply = apply'
  const idx = tail.lastIndexOf(marker)
  assert.ok(idx > 0, '未找到 factory 的 exports.apply 语句')
  const patched = tail.slice(0, idx) + probe + tail.slice(idx)

  const ctx = {
    window: {
      __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
      requestAnimationFrame(cb) { cb() },
      matchMedia() { return { matches: false } },
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      __DSH_HOST_PATHS__: undefined,
    },
    document: {
      head: { appendChild() {} },
      body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    Node: class {}, MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder,
    fetch: (url, opts) => {
      fetchLog.push({ url, opts })
      let body = {}
      try { if (opts && typeof opts.body === 'string') body = JSON.parse(opts.body) } catch (e) { body = {} }
      if (url === '/dsh-file-attachment/config') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { attachMode: 'copy' } }) })
      }
      if (url === '/dsh-file-attachment/release') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { removed: true } }) })
      }
      if (url === '/dsh-file-attachment/stat') {
        // 全部当作存在；本测试只关心"请求发了什么"，不关心探测结果
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { present: (body.paths || []), missing: [] } }) })
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
    },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    File: class {}, Blob: class {},
    Image: class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error('no')), 0) } },
    navigator: {},
  }
  const fn = new Function(
    'window', 'document', 'Node', 'MutationObserver', 'ResizeObserver', 'console',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'TextEncoder',
    'fetch', 'URL', 'File', 'Blob', 'Image', 'navigator', 'globalThis',
    patched,
  )
  fn(ctx.window, ctx.document, ctx.Node, ctx.MutationObserver, ctx.ResizeObserver, ctx.console,
    ctx.setTimeout, ctx.clearTimeout, ctx.setInterval, ctx.clearInterval, ctx.TextEncoder,
    ctx.fetch, ctx.URL, ctx.File, ctx.Blob, ctx.Image, ctx.navigator, globalThis)
  const spec = ctx.__spec
  spec.factory((name) => {
    if (name === 'react') return makeReact()
    throw new Error('未知依赖：' + name)
  })
  return globalThis.__DFA_PROBE__
}

const fetchLog = []
const pr = loadClientProbe(fetchLog)
ok('client.js 可求值并暴露被测内部函数', pr !== undefined && typeof pr.attachReferencedPath === 'function')

// ---- B1. @ 引用建卡（要求 1）----
{
  pr.attached.clear()
  const card = pr.attachReferencedPath('C:/ws/ref-a.md', 's1', 'ref-a.md')
  ok('普通 @文件 建出卡片', card !== null && pr.attached.size === 1, 'size=' + pr.attached.size)
  ok('卡片标记 referenced=true', card !== null && card.referenced === true)
  ok('卡片路径正确', card !== null && card.path === 'C:/ws/ref-a.md')

  // 重复引用同一路径 → 不重复建
  const again = pr.attachReferencedPath('C:/ws/ref-a.md', 's1', 'ref-a.md')
  ok('同路径不重复建卡', pr.attached.size === 1 && again === card, 'size=' + pr.attached.size)

  // 相对路径（官方 @ 真实插入的形态）
  pr.attachReferencedPath('HANDOFF.md', 's1', 'HANDOFF.md')
  ok('相对路径也能建卡', pr.attached.size === 2, 'size=' + pr.attached.size)
}

// ---- B2. referenced 卡永不触发删文件（要求 1 的安全底线）----
// 这是本文件最重要的一组：三道闸门每一道单独都该拦住。
{
  const isAttachmentCopy = (p) => p.indexOf('.dsh-file-attachment') >= 0

  // 闸门①：requestRelease 拒绝删除 referenced 条目。
  //
  // **诚实说明**：这一道在真实调用路径上被 `refs > 0` 短路遮住了
  // （卡片还在表里时 refs 必然 > 0，函数在那里就返回了），
  // 所以它是**冗余防御**，删掉它也测不出行为差异。
  // 保留它的理由：requestRelease 是导出给多处调用的底层函数，
  // 未来若有调用方在摘卡之后才调用它，这层就是最后一道保险。
  // 但测试不能假装它被"验证到"了——这里只断言最终效果。
  pr.attached.clear()
  const pooled = 'C:/ws/.dsh-file-attachment/2026-12-05/guard.md'
  ok('前置：该路径确实会被 isManagedCopy 认可', pr.isManagedCopy(pooled) === true)

  pr.attachReferencedPath(pooled, 's1', 'guard.md')
  fetchLog.length = 0
  pr.requestRelease(pooled, 'test-guard-1')
  const releaseCalls = fetchLog.filter((f) => f.url === '/dsh-file-attachment/release')
  ok('闸门①：referenced 卡阻止 release 请求（效果）', releaseCalls.length === 0,
    '发出了 ' + releaseCalls.length + ' 次 release')

  // 反证：非 referenced 且 refs=0 → 必须真的发出 release
  pr.attached.clear()
  pr.attachFile({ id: 'faG1', name: 'guard.md', path: pooled, sessionId: 's1', status: 'ready' })
  pr.detachFile('faG1')
  fetchLog.length = 0
  pr.requestRelease(pooled, 'test-guard-1-reverse')
  const revCalls = fetchLog.filter((f) => f.url === '/dsh-file-attachment/release')
  ok('反证：非 referenced 且 refs=0 → 真的发出 release', revCalls.length === 1,
    '发出了 ' + revCalls.length + ' 次 release')

  // 闸门②：pruneAttached 只摘卡、不进 doomed
  pr.attached.clear()
  pr.attachReferencedPath(pooled, 's1', 'guard.md')
  const entry = [...pr.attached.values()][0]
  entry.seen = true
  entry.missSince = Date.now() - 10000 // 早已超时，判定条件全部满足
  fetchLog.length = 0
  // 草稿里还有别的引用（occ 非空），否则 pruneAttached 会在 occ.length===0 处直接返回
  pr.pruneAttached('s1', [{ clipboardText: '@C:/ws/other.md' }], false)
  const released = fetchLog.filter((f) => f.url === '/dsh-file-attachment/release')
  ok('闸门②：pruneAttached 摘卡但不删文件',
    pr.findAttachedByPath(pooled, 's1') === null && released.length === 0,
    '卡片已摘=' + (pr.findAttachedByPath(pooled, 's1') === null) + ' release=' + released.length)

  // 闸门③：queueSweep 不把 referenced 放进待清扫队列。
  //
  // 关键：必须先让 refs 归零，否则 requestRelease 会在 refs>0 处短路，
  // queueSweep 的过滤根本没被验证到——拆掉它也照样"不删"。
  // 所以这里先摘卡（attached 里没有该路径），再让队列里出现一条 referenced 条目。
  pr.attached.clear()
  fetchLog.length = 0
  pr.queueSweep('s1', [{ path: pooled, referenced: true, sessionId: 's1', name: 'guard.md' }])
  pr.runPendingSweep(false) // false = 不等确认期，立即执行
  const sweepReleased = fetchLog.filter((f) => f.url === '/dsh-file-attachment/release')
  ok('闸门③：清扫队列跳过 referenced，不删文件', sweepReleased.length === 0,
    '发出了 ' + sweepReleased.length + ' 次 release')

  // 反证：同样的流程换成**非** referenced 条目，必须真的被回收。
  // 没有这一条，闸门③的"通过"可能只是因为整条链路根本没跑起来。
  pr.attached.clear()
  fetchLog.length = 0
  pr.queueSweep('s1', [{ path: pooled, referenced: false, sessionId: 's1', name: 'own.md' }])
  pr.runPendingSweep(false)
  const ownReleased = fetchLog.filter((f) => f.url === '/dsh-file-attachment/release')
  ok('反证：非 referenced 条目走同一流程会被回收', ownReleased.length === 1,
    '发出了 ' + ownReleased.length + ' 次 release')
}

// ---- B3. syncReferencedCards 筛选（要求 1 / 3）----
{
  pr.attached.clear()
  // 普通文件 → 建卡
  pr.syncReferencedCards('s1', [{ ref: '@C:/ws/x.md', clipboardText: '@C:/ws/x.md' }])
  ok('sync：普通文件建卡', pr.attached.size === 1, 'size=' + pr.attached.size)

  // 会话引用 → 不建卡（要求 3）
  pr.syncReferencedCards('s1', [
    { ref: '@[对话A](dsh-session:dsh-session://session/z)', appearance: 'session' },
  ])
  ok('sync：会话引用不建卡', pr.attached.size === 1, 'size=' + pr.attached.size)

  // 即便 appearance 缺失，wire 形态本身也不该建卡
  pr.syncReferencedCards('s1', [
    { ref: '@[对话B](dsh-session:dsh-session://session/y)' },
  ])
  ok('sync：无 appearance 的会话引用也不建卡', pr.attached.size === 1, 'size=' + pr.attached.size)

  // URL 不该被当成本机路径
  pr.syncReferencedCards('s1', [{ ref: '@https://example.com/a.md' }])
  ok('sync：URL 不建卡', pr.attached.size === 1, 'size=' + pr.attached.size)

  // 文件夹引用也要建卡（要求 4：预留，不堵死）
  pr.syncReferencedCards('s1', [{ ref: '@C:/ws/somedir/' }])
  ok('sync：文件夹也建卡（预留不堵死）', pr.attached.size === 2, 'size=' + pr.attached.size)
}

// ---- B4. 失效探测携带工作区根（要求 2 的客户端一半）----
{
  pr.attached.clear()
  fetchLog.length = 0
  pr.bridge.sessionId = 's1'
  // 用相对路径触发探测：官方 @ 插入的就是相对路径，之前不带 root 必然误判 missing。
  //
  // 注意：这条验证的是"请求体里有没有 root"，不是 TTL 行为。
  // 上面已建过 HANDOFF.md 的卡，而建卡现在会**立即触发一次探测**并写入 probedAt，
  // 于是这里会被 TTL 当成"刚探过"跳过。先清掉 TTL 记录再测。
  pr.probedAt.clear()
  pr.pendingProbeReset()
  pr.probeMissingRefs(['HANDOFF.md'])
  const statCalls = fetchLog.filter((f) => f.url === '/dsh-file-attachment/stat')
  ok('探测真的发出了 stat 请求', statCalls.length === 1, '次数=' + statCalls.length)
  let sent = {}
  try { sent = JSON.parse(statCalls[0].opts.body) } catch (e) { sent = {} }
  ok('探测请求携带 root 字段', Object.prototype.hasOwnProperty.call(sent, 'root'),
    '请求体=' + JSON.stringify(sent))
  ok('探测请求里的 paths 正确', Array.isArray(sent.paths) && sent.paths[0] === 'HANDOFF.md',
    JSON.stringify(sent.paths))
}

// ---- B5. 宿主 checkReferencePaths：相对路径与目录（要求 2 的另一半）----
// 这一层之前完全没被测到：客户端只验"请求体带没带 root"，
// 宿主怎么解析那是另一回事。拆掉宿主的 root 解析或 isDirectory 都测不出来。
// 修法：把宿主函数抽出来，用真实临时目录跑。
{
  const hostSrc = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')
  const hostFn = extractFunction(hostSrc, 'checkReferencePaths')
  // 用 eval 求值：函数声明会落在当前作用域，再直接取用。
  // （AsyncFunction + return 对函数声明不生效，evaluate 更直接）
  const isAbsolute = path.isAbsolute
  const join = path.join
  const stat = fs.promises.stat
  const checkReferencePaths = eval('(function(){ ' + hostFn + '\n return checkReferencePaths })()')
  if (typeof checkReferencePaths !== 'function') {
    throw new Error('checkReferencePaths 提取失败，请检查 lib/index.js 是否仍以 async function 声明该函数')
  }

  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'dfa-stat-'))
  try {
    const sub = path.join(tmp, 'sub')
    fs.mkdirSync(sub, { recursive: true })
    fs.writeFileSync(path.join(tmp, 'a.md'), 'x')
    fs.writeFileSync(path.join(sub, 'b.txt'), 'y')

    // 相对路径必须按 baseRoot 解析（关键：不传 root 就会误判）
    const r1 = await checkReferencePaths(tmp, ['a.md', 'sub/b.txt', 'nope.md'])
    ok('宿主：相对路径按 root 解析为存在',
      r1.present.includes('a.md') && r1.present.includes('sub/b.txt'),
      JSON.stringify(r1))
    ok('宿主：真正不存在的仍判 missing', r1.missing.includes('nope.md'), JSON.stringify(r1.missing))

    // 目录是合法引用目标，必须算存在
    const r2 = await checkReferencePaths(tmp, ['sub'])
    ok('宿主：目录算存在（不是 missing）', r2.present.includes('sub'), JSON.stringify(r2))

    // 目录必须被**单独标出**：客户端据此拦截"把文件夹当文件上传"。
    // 现场：Ctrl+C 复制文件夹再粘贴 → 目录被当文件 → 0 字节孤儿 + .dfa-pending。
    ok('宿主：目录出现在 dirs 里', Array.isArray(r2.dirs) && r2.dirs.includes('sub'),
      'dirs=' + JSON.stringify(r2.dirs))
    ok('宿主：目录不进 sizes（没有大小语义）', r2.sizes['sub'] === void 0,
      JSON.stringify(r2.sizes))

    // 混合请求：文件进 sizes、目录进 dirs，两者不互相污染
    const rMix = await checkReferencePaths(tmp, ['a.md', 'sub'])
    ok('宿主：混合请求能区分文件与目录',
      rMix.sizes['a.md'] === 1 && rMix.dirs.includes('sub') && rMix.sizes['sub'] === void 0,
      'sizes=' + JSON.stringify(rMix.sizes) + ' dirs=' + JSON.stringify(rMix.dirs))

    // 绝对路径不受 root 影响
    const r3 = await checkReferencePaths(tmp, [path.join(tmp, 'a.md')])
    ok('宿主：绝对路径正常判存在', r3.present.length === 1, JSON.stringify(r3))

    // root 为空时退回原样解析：相对路径应当判 missing（这是"没传 root 就会误判"的证据）
    const r4 = await checkReferencePaths('', ['a.md'])
    ok('宿主：root 为空时相对路径判 missing（反证 root 确实起作用）',
      r4.missing.includes('a.md'), JSON.stringify(r4))

    // 大小回填：@ 引用建的卡片本来只拿到路径、不知道多大，
    // 宿主既然已经 stat 过，顺手把字节数带回去，客户端就不用再请求一次。
    const r5 = await checkReferencePaths(tmp, ['a.md', 'sub'])
    ok('宿主：文件带回字节数', r5.sizes['a.md'] === 1, JSON.stringify(r5.sizes))
    ok('宿主：目录不带字节数', r5.sizes['sub'] === void 0, JSON.stringify(r5.sizes))
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (e) { /* 忽略 */ }
  }
}

// ============================================================
// 目录识别：items 与 files 下标错位时仍要认出目录
// ============================================================
//
// 现场（2026-12-06 15:54）：Ctrl+C 复制三个文件夹再粘贴，
// 其中两个被当普通文件上传 → 0 字节占位 + .dfa-pending 孤儿。
// 根因假设：DataTransferItemList 里混入了非文件项，导致
// items[i] 与 files[i] 错位，webkitGetAsEntry() 拿到 null。
//
// 修法：先按**名字**把 items 里的目录项建索引，再按文件名匹配。
// 这里用一个"故意错位"的 items 来验证它不再依赖下标。
{
  const dropSrc = fs.readFileSync(path.join(ROOT, 'src', '06-image.js'), 'utf8')
  const expandFn = extractFunction(dropSrc, 'expandDroppedItems')

  // 造目录/文件型 entry
  function makeDirEntry(name, children) {
    return {
      name,
      isDirectory: true,
      isFile: false,
      createReader() {
        let done = false
        return {
          readEntries(cb) {
            if (done) { cb([]); return }
            done = true
            cb(children.map((c) => makeFileEntry(c.name, c.content)))
          },
        }
      },
    }
  }
  function makeFileEntry(name, content) {
    return {
      name,
      isDirectory: false,
      isFile: true,
      file(cb) { cb(new File([content], name)) },
    }
  }

  // 用最小等价实现替代真实的 flattenDirectory：
  // 本测试只关心"配对是否认得出目录"，不关心枚举细节，
  // 所以 stub 一下比把带递归的实现整体抠出来更可靠。
  function flattenStub(dirEntry, prefix, out) {
    const reader = dirEntry.createReader()
    return new Promise((resolve) => {
      reader.readEntries((entries) => {
        for (const en of entries) {
          if (en.isDirectory) { /* 本用例无嵌套 */ continue }
          out.push({ file: { _fake: true, name: en.name }, relPath: prefix + en.name })
        }
        resolve()
      })
    })
  }

  const expandReal = new Function(
    'File', 'flatImpl',
    'const DIR_FLATTEN_LIMIT = 500;\n' +
    expandFn.replace(/await flattenDirectory\(/g, 'await flatImpl(') +
    '\nreturn expandDroppedItems'
  )(File, flattenStub)

  // 场景：items 前面**插了一个 text/plain 项**，造成下标整体错位
  const dirEntry = makeDirEntry('2026-12-25', [{ name: 'extract-theme.js', content: 'x' }])
  const items = [
    { kind: 'string', type: 'text/plain' },                       // ← 错位源
    { kind: 'file', type: '', webkitGetAsEntry: () => dirEntry }, // 目录项
  ]
  const files = [
    new File([new Uint8Array(0)], '2026-12-25', { type: '' }),
  ]

  const out = await expandReal(items, files)
  ok('下标错位时仍能认出目录（不把目录当文件）',
    out.dirs === 1 && out.files.length === 0,
    'dirs=' + out.dirs + ' 当成文件的个数=' + out.files.length)
  ok('目录被正确平铺出内部文件',
    out.fromDirs.length === 1 && String(out.fromDirs[0].relPath).indexOf('extract-theme.js') >= 0,
    JSON.stringify(out.fromDirs.map((d) => d.relPath)))
}

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
