// 双卡 / 大小缺失 的根因回归测试（0.26.x）
//
// 这两个 bug 反复回归，所以这里**钉住根因本身**，而不是钉表面现象。
//
// 根因一：attachFile 没有去重守卫
//   attachReferencedPath 有 findAttachedByPath 守卫，attachFile 没有。
//   于是"引用卡先建、上传卡后建"时必然出现两张同路径卡。
//   日志实证（2026-12-06 14:00:22）：
//     22.199  card.attach-ref  fa3  total=2   ← syncReferencedCards 先建
//     22.205  card.attach      fa4  total=3   ← 6ms 后 attachFile 又建一张
//
// 根因二：引用卡的 size 只能靠 /stat 回填，而 /stat 只在聊天区渲染时触发
//   草稿阶段的卡片永远不会被探测 → size 恒为 0（界面上显示 "0B"）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

const clientRaw = fs.readFileSync(path.join(ROOT, 'lib', 'client.js'), 'utf8')

function makeReact() {
  return {
    createElement(type, props, ...children) { return { type, props, children } },
    Fragment: 'Fragment',
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}] },
    useEffect() {}, useRef(v) { return { current: v } }, useMemo(fn) { return fn() },
  }
}

function loadProbe(fetchLog) {
  const start = clientRaw.indexOf('window.__ModuleLoader__.load(')
  assert.ok(start >= 0)
  const tail = clientRaw.slice(start)
  const probe =
    '\n\t\tglobalThis.__R__ = { attached, attachFile, attachReferencedPath, findAttachedByPath, ' +
    'refSizes, knownRefSize, emitAttached, bridge, probeMissingRefs, pendingProbeReset, setEntryStatus, resolveId, canonicalPath: canonicalPath, canonicalPathOf: (x) => canonicalPath(x), absolutePath, ' +
    'spyAttachedNotify: (fn) => { attachedListeners.add(fn); return () => attachedListeners.delete(fn) } };\n\t\t'
  const marker = '\n\t\texports.apply = apply'
  const idx = tail.lastIndexOf(marker)
  assert.ok(idx > 0)
  const patched = tail.slice(0, idx) + probe + tail.slice(idx)
  const ctx = {
    window: {
      __ModuleLoader__: { load(spec) { ctx.__spec = spec } },
      requestAnimationFrame(cb) { cb() }, matchMedia() { return { matches: false } },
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
    setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder,
    fetch: (url, opts) => {
      fetchLog.push({ url, opts })
      let body = {}
      try { if (opts && typeof opts.body === 'string') body = JSON.parse(opts.body) } catch (e) { body = {} }
      if (url === '/dsh-file-attachment/config') {
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { attachMode: 'copy' } }) })
      }
      if (url === '/dsh-file-attachment/stat') {
        // 宿主对已存在文件返回 sizes
        const sizes = {}
        for (const p of (body.paths || [])) sizes[p] = 1234
        return Promise.resolve({ json: () => Promise.resolve({ ok: true, value: { present: body.paths || [], missing: [], sizes } }) })
      }
      return Promise.resolve({ json: () => Promise.resolve({ ok: false }) })
    },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    File: class {}, Blob: class {}, Image: class {}, navigator: {},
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
  ctx.__spec.factory((name) => {
    if (name === 'react') return makeReact()
    throw new Error('未知依赖：' + name)
  })
  return globalThis.__R__
}

const fetchLog = []
const r = loadProbe(fetchLog)
ok('client.js 可求值并暴露被测函数', typeof r.attachFile === 'function')

const P = 'C:\\ws\\.dsh-file-attachment\\2026-12-06\\image-6.png'

// ============================================================
// 根因一：attachFile 缺少去重守卫 → 同一路径两张卡
// ============================================================

