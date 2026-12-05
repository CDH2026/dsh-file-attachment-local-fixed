// Build lib/client.js by concatenating src/ parts in order.
//
// Why concatenate instead of a bundler: the client module system serves exactly
// one file per plugin and cannot resolve sibling imports, so the shipped artifact
// must stay a single IIFE-style module. Concatenation keeps the source split for
// maintainability without adding a build dependency.
import fs from 'node:fs'
import path from 'node:path'

const SRC = 'src'
const OUT = 'lib/client.js'

const prologue = fs.readFileSync(path.join(SRC, '_prologue.js'), 'utf8')
const epilogue = fs.readFileSync(path.join(SRC, '_epilogue.js'), 'utf8')

const parts = fs.readdirSync(SRC)
  .filter((f) => /^\d\d-.*\.js$/.test(f))
  .sort()

const bodies = parts.map((f) => {
  const raw = fs.readFileSync(path.join(SRC, f), 'utf8')
  // Drop the per-part header comment (first two lines) to keep the artifact tidy.
  const lines = raw.split('\n')
  let start = 0
  while (start < lines.length && (lines[start].startsWith('// ') || lines[start].trim() === '')) start++
  return lines.slice(start).join('\n').trimEnd()
})

const out = prologue.trimEnd() + '\n\n' + bodies.join('\n\n') + '\n\n' + epilogue.trimEnd() + '\n'
fs.writeFileSync(OUT, out)

console.log('built', OUT, 'from', parts.length, 'parts:', (out.length / 1024).toFixed(0) + ' KB')
for (const f of parts) console.log('  -', f)
