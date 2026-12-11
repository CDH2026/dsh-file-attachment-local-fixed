// 卡片「身份 / 去重 / 可见性 / chip 同步」回归测试（合并原三套碎片）。
//
// 运行：node tools/test-card-identity.mjs
//
// 合并来源（原为三个各自复制加载器的小文件，现统一到 harness-client）：
//   test-card-dedupe.mjs        双卡根因、size 回填、合并方向
//   test-chip-remove-sync.mjs   叉掉卡片 → chip 同步
//   test-session-switch-visible.mjs 切会话 → 卡片不消失
//
// 原则：**全部驱动真实产物函数**，不再复刻 canonicalPath/scanRefTokens，
// 也不断言源码文本（旧 test-session-switch-visible 有 3 条 indexOf 断言，
// 改个变量名就假红、改坏逻辑却可能假绿，已删除）。
//
// 可见性判据内联在 FaAttachments 组件里，无法直接导出，因此从**产物原文**
// 切片求值（切片随产物变化而变化，不会与实现脱节）。
import assert from 'node:assert/strict'
import { loadProbe, makeShell, CLIENT_SRC } from './harness-client.mjs'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass += 1; console.log('PASS  ' + name) }
  else { fail += 1; console.log('FAIL  ' + name + (extra === void 0 ? '' : '  → ' + extra)) }
}

const r = loadProbe()
ok('client.js 可求值并暴露内部函数', typeof r.attachFile === 'function' && typeof r.attached === 'object')

const P = 'C:\\ws\\.dsh-file-attachment\\2026-12-06\\image-6.png'

// ============================================================
// 一、双卡根因：attachFile 去重守卫 / 合并方向
// ============================================================

