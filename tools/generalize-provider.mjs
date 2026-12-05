// Point the client at the multi-theme bundle and generalize the provider factory
// so a theme swap is a config change, not a code change.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

// --- 1. generalize faCurrentProvider(): look the theme up in the catalog ---
const oldProvider = /\t\tfunction faCurrentProvider\(\) \{[\s\S]*?\n\t\t\}\n/.exec(s)
if (oldProvider === null) throw new Error('faCurrentProvider not found')

const newProvider = `\t\tfunction faCurrentProvider() {
\t\t\tconst key = iconThemeId + '\\u0000' + iconVariantId
\t\t\tif (faProviderCache !== null && faProviderKey === key) return faProviderCache
\t\t\tconst bundle = faThemeData()
\t\t\tconst themes = bundle.themes || {}
\t\t\t// 主题缺失（配置指向已删除的主题）时回退到目录里的第一个，绝不白屏。
\t\t\tlet id = iconThemeId
\t\t\tif (themes[id] === void 0) {
\t\t\t\tconst first = (bundle.catalog || []).find(c => themes[c.id] !== void 0)
\t\t\t\tid = first !== void 0 ? first.id : Object.keys(themes)[0]
\t\t\t}
\t\t\tconst data = themes[id] === void 0 ? { icons: {}, variants: {}, defaultIcon: 'file' } : themes[id]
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
\t\t}
`
s = s.replace(oldProvider[0], newProvider)

// --- 2. variant label table, placed next to the theme state ---
if (!s.includes('const VARIANT_LABELS')) {
  s = s.replace(
    "\t\tlet iconVariantId = 'default'",
    "\t\t// 变体显示名：不同图标库的变体集合不同（material 有 light/highContrast，其余只有 default）\n"
    + "\t\tconst VARIANT_LABELS = { default: '默认', light: '浅色', highContrast: '高对比度' }\n"
    + "\t\tlet iconVariantId = 'default'",
  )
}

fs.writeFileSync(FILE, s)
console.log('provider generalized')
