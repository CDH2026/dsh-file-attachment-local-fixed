// Wire theme-arrival subscription using plain string markers (no escapes).
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')
const T = '\t'

// --- 1. subscriber registry before the warmup function ---
const warmupMarker = 'function faThemeWarmup() {'
const warmupAt = s.indexOf(warmupMarker)
if (warmupAt < 0) throw new Error('faThemeWarmup not found')

if (!s.includes('const faThemeSubs = new Set()')) {
  let lineStart = s.lastIndexOf('\n', warmupAt - 1) + 1
  const registry = [
    T + T + '// 主题到达通知：图标依赖异步取回，视图据此重渲染一次。',
    T + T + 'const faThemeSubs = new Set()',
    T + T + 'function faThemeNotify() {',
    T + T + T + 'for (const fn of faThemeSubs) { try { fn() } catch (err) { /* 忽略 */ } }',
    T + T + '}',
    '',
  ].join('\n')
  s = s.slice(0, lineStart) + registry + s.slice(lineStart)
}

// --- 2. notify after the theme lands ---
const notifyOld = 'for (const fn of attachedListeners) { try { fn() } catch (err) { /* 忽略 */ } }'
const wAt = s.indexOf(warmupMarker)
const bodyEnd = s.indexOf('\n' + T + T + '}', wAt)
if (bodyEnd < 0) throw new Error('warmup body end not found')
const body = s.slice(wAt, bodyEnd)
if (!body.includes('faThemeNotify()')) {
  const patched = body.replace(
    notifyOld,
    notifyOld + '\n' + T + T + T + T + 'faThemeNotify()',
  )
  s = s.slice(0, wAt) + patched + s.slice(bodyEnd)
}

// --- 3. FaFileIcon: trigger a load when the theme is absent ---
const iconMarker = 'let icon = null'
const iconAt = s.indexOf(iconMarker, s.indexOf('function FaFileIcon'))
if (iconAt < 0) throw new Error('FaFileIcon icon assignment not found')
if (!s.includes('if (faThemeCache === null) void faThemeWarmup()')) {
  let lineStart = s.lastIndexOf('\n', iconAt - 1) + 1
  const kick = [
    T + T + T + '// 主题尚未取回时先渲染占位并触发一次加载；数据到达后订阅者会重渲染。',
    T + T + T + 'if (faThemeCache === null) void faThemeWarmup()',
  ].join('\n') + '\n'
  s = s.slice(0, lineStart) + kick + s.slice(lineStart)
}

fs.writeFileSync(FILE, s)
console.log('wired:', {
  registry: s.includes('const faThemeSubs = new Set()'),
  notify: s.includes('faThemeNotify()'),
  kick: s.includes('if (faThemeCache === null) void faThemeWarmup()'),
})
