// Prepare lib/client.js for the adapter-based assembly:
//   1. remove the previously inlined icon data + table function
//   2. replace the direct Material lookup with the provider API
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

// --- 1. drop any previously inlined data block ---
const inlined = [
  ['\t\t// >>> BEGIN inlined file icons', '\t\t// <<< END inlined file icons'],
  ['\t\t// >>> BEGIN inlined icon themes', '\t\t// <<< END inlined icon themes'],
]
for (const [begin, end] of inlined) {
  const b = s.indexOf(begin)
  const e = s.indexOf(end)
  if (b !== -1 && e !== -1) s = s.slice(0, b) + s.slice(e + end.length)
}

// --- 2. replace the Material-specific renderer with the provider-based one ---
const beginMark = '\t\t// ---- 文件类型图标：material-icon-theme（MIT）----'
const endMark = '\t\t// 官方移除按钮：18px 圆形'
const b = s.indexOf(beginMark)
const e = s.indexOf(endMark)
if (b < 0 || e < 0) throw new Error('icon renderer markers not found')

const replacement = `\t\t// ---- 图标渲染：只依赖适配器接口，不认识具体图标库 ----
\t\t// provider 由 buildIconProvider() 按当前配置构造；解析顺序为
\t\t// 用户绑定 → 主题文件名映射 → 主题扩展名映射 → 兜底图标。
\t\tlet faProviderCache = null
\t\tlet faProviderKey = ''
\t\tfunction faCurrentProvider() {
\t\t\tconst key = iconThemeId + '\\u0000' + iconVariantId
\t\t\tif (faProviderCache !== null && faProviderKey === key) return faProviderCache
\t\t\tconst data = faThemeData()
\t\t\tfaProviderCache = createThemeProvider(data, {
\t\t\t\tid: 'material',
\t\t\t\tname: 'Material Icon Theme',
\t\t\t\tvariants: [
\t\t\t\t\t{ id: 'default', name: '默认' },
\t\t\t\t\t{ id: 'light', name: '浅色' },
\t\t\t\t\t{ id: 'highContrast', name: '高对比度' },
\t\t\t\t],
\t\t\t})
\t\t\tfaProviderKey = key
\t\t\treturn faProviderCache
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
\t\t// 图标渲染：几何（viewBox + 图形体）来自适配器，渲染细节与具体库无关。
\t\tfunction FaFileIcon(name, size) {
\t\t\tconst s = typeof size === 'number' && size > 0 ? size : 28
\t\t\tlet icon = null
\t\t\ttry {
\t\t\t\ticon = resolveWithBindings(faCurrentProvider(), iconBindings, name, iconVariantId)
\t\t\t} catch (err) { icon = null }
\t\t\tif (icon === null) {
\t\t\t\treturn react.createElement('span', {
\t\t\t\t\t'aria-hidden': true,
\t\t\t\t\tstyle: { width: s + 'px', height: s + 'px', flex: 'none', display: 'inline-block' },
\t\t\t\t})
\t\t\t}
\t\t\treturn react.createElement('span', {
\t\t\t\t'aria-hidden': true,
\t\t\t\tstyle: {
\t\t\t\t\twidth: s + 'px', height: s + 'px', flex: 'none',
\t\t\t\t\tdisplay: 'inline-flex', alignItems: 'center', justifyContent: 'center',
\t\t\t\t},
\t\t\t\tdangerouslySetInnerHTML: {
\t\t\t\t\t__html: '<svg xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s
\t\t\t\t\t\t+ '" viewBox="' + icon.box + '" aria-hidden="true" focusable="false">' + icon.body + '</svg>',
\t\t\t\t},
\t\t\t})
\t\t}
`

s = s.slice(0, b) + replacement + s.slice(e)
fs.writeFileSync(FILE, s)
console.log('client.js prepared for adapter assembly')
