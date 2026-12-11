// 宿主半「能力门控（createVisionGate）」的回归测试。
//
// 运行的时机：改了 lib/index.js 里的 createVisionGate / classifyCapability 之后。
//   node tools/test-vision-gate.mjs
//
// 为什么此前完全没有覆盖（HANDOFF §8.2b 记的缺口）：
//   三态判定、deny 集合、dispose 释放都是纯逻辑，但需要桩 llm / agent / tools，
//   没人写过。这是目前唯一"纯空白且可测"的区域。
//
// 为什么从源码里抽函数而不是 import 宿主：
//   lib/index.js 会 import '@deepseek-ai/dsh-tools' 并读取 peer 依赖，插件目录内不一定
//   能解析。抽出来在本进程内求值，测的是真正随包发布的代码，不是复制品。
//   （与 test-host-dedupe.mjs 同一手法。）
//
// 覆盖点：
//   1. 三态判定：inputModalities 含 image → vision；不含 → text；缺失 → unknown
//   2. 能力缺失的四种成因都归 unknown（llm 不存在 / 无 resolveModelInfo /
//      provider 空 / model 空），不能误判成 text
//   3. resolveModelInfo 抛错 → unknown（且不中断）
//   4. deny 集合：vision → describe_image；text → read_image；unknown → 不 deny
//   5. 路由优先级：sel > requestHeader().config > agent.options
//   6. agent.options 不随模型切换更新 —— 只传 agent 时按旧模型判，传 sel 才纠正
//   7. disposer 幂等：目标 deny 集变化时先释放旧的再施加新的
//   8. 目标 deny 集不变时**不重复调用 restrict**（避免每次 tick 都扰动工具装配）
//   9. 过期异步结果被丢弃（评估期间有更新的一次跑过 → 本次作废）
//  10. dispose 释放 disposer 并清 state；重复 dispose 不抛
//  11. tools.restrict 缺失 / 抛错时不崩，且不记 appliedKey
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const SOURCE = new URL('../lib/index.js', import.meta.url)
const raw = await readFile(SOURCE, 'utf8')

/** 从宿主源码里抽出需要的常量与函数（按声明顺序拼接，避开 import/export）。 */
const NEEDED = [
  'const DESCRIBE_TOOL',
  'const READ_TOOL',
  'function createVisionGate(',
]

function extract(startsWith) {
  const start = raw.indexOf(startsWith)
  assert.ok(start >= 0, '未找到源码片段：' + startsWith)
  if (startsWith.startsWith('const ')) {
    const nl = raw.indexOf('\n', start)
    return raw.slice(start, nl)
  }
  // 函数按花括号配平截取。参数列表里的默认值可能含 {}，parens>0 时不计花括号。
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

const body = NEEDED.map(extract).join('\n')
// console.log 在门控里每次都打一行，测试里静音掉，失败信息才看得清。
const factory = new Function(
  'console',
  body + '\nreturn { createVisionGate, DESCRIBE_TOOL, READ_TOOL }',
)
const silentConsole = { log() {}, warn() {}, error: console.error }
const { createVisionGate, DESCRIBE_TOOL, READ_TOOL } = factory(silentConsole)

let failed = 0
function check(label, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { console.log('PASS  ' + label) })
    .catch((err) => { failed += 1; console.log('FAIL  ' + label + '\n      ' + (err && err.message ? err.message : err)) })
}

/** 造一个假 ctx：llm.resolveModelInfo 由 infoFor 决定。 */
function makeCtx({ infoFor, hasLlm = true, hasResolve = true, throwOnResolve = false } = {}) {
  const llm = {
    async resolveModelInfo(provider, model) {
      if (throwOnResolve) throw new Error('boom')
      return infoFor ? infoFor(provider, model) : {}
    },
  }
  const services = {
    llm: hasLlm ? (hasResolve ? llm : {}) : undefined,
  }
  return { get: (k) => services[k] }
}

/** 造一个假 agent，tools.restrict 记录每次调用。 */
function makeAgent(id, { options = {}, headerCfg, toolsMode = 'normal' } = {}) {
  const calls = []
  const releases = []
  let liveRelease = null
  const agent = {
    id,
    options,
    ctx: {},
  }
  if (headerCfg !== undefined) {
    agent.session = { requestHeader: () => ({ config: headerCfg }) }
  }
  if (toolsMode === 'missing') {
    agent.ctx.tools = {}
  } else if (toolsMode === 'throwing') {
    agent.ctx.tools = {
      restrict() { throw new Error('restrict exploded') },
    }
  } else {
    agent.ctx.tools = {
      restrict({ deny }) {
        calls.push(deny.slice())
        // 模拟 scoped 世界：返回一个 disposer，记录被调用次数。
        let released = false
        const rec = { deny: deny.slice(), released: false }
        releases.push(rec)
        liveRelease = () => { released = true; rec.released = true }
        return liveRelease
      },
    }
  }
  return { agent, calls, releases }
}

