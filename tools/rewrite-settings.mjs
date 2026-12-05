// Rewrite the settings page: drop the extension whitelists, add theme/variant
// selection with a live icon-grid preview plus per-extension binding overrides.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

// Locate by single-line anchors (CRLF vs LF and comment text stay out of the match).
const startMark = '\t\tfunction normExt(v) {'
const endMark = '\t\t// 插件配置 tab 卡片：自渲染标题 + 描述 + 展开/收起'

const b = s.indexOf(startMark)
if (b < 0) throw new Error('settings page start marker not found')
const e = s.indexOf(endMark)
if (e < 0 || e < b) throw new Error('settings page end marker not found')

// Retreat to the beginning of the line that opens the settings section so the
// section comment above normExt is replaced together with the page itself.
let back = b
while (back > 0 && s[back - 1] !== '\n') back--
// One extra line up: the "// 扩展名规范化..." comment directly above normExt.
let commentStart = back
if (commentStart > 0) {
  let prev = commentStart - 1
  while (prev > 0 && s[prev - 1] !== '\n') prev--
  if (s.slice(prev, commentStart).includes('扩展名规范化')) commentStart = prev
}

const replacement = `\t\t// ---- 设置页：图标主题 / 变体 / 自定义绑定 ----
\t\t// 上传类型不再可配置（任何文件都接受），这一页只负责图标呈现。
\t\t// 预览直接调用适配器，因此换主题或换图标库时这一页无需改动。
\t\tfunction FaSettingsPage() {
\t\t\tconst [themeId, setThemeId] = react.useState(iconThemeId)
\t\t\tconst [variantId, setVariantId] = react.useState(iconVariantId)
\t\t\tconst [bindings, setBindings] = react.useState({ ext: {}, name: {} })
\t\t\tconst [vlmBaseURL, setVlmBaseURL] = react.useState('')
\t\t\tconst [vlmApiKey, setVlmApiKey] = react.useState('')
\t\t\tconst [vlmModel, setVlmModel] = react.useState('')
\t\t\tconst [vlmThinking, setVlmThinking] = react.useState(false)
\t\t\tconst [vlmTimeout, setVlmTimeout] = react.useState('30')
\t\t\tconst [filter, setFilter] = react.useState('')
\t\t\tconst [saved, setSaved] = react.useState(false)
\t\t\tconst [saving, setSaving] = react.useState(false)
\t\t\tconst [bindOpen, setBindOpen] = react.useState(null) // 正在绑定的图标名
\t\t\treact.useEffect(() => {
\t\t\t\tlet live = true
\t\t\t\tloadConfig().then(() => {
\t\t\t\t\tif (!live) return
\t\t\t\t\tsetThemeId(iconThemeId)
\t\t\t\t\tsetVariantId(iconVariantId)
\t\t\t\t\tsetBindings({ ext: { ...iconBindings.ext }, name: { ...iconBindings.name } })
\t\t\t\t\tsetVlmBaseURL(vlmCfg.baseURL)
\t\t\t\t\tsetVlmApiKey(vlmCfg.apiKey)
\t\t\t\t\tsetVlmModel(vlmCfg.model)
\t\t\t\t\tsetVlmThinking(vlmCfg.thinkingType === 'enabled')
\t\t\t\t\tsetVlmTimeout(String(vlmCfg.timeout || 60))
\t\t\t\t})
\t\t\t\treturn () => { live = false }
\t\t\t}, [])
\t\t\tfunction t(key) {
\t\t\t\tif (ctxRef !== null && ctxRef.locale !== void 0 && typeof ctxRef.locale.bind === 'function') {
\t\t\t\t\ttry { return ctxRef.locale.bind('dsh-file-attachment')(key) } catch (err) { /* 回退 key */ }
\t\t\t\t}
\t\t\t\treturn key
\t\t\t}
\t\t\tasync function save() {
\t\t\t\tsetSaving(true); setSaved(false)
\t\t\t\ttry {
\t\t\t\t\tconst body = {
\t\t\t\t\t\ticonTheme: themeId,
\t\t\t\t\t\ticonVariant: variantId,
\t\t\t\t\t\tbindings: bindings,
\t\t\t\t\t\tvlm: {
\t\t\t\t\t\t\tbaseURL: vlmBaseURL, apiKey: vlmApiKey, model: vlmModel,
\t\t\t\t\t\t\tthinkingType: vlmThinking ? 'enabled' : 'disabled',
\t\t\t\t\t\t\ttimeout: Math.min(600, Math.max(1, Math.floor(Number(vlmTimeout) || 60))),
\t\t\t\t\t\t},
\t\t\t\t\t}
\t\t\t\t\tconst r = await fetch('/dsh-file-attachment/config', {
\t\t\t\t\t\tmethod: 'POST',
\t\t\t\t\t\theaders: { 'Content-Type': 'application/json' },
\t\t\t\t\t\tbody: JSON.stringify(body),
\t\t\t\t\t})
\t\t\t\t\tconst env = await r.json()
\t\t\t\t\tif (env && env.ok === true) {
\t\t\t\t\t\tapplyConfig(body)
\t\t\t\t\t\tsetSaved(true)
\t\t\t\t\t\tsetTimeout(() => setSaved(false), 2000)
\t\t\t\t\t} else announce('保存失败')
\t\t\t\t} catch (err) { announce('保存失败') } finally { setSaving(false) }
\t\t\t}
\t\t\t// 预览索引：随变体变化重建（主题只有一个时额外开销可忽略）
\t\t\tconst index = react.useMemo(() => {
\t\t\t\tconst provider = faCurrentProvider()
\t\t\t\tconst rows = provider.buildIndex(variantId)
\t\t\t\tconst q = filter.trim().toLowerCase()
\t\t\t\tconst filtered = q === '' ? rows : rows.filter(r => r.ext.includes(q) || r.icon.includes(q))
\t\t\t\treturn filtered.slice(0, 600)
\t\t\t}, [variantId, filter])
\t\t\t// 绑定：把某个扩展名固定到指定图标名
\t\t\tfunction setBinding(ext, iconName) {
\t\t\t\tsetBindings(prev => {
\t\t\t\t\tconst next = { ext: { ...prev.ext }, name: { ...prev.name } }
\t\t\t\t\tif (iconName === '') delete next.ext[ext]
\t\t\t\t\telse next.ext[ext] = iconName
\t\t\t\t\treturn next
\t\t\t\t})
\t\t\t}
\t\t\tconst provider = faCurrentProvider()
\t\t\tconst variants = provider.variants
\t\t\tconst iconNames = provider.iconNames()
\t\t\treturn react.createElement('div', { style: { padding: '16px', maxWidth: '760px' } },
\t\t\t\t// ---- 图标主题 ----
\t\t\t\treact.createElement('div', { style: { marginBottom: '10px', fontSize: '13px', fontWeight: '600' } }, '图标主题'),
\t\t\t\treact.createElement('div', { style: { marginBottom: '10px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
\t\t\t\t\t'当前：', provider.name, provider.version ? ' v' + provider.version : '', '（' + (provider.source || '') + '，MIT）。上传不限文件类型，图标按扩展名与文件名自动匹配；没有对应图标的类型可在下方为任意扩展名绑定图标。'),
\t\t\t\t// 变体按钮组
\t\t\t\treact.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },
\t\t\t\t\tvariants.map(v => react.createElement('button', {
\t\t\t\t\t\tkey: v.id, type: 'button',
\t\t\t\t\t\tonClick: () => setVariantId(v.id),
\t\t\t\t\t\tstyle: {
\t\t\t\t\t\t\tpadding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
\t\t\t\t\t\t\tborder: '1px solid ' + (variantId === v.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
\t\t\t\t\t\t\tbackground: variantId === v.id ? 'rgba(80,120,220,0.12)' : 'transparent',
\t\t\t\t\t\t\tcolor: 'inherit',
\t\t\t\t\t\t},
\t\t\t\t\t}, v.name)),
\t\t\t\t),
\t\t\t\t// 过滤器
\t\t\t\treact.createElement('input', {
\t\t\t\t\tvalue: filter, onChange: (e) => setFilter(e.target.value),
\t\t\t\t\tplaceholder: '搜索扩展名或图标名（如 md、python、zip）',
\t\t\t\t\tstyle: { width: '100%', boxSizing: 'border-box', padding: '7px 10px', marginBottom: '10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' },
\t\t\t\t}),
\t\t\t\treact.createElement('div', { style: { marginBottom: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
\t\t\t\t\t'共 ' + provider.knownExtensions().length + ' 种扩展名、' + index.length + ' 条预览（点击图标可为该扩展名绑定其他图标）'),
\t\t\t\t// 图标网格
\t\t\t\treact.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))', gap: '6px', maxHeight: '340px', overflowY: 'auto', padding: '8px', borderRadius: '10px', background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04))', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14))' } },
\t\t\t\t\tindex.map(row => {
\t\t\t\t\t\tconst bound = bindings.ext[row.ext]
\t\t\t\t\t\tconst shown = bound !== void 0
\t\t\t\t\t\t\t? resolveWithBindings(provider, bindings, 'x.' + row.ext, variantId)
\t\t\t\t\t\t\t: { box: row.box, body: row.body }
\t\t\t\t\t\treturn react.createElement('div', {
\t\t\t\t\t\t\tkey: row.ext,
\t\t\t\t\t\t\ttitle: '.' + row.ext + ' → ' + (bound !== void 0 ? bound : row.icon),
\t\t\t\t\t\t\tonClick: () => setBindOpen(row.ext),
\t\t\t\t\t\t\tstyle: { display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px', borderRadius: '8px', cursor: 'pointer', background: bindOpen === row.ext ? 'rgba(80,120,220,0.14)' : 'transparent', minWidth: 0 },
\t\t\t\t\t\t},
\t\t\t\t\t\t\tshown === null ? null : react.createElement('span', {
\t\t\t\t\t\t\t\tstyle: { width: '20px', height: '20px', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
\t\t\t\t\t\t\t\tdangerouslySetInnerHTML: { __html: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="' + shown.box + '" aria-hidden="true">' + shown.body + '</svg>' },
\t\t\t\t\t\t\t}),
\t\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: bound !== void 0 ? 'rgba(80,140,220,0.95)' : 'inherit' } }, '.' + row.ext),
\t\t\t\t\t\t)
\t\t\t\t\t}),
\t\t\t\t),
\t\t\t\t// 绑定对话框
\t\t\t\tbindOpen === null ? null : react.createElement('div', { style: { marginTop: '10px', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }, '为 .' + bindOpen + ' 指定图标：'),
\t\t\t\t\treact.createElement('select', {
\t\t\t\t\t\tvalue: bindings.ext[bindOpen] || '',
\t\t\t\t\t\tonChange: (e) => setBinding(bindOpen, e.target.value),
\t\t\t\t\t\tstyle: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px', maxWidth: '260px' },
\t\t\t\t\t},
\t\t\t\t\t\treact.createElement('option', { value: '' }, '跟随主题'),
\t\t\t\t\t\ticonNames.map(n => react.createElement('option', { key: n, value: n }, n)),
\t\t\t\t\t),
\t\t\t\t\treact.createElement('button', { type: 'button', onClick: () => setBindOpen(null), style: { padding: '5px 12px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' } }, '完成'),
\t\t\t\t),
\t\t\t\t// ---- VLM ----
\t\t\t\treact.createElement('div', { style: { margin: '18px 0', padding: '14px 16px', borderRadius: '12px', background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04))', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14))' } },
\t\t\t\t\treact.createElement('div', { style: { marginBottom: '8px', fontSize: '13px', fontWeight: '600' } }, t('vlm.title')),
\t\t\t\t\treact.createElement('div', { style: { marginBottom: '10px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } }, t('vlm.hint')),
\t\t\t\t\treact.createElement('div', { style: { display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px 10px', alignItems: 'center' } },
\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }, t('vlm.baseURL')),
\t\t\t\t\t\treact.createElement('input', { value: vlmBaseURL, onChange: (e) => setVlmBaseURL(e.target.value), placeholder: 'https://api.xiaomimimo.com/v1', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }, t('vlm.apiKey')),
\t\t\t\t\t\treact.createElement('input', { value: vlmApiKey, onChange: (e) => setVlmApiKey(e.target.value), type: 'password', placeholder: 'sk-...', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }, t('vlm.model')),
\t\t\t\t\t\treact.createElement('input', { value: vlmModel, onChange: (e) => setVlmModel(e.target.value), placeholder: 'mimo-v2.5', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }, t('vlm.timeout')),
\t\t\t\t\t\treact.createElement('input', { value: vlmTimeout, onChange: (e) => setVlmTimeout(e.target.value), placeholder: '60', title: t('vlm.timeoutHint'), style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
\t\t\t\t\t\treact.createElement('span', { style: { fontSize: '12px' } }),
\t\t\t\t\t\treact.createElement('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' } },
\t\t\t\t\t\t\treact.createElement('input', { type: 'checkbox', checked: vlmThinking, onChange: (e) => setVlmThinking(e.target.checked) }),
\t\t\t\t\t\t\tt('vlm.thinking'),
\t\t\t\t\t\t),
\t\t\t\t\t),
\t\t\t\t),
\t\t\t\t// ---- 保存 ----
\t\t\t\treact.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
\t\t\t\t\treact.createElement('button', {
\t\t\t\t\t\ttype: 'button', onClick: save, disabled: saving,
\t\t\t\t\t\tstyle: { padding: '8px 20px', borderRadius: '8px', border: 'none', background: 'rgba(80,120,220,0.9)', color: '#fff', cursor: saving ? 'default' : 'pointer', fontSize: '13px', opacity: saving ? 0.6 : 1 },
\t\t\t\t\t}, saving ? t('saving') : t('save')),
\t\t\t\t\tsaved ? react.createElement('span', { style: { fontSize: '13px', color: 'rgba(80,160,120,0.95)' } }, t('saved')) : null,
\t\t\t\t),
\t\t\t)
\t\t}

`

s = s.slice(0, commentStart) + replacement + s.slice(e)
fs.writeFileSync(FILE, s)
console.log('settings page rewritten')
