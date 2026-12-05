// 发送判定（computeSending）的回归测试。
//
// 这个函数是本插件历史上最贵的一个判断：写错过两次，
// 每次都把用户刚上传的文件全删光（0.18.0 的事故：12 个文件上传成功
// 一分五十二秒后用户发送消息，全部被回收）。
//
//   node tools/test-sending.mjs
//
// 覆盖两种错误写法：
//   1. 只看当帧 phase → submitting 窗口太短，轮询永远错过
//   2. 每次见到 chip 就清掉记忆 → 清空时记忆必然为空
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const raw = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const start = raw.indexOf('window.__ModuleLoader__.load(')
const tail = raw.slice(start)
const probe = '\n\t\tglobalThis.__S__ = { computeSending };\n\t\t'
const marker = '\n\t\texports.apply = apply'
const idx = tail.lastIndexOf(marker)
const patched = tail.slice(0, idx) + probe + tail.slice(idx)

function makeReact() {
  return {
    createElement: () => null, Fragment: 'F',
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect() {}, useRef: (v) => ({ current: v }), useMemo: (f) => f(),
  }
}
const ctx = {
  window: {
    __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
    requestAnimationFrame(cb) { cb() }, matchMedia: () => ({ matches: false }),
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
  },
  document: {
    head: { appendChild() {} }, body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {} }),
    createElementNS: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
    addEventListener() {}, removeEventListener() {},
  },
  Node: class {}, MutationObserver: class { observe() {} disconnect() {} },
  ResizeObserver: class { observe() {} disconnect() {} },
  console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder,
  fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, value: {} }) }),
  URL: { createObjectURL: () => 'x', revokeObjectURL() {} },
  File: class {}, Blob: class {}, Image: class { set src(v) {} }, navigator: {},
}
const fn = new Function(
  'window', 'document', 'Node', 'MutationObserver', 'ResizeObserver', 'console',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'TextEncoder',
  'fetch', 'URL', 'File', 'Blob', 'Image', 'navigator', 'globalThis', patched)
fn(ctx.window, ctx.document, ctx.Node, ctx.MutationObserver, ctx.ResizeObserver, ctx.console,
  ctx.setTimeout, ctx.clearTimeout, ctx.setInterval, ctx.clearInterval, ctx.TextEncoder,
  ctx.fetch, ctx.URL, ctx.File, ctx.Blob, ctx.Image, ctx.navigator, globalThis)
ctx.__spec.factory((n) => { if (n === 'react') return makeReact(); throw new Error(n) })

const { computeSending } = globalThis.__S__
const W = 15000

let failed = 0
function check(label, f) {
  try { f(); console.log('PASS  ' + label) }
  catch (e) { failed += 1; console.log('FAIL  ' + label + '\n      ' + e.message) }
}

check('phase=submitting 当场判定为发送', () => {
  const m = { submittedAt: 0 }
  const v = computeSending(m, 'submitting', 1000, W)
  assert.equal(v.sending, true)
  assert.equal(m.submittedAt, 1000, '必须记下时间戳')
})

check('phase=adjudicating 也算发送', () => {
  const m = { submittedAt: 0 }
  assert.equal(computeSending(m, 'adjudicating', 1000, W).sending, true)
})

check('【事故场景】见过 submitting 之后草稿回到 plain，仍判定为发送', () => {
  // 这是 0.18.0 的核心：submitting 窗口结束后、occ 清空之前，
  // 中间可能已经回到 plain。若只看当帧 phase 就会判错。
  const m = { submittedAt: 0 }
  computeSending(m, 'submitting', 1000, W)
  const v = computeSending(m, 'plain', 1200, W)
  assert.equal(v.sending, true, '记忆窗口内必须仍判定为发送')
})

check('【错误写法2】见到 chip 不能清除发送记忆', () => {
  // 模拟：发送 → 又发了条新消息并把 chip 加回草稿 → 再清空
  // 只要还在窗口内，都必须认为"刚发送过"
  const m = { submittedAt: 0 }
  computeSending(m, 'submitting', 1000, W)
  // 中间若干帧是 plain 且有 chip（旧实现在这里把 submittedAt 清成 0）
  for (let t = 1100; t <= 3000; t += 400) computeSending(m, 'plain', t, W)
  assert.notEqual(m.submittedAt, 0, '记忆不能被"有 chip 的帧"清掉')
  assert.equal(computeSending(m, 'plain', 3100, W).sending, true)
})

check('超出记忆窗口后不再判定为发送（否则用户发完很久再删 chip 会被误判）', () => {
  const m = { submittedAt: 0 }
  computeSending(m, 'submitting', 1000, W)
  const v = computeSending(m, 'plain', 1000 + W + 1, W)
  assert.equal(v.sending, false, '窗口外必须能识别为"用户手动删除"')
})

check('从未见过 submitting 的纯手动删除 → 判为非发送', () => {
  const m = { submittedAt: 0 }
  const v = computeSending(m, 'plain', 5000, W)
  assert.equal(v.sending, false, '手动删光 chip 必须能回收孤儿文件')
})

check('submittedAt 为 0 时不误判', () => {
  const m = { submittedAt: 0 }
  assert.equal(computeSending(m, 'plain', 0, W).sending, false)
})

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
