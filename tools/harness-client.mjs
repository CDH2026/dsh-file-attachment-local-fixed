// 共享客户端产物加载器。
//
// 背景：lib/client.js 是拼接产物（单个 __ModuleLoader__ 模块），无法 import。
// 之前 test-card-lifecycle / test-card-dedupe / test-chip-remove-sync /
// test-session-switch-visible 各自复制了一份「React 桩 + ModuleLoader 桩 + 17 个全局参数」
// 的加载器，改一处要同步四处，且其中两套还各自复刻了 canonicalPath / scanRefTokens
// （复刻一旦与产物脱节就是假绿）。这里统一成一份。
//
// 用法：
//   import { loadProbe, makeShell } from './harness-client.mjs'
//   const probe = loadProbe()          // 求值真实产物，返回内部函数探针
//   probe.attached                     // 真实 Map
//   probe.canonicalPath('C:\\a')        // 真实实现（不是复刻）
//
// 探针只暴露已存在的模块级标识符；若产物重命名，加载会直接抛错（这正是我们要的
// 诚实失败，而不是静默跳过）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const ROOT = path.join(HERE, '..')
export const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')
export const HOST_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'index.js'), 'utf8')

/** 最小 React 桩：只满足产物用到的钩子。 */
export function makeReact() {
  return {
    createElement(type, props, ...children) { return { type, props, children } },
    Fragment: 'Fragment',
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
    useEffect() {},
    useRef(v) { return { current: v } },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }
}

// 探针暴露的模块级标识符（并集，供各测试共用）。
// 只列确定存在的名字；产物改名时这里会抛错，提示同步更新。
const PROBE_NAMES = [
  // 附件表与建卡
  'attached', 'attachedByKey', 'aliasIds', 'attachFile', 'attachReferencedPath',
  'attachTextCard', 'findAttachedByPath', 'setEntryStatus', 'resolveId', 'detachFile',
  // 回收 / 清扫
  'releaseEntry', 'requestRelease', 'pruneAttached', 'clearAttachedFor',
  'runPendingSweep', 'queueSweep', 'markSentPath', 'sentPaths', 'isManagedCopy',
  // 草稿 / 路径
  'canonicalPath', 'absolutePath', 'readShellSnapshot', 'removeDraftRefs',
  'replaceDraftRefWithText', 'appendTextBlockToDraft',
  // 大小 / 探测
  'refSizes', 'knownRefSize', 'probeMissingRefs', 'pendingProbeReset',
  // 通知 / 桥
  'emitAttached', 'bridge', 'saveFileToHost',
  // 审计
  'ca', 'flushClientAudit',
  // 侧边栏打开 / 排队
  'openPathInSidebar', 'flushPendingOpen', 'queueOpen', 'sidebarUnavailable',
  'openRefTarget', 'resolveSidebarSessionId', 'fileResourceAddress',
  'currentWorkspaceRoot', 'openPathInSystem',
]

function buildProbeSource() {
  const pairs = PROBE_NAMES.map((n) => n + ': ' + n).join(', ')
  // spyAttachedNotify 是测试专用的薄包装（订阅真实的 attachedListeners），
  // 不属于产物标识符，单独追加。
  const extra = ', spyAttachedNotify: (fn) => { attachedListeners.add(fn); return () => attachedListeners.delete(fn) }' +
    ', testFailSave: (v) => { globalThis.__DFA_FAIL_SAVE__ = v === true }' +
    ', getLastPruneSig: () => lastPruneSig' +
    ', getClientAuditQueue: () => clientAuditQueue' +
    ', resetAuditDedupe: () => { clientAuditLastAt.clear(); clientAuditQueue = [] }' +
    // 侧边栏相关：闭包变量需要 setter/getter 才能在测试里驱动不同会话状态
    ', setChatCtx: (v) => { chatCtxRef = v }' +
    ', setChatSessionId: (v) => { chatSessionId = v }' +
    ', getPendingOpen: () => pendingOpen' +
    ', clearPendingOpenForTest: () => { clearPendingOpen() }'
  return '\n\t\tglobalThis.__DFA_PROBE__ = { ' + pairs + extra + ' };\n\t\t'
}

/**
 * 求值真实 client.js，返回内部函数探针。
 * @param {object} [opts]
 * @param {(url:string, body:object, opts:object) => any} [opts.onFetch]
 *        自定义 fetch 响应；返回 undefined 表示走默认桩。
 * @returns {object} 探针对象（含 __fetchLog）
 */