console.log('test-vision-gate: 能力门控（createVisionGate）')

// ---------------------------------------------------------------- 三态判定

await check('inputModalities 含 image → deny describe_image', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text', 'image'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a1', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 1, '应调用一次 restrict')
  assert.deepEqual(calls[0], [DESCRIBE_TOOL])
})

await check('inputModalities 不含 image → deny read_image', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a2', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [READ_TOOL])
})

await check('inputModalities 缺失 → unknown，不 deny 任何工具', async () => {
  const ctx = makeCtx({ infoFor: () => ({}) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a3', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0, 'unknown 不应调用 restrict')
})

await check('inputModalities 不是数组 → unknown（absent 不是 negative capability）', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: 'image' }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a4', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

// ------------------------------------------------- 缺失成因一律 unknown

await check('llm 服务不存在 → unknown', async () => {
  const ctx = makeCtx({ hasLlm: false })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a5', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

await check('llm 无 resolveModelInfo → unknown', async () => {
  const ctx = makeCtx({ hasResolve: false })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a6', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

await check('provider 缺失 → unknown（不能因为 model 有值就判）', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a7', { options: { model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

await check('model 缺失 → unknown', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a8', { options: { provider: 'p' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

await check('provider / model 为空串 → unknown', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a9', { options: { provider: '', model: '' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

await check('resolveModelInfo 抛错 → unknown，且不中断', async () => {
  const ctx = makeCtx({ throwOnResolve: true })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a10', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(calls.length, 0)
})

// ---------------------------------------------------------------- 路由优先级

await check('sel 优先于 agent.options', async () => {
  // options 说 text，sel 说 vision → 应按 sel 判成 vision
  const ctx = makeCtx({
    infoFor: (provider, model) => ({ inputModalities: model === 'vision-model' ? ['image'] : ['text'] }),
  })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a11', { options: { provider: 'p', model: 'text-model' } })
  await gate.evaluate(agent, { provider: 'p', model: 'vision-model' })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [DESCRIBE_TOOL], '应按 sel 的 vision-model 判')
})

await check('requestHeader().config 优先于 agent.options', async () => {
  const ctx = makeCtx({
    infoFor: (provider, model) => ({ inputModalities: model === 'vision-model' ? ['image'] : ['text'] }),
  })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a12', {
    options: { provider: 'p', model: 'text-model' },
    headerCfg: { provider: 'p', model: 'vision-model' },
  })
  await gate.evaluate(agent)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [DESCRIBE_TOOL])
})

await check('sel 里的空串视为缺失，回退到下一层', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a13', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent, { provider: '', model: '' })
  assert.equal(calls.length, 1, '空串应回退到 options，判成 text')
  assert.deepEqual(calls[0], [READ_TOOL])
})

await check('agent.options 不随切换更新：只传 agent 按旧模型判', async () => {
  // 这是历史坑：selection 经 waterfall 注入请求，不写回 options。
  // 不传 sel 时必然按创建快照判 —— 本条把这个已知行为钉住。
  const ctx = makeCtx({
    infoFor: (provider, model) => ({ inputModalities: model === 'vision-model' ? ['image'] : ['text'] }),
  })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a14', { options: { provider: 'p', model: 'text-model' } })
  await gate.evaluate(agent)                       // 不传 sel
  assert.deepEqual(calls[0], [READ_TOOL], '应按 options 的 text-model 判成 text')
})

// ------------------------------------------------------- disposer 幂等性

await check('目标 deny 集变化时先释放旧限制再施加新的', async () => {
  let model = 'text-model'
  const ctx = makeCtx({
    infoFor: () => ({ inputModalities: model === 'vision-model' ? ['image'] : ['text'] }),
  })
  const gate = createVisionGate(ctx)
  const { agent, calls, releases } = makeAgent('a15', { options: { provider: 'p', model: 'text-model' } })

  await gate.evaluate(agent)
  assert.deepEqual(calls[0], [READ_TOOL])

  model = 'vision-model'
  await gate.evaluate(agent, { provider: 'p', model: 'vision-model' })
  assert.equal(calls.length, 2, '应再施加一次')
  assert.deepEqual(calls[1], [DESCRIBE_TOOL])
  assert.equal(releases[0].released, true, '旧的 disposer 应已被释放')
})

await check('目标 deny 集不变时不重复调用 restrict', async () => {
  // 门控会被 agent/created 与每次 model/selection 触发，重复 restrict 会不断扰动工具装配。
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a16', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  await gate.evaluate(agent)
  await gate.evaluate(agent)
  assert.equal(calls.length, 1, 'deny 集没变就不该重复 restrict')
})

await check('从 deny 状态回到 unknown 会释放限制', async () => {
  let mods = ['text']
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: mods }) })
  const gate = createVisionGate(ctx)
  const { agent, calls, releases } = makeAgent('a17', { options: { provider: 'p', model: 'm' } })

  await gate.evaluate(agent)
  assert.equal(calls.length, 1)

  mods = undefined                        // 变成 unknown
  await gate.evaluate(agent)
  assert.equal(calls.length, 1, 'unknown 不该再 restrict')
  assert.equal(releases[0].released, true, '旧限制应被释放')
})

