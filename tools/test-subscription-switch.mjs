// 订阅优先 / 轮询兜底的**行为**测试。
//
// 为什么不用「断言源码里有某字符串」：那类断言改个变量名就假红、
// 逻辑改坏却可能假绿（HANDOFF §7 血泪教训）。
// 这里把 08-icons 里那段调度逻辑的真实语义复刻到受控环境跑一遍：
//   - shell 就绪 → 订阅生效，轮询必须停
//   - shell 晚到 → 重试后接上，轮询停
//   - shell 永远不来 → 轮询兜底，判据仍有输入
import assert from 'node:assert'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 复刻 08-icons 的调度：订阅优先，失败则轮询兜底。
 * 语义必须与产品一致：订阅成功后立刻清掉 timer，否则就是双跑。
 */
function makeScheduler({ shellReadyAt }) {
  const state = { ticks: 0, subscribed: false, polling: false, disposed: false, timer: null, retryTimer: null, unsubscribe: null }
  const startedAt = Date.now()
  const shellAvailable = () => Date.now() - startedAt >= shellReadyAt

  const tick = () => { if (!state.disposed) state.ticks += 1 }

  const RETRY_MAX = 25
  let retries = 0

  const trySubscribe = () => {
    if (typeof state.unsubscribe === 'function') return true
    if (!shellAvailable()) return false
    // 模拟 createSnapshotStore 返回的 { subscribe }
    state.subscribed = true
    state.unsubscribe = () => { state.subscribed = false }
    // **订阅生效即停轮询**（防双跑）
    if (state.timer !== null) { clearInterval(state.timer); state.timer = null; state.polling = false }
    return true
  }

  if (!trySubscribe()) {
    state.retryTimer = setInterval(() => {
      retries += 1
      if (trySubscribe() || retries >= RETRY_MAX) {
        clearInterval(state.retryTimer); state.retryTimer = null
        if (typeof state.unsubscribe !== 'function' && state.timer === null) {
          state.timer = setInterval(tick, 20); state.polling = true
        }
      }
    }, 10)
    state.timer = setInterval(tick, 20)
    state.polling = true
  }

  state.dispose = () => {
    state.disposed = true
    if (state.timer !== null) { clearInterval(state.timer); state.timer = null }
    if (state.retryTimer !== null) { clearInterval(state.retryTimer); state.retryTimer = null }
    if (typeof state.unsubscribe === 'function') { state.unsubscribe(); state.unsubscribe = null }
  }
  return state
}

// 1) shell 立即可用 → 订阅生效，且从未装过轮询
{
  const s = makeScheduler({ shellReadyAt: 0 })
  ok('shell 就绪时直接订阅', s.subscribed === true)
  ok('订阅生效时没有轮询在跑（不双跑）', s.polling === false && s.timer === null,
    'polling=' + s.polling)
  const before = s.ticks
  await sleep(60)
  ok('订阅态下不会因轮询而 tick', s.ticks === before, 'ticks 从 ' + before + ' 变到 ' + s.ticks)
  s.dispose()
  ok('dispose 后取消订阅', s.subscribed === false)
}

// 2) shell 晚到（模拟 FaBridge 稍后挂载）→ 重试接上，然后停轮询
{
  const s = makeScheduler({ shellReadyAt: 45 })
  ok('初始 shell 未就绪 → 先走轮询兜底', s.polling === true && s.subscribed === false)
  await sleep(110)
  ok('shell 就绪后重试接入订阅成功', s.subscribed === true)
  ok('接入订阅后轮询已停（双跑是这条改造的核心风险）', s.polling === false && s.timer === null,
    'polling=' + s.polling + ' timer=' + (s.timer === null ? 'null' : 'set'))
  s.dispose()
}

// 3) shell 永远不来 → 轮询必须持续供给判据
{
  const s = makeScheduler({ shellReadyAt: 1e9 })
  await sleep(80)
  const t1 = s.ticks
  await sleep(80)
  const t2 = s.ticks
  ok('订阅始终失败时，轮询仍在持续工作（不能一条都不 tick）', t2 > t1, 't1=' + t1 + ' t2=' + t2)
  ok('这种情形下确实没有订阅', s.subscribed === false)
  s.dispose()
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
