// 「切换会话再切回来，卡片不会消失」的回归测试。
//
// 失效链路（0.29.2 及更早）：
//   FaAttachments 只用 `e.sessionId === bridge.sessionId` 过滤可见性。
//   bridge.sessionId 由 FaBridge 的 effect 写入 —— 切会话瞬间它仍是**旧会话** id，
//   于是旧会话的卡片被隐藏；切回来又要等一次 effect，用户看到
//   「卡片没了，等输入框更新才回来」。
//
// 修复的判据：**当前草稿是否还引用着这个路径**才是唯一标准。
// ID 只在拿不到草稿时兜底。
import fs from 'node:fs'
import assert from 'node:assert'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const raw = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

// 判据必须体现「草稿有没有引用」优先于 sessionId 相等。
// 这是结构性断言（行为难以在无 DOM 环境完整驱动），
// 配合下面的纯逻辑复刻一起验证。
const hasLiveKeys = raw.indexOf('let liveKeys = null') >= 0
const hasLiveCheck = raw.indexOf('liveKeys.has(key)') >= 0
const hasUploadingKeep = raw.indexOf("if (e.status === 'uploading') return true") >= 0
ok('可见性判据引入了「草稿引用集合」', hasLiveKeys)
ok('判据用 liveKeys 正向确认', hasLiveCheck)
ok('上传中的卡片始终可见（拖入即显示）', hasUploadingKeep)

// ---- 纯逻辑复刻：验证新判据在各种切换时序下的行为 ----
const canonicalPath = (p) => {
  if (typeof p !== 'string') return ''
  let s = p.trim()
  if (s === '') return ''
  s = s.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/{2,}/g, '/')
  if (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.replace(/\/+$/, '')
  if (/^[a-z]:\//i.test(s)) s = s.charAt(0).toUpperCase() + s.slice(1)
  return s
}

// 复刻修复后的过滤逻辑
function visible(entries, { sid, occurrences }) {
  let liveKeys = null
  if (occurrences !== null) {
    liveKeys = new Set()
    for (const o of occurrences) {
      if (!o || typeof o !== 'object') continue
      const rawc = typeof o.clipboardText === 'string' && o.clipboardText !== '' ? o.clipboardText
        : (typeof o.ref === 'string' ? o.ref : '')
      if (rawc === '') continue
      let body = rawc.charAt(0) === '@' ? rawc.slice(1) : rawc
      if (body.charAt(0) === '"') {
        body = body.slice(1)
        if (body.charAt(body.length - 1) === '"') body = body.slice(0, -1)
      }
      const k = canonicalPath(body)
      if (k !== '') liveKeys.add(k)
    }
  }
  return entries.filter((e) => {
    if (liveKeys === null) {
      if (sid === '') return true
      return e.sessionId === sid || e.sessionId === ''
    }
    const key = canonicalPath(e.path)
    if (key !== '' && liveKeys.has(key)) return true
    if (e.status === 'uploading') return true
    return false
  })
}

const cardA = { id: 'fa1', path: 'C:/ws/a.js', sessionId: 's1', status: 'ready' }
const occA = [{ clipboardText: '@C:\\ws\\a.js', offset: 0, length: 10 }]

// 场景 1：刚切走（bridge.sessionId 已变成 s2，但草稿里仍引用 a.js）
{
  const v = visible([cardA], { sid: 's2', occurrences: occA })
  ok('切会话瞬间（sid 尚未刷新回来）卡片仍可见', v.length === 1,
    'visible=' + v.length + '（0 就是用户看到的「卡片消失」）')
}

// 场景 2：切回来后 ID 正确
{
  const v = visible([cardA], { sid: 's1', occurrences: occA })
  ok('切回原会话卡片可见', v.length === 1, 'visible=' + v.length)
}

// 场景 3：草稿里已无该引用 → 应该隐藏（不能永远显示）
{
  const v = visible([cardA], { sid: 's1', occurrences: [] })
  ok('草稿里没有引用时卡片隐藏（避免幽灵卡）', v.length === 0, 'visible=' + v.length)
}

// 场景 4：上传中的卡片即使草稿里还没有 chip 也必须可见
{
  const up = { id: 'fa2', path: 'C:/ws/b.png', sessionId: 's1', status: 'uploading' }
  const v = visible([up], { sid: 's1', occurrences: [] })
  ok('上传中的卡片始终可见（否则拖入即消失）', v.length === 1, 'visible=' + v.length)
}

// 场景 5：拿不到草稿（桥未就绪）→ 退回 ID 过滤，不能全隐
{
  const v = visible([cardA], { sid: 's1', occurrences: null })
  ok('无草稿快照时退回 ID 过滤（保持旧行为）', v.length === 1, 'visible=' + v.length)
}

// 场景 6：反斜杠/正斜杠混用也要能对上
{
  const card = { id: 'fa3', path: 'C:\\ws\\c.md', sessionId: 's1', status: 'ready' }
  const occ = [{ clipboardText: '@C:/ws/c.md', offset: 0, length: 9 }]
  const v = visible([card], { sid: 's2', occurrences: occ })
  ok('路径形态不一致也能正确判可见', v.length === 1, 'visible=' + v.length)
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
