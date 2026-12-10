import fs from 'node:fs'
import assert from 'node:assert'

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const raw = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

// 从产物里抽出 rewriteRefsToAbsolute，在受控作用域里真调用一遍
function extractFunction(src, name) {
  const at = src.indexOf('function ' + name + '(')
  if (at < 0) throw new Error('function not found: ' + name)
  let depth = 0
  let i = src.indexOf('{', at)
  const start = i
  for (; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') { depth -= 1; if (depth === 0) { i += 1; break } }
  }
  return src.slice(at, i)
}

const fnSrc = extractFunction(raw, 'rewriteRefsToAbsolute')

// 这些依赖在产物里都是同作用域的兄弟函数，这里用等价实现替身
const sandbox = `
const WORKSPACE = 'C:/ws'
function currentWorkspaceRoot(sid) { return sid === 's1' ? WORKSPACE : undefined }
function canonicalPath(p) {
  if (typeof p !== 'string') return ''
  let s = p.trim().replace(/\\\\/g, '/').replace(/^(?:\\.\\/)+/, '')
  if (/^[a-z]:\\//i.test(s)) s = s.charAt(0).toUpperCase() + s.slice(1)
  return s
}
function absolutePath(p, root) {
  const c = canonicalPath(p)
  if (c === '') return ''
  if (/^[A-Za-z]:\\//.test(c) || c.startsWith('//') || c.charAt(0) === '/') return c
  const r = canonicalPath(root)
  if (r === '') return c
  if (c === '..' || c.startsWith('../')) return c
  return r + '/' + c
}
function formatMention(path, isDir) {
  const p = isDir ? path + '/' : path
  if (/[\\u0000-\\u001f\\u007f-\\u009f"]/u.test(p)) return undefined
  if (/\\s/u.test(p)) return isDir ? '@"' + p : '@"' + p + '"'
  return '@' + p
}
function scanRefTokens(text) {
  const out = []
  if (typeof text !== 'string' || text === '') return out
  const sessionRe = /@\\[([^\\]\\n]+)\\]\\(dsh-session:[^)\\s]*\\)/gu
  const taken = []
  let sm = null
  while ((sm = sessionRe.exec(text)) !== null) {
    taken.push([sm.index, sm.index + sm[0].length])
    out.push({ start: sm.index, end: sm.index + sm[0].length, raw: sm[0], path: '', kind: 'session', label: sm[1] })
  }
  const overlapsSession = (a, b) => { for (const r of taken) if (a < r[1] && b > r[0]) return true; return false }
  const re = /(?<![A-Za-z0-9_.+\\-])(@"[^"\\n]*"?|@[^\\s]+)/gu
  let m = null
  while ((m = re.exec(text)) !== null) {
    const tokenStart = m.index
    const rawTok = m[1]
    if (typeof rawTok !== 'string' || rawTok.charAt(0) !== '@') continue
    if (overlapsSession(tokenStart, tokenStart + rawTok.length)) continue
    let path = rawTok.slice(1)
    if (path.charAt(0) === '"') {
      path = path.slice(1)
      if (path.charAt(path.length - 1) === '"') path = path.slice(0, -1)
    }
    if (path === '') continue
    const kind = path.charAt(path.length - 1) === '/' ? 'folder' : 'file'
    out.push({ start: tokenStart, end: tokenStart + rawTok.length, raw: rawTok, path, kind, label: '' })
  }
  out.sort((a, b) => a.start - b.start)
  return out
}
${fnSrc}
return rewriteRefsToAbsolute
`

const rewrite = new Function(sandbox)()

// ---- 正例：相对路径应被补成绝对 ----
ok('相对文件路径 → 绝对',
  rewrite('看这个 @src/a.txt', 's1') === '看这个 @C:/ws/src/a.txt',
  JSON.stringify(rewrite('看这个 @src/a.txt', 's1')))

ok('中文紧邻 @ 也能改写（image-6 事故的同类形态）',
  rewrite('但有6张文件卡@src/a.txt', 's1') === '但有6张文件卡@C:/ws/src/a.txt',
  JSON.stringify(rewrite('但有6张文件卡@src/a.txt', 's1')))

ok('多个相对路径全部改写',
  rewrite('@a.md 和 @b/c.md', 's1') === '@C:/ws/a.md 和 @C:/ws/b/c.md',
  JSON.stringify(rewrite('@a.md 和 @b/c.md', 's1')))

ok('带空格的相对路径走引号形态',
  rewrite('@my docs/a b.txt', 's1').indexOf('@"') >= 0
  || rewrite('@"my docs/a b.txt"', 's1') === '@"C:/ws/my docs/a b.txt"',
  JSON.stringify(rewrite('@"my docs/a b.txt"', 's1')))

// ---- 例外：必须原样放行 ----
ok('已是绝对路径 → 不动',
  rewrite('@C:/ws/already.txt', 's1') === '@C:/ws/already.txt',
  JSON.stringify(rewrite('@C:/ws/already.txt', 's1')))

ok('反斜杠绝对路径 → 不动（不重复拼根）',
  rewrite('@C:\\\\ws\\\\x.txt', 's1') === '@C:\\\\ws\\\\x.txt',
  JSON.stringify(rewrite('@C:\\\\ws\\\\x.txt', 's1')))

ok('会话引用 → 不动',
  rewrite('@[某会话](dsh-session:abc) 看下', 's1') === '@[某会话](dsh-session:abc) 看下',
  JSON.stringify(rewrite('@[某会话](dsh-session:abc) 看下', 's1')))

ok('URL → 不动',
  rewrite('@https://x.com/a', 's1') === '@https://x.com/a',
  JSON.stringify(rewrite('@https://x.com/a', 's1')))

ok('越界 ../ → 不动',
  rewrite('@../outside.txt', 's1') === '@../outside.txt',
  JSON.stringify(rewrite('@../outside.txt', 's1')))

ok('无会话根 → 不动（不能瞎拼）',
  rewrite('@src/a.txt', 'unknown-sid') === '@src/a.txt',
  JSON.stringify(rewrite('@src/a.txt', 'unknown-sid')))

ok('无 @ 的普通文本 → 原样返回（快路径）',
  rewrite('就是一段普通文字', 's1') === '就是一段普通文字')

ok('空串 / 非字符串 → 安全返回',
  rewrite('', 's1') === '' && rewrite(null, 's1') === null && rewrite(undefined, 's1') === undefined)

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
