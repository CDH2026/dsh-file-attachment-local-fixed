// Remove the now-unused extension whitelist helpers (addExt / removeExt / FaExtGroup).
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

const startMark = '\t\tfunction addExt(setList, value, current) {'
const endMark = '\t\t// ---- 设置页：图标主题 / 变体 / 自定义绑定 ----'

const b = s.indexOf(startMark)
if (b < 0) throw new Error('addExt start not found')
const e = s.indexOf(endMark)
if (e < 0 || e < b) throw new Error('settings page marker not found')

// Retreat to the line start so no partial comment is left behind.
let from = b
while (from > 0 && s[from - 1] !== '\n') from--

s = s.slice(0, from) + s.slice(e)
fs.writeFileSync(FILE, s)
console.log('removed whitelist helpers, bytes dropped:', e - from)