export function loadProbe(opts = {}) {
  const onFetch = typeof opts.onFetch === 'function' ? opts.onFetch : null
  const start = CLIENT_SRC.indexOf('window.__ModuleLoader__.load(')
  if (start < 0) throw new Error('client.js 不是预期的模块包装（找不到 __ModuleLoader__.load）')
  const tail = CLIENT_SRC.slice(start)
  const marker = '\n\t\texports.apply = apply'
  const idx = tail.lastIndexOf(marker)
  if (idx <= 0) throw new Error('未找到 factory 的 exports.apply 语句')
  const patched = tail.slice(0, idx) + buildProbeSource() + tail.slice(idx)

  const fetchLog = []
  const ctx = {
    window: {
      __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
      requestAnimationFrame(cb) { cb() },
      matchMedia() { return { matches: false } },
      addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
      __DSH_HOST_PATHS__: undefined,
      getComputedStyle() { return { getPropertyValue: () => '' } },
    },
    document: {
      head: { appendChild() {} },
      body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {}, removeChild() {} }),
      addEventListener() {}, removeEventListener() {},
    },
    Node: class {},
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder,
    fetch: (url, reqOpts) => {
      let body = {}
      try { if (reqOpts && typeof reqOpts.body === 'string') body = JSON.parse(reqOpts.body) } catch (e) { body = {} }
      fetchLog.push({ url, opts: reqOpts, body })
      if (onFetch !== null) {
        const custom = onFetch(url, body, reqOpts)
        if (custom !== undefined) return custom
      }
      return defaultFetch(url, body)
    },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    File: class {},
    Blob: class {},
    Image: class { set src(v) { setTimeout(() => this.onerror && this.onerror(new Error('no-timeout')), 0) } },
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
  if (spec === undefined) throw new Error('模块未注册')
  spec.factory((name) => {
    if (name === 'react') return makeReact()
    throw new Error('未知依赖：' + name)
  })
  const probe = globalThis.__DFA_PROBE__
  if (probe === undefined) throw new Error('探针未挂载（产物结构可能已变）')
  probe.__fetchLog = fetchLog
  return probe
}

/** 默认 fetch 桩：覆盖 config / stat / save / release / pending 五种常见调用。 */
function defaultFetch(url, body) {
  const ok = (value) => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value }) })
  const fail = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false }) })
  if (url === '/dsh-file-attachment/config') return ok({ attachMode: 'copy' })
  if (url === '/dsh-file-attachment/stat') {
    const sizes = {}
    for (const p of (body.paths || [])) sizes[p] = 1234
    return ok({ present: body.paths || [], missing: [], sizes, dirs: [] })
  }
  if (url === '/dsh-file-attachment/save') {
    if (globalThis.__DFA_FAIL_SAVE__ === true) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false, error: 'forced failure' }) })
    }
    const p = 'C:/ws/.dsh-file-attachment/2026-12-05/' + body.name
    return ok({ path: p, size: 100, name: body.name })
  }
  if (url === '/dsh-file-attachment/release') return ok({ removed: true })
  if (url === '/dsh-file-attachment/pending') return ok({ pending: [] })
  return fail()
}

/**
 * 构造一个假的输入机 shell：记录调用，可模拟草稿与 occurrences。
 * span 语义与官方一致：draftRev 不匹配时 insertText 返回 false。
 */
export function makeShell(initial) {
  const state = { draft: initial || '', draftRev: 1, phase: 'plain', occurrences: [] }
  const calls = { insertText: [], setDraft: [], insertReference: [] }
  const shell = {
    state: { getSnapshot: () => ({ ...state }), subscribe: () => () => {} },
    get snapshot() { return { ...state } },
    caretSpan: () => ({ start: state.draft.length, end: state.draft.length, draftRev: state.draftRev }),
    insertText(text, span) {
      calls.insertText.push({ text, span })
      if (span !== undefined && span !== null && span.draftRev !== state.draftRev) return false
      const s = span !== undefined && span !== null ? span.start : state.draft.length
      const e = span !== undefined && span !== null ? span.end : state.draft.length
      state.draft = state.draft.slice(0, s) + text + state.draft.slice(e)
      state.draftRev += 1
      return true
    },
    setDraft(text) { calls.setDraft.push(text); state.draft = text; state.draftRev += 1 },
    insertReference(ref, span) { calls.insertReference.push({ ref, span }); state.draftRev += 1; return true },
    _state: state,
    _calls: calls,
  }
  return shell
}
