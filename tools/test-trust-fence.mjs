// 宿主半「路由信任围栏（checkTrust）」的回归测试。
//
// 运行时机：改了 lib/index.js 里的 checkTrust 之后。
//   node tools/test-trust-fence.mjs
//
// 为什么需要（P0-1）：
//   2026-12-11 从 asar 源码取证，dsh-host-webserver **不做任何鉴权**，只强制
//   host 必须是非通配的具体地址（因此实际只绑 loopback）。也就是说任何本机网页
//   都能向 127.0.0.1:<port>/dsh-file-attachment/* 发请求，包括 /release（真删除）。
//
// 威胁模型：用户访问的恶意页面用 fetch 打本机端口。
// 选定的策略是「宽松」（用户 2026-12-11 确认）：
//   1. Host 必须是 loopback 字面量（防 DNS rebinding）
//   2. 若带 Origin，必须与 Host 同源
//   3. **无 Origin 的请求放行** —— curl / 测试 / 桌面客户端不是跨站场景
//
// 覆盖点：
//   1. loopback 的三种写法（127.0.0.1 / localhost / [::1]）都放行，含带端口
//   2. 非 loopback 的 Host 一律拒（含 DNS rebinding 形态的域名）
//   3. Host 缺失 → 拒
//   4. 同源 Origin 放行；跨站 Origin 拒
//   5. 无 Origin 放行（这是宽松策略的核心，必须钉住）
//   6. Origin 无法解析 → 拒
//   7. 端口不同但主机相同 → 视为跨站（Origin 是 scheme+host+port）
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const SOURCE = new URL('../lib/index.js', import.meta.url)
const raw = await readFile(SOURCE, 'utf8')

/** 抽出 checkTrust 函数体（与 test-host-dedupe 同一手法）。 */
function extract(startsWith) {
  const start = raw.indexOf(startsWith)
  assert.ok(start >= 0, '未找到源码片段：' + startsWith)
  let depth = 0
  let parens = 0
  let begun = false
  for (let i = start; i < raw.length; i++) {
    const c = raw[i]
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

const body = extract('function checkTrust(')
const factory = new Function('URL', body + '\nreturn checkTrust')
const checkTrust = factory(URL)

/** 造一个只带指定 headers 的假 req。 */
function req(headers) {
  return { headers }
}

let failed = 0
function check(label, fn) {
  return Promise.resolve().then(fn)
    .then(() => console.log('PASS  ' + label))
    .catch((err) => { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) })
}

console.log('test-trust-fence: 路由信任围栏')

// ------------------------------------------------ loopback 主机放行

await check('Host 127.0.0.1（无端口）放行', () => {
  const r = checkTrust(req({ host: '127.0.0.1' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

await check('Host 127.0.0.1:50964（带端口）放行', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

await check('Host localhost:3080 放行', () => {
  const r = checkTrust(req({ host: 'localhost:3080' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

await check('Host [::1]:50964（IPv6 loopback 带端口）放行', () => {
  const r = checkTrust(req({ host: '[::1]:50964' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

// ------------------------------------------------ 非 loopback 拒绝

await check('Host 是公网 IP → 拒', () => {
  const r = checkTrust(req({ host: '192.168.1.5:3080' }))
  assert.equal(r.ok, false)
  assert.equal(r.status, 403)
})

await check('Host 是域名（DNS rebinding 形态）→ 拒', () => {
  // 即使 evil.example.com 解析到 127.0.0.1，也必须拒。
  // 这是围栏存在的主要理由之一。
  const r = checkTrust(req({ host: 'evil.example.com:50964' }))
  assert.equal(r.ok, false)
  assert.equal(r.status, 403)
})

await check('Host 缺失 → 拒', () => {
  const r = checkTrust(req({}))
  assert.equal(r.ok, false)
  assert.equal(r.status, 403)
})

await check('Host 为空串 → 拒', () => {
  const r = checkTrust(req({ host: '' }))
  assert.equal(r.ok, false)
})

// ------------------------------------------------ Origin 同源判定

await check('同源 Origin（与 Host 完全一致）放行', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: 'http://127.0.0.1:50964' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

await check('跨站 Origin → 拒', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: 'https://evil.example.com' }))
  assert.equal(r.ok, false)
  assert.equal(r.status, 403)
  assert.ok(/跨站/.test(r.reason), '原因应说明是跨站，实际: ' + r.reason)
})

await check('同主机不同端口 → 视为跨站（Origin 含端口）', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: 'http://127.0.0.1:8080' }))
  assert.equal(r.ok, false, '端口不同就是不同源')
})

await check('Origin 无法解析 → 拒', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: 'not a url' }))
  assert.equal(r.ok, false)
  assert.ok(/无法解析/.test(r.reason), '实际: ' + r.reason)
})

await check('Origin 为 "null"（沙箱 iframe）→ 拒', () => {
  // 沙箱化 iframe 的 Origin 是字符串 "null"，能被 URL 解析成一个奇怪的 host，
  // 但不该等于本机 host，因此必须拒。
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: 'null' }))
  assert.equal(r.ok, false)
})

// ------------------------------------------ 无 Origin 放行（宽松策略核心）

await check('无 Origin 头 → 放行（curl / 测试 / 桌面客户端）', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964' }))
  assert.equal(r.ok, true, '这是宽松策略的核心：不拦非浏览器请求')
})

await check('Origin 为空串 → 视为无 Origin，放行', () => {
  const r = checkTrust(req({ host: '127.0.0.1:50964', origin: '' }))
  assert.equal(r.ok, true, JSON.stringify(r))
})

// ------------------------------------------------ 健壮性

await check('req 为 null / 无 headers → 不崩，按拒绝处理', () => {
  assert.equal(checkTrust(null).ok, false)
  assert.equal(checkTrust({}).ok, false)
})

await check('拒绝时一定带 status 与 reason（便于日志定位）', () => {
  const r = checkTrust(req({ host: 'evil.com' }))
  assert.equal(typeof r.status, 'number')
  assert.equal(typeof r.reason, 'string')
  assert.ok(r.reason.length > 0)
})

console.log('')
console.log(failed === 0 ? '全部通过' : failed + ' 项失败')
if (failed !== 0) process.exitCode = 1
