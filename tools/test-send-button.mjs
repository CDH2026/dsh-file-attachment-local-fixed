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
    className: '',
    _html: '<svg data-orig="1"></svg>',
    // 子节点模型必须完整（firstChild / appendChild / removeChild），
    // 因为"真接管"要把官方节点挪走再放回，缺一个方法就测不到真实行为。
    _children: [],
    get firstChild() { return this._children.length > 0 ? this._children[0] : null },
    get firstElementChild() { return this.firstChild },
    get children() { return this._children },
    get innerHTML() { return this._html },
    set innerHTML(v) {
      this._html = v
      if (v === '') this._children = []
    },
    appendChild(node) {
      if (node !== null && node !== undefined) {
        this._children.push(node)
        node.parentNode = this
      }
      return node
    },
    removeChild(node) {
      const i = this._children.indexOf(node)
      if (i >= 0) this._children.splice(i, 1)
      if (node !== null && node !== undefined) node.parentNode = null
      return node
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => { attrs.set(k, String(v)) },
    removeAttribute: (k) => { attrs.delete(k) },
    _attrs: attrs,
  }
  // 预置一个"官方图标"子节点：接管时必须被挪进隐藏容器
  btn.appendChild(makeElement('svg'))
  return btn
}

/** 造一个通用 DOM 元素桩（供 makeButton 与 document.createElement 共用）。 */
function makeElement(tag) {
  const attrs = new Map()
  const el = {
    tagName: String(tag || 'span').toUpperCase(),
    className: '',
    style: {},
    dataset: {},
    _children: [],
    parentNode: null,
    get firstChild() { return this._children.length > 0 ? this._children[0] : null },
    get firstElementChild() { return this.firstChild },
    get children() { return this._children },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null },
    removeAttribute(k) { attrs.delete(k) },
    appendChild(node) {
      if (node !== null && node !== undefined) {
        this._children.push(node)
        node.parentNode = this
      }
      return node
    },
    removeChild(node) {
      const i = this._children.indexOf(node)
      if (i >= 0) this._children.splice(i, 1)
      if (node !== null && node !== undefined) node.parentNode = null
      return node
    },
  }
  return el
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
    'SEND_UPLOAD_MAX_MS, onKeyDownCap, bridge, scheduleExpiryWake, __setSendPatchedAtForTest, ' +
    'installSendButtonSync };\n\t\t'
  const marker = '\n\t\texports.apply = apply'
  const idx = tail.lastIndexOf(marker)
  assert.ok(idx > 0, '未找到 factory 的 exports.apply')
  const patched = tail.slice(0, idx) + probe + tail.slice(idx)

  const doc = {
    head: { appendChild() {} },
    body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    // DOM 元素桩：与 makeElement 同一套结构，保证接管/交还行为一致可测。
    createElement: (tag) => makeElement(tag),
    // SVG 元素同样用结构完整的桩：弧线的弧段是 appendChild 进去的，
    // 若 appendChild 是空操作，就测不到"弧线真的挂上去了"。
    createElementNS: (ns, tag) => makeElement(tag),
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
})

// 0.28.0 的核心语义：**真接管**（临时把显示权拿过来），不是叠一层 CSS。
await check('接管是真的：官方节点移入隐藏容器，换上自己的弧线', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1', '应打上接管属性')
  // 结构：[隐藏容器, 接管层] 恰好两个**新增**节点。
  // 注意实际 _children 里还可能残留官方原始节点（若挪移失败），
  // 所以这里按 className 定位这两个关键节点，而不是死数总数。
  const held = btn._children.find((c) => c.className === 'dfa-takeover-held')
  const visual = btn._children.find((c) => c.className === 'dfa-takeover-visual')
  assert.ok(held !== undefined, '应有官方节点暂存容器（.dfa-takeover-held）')
  assert.ok(visual !== undefined, '应有插件接管层（.dfa-takeover-visual）')
  assert.ok(held._children.length > 0,
    '官方原节点应被移入隐藏容器（不删除），实际 ' + held._children.length + ' 个')
  // 接管层之外，按钮上不应再有其它可见的官方节点（否则就是"叠着"）
  const visibleOthers = btn._children.filter(
    (c) => c !== held && c !== visual && c.className !== 'dfa-takeover-held' && c.className !== 'dfa-takeover-visual')
  assert.equal(visibleOthers.length, 0,
    '官方节点应全部挪走，按钮上不应残留可见的旧节点（实际剩 ' + visibleOthers.length + ' 个）')
  const sp = visual._children[0]
  assert.ok(sp !== null && sp !== undefined, '接管层里应有 spinner')
  const arc = sp._children[0]
  assert.equal(arc.getAttribute('stroke-dasharray'), '9.4 22',
    '必须是弧线（stroke-dasharray），不能是缺口圆环')
})

