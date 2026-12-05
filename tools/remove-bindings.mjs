// Remove the per-extension icon binding feature entirely (regex-anchored).
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/src/10-settings.js'
let s = fs.readFileSync(FILE, 'utf8')

// 1. drop the binding dialog block
const dialogStart = s.indexOf('// 绑定对话框')
const vlmStart = s.indexOf('// ---- VLM ----')
if (dialogStart < 0 || vlmStart < 0) throw new Error('dialog markers not found')
let from = s.lastIndexOf('\n', dialogStart) + 1
s = s.slice(0, from) + s.slice(vlmStart)

// 2. preview cells become display-only
s = s.replace(/^[ \t]*onClick: \(\) => setBindOpen\(row\.ext\),\r?\n/m, '')
s = s.replace(/cursor: 'pointer',\s*/u, '')
s = s.replace(/background: bindOpen === row\.ext \? 'rgba\(80,120,220,0\.14\)' : 'transparent'/u, "background: 'transparent'")

// 3. simplify the cell body (no binding overlay)
s = s.replace(
  /const bound = bindings\.ext\[row\.ext\]\r?\n[ \t]*const shown = bound !== void 0\r?\n[ \t]*\? resolveWithBindings\(provider, bindings, 'x\.' \+ row\.ext, variantId\)\r?\n[ \t]*: \{ box: row\.box, body: row\.body \}/u,
  'const shown = { box: row.box, body: row.body }',
)
s = s.replace(/title: '\.' \+ row\.ext \+ ' → ' \+ \(bound !== void 0 \? bound : row\.icon\),/u, "title: '.' + row.ext + ' → ' + row.icon,")
s = s.replace(/color: bound !== void 0 \? 'rgba\(80,140,220,0\.95\)' : 'inherit'/u, "color: 'inherit'")

// 4. remove the setBinding helper
const setBindingAt = s.indexOf('// 绑定：把某个扩展名固定到指定图标名')
if (setBindingAt >= 0) {
  let start = s.lastIndexOf('\n', setBindingAt) + 1
  const endMarker = s.indexOf('const provider = faCurrentProvider(themeId, variantId)', setBindingAt)
  if (endMarker < 0) throw new Error('setBinding end not found')
  let endStart = s.lastIndexOf('\n', endMarker) + 1
  s = s.slice(0, start) + s.slice(endStart)
}

// 5. remove state and save plumbing
s = s.replace(/^[ \t]*const \[bindings, setBindings\] = react\.useState\(\{ ext: \{\}, name: \{\} \}\)\r?\n/m, '')
s = s.replace(/^[ \t]*const \[bindOpen, setBindOpen\] = react\.useState\(null\)[^\r\n]*\r?\n/m, '')
s = s.replace(/^[ \t]*setBindings\(\{ ext: \{ \.\.\.iconBindings\.ext \}, name: \{ \.\.\.iconBindings\.name \} \}\)\r?\n/m, '')
s = s.replace(/^[ \t]*bindings: bindings,\r?\n/m, '')
s = s.replace(/^[ \t]*const iconNames = provider\.iconNames\(\)\r?\n/m, '')

fs.writeFileSync(FILE, s)
console.log('binding removed:', {
  noDialog: !s.includes('绑定对话框'),
  noSetBinding: !s.includes('setBinding'),
  noBindOpen: !s.includes('bindOpen'),
  noBindingsState: !s.includes('setBindings'),
  noIconNames: !s.includes('provider.iconNames'),
})
