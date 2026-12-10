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
    'replaceDraftRefWithText, appendTextBlockToDraft, emitAttached, isManagedCopy, bridge, saveFileToHost, runPendingSweep, queueSweep, markSentPath, sentPaths, getLastPruneSig: () => lastPruneSig, getClientAuditQueue: () => clientAuditQueue, resetAuditDedupe: () => { clientAuditLastAt.clear(); clientAuditQueue = [] } };\n\t\t'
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
        if (globalThis.__DFA_FAIL_SAVE__ === true) {
          return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'forced failure' }) })
        }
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
  const pr = globalThis.__DFA_PROBE__
  pr.testFailSave = (v) => { globalThis.__DFA_FAIL_SAVE__ = v === true }
  return pr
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
  // 每个用例都从干净状态开始：上个用例可能打开了落盘失败开关
  globalThis.__DFA_FAIL_SAVE__ = false
  const probe = loadWithProbe(fetchLog)
  fetchLog.length = 0
  await fn(probe, fetchLog)
}

await check('粘贴文本 = 普通文件卡：落盘 + 插 @path chip + 建卡', async () => {
  await withFresh(async (probe) => {
    const shell = makeShell('')
    probe.bridge.shell = shell
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('长文本内容'.repeat(50))
    assert.equal(probe.attached.size, 1, '卡片未登记')
    const entry = [...probe.attached.values()][0]
    assert.equal(entry.kind, 'text')
    assert.ok(entry.path !== '', '文本卡片必须落盘（path 非空）')
    // 关键：和文件卡一样插 @path chip —— 这是发送检测/删chip同步/回收能复用同一套逻辑的前提
    assert.equal(shell._calls.insertReference.length, 1, '文本卡片必须插入 @path chip')
    const ref = shell._calls.insertReference[0].ref
    assert.ok(ref.clipboardText.indexOf('@') === 0, 'chip 必须带 @路径')
    assert.ok(ref.clipboardText.indexOf(entry.path) >= 0, 'chip 路径必须指向落盘文件')
  })
})

await check('点「填入」：chip 换成正文 + 卡片消失 + 文件删除', async () => {
  await withFresh(async (probe, log) => {
    const shell = makeShell('')
    probe.bridge.shell = shell
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('长文本内容'.repeat(50))
    const entry = [...probe.attached.values()][0]
    // 模拟编辑器真实状态：草稿里有一个该路径的 chip
    shell._state.draft = '记住 '
    shell._state.occurrences = [{ clipboardText: '@' + entry.path, offset: 3, length: entry.path.length + 1 }]
    shell._calls.insertText.length = 0
    const replaced = probe.replaceDraftRefWithText(entry.path, '正文内容')
    assert.equal(replaced, true, '应当把 chip 就地替换为正文')
    assert.equal(shell._calls.insertText.length, 1, '必须走 insertText（不能用 setDraft）')
    assert.equal(shell._calls.setDraft.length, 0, '不得使用 setDraft（会拍平其它 chip）')
    // 填入后：卡片消失 + 文件回收（这是一个连贯动作）
    probe.releaseEntry(entry, 'text-card-inject')
    assert.equal(probe.attached.size, 0, '卡片应当消失')
    await new Promise((r) => setTimeout(r, 20))
    const rel = log.filter((c) => c.url === '/dsh-file-attachment/release')
    assert.equal(rel.length, 1, '应当回收该副本')
    assert.equal(JSON.parse(rel[0].opts.body).path, entry.path)
  })
})

await check('填入正文前后各留一个空行（独立成段，不与上下文黏连）', async () => {
  await withFresh(async (probe) => {
    const shell = makeShell('')
    probe.bridge.shell = shell
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('长文本内容'.repeat(50))
    const entry = [...probe.attached.values()][0]
    shell._state.draft = '上文 '
    shell._state.occurrences = [{ clipboardText: '@' + entry.path, offset: 3, length: entry.path.length + 1 }]
    shell._calls.insertText.length = 0
    probe.replaceDraftRefWithText(entry.path, '正文')
    const payload = shell._calls.insertText[0].text
    assert.ok(payload.indexOf('\n\n') === 0, '正文前必须空一行，实际：' + JSON.stringify(payload.slice(0, 6)))
    assert.ok(payload.endsWith('\n\n'), '正文后必须空一行，实际：' + JSON.stringify(payload.slice(-6)))
    assert.ok(payload.indexOf('正文') > 0, '正文必须保留')
  })
})

