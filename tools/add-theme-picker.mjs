// Insert the theme picker directly above the variant row, using a plain-text
// anchor verified against the file contents.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

if (s.includes('setThemeId(c.id)')) {
  console.log('theme picker already present')
  process.exit(0)
}

const anchor = "react.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },"
const idx = s.indexOf(anchor)
if (idx < 0) { console.log('ERROR: anchor not found'); process.exit(1) }

// Back up to the start of that statement's line to keep indentation aligned.
let from = idx
while (from > 0 && s[from - 1] !== '\n') from--
const indent = s.slice(from, idx)

const picker = `${indent}// 主题选择：内置三套（material / vscode / seti），切换后预览与聊天区同时生效
${indent}react.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
${indent}\t(themeData().catalog || []).map(c => react.createElement('button', {
${indent}\t\tkey: c.id, type: 'button',
${indent}\t\ttitle: c.note || '',
${indent}\t\tonClick: () => setThemeId(c.id),
${indent}\t\tstyle: {
${indent}\t\t\tpadding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
${indent}\t\t\tborder: '1px solid ' + (themeId === c.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
${indent}\t\t\tbackground: themeId === c.id ? 'rgba(80,120,220,0.12)' : 'transparent',
${indent}\t\t\tcolor: 'inherit',
${indent}\t\t},
${indent}\t}, c.name)),
${indent}),
`

s = s.slice(0, from) + picker + s.slice(from)
fs.writeFileSync(FILE, s)
console.log('theme picker inserted at line offset', from)
