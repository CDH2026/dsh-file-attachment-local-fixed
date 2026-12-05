// Re-apply the multi-theme changes onto the restored client.js using narrow,
// line-anchored edits. The previous attempt over-cut a block and deleted
// FaAttachments / FaUserMessage / FaLightbox, so every edit here is scoped to
// one declaration and verified by grep afterwards.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

// --- 1. variant label table next to the icon state ---
if (!s.includes('const VARIANT_LABELS')) {
  s = s.replace(
    "\t\tlet iconVariantId = 'default'",
    "\t\t// 变体显示名：各主题的变体集合不同（material 有 light/highContrast，其余只有 default）\n"
    + "\t\tconst VARIANT_LABELS = { default: '默认', light: '浅色', highContrast: '高对比度' }\n"
    + "\t\tlet iconVariantId = 'default'",
  )
}

// --- 2. generalize the provider factory: look the theme up in the catalog ---
const beginMark = '\t\tfunction faCurrentProvider() {'
const begin = s.indexOf(beginMark)
if (begin < 0) throw new Error('faCurrentProvider not found')
// Find the matching closing brace of this function by brace counting.
let depth = 0
let end = -1
for (let i = begin; i < s.length; i++) {
  if (s[i] === '{') depth++
  else if (s[i] === '}') {
    depth--
    if (depth === 0) { end = i + 1; break }
  }
}
if (end < 0) throw new Error('faCurrentProvider end not found')

const newProvider = `\t\tfunction faCurrentProvider() {
\t\t\tconst key = iconThemeId + '\\u0000' + iconVariantId
\t\t\tif (faProviderCache !== null && faProviderKey === key) return faProviderCache
\t\t\tconst bundle = faThemeData()
\t\t\tconst themes = bundle.themes || {}
\t\t\t// 主题缺失（配置指向已移除的主题）时回退到目录里第一个可用主题，绝不白屏。
\t\t\tlet id = iconThemeId
\t\t\tif (themes[id] === void 0) {
\t\t\t\tconst first = (bundle.catalog || []).find(c => themes[c.id] !== void 0)
\t\t\t\tid = first !== void 0 ? first.id : Object.keys(themes)[0]
\t\t\t}
\t\t\tconst data = themes[id] === void 0
\t\t\t\t? { icons: {}, variants: {}, defaultIcon: 'file' }
\t\t\t\t: themes[id]
\t\t\tconst entry = (bundle.catalog || []).find(c => c.id === id) || { id, name: id, variants: ['default'] }
\t\t\tfaProviderCache = createThemeProvider(
\t\t\t\t// 适配器契约里变体映射叫 themes，主题数据里叫 variants；在此对齐，运行时只认一种。
\t\t\t\t{ icons: data.icons, themes: data.variants, defaultIcon: data.defaultIcon, version: entry.version, source: entry.source },
\t\t\t\t{
\t\t\t\t\tid: entry.id,
\t\t\t\t\tname: entry.name,
\t\t\t\t\tvariants: (entry.variants || ['default']).map(v => ({ id: v, name: VARIANT_LABELS[v] || v })),
\t\t\t\t},
\t\t\t)
\t\t\tfaProviderKey = key
\t\t\treturn faProviderCache
\t\t}`

s = s.slice(0, begin) + newProvider + s.slice(end)
fs.writeFileSync(FILE, s)

const checks = ['function FaAttachments', 'function FaUserMessage', 'function FaLightbox', 'function faCurrentProvider', 'const VARIANT_LABELS']
for (const c of checks) console.log((s.includes(c) ? 'OK   ' : 'MISS ') + c)
