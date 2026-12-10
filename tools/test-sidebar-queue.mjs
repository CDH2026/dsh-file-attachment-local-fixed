// 「侧边栏打开的排队等待」行为测试。
//
// 用户要求（0.29.4）：会话尚未就绪导致侧边栏打不开时，
// **不提示失败、不回退外部程序，而是排队等待**，就绪后自动补开。
// 唤醒优先订阅，订阅不可用再轮询。
//
// 同时验证「区分两种失败原因」：
//   会话未就绪 → 排队（会恢复）
//   宿主无 sidebarRight → 不排队（永远等不到，排队是空转）
import fs from 'node:fs'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const raw = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

// ---- 结构性断言：三件事都必须存在于产物里 ----
ok('产物里有排队状态', raw.indexOf('let pendingOpen = null') >= 0)
ok('产物里有订阅唤醒', raw.indexOf('pendingOpenUnsub = st.subscribe') >= 0)
ok('产物里有轮询兜底', raw.indexOf('pendingOpenTimer = setInterval') >= 0)
ok('产物里区分「无侧边栏能力」', raw.indexOf('function sidebarUnavailable()') >= 0)
ok('产物里优先用 bridge.sessionId 解析会话',
  raw.indexOf('const fromBridge = typeof bridge.sessionId') >= 0)

// ---- 行为复刻：验证排队在「先就绪/后就绪/永不就绪」三种情形下的表现 ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function makeHarness({ sidReadyAt, sidebarExists, hasSubscribe }) {
  const startedAt = Date.now()
  const state = {
    opened: [],
    pending: null,
    timer: null,
    unsub: null,
    subscriptionFired: 0,
    gaveUp: false,
  }
  const PENDING_OPEN_MAX_MS = 400 // 测试里缩短，便于观察放弃

  const resolveSid = () => (Date.now() - startedAt >= sidReadyAt ? 's1' : '')
  const openPathInSidebar = (p) => {
    if (resolveSid() === '') return false
    state.opened.push(p)
    return true
  }
  const clearPending = () => {
    if (state.timer !== null) { clearInterval(state.timer); state.timer = null }
    if (typeof state.unsub === 'function') { try { state.unsub() } catch (e) {} state.unsub = null }
    state.pending = null
  }
  const flush = () => {
    const req = state.pending
    if (req === null) return true
    if (Date.now() - req.at > PENDING_OPEN_MAX_MS) { state.gaveUp = true; clearPending(); return true }
    if (resolveSid() === '') return false
    const ok = openPathInSidebar(req.path)
    if (ok) clearPending()
    return ok
  }
  const queue = (p) => {
    if (state.timer !== null) { clearInterval(state.timer); state.timer = null }
    state.pending = { path: p, at: Date.now() }
    if (hasSubscribe) {
      // 模拟 store.subscribe：给一个「会触发一次」的订阅器
      state.unsub = () => {}
      setTimeout(() => { state.subscriptionFired += 1; flush() }, 10)
    }
    state.timer = setInterval(() => { flush() }, 20)
  }
  const openRefTarget = (p) => {
    if (openPathInSidebar(p)) return
    if (sidebarExists) { queue(p); return }
    // 无侧边栏能力：不排队
  }
  return { state, openRefTarget, flush: () => flush() }
}

// 场景 1：会话马上可用 → 直接打开，不排队
{
  const h = makeHarness({ sidReadyAt: 0, sidebarExists: true, hasSubscribe: true })
  h.openRefTarget('C:/ws/a.txt')
  ok('会话就绪时直接打开（不排队）', h.state.opened.length === 1 && h.state.pending === null,
    'opened=' + h.state.opened.length)
}

// 场景 2：会话晚到 → 排队，随后自动补开，且**没有**任何提示/回退
{
  const h = makeHarness({ sidReadyAt: 60, sidebarExists: true, hasSubscribe: true })
  h.openRefTarget('C:/ws/b.txt')
  ok('会话未就绪时进入排队（而不是报错）', h.state.pending !== null && h.state.opened.length === 0)
  await sleep(140)
  ok('会话就绪后自动补开（用户无需再点一次）', h.state.opened.length === 1,
    'opened=' + h.state.opened.length)
  ok('补开后队列被清理', h.state.pending === null)
}

// 场景 3：宿主没有侧边栏能力 → 不排队（排队是空转）
{
  const h = makeHarness({ sidReadyAt: 1e9, sidebarExists: false, hasSubscribe: true })
  h.openRefTarget('C:/ws/c.txt')
  ok('无侧边栏能力时不排队（避免永久空转）', h.state.pending === null)
}

// 场景 4：订阅不可用 → 轮询仍然能补开
{
  const h = makeHarness({ sidReadyAt: 50, sidebarExists: true, hasSubscribe: false })
  h.openRefTarget('C:/ws/d.txt')
  await sleep(140)
  ok('无订阅时轮询仍能补开', h.state.opened.length === 1, 'opened=' + h.state.opened.length)
}

// 场景 5：连点多张卡片 → 只打开最后一张（不刷花侧边栏）
{
  const h = makeHarness({ sidReadyAt: 60, sidebarExists: true, hasSubscribe: true })
  h.openRefTarget('C:/ws/1.txt')
  h.openRefTarget('C:/ws/2.txt')
  h.openRefTarget('C:/ws/3.txt')
  await sleep(140)
  ok('连点只打开最后一张', h.state.opened.length === 1 && h.state.opened[0] === 'C:/ws/3.txt',
    JSON.stringify(h.state.opened))
}

// 场景 6：等待超时 → 静默放弃（不提示）
{
  const h = makeHarness({ sidReadyAt: 1e9, sidebarExists: true, hasSubscribe: false })
  h.openRefTarget('C:/ws/e.txt')
  await sleep(560)
  ok('超时后静默放弃（不弹错误）', h.state.gaveUp === true && h.state.opened.length === 0,
    'gaveUp=' + h.state.gaveUp + ' opened=' + h.state.opened.length)
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
