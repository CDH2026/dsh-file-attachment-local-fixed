// Build all bundled themes into build/themes/*.json.
//
// Three sources, all MIT:
//   material  material-extensions/vscode-material-icon-theme (npm material-icon-theme)
//   vscode    vscode-icons (icons via @iconify-json/vscode-icons, map via vscode-icons-js)
//   seti      jesseweed/seti-ui (npm seti-ui)
//
// Each output is the standard payload defined in tools/theme-converters.mjs, so the
// runtime provider never learns which library produced it.
import fs from 'node:fs'
import path from 'node:path'
import { buildMaterial, buildIconify, buildSeti, attachAssociations, finalize } from './theme-converters.mjs'

const SRC = process.argv[2] || 'build/vendor'
const OUT = process.argv[3] || 'build/themes'

const CATALOG = [
  { id: 'material', name: 'Material Icon Theme', kind: 'material', dir: 'material-icon-theme/package' },
  { id: 'vscode', name: 'VS Code Icons', kind: 'iconify', dir: 'iconify-vscode-icons/package', assocDir: 'vscode-icons-js/package' },
  { id: 'seti', name: 'Seti UI', kind: 'seti', dir: 'seti-ui/package' },
]

fs.mkdirSync(OUT, { recursive: true })

/** vscode-icons-js keeps its generated tables as CommonJS modules. */
function readCjsTable(file) {
  if (!fs.existsSync(file)) return {}
  const src = fs.readFileSync(file, 'utf8')
  const m = /\{([\s\S]*)\}\s*;?\s*$/u.exec(src)
  if (!m) return {}
  const out = {}
  for (const line of m[1].split('\n')) {
    const kv = /^\s*'?([^':]+)'?\s*:\s*'([^']+)'/u.exec(line)
    if (kv !== null) out[kv[1]] = kv[2].replace(/\.svg$/iu, '')
  }
  return out
}

const summaries = []
for (const entry of CATALOG) {
  const dir = path.join(SRC, entry.dir)
  if (!fs.existsSync(dir)) {
    console.log(entry.id.padEnd(10), 'SKIP (missing', dir + ')')
    continue
  }

  let payload
  if (entry.kind === 'material') {
    payload = buildMaterial(dir, entry)
  } else if (entry.kind === 'seti') {
    payload = buildSeti(dir, entry)
  } else {
    payload = buildIconify(dir, entry)
    // The iconify collection carries no association table; fold in vscode-icons-js.
    const assocDir = path.join(SRC, entry.assocDir)
    const one = readCjsTable(path.join(assocDir, 'dist/generated/FileExtensions1ToIcon.js'))
    const two = readCjsTable(path.join(assocDir, 'dist/generated/FileExtensions2ToIcon.js'))
    const names = readCjsTable(path.join(assocDir, 'dist/generated/FileNamesToIcon.js'))
    const ext = { ...one, ...two }
    // Upstream icon names use `file_type_<name>.svg`; the collection prefixes them.
    const prefix = 'file-type-'
    const remap = (table) => {
      const out = {}
      for (const [k, v] of Object.entries(table)) {
        const stem = v.replace(/^file_type_/u, '').replace(/_/gu, '-')
        const candidates = [prefix + stem, stem, v]
        const hit = candidates.find(c => payload.icons[c] !== void 0)
        if (hit !== void 0) out[k.toLowerCase()] = hit
      }
      return out
    }
    payload = attachAssociations(payload, remap(ext), remap(names))
  }

  const file = path.join(OUT, entry.id + '.json')
  fs.writeFileSync(file, JSON.stringify(payload))
  const variantIds = Object.keys(payload.variants)
  const v0 = payload.variants[variantIds[0]] || { fileExtensions: {}, fileNames: {} }
  summaries.push({
    id: entry.id,
    name: payload.name,
    version: payload.version,
    icons: Object.keys(payload.icons).length,
    ext: Object.keys(v0.fileExtensions).length,
    names: Object.keys(v0.fileNames).length,
    variants: variantIds,
    kb: (fs.statSync(file).size / 1024).toFixed(0),
  })
}

for (const s of summaries) {
  console.log(
    s.id.padEnd(10),
    String(s.icons).padStart(5), 'icons |',
    String(s.ext).padStart(5), 'ext |',
    String(s.names).padStart(5), 'names |',
    s.variants.join(',').padEnd(28),
    s.kb + ' KB',
  )
}
console.log('themes written to', OUT)