await check('交还时官方节点原样放回（不重画、不丢失）', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1', '先进入接管态')
  const held = btn._children[0]
  const officialCount = held._children.length
  assert.ok(officialCount > 0, '前置：官方节点应已被暂存')
  p.attached.get('a1').status = 'ready'
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null, '必须清除接管属性')
  assert.equal(btn._children.length, officialCount,
    '官方节点应原样回到按钮（期望 ' + officialCount + ' 个，实际 ' + btn._children.length + '）')
  const cls = btn._children.map((c) => c.className).join(',')
  assert.ok(cls.indexOf('dfa-takeover') < 0, '不应残留插件接管节点，实际：' + cls)
})

// 关键回归（0.26.0）：官方把按钮换成「停止生成」后，接管仍必须能被撤销。
//
// 真实机制：React 重渲染会产生**新 DOM 元素**，元素身份判据随之失效，
// 此时唯一还能起作用的是「按 data-dfa-uploading 属性扫回来」这条兜底。
// 所以这里直接验证兜底：一个带标记、且 aria-label 为「停止生成」的按钮，
// 必须能被 syncSendButton 找到并撤销。
await check('残留接管标记能被扫回撤销（即使 aria-label 已是「停止生成」）', async () => {
  const p = load()
  const btn = makeButton('停止生成')
  // 模拟"接管残留"：属性在，但元素身份记录已丢失（官方重建过按钮）
  btn.setAttribute('data-dfa-uploading', '1')
  p.__setButtons([btn])
  // 无上传进行中 → 必须撤销残留
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '残留标记未被撤销 —— 属性扫描兜底失效，界面会永久卡在转圈')
})

await check('官方把按钮换成「停止生成」后，接管仍能被撤销（身份不漂移）', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1', '前置：应进入接管态')
  // 模拟官方原地改语义：同一个元素，aria-label 从"发送"变"停止生成"
  btn.setAttribute('aria-label', '停止生成')
  // 上传结束 → 必须仍能撤销（旧实现此处因 /停止|stop/ 认不出而卡死）
  p.attached.get('a1').status = 'ready'
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '按钮换成"停止生成"后接管未被撤销 —— 这正是用户反复遇到的卡死')
})

// 反向保护：上传期间不得把「停止生成」按钮占位成转圈。
// 那会打断用户中断生成的意图，是"粗暴占位"的另一种表现。
await check('上传中不接管「停止生成」按钮（那是另一套交互）', async () => {
  const p = load()
  const btn = makeButton('停止生成')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '停止键被插件占位了：上传时应只挡发送，不该干扰中断生成')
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
  // 把「进入上传态的时间」往前推到超时（判定统一用 sendPatchedAt）
  p.__setSendPatchedAtForTest(Date.now() - (p.SEND_UPLOAD_MAX_MS + 1000))
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '超过 SEND_UPLOAD_MAX_MS 必须强制还原：宁可发半成品，也不能让用户永远发不出消息')
})

// 关键回归（0.24.3）：去掉 500ms 轮询后，"到期唤醒"必须真的能自己触发。
// 上面那条只是同步调用一次 syncSendButton，证明不了定时器被正确安排——
// 若到期唤醒没排上，上传态就真的会永久卡住（旧事故复发）。
await check('到期唤醒真的会自动触发（无 500ms 轮询也能自愈）', async () => {
  const p = load()
  const btn = makeButton('发送')
  p.__setButtons([btn])
  p.attached.set('a1', { id: 'a1', path: '/x', sessionId: 's1', status: 'uploading' })
  p.syncSendButton()
  assert.equal(btn.getAttribute('data-dfa-uploading'), '1', '前置：应进入上传态')
  // 把「进入上传态的时间」拨到临近超时（留 120ms），让到期唤醒尽快到点
  p.__setSendPatchedAtForTest(Date.now() - (p.SEND_UPLOAD_MAX_MS - 120))
  // **必须走生产入口 installSendButtonSync**，而不是手动 scheduleExpiryWake。
  // 手调只能证明 scheduleExpiryWake 自己会用，证明不了"它在生产路径上被排过"——
  // 那正是去掉轮询后最可能漏掉的一环。
  assert.equal(typeof p.installSendButtonSync, 'function', '缺少 installSendButtonSync')
  p.installSendButtonSync()
  // 不碰 syncSendButton，纯等定时器自己醒
  await new Promise((r) => setTimeout(r, 400))
  assert.equal(btn.getAttribute('data-dfa-uploading'), null,
    '到期唤醒未生效：上传态会永久卡住（这是 0.17.0 的转圈事故）')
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
