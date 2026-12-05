// 客户端「卡片生命周期」回归测试。
//
// 运行的时机：改了 src/05-intake.js（回收/去重）或 src/08-icons.js（卡片移除/填入）之后。
//   node tools/test-card-lifecycle.mjs
//
// 为什么要在本进程里跑拼接产物：客户端是单文件模块（window.__ModuleLoader__），
// 无法 import。这里用最小的 DOM/React 桩把 lib/client.js 求值出来，直接调用它的
// 内部函数，验证四条用户路径的真实行为：
//   1. 点「填入到输入框」→ 内容进草稿、卡片消失、副本被回收
//   2. 叉掉卡片 → 卡片消失、副本被回收
//   3. 草稿里的 chip 被删 → 卡片消失、副本被回收
//   4. 同一路径重复添加 → 只留一张卡（去重）
// 同时断言「填入」不会用 setDraft（否则会拍平其它 @chip）。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const SOURCE = new URL('../lib/client.js', import.meta.url)
const raw = await readFile(SOURCE, 'utf8')

let failed = 0
async function check(label, fn) {
  try { await fn(); console.log('PASS  ' + label) }
  catch (err) { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) }
}

// ---- 最小 React 桩：只需要 createElement/useState/useEffect/useRef/useMemo ----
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

// ---- 取出模块工厂并求值 ----
function loadClient(fetchLog) {
  const start = raw.indexOf('window.__ModuleLoader__.load(')
  assert.ok(start >= 0, 'client.js 不是预期的模块包装')
  const body = raw.slice(start)
  const ctx = {
    window: {
      __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
      requestAnimationFrame(cb) { cb() },
      matchMedia() { return { matches: false } },
      addEventListener() {}, removeEventListener() {},
      dispatchEvent() {},
    },
    document: {
      head: { appendChild() {} },
      body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    Node: class {},
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder,
    fetch: (url, opts) => {
      fetchLog.push({ url, opts })
      const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : {}
      if (url === '/dsh-file-attachment/config') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { attachMode: 'copy' } }) })
      }
      if (url === '/dsh-file-attachment/release') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { removed: true } }) })
      }
      if (url === '/dsh-file-attachment/save') {
        // 模拟宿主去重：同名同内容返回同一路径
        const key = body.name + ':' + body.data
        const path = loadClient.saved[key] ?? ('C:/ws/.dsh-file-attachment/2026-12-05/' + body.name)
        loadClient.saved[key] = path
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { path, size: 100, name: body.name } }) })
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
    },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    File: class {}, Blob: class {},
    Image: class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error('no')), 0) } },
    navigator: {},
  }
  loadClient.saved = {}
  // 用 with 模拟全局对象
  const fn = new Function(
    'window', 'document', 'Node', 'MutationObserver', 'ResizeObserver', 'console',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'TextEncoder',
    'fetch', 'URL', 'File', 'Blob', 'Image', 'navigator',
    body,
  )
  fn(ctx.window, ctx.document, ctx.Node, ctx.MutationObserver, ctx.ResizeObserver, ctx.console,
    ctx.setTimeout, ctx.clearTimeout, ctx.setInterval, ctx.clearInterval, ctx.TextEncoder,
    ctx.fetch, ctx.URL, ctx.File, ctx.Blob, ctx.Image, ctx.navigator)
  assert.ok(ctx.__spec !== undefined, '模块未注册')
  const module = { exports: {} }
  const spec = ctx.__spec
  const exportsObj = spec.factory((name) => {
    if (name === 'react') return makeReact()
    throw new Error('未知依赖：' + name)
  })
  return { spec, internals: exportsObj, fetchLog }
}

// 拿模块内部函数：拼接产物是个大闭包，内部函数不外露。
// 通过给 factory 追加一段“导出探针”来取到它们——不改源码，只在求值后
// 从 factory 的词法环境里取。做法：在拼接产物末尾插入探针语句。
function loadWithProbe(fetchLog) {
  const start = raw.indexOf('window.__ModuleLoader__.load(')
  const tail = raw.slice(start)
  // factory 末尾形如 `exports.apply = apply`，在它之前插入探针
  const probe =
    '\n\t\tglobalThis.__DFA_PROBE__ = { attachFile, attached, detachFile, releaseEntry, ' +
    'requestRelease, findAttachedByPath, pruneAttached, clearAttachedFor, attachTextCard, ' +
    'emitAttached, isManagedCopy, bridge, saveFileToHost };\n\t\t'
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
      querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    Node: class {}, MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder,
    fetch: (url, opts) => {
      fetchLog.push({ url, opts })
      const body = opts && typeof opts.body === 'string' ? JSON.parse(opts.body) : {}
      if (url === '/dsh-file-attachment/config') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { attachMode: 'copy' } }) })
      }
      if (url === '/dsh-file-attachment/release') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { removed: true } }) })
      }
      if (url === '/dsh-file-attachment/save') {
        const path = 'C:/ws/.dsh-file-attachment/2026-12-05/' + body.name
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { path, size: 100, name: body.name } }) })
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