r.attached.clear()
r.attachReferencedPath(P, 's1', 'image-6.png')
const afterRef = r.attached.size
r.attachFile({ id: 'faX', name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
ok('引用卡先建时，上传建卡不得再建第二张', r.attached.size === afterRef,
  '卡数 ' + afterRef + ' → ' + r.attached.size)

r.attached.clear()
r.attachFile({ id: 'faY', name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
r.attachReferencedPath(P, 's1', 'image-6.png')
ok('上传卡先建时，引用建卡应命中去重', r.attached.size === 1, '卡数=' + r.attached.size)

r.attached.clear()
for (let i = 0; i < 3; i += 1) {
  r.attachReferencedPath(P, 's1', 'image-6.png')
  r.attachFile({ id: 'faZ' + i, name: 'image.png', path: P, isImage: true, url: null, size: 9064, sessionId: 's1', status: 'ready' })
}
ok('反复交替建卡，同一路径只应有 1 张', r.attached.size === 1, '卡数=' + r.attached.size)

r.attached.clear()
r.attachFile({ id: 'faS1', name: 'c.png', path: 'C:\\ws\\a\\b\\c.png', isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
r.attachReferencedPath('C:/ws/a/b/c.png', 's1', 'c.png')
ok('反斜杠 / 正斜杠 视为同一文件', r.attached.size === 1, '卡数=' + r.attached.size)

r.attached.clear()
r.attachFile({ id: 'faS2', name: 'd.png', path: 'C:/ws/d.png', isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
r.attachReferencedPath('c:/ws/d.png', 's1', 'd.png')
ok('盘符大小写不同视为同一文件', r.attached.size === 1, '卡数=' + r.attached.size)

r.attached.clear()
r.attachFile({ id: 'faS3', name: 'e.png', path: 'C:/ws/e.png', isImage: true, url: null, size: 10, sessionId: 's1', status: 'ready' })
r.attachReferencedPath('./C:/ws/e.png', 's1', 'e.png')
ok('./ 前缀视为同一文件', r.attached.size === 1, '卡数=' + r.attached.size)

// ---- 合并方向按身份（不按先后）：保留上传卡、id 重定向、不继承占位 url ----
{
  r.attached.clear()
  r.pendingProbeReset()
  const P2 = 'C:\\\\ws\\\\.dsh-file-attachment\\\\2026-12-06\\\\shot.png'
  const refCard = r.attachReferencedPath(P2, 's1', 'shot.png')
  ok('前置：引用卡 url 指向 /api/file',
    refCard !== null && String(refCard.url).indexOf('/api/file') === 0, String(refCard === null ? '' : refCard.url))

  const uploadEntry = { id: 'faUp1', name: 'shot.png', path: P2, isImage: true, url: null, size: 0, sessionId: 's1', status: 'uploading', referenced: false }
  const merged = r.attachFile(uploadEntry)
  ok('上传卡合并后仍只有一张卡', r.attached.size === 1, '卡数=' + r.attached.size)
  ok('保留的是上传卡（按身份决定方向）', merged === uploadEntry, 'merged.id=' + String(merged && merged.id))
  ok('引用卡已退出表', r.attached.has(refCard.id) === false)
  ok('引用卡 id 被重定向到上传卡', r.resolveId(refCard.id) === 'faUp1', 'resolve=' + r.resolveId(refCard.id))
  ok('合并不继承 /api/file 占位 url', merged.url === null || String(merged.url).indexOf('/api/file') !== 0, 'url=' + String(merged.url))

  r.setEntryStatus('faUp1', 'ready', { size: 38084, url: 'data:image/png;base64,AAAA' })
  ok('回填后缩略图变成 base64', String(merged.url).indexOf('data:image/') === 0, 'url=' + String(merged.url).slice(0, 40))
  ok('回填后 size 正确', merged.size === 38084, 'size=' + merged.size)
  ok('回填后状态为 ready', merged.status === 'ready', 'status=' + merged.status)
}

// ============================================================
// 二、size 回填：已知大小立即带上 / 探测后经附件条频道通知
// ============================================================
{
  r.attached.clear()
  const Pcanon = r.canonicalPath(P)
  r.refSizes.set(Pcanon, 9064)
  const card = r.attachReferencedPath(P, 's1', 'image-6.png')
  ok('已知大小的路径，引用建卡应立即带 size', card !== null && card.size === 9064,
    'size=' + (card === null ? 'null' : card.size))
  r.refSizes.delete(Pcanon)
}
{
  r.attached.clear()
  r.__fetchLog.length = 0
  r.refSizes.clear()
  r.pendingProbeReset()

  let notifiedAfterSize = 0
  const cardRef = { card: null }
  const stopSpy = r.spyAttachedNotify(() => {
    if (cardRef.card !== null && cardRef.card.size > 0) notifiedAfterSize += 1
  })
  const card = r.attachReferencedPath('C:\\ws\\size-latency.md', 's1', 'size-latency.md')
  cardRef.card = card
  ok('引用卡初始 size 为 0', card !== null && card.size === 0)
  ok('建卡立即发出 stat 请求', r.__fetchLog.filter((f) => f.url === '/dsh-file-attachment/stat').length === 1)

  await new Promise((res) => setTimeout(res, 30))
  ok('size 回填到卡片上', card !== null && card.size > 0, 'size=' + (card === null ? 'null' : card.size))
  ok('回填后通知了附件条频道（不只聊天区）', notifiedAfterSize > 0,
    'size 回填后的通知次数=' + notifiedAfterSize)
  stopSpy()
}

// ============================================================
// 三、chip 同步：叉掉卡片 → 草稿里的 chip 必须真的被删（驱动真实 removeDraftRefs）
// ============================================================
function removeRefsCase(label, cardPath, chipText, expectRemoved) {
  const shell = makeShell(chipText + ' 后面还有正文')
  shell._state.occurrences = [{ clipboardText: chipText, offset: 0, length: chipText.length }]
  r.bridge.shell = shell
  r.removeDraftRefs(cardPath)
  const stillHasChip = shell._state.draft.indexOf(chipText) >= 0
  ok(label, stillHasChip === !expectRemoved,
    'draft=' + JSON.stringify(shell._state.draft) + ' insertText 调用=' + shell._calls.insertText.length)
}

removeRefsCase('反斜杠 chip 能被正斜杠卡片路径删掉（核心 bug）',
  'C:/Users/user/.dsh/dsh-temptask/x/conv.js',
  '@C:\\Users\\user\\.dsh\\dsh-temptask\\x\\conv.js', true)
removeRefsCase('同形态路径仍能正常删除（无回归）',
  'C:/Users/user/.dsh/x/conv.js', '@C:/Users/user/.dsh/x/conv.js', true)
removeRefsCase('不相关的 chip 绝不会被误删',
  'C:/Users/user/.dsh/x/conv.js', '@C:\\Users\\user\\.dsh\\other\\keep.js', false)
r.bridge.shell = null

// ============================================================
// 四、可见性判据（从产物原文切片求值，不复刻）
// ============================================================
function buildVisibility() {
  const from = CLIENT_SRC.indexOf('let liveKeys = null')
  const to = CLIENT_SRC.indexOf('if (entries.length === 0) return null', from)
  if (from < 0 || to < 0) throw new Error('产物里找不到可见性判据切片（结构可能已改）')
  const block = CLIENT_SRC.slice(from, to)
  const factory = new Function(
    'bridge', 'attached', 'canonicalPath', 'readShellSnapshot',
    'function visibleSnapshot() {\nconst sid = bridge.sessionId\n' + block + '\nreturn entries\n}\nreturn visibleSnapshot',
  )
  return factory
}
const makeVisible = buildVisibility()

function vis(entries, { sid, occurrences }) {
  const shell = sid === '__none__' ? null : { state: { getSnapshot: () => ({ occurrences }) } }
  const attached = new Map(entries.map((e) => [e.id, e]))
  const fn = makeVisible({ sessionId: sid, shell }, attached, r.canonicalPath, r.readShellSnapshot)
  return fn()
}

const cardA = { id: 'fa1', path: 'C:/ws/a.js', sessionId: 's1', status: 'ready' }
const occA = [{ clipboardText: '@C:\\ws\\a.js', offset: 0, length: 10 }]

ok('切会话瞬间（sid 尚未刷新）草稿仍引用 → 卡片可见',
  vis([cardA], { sid: 's2', occurrences: occA }).length === 1)
ok('切回原会话卡片可见', vis([cardA], { sid: 's1', occurrences: occA }).length === 1)
ok('草稿里没有引用 → 卡片隐藏（避免幽灵卡）',
  vis([cardA], { sid: 's1', occurrences: [] }).length === 0)
const up = { id: 'fa2', path: 'C:/ws/b.png', sessionId: 's1', status: 'uploading' }
ok('上传中的卡片即使无 chip 也可见', vis([up], { sid: 's1', occurrences: [] }).length === 1)
ok('拿不到草稿 → 退回 ID 过滤（保持旧行为）',
  vis([cardA], { sid: 's1', occurrences: null }).length === 1)
const cardC = { id: 'fa3', path: 'C:\\ws\\c.md', sessionId: 's1', status: 'ready' }
ok('路径形态不一致也能正确判可见',
  vis([cardC], { sid: 's2', occurrences: [{ clipboardText: '@C:/ws/c.md', offset: 0, length: 9 }] }).length === 1)

console.log('')
if (fail === 0) console.log('全部通过  (' + pass + ' 项)')
else { console.log('失败 ' + fail + ' 项 / 通过 ' + pass + ' 项'); process.exitCode = 1 }
