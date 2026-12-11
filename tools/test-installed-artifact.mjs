// 对**已安装的产物**做真实加载验证（而不是仓库源码）。
// 这一步是 0.29.0 事故的直接防线：schema 在模块顶层求值，错一个链式方法
// 整个宿主插件 import 失败、路由全 404、界面表现为插件消失 + 官方遮罩回来。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const INSTALLED = 'C:/Users/user/.dsh/profiles/desktop/node_modules/dsh-file-attachment-local-fixed'
const REPO = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'

/** 文件的 md5，用于判断"已装产物是否真的等于仓库产物"。 */
function md5(file) {
  return createHash('md5').update(fs.readFileSync(file)).digest('hex')
}

// 1) 版本
const pj = JSON.parse(fs.readFileSync(path.join(INSTALLED, 'package.json'), 'utf8'))
// 不绑死具体版本：只要求与仓库 package.json 一致（避免每次升级都要改测试）
const repoVersion = JSON.parse(fs.readFileSync('C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/package.json', 'utf8')).version
ok('已安装版本与仓库一致', pj.version === repoVersion, 'installed=' + pj.version + ' repo=' + repoVersion)

// 1b) 产物内容必须逐字节一致。
//
// **这条是补的，因为此前只比版本号。** 版本号相同不代表代码相同 ——
// 改了 lib/ 却忘了 pack+install 时，版本号不会变，测试照样全绿，
// 而运行中的插件还是旧代码。这正是本轮踩到的坑：P0-1/P0-2 已修进仓库，
// 但已安装产物仍是旧的，而测试绿着。
//
// 比对的是随包发布的三个产物（package.json 的 files 字段）：
//   lib/index.js、lib/client.js、cordis.patch.yml
for (const rel of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml']) {
  const repoFile = path.join(REPO, rel)
  const installedFile = path.join(INSTALLED, rel)
  let repoHash
  let installedHash
  try {
    repoHash = md5(repoFile)
    installedHash = md5(installedFile)
  } catch (err) {
    ok('产物 ' + rel + ' 可比对', false, '读不到文件：' + (err && err.message))
    continue
  }
  ok(
    '产物 ' + rel + ' 与仓库逐字节一致',
    repoHash === installedHash,
    'repo=' + repoHash + ' installed=' + installedHash + '（改了 lib/ 却没重新 pack+install？）',
  )
}

// 2) 宿主产物里不得有 zod 特有链式方法（剥注释后检查）
const hostSrc = fs.readFileSync(path.join(INSTALLED, 'lib', 'index.js'), 'utf8')
const hostCode = hostSrc.split('\n').map((l) => {
  const t = l.indexOf('//')
  return t >= 0 ? l.slice(0, t) : l
}).join('\n')
for (const [needle, why] of [
  ['.int(', 'schemastery 无 .int()'],
  ['.integer(', 'schemastery 无 .integer()'],
  ['.nonempty(', 'schemastery 无 .nonempty()'],
  ['.positive(', 'schemastery 无 .positive()'],
]) {
  ok('已安装 index.js 无 ' + needle + '（' + why + '）', hostCode.indexOf(needle) < 0)
}
ok('pasteTextThreshold 使用 .min(0)', hostCode.indexOf('z.number().min(0).default(2000)') >= 0)

// 3) 真实 import 宿主入口（搭隔离环境补齐 peer 依赖）
const PROFILE = 'C:/Users/user/.dsh/profiles/desktop'
const work = path.join(PROFILE, '.dfa-verify')
fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(path.join(work, 'node_modules', '@deepseek-ai'), { recursive: true })
fs.writeFileSync(path.join(work, 'index.mjs'), hostSrc)
fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'v', type: 'module' }, null, 2))

