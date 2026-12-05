// 设置页新增「落盘方式」：桌面端可选零拷贝/拷贝，浏览器端只显示说明。
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/src/10-settings.js'
let s = fs.readFileSync(FILE, 'utf8')

if (s.includes('落盘方式')) {
  console.log('attach mode section already present')
  process.exit(0)
}

// 1. 组件内增加 state 与保存字段
s = s.replace(
  '\t\t\tconst [themeId, setThemeId] = react.useState(iconThemeId)',
  "\t\t\tconst [themeId, setThemeId] = react.useState(iconThemeId)\n\t\t\tconst [mode, setMode] = react.useState(attachMode)",
)
s = s.replace(
  '\t\t\t\t\tsetThemeId(iconThemeId)',
  '\t\t\t\t\tsetThemeId(iconThemeId)\n\t\t\t\t\tsetMode(attachMode)',
)
s = s.replace(
  '\t\t\t\t\t\ticonVariant: variantId,',
  '\t\t\t\t\t\ticonVariant: variantId,\n\t\t\t\t\t\tattachMode: mode,',
)

// 2. 在图标主题区块之前插入落盘方式区块
const anchor = "\t\t\t\t// ---- 图标主题 ----"
if (!s.includes(anchor)) throw new Error('theme section anchor not found')

const section = `\t\t\t\t// ---- 落盘方式 ----
\t\t\t\treact.createElement('div', { style: { marginBottom: '10px', fontSize: '13px', fontWeight: '600' } }, '落盘方式'),
\t\t\t\tisDesktop()
\t\t\t\t\t? react.createElement('div', null,
\t\t\t\t\t\treact.createElement('div', { style: { marginBottom: '8px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
\t\t\t\t\t\t\t'零拷贝直接引用原文件，不复制、不占空间（原文件移动或删除后引用会失效）；拷贝会把文件复制到工作区 .dsh-file-attachment/ 下，原文件变更无影响。'),
\t\t\t\t\t\treact.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },
\t\t\t\t\t\t\t[{ id: 'zero-copy', label: '零拷贝（推荐）' }, { id: 'copy', label: '拷贝' }].map(o => react.createElement('button', {
\t\t\t\t\t\t\t\tkey: o.id, type: 'button',
\t\t\t\t\t\t\t\tonClick: () => setMode(o.id),
\t\t\t\t\t\t\t\tstyle: {
\t\t\t\t\t\t\t\t\tpadding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
\t\t\t\t\t\t\t\t\tborder: '1px solid ' + (mode === o.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
\t\t\t\t\t\t\t\t\tbackground: mode === o.id ? 'rgba(80,120,220,0.12)' : 'transparent',
\t\t\t\t\t\t\t\t\tcolor: 'inherit',
\t\t\t\t\t\t\t\t},
\t\t\t\t\t\t\t}, o.label)),
\t\t\t\t\t\t),
\t\t\t\t\t)
\t\t\t\t\t: react.createElement('div', { style: { marginBottom: '14px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
\t\t\t\t\t\t'浏览器端无法获取本地文件路径，一律复制到工作区 .dsh-file-attachment/ 下。剪切板内容（图片、长文本）同样需要复制。'),
${anchor}`

s = s.replace(anchor, section)
fs.writeFileSync(FILE, s)
console.log('attach mode section added:', s.includes('落盘方式'))
