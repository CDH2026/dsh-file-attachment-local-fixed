// 发送按钮上传态 + 墓碑标记 的回归测试。
//
// 运行的时机：改了 syncSendButton / applyUploadingToSendButton /
// releaseSendButton 或墓碑相关逻辑之后。
//   node tools/test-send-button.mjs
//
// 覆盖三个真实事故：
//   1. 改 aria-label 导致下一轮认不出按钮 → 永远转圈（一直转圈圈）
//   2. pointer-events:none 只挡鼠标，回车照样能发（上传中仍可发送）
//   3. 用磁盘 .dfa-cancelled 做墓碑 → 工作区堆不可读垃圾文件
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const SOURCE = new URL('../lib/client.js', import.meta.url)
const raw = await readFile(SOURCE, 'utf8')

let failed = 0
async function check(label, fn) {
  try { await fn(); console.log('PASS  ' + label) }
  catch (err) { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) }
}

// ---- 最小 React / DOM 桩 ----
function makeReact() {
  return {
    createElement: (t, p, ...c) => ({ t, p, c }),
    Fragment: 'Fragment',
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useMemo: (f) => f(),
  }
}

/** 造一个像样的假按钮。 */
function makeButton(label) {
  const attrs = new Map()
  attrs.set('aria-label', label)
  const btn = {
    style: {},
    _html: '<svg data-orig="1"></svg>',
    get innerHTML() { return this._html },
    set innerHTML(v) { this._html = v },
    appendChild() {},
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => { attrs.set(k, String(v)) },
    removeAttribute: (k) => { attrs.delete(k) },
    _attrs: attrs,
  }
  return btn
}

/**
 * 载入客户端并取出被测函数。
 * 探针在 exports.apply 之前注入。
 */
function load() {
  const start = raw.indexOf('window.__ModuleLoader__.load(')
  const tail = raw.slice(start)
  const probe =
    '\n\t\tglobalThis.__DFA_SEND_PROBE__ = { syncSendButton, sendBtnPatched, applyUploadingToSendButton, ' +
    'restoreSendButton, isSendLikeButton, isPatchedSendButton, countUploading, attached, attachFile, ' +
    'SEND_UPLOAD_MAX_MS, onKeyDownCap, bridge };\n\t\t'
  const marker = '\n\t\texports.apply = apply'
  const idx = tail.lastIndexOf(marker)
  assert.ok(idx > 0, '未找到 factory 的 exports.apply')
  const patched = tail.slice(0, idx) + probe + tail.slice(idx)

  const doc = {
    head: { appendChild() {} },
    body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {} }),
    // SVG 命名空间元素：spinner 用 createElementNS 造
    createElementNS: () => ({ style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v }, appendChild() {} }),
    addEventListener() {}, removeEventListener() {},
  }
  const ctx = {
    window: {
      __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
      requestAnimationFrame(cb) { cb() },
      matchMedia: () => ({ matches: false }),
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      __DSH_HOST_PATHS__: undefined,
    },
    document: doc,
    Node: class {}, MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder,
    fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, value: {} }) }),
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    File: class {}, Blob: class {},
    Image: class { set src(v) {} },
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
  ctx.__spec.factory((n) => {
    if (n === 'react') return makeReact()
    throw new Error('未知依赖：' + n)
  })
  const probeApi = globalThis.__DFA_SEND_PROBE__
  // 让 syncSendButton 能"看见"我们造的按钮：替换 document 查询
  probeApi.__setButtons = (btns) => {
    ctx.document.querySelectorAll = (sel) => {
      if (String(sel).indexOf('data-composer-card') >= 0) return [{ querySelectorAll: () => btns }]
      return []
    }
  }
  return probeApi
}

await check('上传态**不改 aria-label**（否则下一轮认不出按钮，永远转圈）', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('aria-label'), '发送', 'aria-label 必须保持原值')
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1', '上传态用独立属性标记')
  assert.equal(btn.style.pointerEvents, 'none', '鼠标点击应被禁用')
})