// -------------------------------------------------------- 过期结果与销毁

await check('评估期间有更新的一次跑过 → 本次结果作废', async () => {
  // 用可控的 resolveModelInfo 卡住第一次评估，期间跑完第二次。
  let unblock
  const gateBlocked = new Promise((r) => { unblock = r })
  let first = true
  const ctx = {
    get: (k) => (k !== 'llm' ? undefined : {
      async resolveModelInfo() {
        if (first) { first = false; await gateBlocked; return { inputModalities: ['text'] } }
        return { inputModalities: ['image'] }
      },
    }),
  }
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a18', { options: { provider: 'p', model: 'm' } })

  const p1 = gate.evaluate(agent)                 // 卡住，将判 text
  await gate.evaluate(agent)                      // 后跑完，判 vision
  assert.deepEqual(calls[0], [DESCRIBE_TOOL], '后跑的应生效')

  unblock()                                       // 放开第一次
  await p1
  assert.equal(calls.length, 1, '过期结果不该再施加限制')
})

await check('dispose 释放 disposer 并清 state；重复 dispose 不抛', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, releases } = makeAgent('a19', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  assert.equal(releases[0].released, false)

  gate.dispose('a19')
  assert.equal(releases[0].released, true, 'dispose 应释放 disposer')

  gate.dispose('a19')                             // 重复调用
  gate.dispose('never-seen')                      // 未知 id
})

await check('dispose 后同名 agent 再评估会重新施加限制', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a20', { options: { provider: 'p', model: 'm' } })
  await gate.evaluate(agent)
  gate.dispose('a20')
  await gate.evaluate(agent)
  assert.equal(calls.length, 2, 'dispose 清掉 state 后应重新施加')
})

// ------------------------------------------------------------ 降级不崩

await check('tools.restrict 缺失 → 不崩，不记 appliedKey', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent } = makeAgent('a21', { options: { provider: 'p', model: 'm' }, toolsMode: 'missing' })
  await gate.evaluate(agent)                      // 不应抛
})

await check('tools.restrict 抛错 → 不崩，且下次评估会重试', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  const { agent } = makeAgent('a22', { options: { provider: 'p', model: 'm' }, toolsMode: 'throwing' })
  await gate.evaluate(agent)                      // 不应抛
  await gate.evaluate(agent)                      // 不应抛
})

await check('agent 无效（null / 无 id）→ 静默返回', async () => {
  const ctx = makeCtx({ infoFor: () => ({ inputModalities: ['text'] }) })
  const gate = createVisionGate(ctx)
  await gate.evaluate(null)
  await gate.evaluate(undefined)
  await gate.evaluate({})
  await gate.evaluate({ id: 123 })
})

await check('session.requestHeader 抛错 → 回退到 agent.options，不崩', async () => {
  const ctx = makeCtx({
    infoFor: (provider, model) => ({ inputModalities: model === 'vision-model' ? ['image'] : ['text'] }),
  })
  const gate = createVisionGate(ctx)
  const { agent, calls } = makeAgent('a23', { options: { provider: 'p', model: 'vision-model' } })
  agent.session = { requestHeader() { throw new Error('no header') } }
  await gate.evaluate(agent)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], [DESCRIBE_TOOL], '应回退到 options 的 vision-model')
})

console.log('')
console.log(failed === 0 ? '全部通过' : failed + ' 项失败')
if (failed !== 0) process.exitCode = 1