const toolsDir = path.join(work, 'node_modules', '@deepseek-ai', 'dsh-tools')
fs.mkdirSync(toolsDir, { recursive: true })
fs.writeFileSync(path.join(toolsDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0', type: 'module', main: 'index.mjs' }, null, 2))
fs.writeFileSync(path.join(toolsDir, 'index.mjs'), 'export function defineTool(x){return x}\n')

let linked = false
try {
  fs.symlinkSync(path.join(PROFILE, 'node_modules', '@deepseek-ai', 'schemastery'),
    path.join(work, 'node_modules', '@deepseek-ai', 'schemastery'), 'junction')
  linked = true
} catch (e) {
  try {
    fs.cpSync(path.join(PROFILE, 'node_modules', '@deepseek-ai', 'schemastery'),
      path.join(work, 'node_modules', '@deepseek-ai', 'schemastery'), { recursive: true })
    linked = true
  } catch (e2) { console.log('SKIP 无法准备依赖：' + e2.message) }
}

if (linked) {
  let mod = null, err = null
  try {
    mod = await import('file:///' + path.join(work, 'index.mjs').replace(/\\/g, '/'))
  } catch (e) { err = e }
  ok('已安装宿主 index.js 能被真实 import（顶层不抛错）', err === null,
    err === null ? '' : err.name + ': ' + err.message)
  if (err !== null) {
    console.log('\n顶层错误：')
    console.log(String(err.stack).split('\n').slice(0, 6).join('\n'))
  } else {
    ok('name 导出', mod.name === 'dsh-file-attachment', String(mod.name))
    ok('inject 含 webServer/tools',
      Array.isArray(mod.inject) && mod.inject.includes('webServer') && mod.inject.includes('tools'),
      JSON.stringify(mod.inject))
    ok('apply 是函数', typeof mod.apply === 'function')
  }
}
try { fs.rmSync(work, { recursive: true, force: true }) } catch (e) {}

// 4) 客户端产物：能求值 + factory 能跑通 + exports.apply 存在
const clientRaw = fs.readFileSync(path.join(INSTALLED, 'lib', 'client.js'), 'utf8')
let captured = null
const reqStub = (n) => {
  if (n === 'react') return {
    createElement: () => null, Fragment: 'Fragment',
    useState: (i) => [typeof i === 'function' ? i() : i, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useMemo: (f) => f(),
  }
  if (n === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'Fragment' }
  return new Proxy({}, { get: () => () => undefined })
}
const sandbox = {
  window: { __ModuleLoader__: { load: (s) => { captured = s } }, requestAnimationFrame: (cb) => cb(), matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, __DSH_HOST_PATHS__: undefined },
  document: { head: { appendChild() {} }, body: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {}, addEventListener() {} }), addEventListener() {}, removeEventListener() {} },
  Node: class {}, MutationObserver: class { observe() {} disconnect() {} }, ResizeObserver: class { observe() {} disconnect() {} },
  console, setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder,
  fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, value: {} }) }),
  URL, URLSearchParams, Blob: class {}, File: class {}, FileReader: class {}, Image: class {},
  Promise, Map, Set, WeakMap, WeakSet, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Symbol, isFinite, parseInt, parseFloat,
  require: reqStub, crypto: { subtle: {}, randomUUID: () => 'x' },
  atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
}
let cErr = null
try {
  new Function('sandbox', 'with (sandbox) { (function () { ' + clientRaw + ' })() }')(sandbox)
} catch (e) { cErr = e }
ok('已安装 client.js 可被求值', cErr === null, cErr === null ? '' : cErr.name + ': ' + cErr.message)

if (captured !== null && typeof captured.factory === 'function') {
  let ex = null, fErr = null
  try { ex = captured.factory(reqStub) } catch (e) { fErr = e }
  ok('已安装 client factory 可执行', fErr === null, fErr === null ? '' : fErr.message)
  ok('exports.apply 存在', ex !== null && typeof ex.apply === 'function')
  ok('exports.inject 非空', ex !== null && Array.isArray(ex.inject) && ex.inject.length > 0,
    ex === null ? '' : JSON.stringify(ex.inject))
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