await check('落盘失败 → 正文以代码块追加到输入框，不建卡片', async () => {
  await withFresh(async (probe) => {
    const shell = makeShell('')
    probe.bridge.shell = shell
    probe.bridge.sessionId = 's1'
    // 让 save 失败：把 fetch 换成永远失败的实现（由 withFresh 的 fetchLog 关闭开关）
    const savedFetch = globalThis.__dfaSavedFetch || null
    probe.testFailSave(true)
    await probe.attachTextCard('这段文本应该进输入框' + 'x'.repeat(2100))
    assert.equal(probe.attached.size, 0, '落盘失败不应建卡片')
    assert.equal(shell._calls.setDraft.length, 0, '不得使用 setDraft')
    assert.equal(shell._calls.insertText.length, 1, '应当插入到输入框')
    const payload = shell._calls.insertText[0].text
    assert.ok(payload.indexOf('```') >= 0, '必须用代码块包裹，实际：' + payload.slice(0, 40))
    assert.ok(payload.indexOf('这段文本应该进输入框') >= 0, '正文必须保留')
  })
})

await check('叉掉卡片：卡片消失 + 副本回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    await probe.attachTextCard('内容'.repeat(300))
    const entry = [...probe.attached.values()][0]
    probe.releaseEntry(entry, "test")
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
    probe.pruneAttached('s1', others)
    await new Promise((r) => setTimeout(r, 220))
    probe.pruneAttached('s1', others)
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

await check('发送后：所有卡片都消失，且一个文件都不删', async () => {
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
    // 用户决策：发送后文件一律保留 —— 已发出的消息里是 @绝对路径，删了就是死链。
    // 文本卡片现在也插 @path 并被真正发送出去，所以它同样属于「已发出」的文件。
    const releases = log.filter((c) => c.url === '/dsh-file-attachment/release')
    assert.equal(releases.length, 0, '发送后不得回收任何文件，实际回收了 ' + releases.length + ' 个')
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

await check('手动删光所有 chip：卡片移除但【保留文件】（保守策略，宁可留孤儿）', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh/file-attachment/2026-12-05/orphan.md'
    probe.attachFile({ id: 'f1', name: 'orphan.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    probe.pruneAttached('s1', [{ clipboardText: '@' + p, offset: 0, length: 3 }], true)
    assert.equal(probe.attached.size, 1)
    // 草稿彻底清空。无法区分'发送'和'全选删除'（dsh 的 phase 对普通发送恒为 plain），
    // 因此一律保守：摘卡片，不删文件。
    probe.pruneAttached('s1', [], true)
    await new Promise((r) => setTimeout(r, 220))
    probe.pruneAttached('s1', [], true)
    assert.equal(probe.attached.size, 0, '草稿清空后卡片应移除')
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0,
      '草稿清空一律保留文件：误删不可逆，孤儿只占空间（0.18.0 的教训）')
})
})

await check('聊天区登记过的路径 = 已发送，延迟清扫不得回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/sent.md'
    probe.attachFile({ id: 'f1', name: 'sent.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1', status: 'ready' })
    // 模拟：消息已发出并在聊天区渲染过 → markSentPath 登记
    probe.markSentPath(p)
    probe.pruneAttached('s1', [{ clipboardText: '@' + p, offset: 0, length: 3 }], true)
    probe.pruneAttached('s1', [], true)
    // 手动驱动一次清扫判定（等价于 CONFIRM_MS 到期）
    probe.runPendingSweep()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0,
      '已在聊天区出现的路径属于已发送消息，绝不能删')
  })
})

await check('从未进过聊天区的路径 = 手动删除，延迟清扫应回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/manual.md'
    probe.attachFile({ id: 'f1', name: 'manual.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1', status: 'ready' })
    // 只进过草稿，从未在聊天区出现 → 是手动删光。
    // 直接驱动延迟清扫（等价于 CONFIRM_MS 到期后的判定）。
    // 先摘卡片（等价于 tick 里的 clearAttachedFor），再交给延迟清扫判定。
    const entry = [...probe.attached.values()][0]
    probe.attached.clear()
    probe.queueSweep('s1', [entry])
    probe.runPendingSweep(false)
    await new Promise((r) => setTimeout(r, 30))
    const rel = log.filter((c) => c.url === '/dsh-file-attachment/release')
    assert.equal(rel.length, 1, '手动删除的孤儿应当被清理，实际回收 ' + rel.length + ' 个')
    assert.equal(JSON.parse(rel[0].opts.body).reason, 'draft-cleared-manual')
  })
})

await check('发送后立即清空 occ：绝不回收（0.18.0 十二个文件全删事故）', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    // 造 12 个已就绪的附件，模拟用户拖入一批文件后发送
    for (let i = 0; i < 12; i += 1) {
      probe.attachFile({ id: 'f' + i, name: 'file' + i + '.py', path: 'C:/ws/.dsh-file-attachment/2026-12-05/file' + i + '.py', isImage: false, url: null, size: 10, sessionId: 's1', status: 'ready' })
    }
    assert.equal(probe.attached.size, 12)
    // 先在草稿里见到引用（seen=true）
    const occ = []
    for (let i = 0; i < 12; i += 1) occ.push({ clipboardText: '@C:/ws/.dsh-file-attachment/2026-12-05/file' + i + '.py', offset: i * 10, length: 3 })
    probe.pruneAttached('s1', occ, false)
    // 发送：occ 清空，sending=true
    probe.pruneAttached('s1', [], true)
    await new Promise((r) => setTimeout(r, 30))
    const rel = log.filter((c) => c.url === '/dsh-file-attachment/release')
    assert.equal(rel.length, 0, '发送后绝不能回收任何文件，实际回收了 ' + rel.length + ' 个')
  })
})