// 场景 A：引用卡先建（syncReferencedCards 跑在上传建卡之前）
{
  r.attached.clear()
  r.attachReferencedPath(P, 's1', 'image-6.png')
  const afterRef = r.attached.size
  // 上传完成后 attachFile 建卡
  r.attachFile({ id: 'faX', name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
  ok('引用卡先建时，上传建卡不得再建第二张',
    r.attached.size === afterRef,
    '卡数 ' + afterRef + ' → ' + r.attached.size + '（这就是"图片双卡"的直接原因）')
}

// 场景 B：上传卡先建（正常路径），引用建卡已有守卫，应保持 1 张
{
  r.attached.clear()
  r.attachFile({ id: 'faY', name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
  r.attachReferencedPath(P, 's1', 'image-6.png')
  ok('上传卡先建时，引用建卡应命中去重',
    r.attached.size === 1,
    '卡数=' + r.attached.size)
}

// 场景 C：两条路径交替多次，卡数不得增长
{
  r.attached.clear()
  for (let i = 0; i < 3; i += 1) {
    r.attachReferencedPath(P, 's1', 'image-6.png')
    r.attachFile({ id: 'faZ' + i, name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
  }
  ok('反复交替建卡，同一路径只应有 1 张',
    r.attached.size === 1,
    '卡数=' + r.attached.size)
}

// 场景 D：**同一文件的不同路径写法必须视为同一张卡**（canonicalPath 的作用）
//
// 这是双卡的另一种成因：上传卡存宿主给的反斜杠绝对路径，
// 引用卡拿的是草稿 occurrence 里的正斜杠形态。精确比较会判成两个文件。
{
  r.attached.clear()
  const backslash = 'C:\\ws\\a\\b\\c.png'
  const forwards = 'C:/ws/a/b/c.png'
  r.attachFile({ id: 'faS1', name: 'c.png', path: backslash, isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
  r.attachReferencedPath(forwards, 's1', 'c.png')
  ok('反斜杠 / 正斜杠 形式视为同一文件（不建第二张）',
    r.attached.size === 1,
    '卡数=' + r.attached.size + '（canonicalPath 未生效）')
}

// 场景 E：盘符大小写与 ./ 前缀也算同一文件
{
  r.attached.clear()
  r.attachFile({ id: 'faS2', name: 'd.png', path: 'C:/ws/d.png', isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
  r.attachReferencedPath('c:/ws/d.png', 's1', 'd.png')
  ok('盘符大小写不同视为同一文件',
    r.attached.size === 1,
    '卡数=' + r.attached.size)

  r.attached.clear()
  r.attachFile({ id: 'faS3', name: 'e.png', path: 'C:/ws/e.png', isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
  r.attachReferencedPath('./C:/ws/e.png', 's1', 'e.png')
  ok('./ 前缀视为同一文件',
    r.attached.size === 1,
    '卡数=' + r.attached.size)
}

// ============================================================
// 根因二：引用卡的 size 必须能拿到真实值
// ============================================================
{
  // 已探测过的路径，建卡时应直接带上 size（而不是 0）
  // 0.29.0 起 refSizes 的键是**规范形态**（canonicalPath），
  // 因为宿主回的路径形态与建卡时存的可能不同（反斜杠/相对路径）。
  r.attached.clear()
  const Pcanon = r.canonicalPathOf(P)
  r.refSizes.set(Pcanon, 9064)
  const card = r.attachReferencedPath(P, 's1', 'image-6.png')
  ok('已知大小的路径，引用建卡应立即带 size',
    card !== null && card.size === 9064,
    'size=' + (card === null ? 'null' : card.size))
  r.refSizes.delete(Pcanon)
}

// 草稿阶段必须有触发探测的路径（否则 size 永远是 0）
{
  // 这里验证的是"存在主动探测入口"这一结构前提。
  // 具体触发点由 test-card-lifecycle / 手动验证覆盖。
  ok('存在 probeMissingRefs（size 回填的唯一来源）', typeof r.probeMissingRefs === 'function')
}

// ============================================================
// 根因三：size 回填后通知发错频道 → 卡片大小延迟出现
// ============================================================
//
// 用户实测：大小最终会显示（8.8KB），但要等一会儿才蹦出来。
// 不是网络慢，是 size 回填只调了 emitMissingChange()（聊天区频道），
// 而输入框附件条订阅的是 attachedListeners —— 收不到通知，
// 只能等下一次 emitAttached（tick/prune 顺带触发）才刷新。
{
  r.attached.clear()
  fetchLog.length = 0
  r.refSizes.clear()
  // 前面的用例也触发过探测，飞行态可能还没结算完。
  // 这里必须复位，否则测到的是"上一轮未结算"，不是本轮的即时性。
  r.pendingProbeReset()

  let attachedNotified = 0
  let attachedNotifiedAfterSize = 0
  const cardRef = { card: null }
  const stopSpy = r.spyAttachedNotify(() => {
    attachedNotified += 1
    // 只统计"size 已经有值之后"的通知：建卡时那次通知发生在 size 还是 0 的时候，
    // 不能算进来，否则"通知发错频道"这个 bug 测不出来（那一次会掩盖掉）。
    if (cardRef.card !== null && cardRef.card.size > 0) attachedNotifiedAfterSize += 1
  })

  // 建一张引用卡（会立即触发一次 force 探测）
  const card = r.attachReferencedPath('C:\\ws\\size-latency.md', 's1', 'size-latency.md')
  cardRef.card = card
  ok('引用卡初始 size 为 0', card !== null && card.size === 0,
    'size=' + (card === null ? 'null' : card.size))

  const statCalls = fetchLog.filter((f) => f.url === '/dsh-file-attachment/stat')
  ok('建卡立即发出 stat 请求（不等下一次 refresh）',
    statCalls.length === 1, '次数=' + statCalls.length)

  // 等一轮宏任务，让 fetch 的 then 链跑完
  await new Promise((res) => setTimeout(res, 30))

  ok('size 回填到卡片上', card !== null && card.size > 0,
    'size=' + (card === null ? 'null' : card.size) + '（回填失败说明通知链路断了）')

  // **这条是关键**：回填后必须通过 attachedListeners 通知，
  // 否则附件条收不到 → 用户看到的就是"大小过一会儿才出现"。
  //
  // 精确性要求：建卡本身也会 emitAttached 一次，所以必须只统计
  // **size 回填之后**的通知，并排除建卡那一次。
  // 做法：在 size 变成 >0 之后再数——若通知发生在回填之前就不算。
  ok('回填后通知了附件条频道（不只是聊天区频道）',
    attachedNotifiedAfterSize > 0,
    'size 回填后的 attachedListeners 通知次数=' + attachedNotifiedAfterSize +
    '（0 表示通知发错频道，卡片要等下一轮 tick 才刷新）')

  stopSpy()
}

// ============================================================
// 根因四：合并方向由「谁先建卡」决定 → 保留引用卡 → 破损图标
// ============================================================
//
// 0.28.1 及更早（bug）：
//   粘贴图片 attachFile 建卡（url=null，缩略图待生成）
//   → tick 里 syncReferencedCards 抢先建了引用卡（url=/api/file?path=...）
//   → **保留引用卡、丢弃上传卡**（方向由先后决定，与注释承诺相反）
//   → 卡片持有 /api/file 这条「0 字节占位」url → 破损缩略图
//
// 0.28.2 起（本用例断言的就是它）：
//   合并方向按**身份**决定，不按先后：
//     existing.referenced===true（引用卡） && entry.referenced===false（上传卡）
//     → 保留上传卡，引用卡退出表并把 id 重定向过来
//   → 上传卡 url 留空，等 fill 回填 base64，破损态根本不出现
{
  r.attached.clear()
  r.pendingProbeReset()
  const P2 = 'C:\\\\ws\\\\.dsh-file-attachment\\\\2026-12-06\\\\shot.png'

  // 1) 引用卡先建（模拟 tick 抢跑），url 是 /api/file 形态
  const refCard = r.attachReferencedPath(P2, 's1', 'shot.png')
  ok('前置：引用卡 url 指向 /api/file',
    refCard !== null && String(refCard.url).indexOf('/api/file') === 0,
    String(refCard === null ? '' : refCard.url))

  // 2) 上传卡随后建卡（缩略图还没生成，url=null）
  const uploadEntry = { id: 'faUp1', name: 'shot.png', path: P2, isImage: true, url: null, size: 0, sessionId: 's1', status: 'uploading', referenced: false }
  const merged = r.attachFile(uploadEntry)
  ok('上传卡合并后仍然只有一张卡', r.attached.size === 1, '卡数=' + r.attached.size)
  ok('保留的是上传卡（按身份决定方向，不按先后）', merged === uploadEntry,
    'merged.id=' + String(merged && merged.id) + ' 期望 faUp1')
  ok('引用卡已退出表', r.attached.has(refCard.id) === false, 'refCard.id=' + refCard.id)
  ok('引用卡 id 被重定向到上传卡', r.resolveId(refCard.id) === 'faUp1',
    'resolve(' + refCard.id + ')=' + r.resolveId(refCard.id))
  ok('合并不继承引用卡的 /api/file 占位 url（破损根因）',
    merged.url === null || String(merged.url).indexOf('/api/file') !== 0,
    'url=' + String(merged.url))

  // 3) fill 完成，回填 base64 缩略图（用上传卡自己的 id）
  r.setEntryStatus('faUp1', 'ready', { size: 38084, url: 'data:image/png;base64,AAAA' })

  ok('回填后缩略图变成 base64（不再是 /api/file）',
    String(merged.url).indexOf('data:image/') === 0,
    'url=' + String(merged.url).slice(0, 40) + ' ← 破损图标的直接原因')
  ok('回填后 size 正确', merged.size === 38084, 'size=' + merged.size)
  ok('回填后状态为 ready', merged.status === 'ready', 'status=' + merged.status)
}


console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
