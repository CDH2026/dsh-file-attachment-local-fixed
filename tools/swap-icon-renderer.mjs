// Replace the hand-rolled badge icon implementation with the Material icon renderer.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

const beginMark = '\t\t// ---- 文件类型徽标：自包含实现'
const endMark = '\t\t// 官方移除按钮：18px 圆形'

const begin = s.indexOf(beginMark)
const end = s.indexOf(endMark)
if (begin < 0 || end < 0 || end < begin) throw new Error('markers not found')

const replacement = `\t\t// ---- 文件类型图标：material-icon-theme（MIT）----
\t\t// 表由 tools/build-icons.mjs 从 npm 包 material-icon-theme@5.41.0 生成并内联，
\t\t// 覆盖 591 个图标图形、1393 条扩展名映射、2158 条文件名映射。
\t\t// 解析优先级与上游一致：精确文件名 → 扩展名 → 通用文件图标。
\t\tlet faIconCache = null
\t\tfunction faIcons() {
\t\t\tif (faIconCache === null) faIconCache = faIconTable()
\t\t\treturn faIconCache
\t\t}
\t\t// 每个图标体以 {{vb:<viewBox>}} 前缀携带上游 viewBox（Material 图标并非全为 32×32）
\t\tconst FA_VB_HINT = /^\\{\\{vb:([^}]+)\\}\\}/
\t\tfunction faIconNameFor(name) {
\t\t\tconst table = faIcons()
\t\t\tconst base = String(name === null || name === void 0 ? '' : name)
\t\t\t\t.replace(/^.*[\\\\/]/u, '')
\t\t\t\t.toLowerCase()
\t\t\tif (base === '') return DEFAULT_ICON
\t\t\tconst byName = table.fileNames[base]
\t\t\tif (byName !== void 0) return byName
\t\t\tconst dot = base.lastIndexOf('.')
\t\t\tif (dot > 0 && dot < base.length - 1) {
\t\t\t\tconst byExt = table.fileExtensions[base.slice(dot + 1)]
\t\t\t\tif (byExt !== void 0) return byExt
\t\t\t}
\t\t\treturn DEFAULT_ICON
\t\t}
\t\t// 官方 fileSizeText：B / KB / MB / GB，单位不带空格，10 以下保留 1 位小数
\t\tfunction faSizeText(bytes) {
\t\t\tif (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return ''
\t\t\tif (bytes < 1024) return bytes + 'B'
\t\t\tconst kb = bytes / 1024
\t\t\tif (kb < 1024) return (kb < 10 ? kb.toFixed(1) : String(Math.round(kb))) + 'KB'
\t\t\tconst mb = kb / 1024
\t\t\tif (mb < 1024) return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + 'MB'
\t\t\tconst gb = mb / 1024
\t\t\treturn (gb < 10 ? gb.toFixed(1) : String(Math.round(gb))) + 'GB'
\t\t}
\t\t// 图标渲染：Material 图标自带配色，直接以内联 SVG 输出；viewBox 取上游声明值。
\t\tfunction FaFileIcon(name, size) {
\t\t\tconst s = typeof size === 'number' && size > 0 ? size : 28
\t\t\tconst raw = faIcons().icons[faIconNameFor(name)]
\t\t\tif (raw === void 0) {
\t\t\t\treturn react.createElement('span', {
\t\t\t\t\t'aria-hidden': true,
\t\t\t\t\tstyle: { width: s + 'px', height: s + 'px', flex: 'none', display: 'inline-block' },
\t\t\t\t})
\t\t\t}
\t\t\tconst m = FA_VB_HINT.exec(raw)
\t\t\tconst box = m !== null ? m[1] : '0 0 32 32'
\t\t\tconst body = m !== null ? raw.slice(m[0].length) : raw
\t\t\treturn react.createElement('span', {
\t\t\t\t'aria-hidden': true,
\t\t\t\tstyle: {
\t\t\t\t\twidth: s + 'px', height: s + 'px', flex: 'none',
\t\t\t\t\tdisplay: 'inline-flex', alignItems: 'center', justifyContent: 'center',
\t\t\t\t},
\t\t\t\tdangerouslySetInnerHTML: {
\t\t\t\t\t__html: '<svg xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s
\t\t\t\t\t\t+ '" viewBox="' + box + '" aria-hidden="true" focusable="false">' + body + '</svg>',
\t\t\t\t},
\t\t\t})
\t\t}
`

s = s.slice(0, begin) + replacement + s.slice(end)
fs.writeFileSync(FILE, s)
console.log('replaced badge impl with Material icon renderer')