await check('空草稿 + sending 未知：保守不回收', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/a.md'
    probe.attachFile({ id: 'f1', name: 'a.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1', status: 'ready' })
    probe.pruneAttached('s1', [{ clipboardText: '@' + p, offset: 0, length: 3 }], false)
    // 不传 sending（undefined）：无法判定是否发送，必须保守
    probe.pruneAttached('s1', [], undefined)
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0, '无法判定时必须保守保留')
  })
})

await check('真发送（sending=true）时 occ 为空不回收文件', async () => {
  await withFresh(async (probe, log) => {
    probe.bridge.shell = makeShell('')
    probe.bridge.sessionId = 's1'
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/sent2.md'
    probe.attachFile({ id: 'f1', name: 'sent2.md', path: p, isImage: false, url: null, size: 10, sessionId: 's1' })
    probe.pruneAttached('s1', [{ clipboardText: '@' + p, offset: 0, length: 3 }], false)
    // 发送：occ 变空且 sending=true
    probe.pruneAttached('s1', [], true)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0,
      '发送后文件已被消息引用，绝不能回收')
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
    probe.pruneAttached('s1', others)
    await new Promise((r) => setTimeout(r, 220))
    probe.pruneAttached('s1', others)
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
    probe.pruneAttached('s1', others)
    await new Promise((r) => setTimeout(r, 220))
    probe.pruneAttached('s1', others)
    assert.equal(probe.attached.size, 0)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(log.filter((c) => c.url === '/dsh-file-attachment/release').length, 0, '零拷贝原文件绝不能删')
  })
})


// ============================================================
// prune.enter 去重：状态不变就不该再记（日志刷屏回归）
//
// 现场：日志 2416 行里 1944 行是 client.prune.enter（80%），
// 状态一动不动也每 1.5 秒记一条，把 sweep.* / card.* 全淹了。
// 根因是「用时间窗去重」对付「周期性轮询」：窗口一过就再记一条。
// 修复换成「状态签名去重」：签名相同直接不记。
//
// **测法要点（第一版就栽在这里）**：必须每次调用前清掉 ca() 的
// CLIENT_AUDIT_DEDUPE_MS 时间窗。否则时间窗会把 10 次重复调用全吞掉，
// 于是「修了」和「没修」都通过 —— 假绿。清了时间窗，剩下的才只有
// 签名去重在起作用。
await check('prune.enter 状态不变时不重复记录（刷屏根因）', async () => {
  await withFresh(async (probe) => {
    const p1 = 'C:\\ws\\.dsh-file-attachment\\2026-12-06\\a.png'
    probe.attachFile({ id: 'fa1', name: 'a.png', path: p1, isImage: true, url: null, size: 1, sessionId: 's1', status: 'ready' })

    const occ = [{ clipboardText: '@' + p1, ref: '@' + p1, offset: 0, length: 6 }]

    // 第 1 次：状态从空 → 有卡有引用，签名变化，应当记录
    probe.resetAuditDedupe()
    probe.pruneAttached('s1', occ)
    const sig1 = probe.getLastPruneSig()
    assert.ok(typeof sig1 === 'string' && sig1 !== '', '首次 prune 应记录状态签名')
    assert.equal(probe.getClientAuditQueue().length, 1, '状态首次出现应记一条')

    // 第 2..10 次：完全相同的状态（模拟 tick 每 200ms 跑、状态没变）
    // 每次前清时间窗，确保能测到「签名去重」而不是「时间窗去重」
    let added = 0
    for (let i = 0; i < 10; i++) {
      probe.resetAuditDedupe()
      probe.pruneAttached('s1', occ)
      added += probe.getClientAuditQueue().length
    }
    assert.equal(added, 0, '状态未变时重复 prune 不应产生任何日志（加到 ' + added + ' 条就是一分钟刷 90+ 条的根因）')

    // 第 11 次：草稿引用消失 → 状态确实变了，必须记一条
    probe.resetAuditDedupe()
    probe.pruneAttached('s1', [])
    const sig2 = probe.getLastPruneSig()
    assert.notEqual(sig2, sig1, '状态真正变化时签名必须更新')
    assert.equal(probe.getClientAuditQueue().length, 1, '状态变化时应记一条')
  })
})


console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
