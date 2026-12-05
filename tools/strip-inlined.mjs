// Strip every previously inlined theme/adapter block so assembly starts clean.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

const markers = [
  ['\t\t// >>> BEGIN inlined file icons', '\t\t// <<< END inlined file icons'],
  ['\t\t// >>> BEGIN inlined icon themes', '\t\t// <<< END inlined icon themes'],
]

let removed = 0
for (const [begin, end] of markers) {
  // The block may appear more than once after a failed run; strip all of them.
  for (;;) {
    const b = s.indexOf(begin)
    const e = s.indexOf(end)
    if (b === -1 || e === -1 || e < b) break
    s = s.slice(0, b) + s.slice(e + end.length)
    removed++
  }
}

// Also drop a duplicated FA_THEME_JSON declaration if a partial block survived.
const declRe = /^\t\tconst FA_THEME_JSON = .*\r?\n/gm
const decls = s.match(declRe)
if (decls !== null && decls.length > 1) {
  let kept = 0
  s = s.replace(declRe, (m) => (kept++ === 0 ? m : ''))
}

fs.writeFileSync(FILE, s)
console.log('removed blocks:', removed, '| remaining FA_THEME_JSON decls:', (s.match(declRe) || []).length)
