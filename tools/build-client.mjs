// Build lib/client.js by concatenating src/ parts in order.
//
// Two steps:
//   1. sync lib/icon-adapters.js into src/02-adapters.js (the adapter layer is
//      authored as an ES module so it can be tested on its own; the client
//      artifact needs it inline, so the build derives the part from that file)
//   2. concatenate src parts into one module
//
// Why concatenate instead of a bundler: the client module system serves exactly
// one file per plugin and cannot resolve sibling imports, so the shipped artifact
// must stay a single module. Concatenation keeps the source split for
// maintainability without adding a build dependency.
import fs from 'node:fs'
import path from 'node:path'

const SRC = 'src'
const OUT = 'lib/client.js'
const ADAPTER_SRC = 'lib/icon-adapters.js'
const ADAPTER_PART = path.join(SRC, '02-adapters.js')

// --- 1. derive the adapter part from the ES module source ---
const adapterModule = fs.readFileSync(ADAPTER_SRC, 'utf8')
const adapterInline = adapterModule
  .replace(/^export function /gm, 'function ')
  .replace(/^export const /gm, 'const ')
  .replace(/^export \{[^}]*\}\s*$/gm, '')
  .trimEnd()
const adapterPart = [
  '// 由 tools/build-client.mjs 从 lib/icon-adapters.js 自动生成，请勿手改。',
  '// 适配器层以 ES 模块形式编写（便于单独验证），组装时去掉 export 关键字内联进产物。',
  '',
  adapterInline,
  '',
].join('\n')
fs.writeFileSync(ADAPTER_PART, adapterPart)

// --- 2. concatenate ---
const prologue = fs.readFileSync(path.join(SRC, '_prologue.js'), 'utf8')
const epilogue = fs.readFileSync(path.join(SRC, '_epilogue.js'), 'utf8')

const parts = fs.readdirSync(SRC)
  .filter((f) => /^\d\d-.*\.js$/.test(f))
  .sort()

const bodies = parts.map((f) => {
  const raw = fs.readFileSync(path.join(SRC, f), 'utf8')
  // Parts may be authored as ES modules so they can be tested standalone;
  // strip export keywords so the concatenated artifact stays a plain script.
  const stripped = raw
    .replace(/^export function /gm, 'function ')
    .replace(/^export const /gm, 'const ')
    .replace(/^export let /gm, 'let ')
    .replace(/^export \{[^}]*\}\s*$/gm, '')
  const lines = stripped.split('\n')
  let start = 0
  while (start < lines.length && (lines[start].startsWith('// ') || lines[start].trim() === '')) start++
  return lines.slice(start).join('\n').trimEnd()
})

const out = prologue.trimEnd() + '\n\n' + bodies.join('\n\n') + '\n\n' + epilogue.trimEnd() + '\n'
fs.writeFileSync(OUT, out)

console.log('built', OUT, 'from', parts.length, 'parts:', (out.length / 1024).toFixed(0) + ' KB')
