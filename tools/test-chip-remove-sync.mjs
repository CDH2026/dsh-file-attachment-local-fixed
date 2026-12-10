// 「叉掉卡片 → 对应 chip 必须同步去掉」的回归测试。
//
// 失效链路（0.29.2 及更早）：
//   卡片里的 path 经 absolutePath/canonicalPath 归一化 → 正斜杠
//   chip 的 clipboardText 来自宿主返回的路径（Windows 反斜杠）→ 反斜杠
//   removeDraftRefs 用 `o.clipboardText !== plain && !== quoted` 精确比较
//   → **永远匹配不上** → chip 删不掉 → 卡片消失但 chip 还在
//   → 用户再删掉 chip 旁的空格时，syncReferencedCards 又按 chip 重建卡片（"复活"）
//
// 本测试直接调用产物里的 removeDraftRefs，用**反斜杠 chip + 正斜杠卡片路径**
// 的错配场景验证它会真的删掉那个 chip。
import fs from 'node:fs'
import assert from 'node:assert'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const raw = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

function extractFn(src, name) {
  const at = src.indexOf('function ' + name + '(')
  if (at < 0) throw new Error('not found: ' + name)
  let depth = 0, started = false, end = at
  for (let i = at; i < src.length; i++) {
    if (src[i] === '{') { depth++; started = true }
    else if (src[i] === '}') { depth--; if (started && depth === 0) { end = i + 1; break } }
  }
  return src.slice(at, end)
}

const fnSrc = extractFn(raw, 'removeDraftRefs')
ok('能从产物里抽到 removeDraftRefs', fnSrc.length > 100)

// 用受控的 shell 复刻「chip + 一个分隔空格 + 后文」的草稿
function makeEnv(cardPath, chipText) {
  const draft = chipText + ' 后面还有正文'
  const occ = [{ clipboardText: chipText, offset: 0, length: chipText.length }]
  const calls = []
  const shell = {
    snapshot: { draft, draftRev: 1, occurrences: occ, phase: 'plain' },
    state: { getSnapshot: () => ({ draft, draftRev: 1, occurrences: occ, phase: 'plain' }) },
    insertText(text, span) { calls.push({ text, span }); return true },
  }
  return { shell, calls, draft, occ }
}

// 依赖桩：canonicalPath / faDetectIndexOf / scanRefTokens 的真实语义
const canonicalPath = (p) => {
  if (typeof p !== 'string') return ''
  let s = p.trim()
  if (s === '') return ''
  s = s.replace(/\\/g, '/')
  s = s.replace(/^(?:\.\/)+/, '')
  s = s.replace(/\/{2,}/g, '/')
  if (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.replace(/\/+$/, '')
  if (/^[a-z]:\//i.test(s)) s = s.charAt(0).toUpperCase() + s.slice(1)
  return s
}
const faDetectIndexOf = (snap, clipIndex) => {
  let shift = 0
  const occ = Array.isArray(snap.occurrences) ? snap.occurrences : []
  for (const o of occ) {
    if (!o || typeof o.offset !== 'number' || typeof o.length !== 'number') continue
    if (o.offset + o.length <= clipIndex) shift += o.length - 1
  }
  return clipIndex - shift
}
const scanRefTokens = (text) => {
  const out = []
  if (typeof text !== 'string' || text === '') return out
  const re = /(?<![A-Za-z0-9_.+\-])(@"[^"\n]*"?|@[^\s]+)/gu
  let m
  while ((m = re.exec(text)) !== null) {
    const rawTok = m[1]
    if (!rawTok || rawTok.charAt(0) !== '@') continue
    let path = rawTok.slice(1)
    if (path.charAt(0) === '"') {
      path = path.slice(1)
      if (path.charAt(path.length - 1) === '"') path = path.slice(0, -1)
    }
    if (path === '') continue
    out.push({ start: m.index, end: m.index + rawTok.length, raw: rawTok, path, kind: path.charAt(path.length - 1) === '/' ? 'folder' : 'file' })
  }
  return out
}
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13

function build(shell) {
  const bridge = { shell }
  const body = `
    const bridge = ARG_bridge
    const canonicalPath = ARG_canonicalPath
    const faDetectIndexOf = ARG_faDetectIndexOf
    const scanRefTokens = ARG_scanRefTokens
    const isSpace = ARG_isSpace
    function readShellSnapshot(shell) {
      if (!shell) return undefined
      const st = shell.state
      if (st && typeof st.getSnapshot === 'function') return st.getSnapshot()
      return shell.snapshot
    }
    ${fnSrc}
    return removeDraftRefs
  `
  const factory = new Function(
    'ARG_bridge', 'ARG_canonicalPath', 'ARG_faDetectIndexOf', 'ARG_scanRefTokens', 'ARG_isSpace',
    body
  )
  return factory(bridge, canonicalPath, faDetectIndexOf, scanRefTokens, isSpace)
}

// ---- 关键用例：反斜杠 chip vs 正斜杠卡片路径（真实错配场景） ----
{
  const chipText = '@C:\\Users\\user\\.dsh\\dsh-temptask\\x\\conv.js'
  const cardPath = 'C:/Users/user/.dsh/dsh-temptask/x/conv.js'
  const env = makeEnv(cardPath, chipText)
  const removeDraftRefs = build(env.shell)
  removeDraftRefs(cardPath)
  ok('反斜杠 chip 能被正斜杠卡片路径删掉（本次 bug 的核心）',
    env.calls.length > 0,
    'insertText 调用次数=' + env.calls.length + '（0 表示没匹配上，chip 会残留）')
  if (env.calls.length > 0) {
    ok('删除的是空串（真正移除引用）', env.calls[0].text === '', JSON.stringify(env.calls[0].text))
  }
}

// ---- 对照：同形态应当依然能删 ----
{
  const chipText = '@C:/Users/user/.dsh/x/conv.js'
  const cardPath = 'C:/Users/user/.dsh/x/conv.js'
  const env = makeEnv(cardPath, chipText)
  build(env.shell)(cardPath)
  ok('同形态路径仍能正常删除（没有回归）', env.calls.length > 0, 'calls=' + env.calls.length)
}

// ---- 不应误删别的路径 ----
{
  const chipText = '@C:\\Users\\user\\.dsh\\other\\keep.js'
  const cardPath = 'C:/Users/user/.dsh/x/conv.js'
  const env = makeEnv(cardPath, chipText)
  build(env.shell)(cardPath)
  ok('不相关的 chip 绝不会被误删', env.calls.length === 0, 'calls=' + env.calls.length)
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