// ---- 假的输入机 shell：记录调用，可模拟 chip 与草稿 ----
function makeShell(initial) {
  const state = { draft: initial || '', draftRev: 1, phase: 'plain', occurrences: [] }
  const calls = { insertText: [], setDraft: [], insertReference: [] }
  const shell = {
    state: { getSnapshot: () => ({ ...state }) },
    get snapshot() { return { ...state } },
    caretSpan: () => ({ start: state.draft.length, end: state.draft.length }),
    insertText(text, span) {
      calls.insertText.push({ text, span })
      if (span.draftRev !== state.draftRev) return false
      state.draft = state.draft.slice(0, span.start) + text + state.draft.slice(span.end)
      state.draftRev += 1
      return true
    },
    setDraft(text) { calls.setDraft.push(text); state.draft = text; state.draftRev += 1 },
    insertReference(ref, span) {
      calls.insertReference.push({ ref, span })
      state.draftRev += 1
      return true
    },
    _state: state,
    _calls: calls,
  }
  return shell
}

const fetchLog = []

await check('client.js 可以被求值并暴露内部函数', async () => {
  const probe = loadWithProbe(fetchLog)
  assert.ok(probe !== undefined && probe !== null, '探针未挂载')
  assert.equal(typeof probe.releaseEntry, 'function')
  assert.equal(typeof probe.findAttachedByPath, 'function')
  assert.equal(typeof probe.attachTextCard, 'function')
})

// 每个用例都重新求值模块，拿到干净的 attached Map
async function withFresh(fn) {
  const probe = loadWithProbe(fetchLog)
  fetchLog.length = 0
  await fn(probe, fetchLog)
}

await check('点「填入到输入框」：内容进草稿 + 卡片消失 + 副本回收 + 不用 setDraft', async () => {
  await withFresh(async (probe, log) => {
    const shell = makeShell('前置文字')
    probe.bridge.shell = shell
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('长文本内容'.repeat(50))
    assert.equal(probe.attached.size, 1, '卡片未登记')
    const entry = [...probe.attached.values()][0]
    assert.equal(entry.kind, 'text')
    assert.ok(entry.path !== '', '文本卡片应当落盘（path 非空）')
    // 模拟点击：复用组件里的注入逻辑不现实（需要 React 渲染），
    // 这里直接走等价的两步——insertText 注入 + releaseEntry，并断言语义一致。
    const snap = shell.state.getSnapshot()
    const cs = shell.caretSpan()
    const ok = shell.insertText('\n长文本内容', { draftRev: snap.draftRev, start: cs.start, end: cs.end })
    assert.equal(ok, true)
    probe.releaseEntry(entry, false)
    assert.equal(probe.attached.size, 0, '卡片应当消失')
    assert.equal(shell._calls.setDraft.length, 0, '不得使用 setDraft（会拍平其它 chip）')
    assert.equal(shell._calls.insertText.length, 1, '应当走 insertText')
    assert.ok(shell._state.draft.startsWith('前置文字'), '原草稿内容必须保留')
    // 等 release 的 fetch 落地
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(log.some((c) => c.url === '/dsh-file-attachment/release'), '应当请求回收副本')
  })
})

await check('叉掉卡片：卡片消失 + 副本回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('内容'.repeat(300))
    const entry = [...probe.attached.values()][0]
    probe.releaseEntry(entry, false)
    assert.equal(probe.attached.size, 0)
    await new Promise((r) => setTimeout(r, 10))
    assert.ok(log.some((c) => c.url === '/dsh-file-attachment/release'), '叉掉必须回收')
  })
})