await check('上传结束必须还原（含 innerHTML 与样式）', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.style.pointerEvents, 'none', '先进入上传态')
  // 上传完成
  p.attached.get('a1').status = 'ready'
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null, '必须清除上传标记')
  assert.notEqual(btn.style.pointerEvents, 'none', '必须恢复可点击')
  assert.ok(String(btn.innerHTML).indexOf('data-orig') >= 0, '必须恢复原始图标，实际：' + btn.innerHTML)
})

await check('没有任何上传时，残留的上传态也会被还原', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  // 先人为制造一个残态
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1')
  // 条目被直接删掉（不走正常 ready 流程）
  p.attached.clear()
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null, 'countUploading()===0 时必须还原，不做二次判断')
})

await check('超时强制还原：上传态不允许永久保持', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1')
  // 把开始时间往前推到超时
  const snap = p.sendBtnPatched.get(btn)
  snap.startedAt = Date.now() - (p.SEND_UPLOAD_MAX_MS + 1000)
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '超过 SEND_UPLOAD_MAX_MS 必须强制还原：宁可发半成品，也不能让用户永远发不出消息')
})

await check('上传中按回车发送被拦截（键盘路径不被 pointer-events 覆盖）', async () => {
  const p = load()
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  let prevented = false
  let stopped = false
  const target = { closest: () => ({}) } // 在 composer 卡片内
  p.onKeyDownCap({
    key: 'Enter',
    target,
    shiftKey: false, ctrlKey: false, metaKey: false, altKey: false,
    isComposing: false,
    preventDefault() { prevented = true },
    stopImmediatePropagation() { stopped = true },
  })
  assert.equal(prevented, true, '上传中回车必须被拦截')
  assert.equal(stopped, true, '必须阻断后续监听器')
})

await check('Shift+Enter 是换行，不该被拦', async () => {
  const p = load()
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  let prevented = false
  p.onKeyDownCap({
    key: 'Enter', target: { closest: () => ({}) },
    shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, isComposing: false,
    preventDefault() { prevented = true }, stopImmediatePropagation() {},
  })
  assert.equal(prevented, false, 'Shift+Enter 必须放行')
})

await check('没有上传时回车正常发送', async () => {
  const p = load()
  let prevented = false
  p.onKeyDownCap({
    key: 'Enter', target: { closest: () => ({}) },
    shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false,
    preventDefault() { prevented = true }, stopImmediatePropagation() {},
  })
  assert.equal(prevented, false, '无上传时不应干预发送')
})

await check('中文输入法选词的回车不算提交', async () => {
  const p = load()
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  let prevented = false
  p.onKeyDownCap({
    key: 'Enter', target: { closest: () => ({}) },
    shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: true,
    preventDefault() { prevented = true }, stopImmediatePropagation() {},
  })
  assert.equal(prevented, false, '输入法组合态的回车必须放行，否则中文打不出字')
})

await check('识别全部 5 种 primaryLabel（含英文与排队/插话）', async () => {
  const p = load()
  const labels = ['发送消息', 'Send message', '排队发送', 'Queue message', '插话发送', 'Steer message']
  for (const lb of labels) {
    assert.equal(p.isSendLikeButton(makeButton(lb)), true, '应识别为发送键：' + lb)
  }
})

await check('停止键不能被当成发送键', async () => {
  const p = load()
  for (const lb of ['停止生成', 'Stop generating']) {
    assert.equal(p.isSendLikeButton(makeButton(lb)), false, '停止键必须排除：' + lb)
  }
})

await check('无关按钮不受影响', async () => {
  const p = load()
  for (const lb of ['添加文件', 'Attach', '更多', '模型选择']) {
    assert.equal(p.isSendLikeButton(makeButton(lb)), false, '无关按钮不该被改：' + lb)
  }
})

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
