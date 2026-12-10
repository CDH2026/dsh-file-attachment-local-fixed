// **客户端产物可加载性**测试。
//
// 存在的理由（0.29.0 的真实事故）：
// 我把两个辅助函数插进了 FaBridge 的 useEffect 回调内部，build 过了、
// 八个测试套件也全绿，但重启后**插件整体失效**：没有文件卡、没有 chip、
// 缩略图无限叠加。
//
// 原因是那些测试全部用「从产物里抽单个函数再求值」的方式，从未真正
// 把整个 factory 跑一遍。而现实里 dsh 的加载器是把整份 client.js 求值 +
// 调用 factory —— 任何作用域/时序错误都会让整个模块报废。
//
// 本测试补的就是这一环：真执行整段产物、真调用 factory、确认 exports.apply
// 与 inject 都在。以后再改动模块结构，这条会立刻拦住。
import fs from 'node:fs'
import assert from 'node:assert'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const raw = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

function makeReactStub() {
  return {
    createElement: () => null,
    Fragment: 'Fragment',
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useMemo: (fn) => fn(),
  }
}

const reqStub = (name) => {
  if (name === 'react') return makeReactStub()
  if (name === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }
  return new Proxy({}, { get: () => () => undefined })
}

let captured = null
const sandbox = {
  window: {
    __ModuleLoader__: { load: (spec) => { captured = spec } },
    requestAnimationFrame: (cb) => cb(),
    matchMedia: () => ({ matches: false }),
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
  console,
  setTimeout, clearTimeout, setInterval, clearInterval,
  TextEncoder, TextDecoder,
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: {} }) }),
  URL, URLSearchParams,
  Blob: class {}, File: class {}, FileReader: class {}, Image: class {},
  Promise, Map, Set, WeakMap, WeakSet,
  Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Symbol, isFinite, parseInt, parseFloat,
  require: reqStub,
  crypto: { subtle: {}, randomUUID: () => 'x' },
  atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
}

// ---- 1. 整段产物能被求值（无 SyntaxError） ----
let loadErr = null
try {
  const runner = new Function('sandbox', `
    with (sandbox) {
      (function () {
        ${raw}
      })()
    }
  `)
  runner(sandbox)
} catch (e) {
  loadErr = e
}
ok('整段 client.js 可被求值（无语法/顶层异常）', loadErr === null,
  loadErr === null ? '' : loadErr.name + ': ' + loadErr.message)

// ---- 2. 加载器入口被调用，且拿到 spec ----
ok('__ModuleLoader__.load 被调用', captured !== null)
ok('spec.factory 是函数', captured !== null && typeof captured.factory === 'function')

// ---- 3. factory 真能跑通，且导出 apply / inject ----
let exportsObj = null
let factoryErr = null
if (captured !== null && typeof captured.factory === 'function') {
  try {
    exportsObj = captured.factory(reqStub)
  } catch (e) {
    factoryErr = e
  }
}
ok('factory 执行无异常', factoryErr === null,
  factoryErr === null ? '' : factoryErr.name + ': ' + factoryErr.message)
ok('exports.apply 是函数', exportsObj !== null && typeof exportsObj.apply === 'function')
ok('exports.inject 是数组且非空',
  exportsObj !== null && Array.isArray(exportsObj.inject) && exportsObj.inject.length > 0,
  exportsObj === null ? '' : JSON.stringify(exportsObj.inject))

// ---- 4. 关键 inject 依赖必须在清单里 ----
const inject = (exportsObj && Array.isArray(exportsObj.inject)) ? exportsObj.inject : []
for (const need of ['slots', 'conversation', 'sessions', 'remote', 'remote.session', 'sidebarRight']) {
  ok('inject 包含 ' + need, inject.includes(need), JSON.stringify(inject))
}

// ---- 5. 新增的接力函数必须在**模块作用域**（不在组件内） ----
// 判据：函数声明出现在文件中的位置，必须早于 FaBridge，且不在其体内。
// 用「从文件开头到该函数声明之间，FaBridge 的 { 已经被闭合」来判定。
{
  const atRewrite = raw.indexOf('function rewriteRefsToAbsolute')
  const atFa = raw.indexOf('function FaBridge')
  ok('rewriteRefsToAbsolute 在 FaBridge 之前声明（模块作用域）',
    atRewrite > 0 && atFa > 0 && atRewrite < atFa,
    'rewrite@' + atRewrite + ' fa@' + atFa)
  const atInstall = raw.indexOf('function installAbsoluteSink')
  ok('installAbsoluteSink 在 FaBridge 之前声明（模块作用域）',
    atInstall > 0 && atInstall < atFa,
    'install@' + atInstall + ' fa@' + atFa)
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