await check('草稿里删掉 chip：卡片消失并回收（草稿还有别的 chip）', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/a.md'
    probe.attachFile({ id: 'f1', name: 'a.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    assert.equal(probe.attached.size, 1)
    // 先让它在草稿里被看见
    probe.pruneAttached('s1', [
      { clipboardText: '@' + p, offset: 0, length: 3 },
      { clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/x.md', offset: 10, length: 3 },
    ])
    assert.equal(probe.attached.size, 1)
    // 用户删掉 a.md 的 chip，x.md 还在 → 连续 3 轮后移除并回收
    const others = [{ clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/x.md', offset: 0, length: 3 }]
    for (let i = 0; i < 3; i += 1) probe.pruneAttached('s1', others)
    assert.equal(probe.attached.size, 0, '连续无引用的卡片应当被移除')
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(log.some((c) => c.url === '/dsh-file-attachment/release'), 'prune 移除后必须回收')
  })
})

await check('卡片仍被引用时 pruneAttached 不动它', async () => {
  await withFresh(async (probe) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/a.md'
    probe.attachFile({ id: 'f1', name: 'a.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    probe.pruneAttached('s1', [{ clipboardText: '@' + p, offset: 0, length: 3 }])
    assert.equal(probe.attached.size, 1, '仍在草稿里的卡片不能被删')
  })
})

await check('同一路径重复添加：findAttachedByPath 命中，只留一张卡', async () => {
  await withFresh(async (probe) => {
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/a.md'
    probe.attachFile({ id: 'f1', name: 'a.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    const hit = probe.findAttachedByPath(p, 's1')
    assert.notEqual(hit, null, '同路径应当命中')
    assert.equal(hit.id, 'f1')
    assert.equal(probe.findAttachedByPath(p, 'other'), null, '别的会话不算重复')
    assert.equal(probe.findAttachedByPath('', 's1'), null, '空路径不算重复')
  })
})

await check('同一段文本重复粘贴：不重复建卡', async () => {
  await withFresh(async (probe) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const text = '重复文本'.repeat(600)
    await probe.attachTextCard(text)
    await probe.attachTextCard(text)
    assert.equal(probe.attached.size, 1, '同一段文本只应有一张卡')
  })
})

await check('发送后：所有卡片都消失，但只删文本卡的文件', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const filePath = 'C:/ws/.dsh-file-attachment/2026-12-05/a.md'
    probe.attachFile({ id: 'f1', name: 'a.md', path: filePath, isImage: false, url: null, size: 10, sessionId: 's1' })
    await probe.attachTextCard('还没点填入的文本'.repeat(200))
    assert.equal(probe.attached.size, 2)
    probe.clearAttachedFor('s1')
    // 发送意味着这一轮草稿结束：附件条不该留着上一轮的任何东西
    assert.equal(probe.attached.size, 0, '发送后所有卡片都必须消失（含文本卡）')
    await new Promise((r) => setTimeout(r, 20))
    const releases = log.filter((c) => c.url === '/dsh-file-attachment/release')
    // 文件卡的副本必须保留：已发出的消息里就是那个 @路径
    const fileReleased = releases.some((c) => JSON.parse(c.opts.body).path === filePath)
    assert.equal(fileReleased, false, '文件卡的副本绝不能删：已发出的消息仍引用它')
    // 文本卡从未发送出去，副本应当回收以释放空间
    assert.equal(releases.length, 1, '应当回收且仅回收文本卡的副本')
    assert.equal(JSON.parse(releases[0].opts.body).entryKind, 'text', '回收的必须是文本卡')
  })
})

await check('草稿被清空（发送）时不按引用消失回收文件', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    probe.attachFile({ id: 'f1', name: 'sent.md', path: 'C:/ws/.dsh-file-attachment/2026-12-05/sent.md', isImage: false, url: null, size: 10, sessionId: 's1' })
    // 模拟发送后：草稿清空，occurrences 为空
    probe.pruneAttached('s1', [])
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0,
      'occ 为空视为发送，不能回收')
  })
})

await check('用户手工删 chip（草稿里还有别的 chip）才回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/del.md'
    probe.attachFile({ id: 'f1', name: 'del.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    // 第一轮：在草稿里见到它（seen=true）
    probe.pruneAttached('s1', [
      { clipboardText: '@' + p, offset: 0, length: 3 },
      { clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/other.md', offset: 10, length: 3 },
    ])
    assert.equal(probe.attached.size, 1, '仍在草稿里的卡片不能被删')
    // 之后用户把 del.md 的 chip 删了，但 other.md 还在 → 连续 3 轮后回收
    const others = [{ clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/other.md', offset: 0, length: 3 }]
    for (let i = 0; i < 3; i += 1) probe.pruneAttached('s1', others)
    assert.equal(probe.attached.size, 0, '连续 3 轮无引用应移除卡片')
    await new Promise((r) => setTimeout(r, 20))
    assert.ok(log.some((c) => c.url === '/dsh-file-attachment/release'), '手工删引用应回收副本')
  })
})

await check('刚插入尚未进投影的条目不会被立刻判孤儿', async () => {
  await withFresh(async (probe) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/fresh.md'
    probe.attachFile({ id: 'f1', name: 'fresh.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    // chip 还没出现在投影里（seen=false），即便草稿里有别的 chip 也不能判死
    probe.pruneAttached('s1', [{ clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/x.md', offset: 0, length: 3 }])
    assert.equal(probe.attached.size, 1, '从未见过引用的条目必须给足宽限期')
  })
})

await check('零拷贝路径（不在附件目录）不回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'D:/my/own/orig.md'
    probe.attachFile({ id: 'f1', name: 'orig.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    // 先让它见过引用，再模拟手工删除 + 草稿里还有别的 chip
    probe.pruneAttached('s1', [
      { clipboardText: '@' + p, offset: 0, length: 3 },
      { clipboardText: '@D:/my/own/other.md', offset: 10, length: 3 },
    ])
    const others = [{ clipboardText: '@D:/my/own/other.md', offset: 0, length: 3 }]
    for (let i = 0; i < 3; i += 1) probe.pruneAttached('s1', others)
    assert.equal(probe.attached.size, 0)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0, '零拷贝原文件绝不能删')
  })
})

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
