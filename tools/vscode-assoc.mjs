// The vscode-icons association table shipped on npm covers only ~420 extensions,
// while the iconify collection carries 1775 icons. Recover the missing mappings
// from the collection's own icon names (`file-type-python` -> `py`).
//
// Strategy, in priority order:
//   1. the upstream table from vscode-icons-js (authoritative, ~420 entries)
//   2. a curated language-name -> extension table (covers the 118 gaps)
// and only keep mappings whose icon actually exists in the collection.
import fs from 'node:fs'

const B = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const VENDOR = B + '/build/vendor'

// Curated: vscode-icons uses a language icon name; map it to the extensions users
// actually have on disk. Keys are icon stems (file-type-<stem>).
import { LANGUAGE_EXTENSIONS } from './vscode-ext-map.mjs'
export { LANGUAGE_EXTENSIONS }

/**
 * Build the association tables for a vscode-icons style theme.
 * @param {Set<string>} available icon names present in the collection
 * @returns {{ ext: object, name: object }}
 */
export function buildVscodeAssociations(available) {
  const ext = {}
  const name = {}

  // 1. authoritative table from vscode-icons-js
  const readCjs = (file) => {
    if (!fs.existsSync(file)) return {}
    const out = {}
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      const kv = /^\s*'?([^':]+)'?\s*:\s*'([^']+)'/u.exec(line)
      if (kv) out[kv[1]] = kv[2].replace(/\.svg$/iu, '')
    }
    return out
  }
  const dir = VENDOR + '/vscode-icons-js/package/dist/generated/'
  const upstream = { ...readCjs(dir + 'FileExtensions1ToIcon.js'), ...readCjs(dir + 'FileExtensions2ToIcon.js') }
  const upstreamNames = readCjs(dir + 'FileNamesToIcon.js')

  const toIcon = (svgName) => {
    const stem = String(svgName).replace(/^file_type_/u, '').replace(/_/gu, '-')
    for (const c of ['file-type-' + stem, stem]) if (available.has(c)) return c
    return null
  }

  for (const [k, v] of Object.entries(upstream)) {
    const icon = toIcon(v)
    if (icon !== null) ext[k.toLowerCase()] = icon
  }
  for (const [k, v] of Object.entries(upstreamNames)) {
    const icon = toIcon(v)
    if (icon !== null) name[k.toLowerCase()] = icon
  }

  // 2. curated language table fills the gaps the npm table never had
  for (const [stem, exts] of Object.entries(LANGUAGE_EXTENSIONS)) {
    const candidates = ['file-type-' + stem, stem]
    const icon = candidates.find((c) => available.has(c))
    if (icon === undefined) continue
    for (const e of exts) {
      const key = e.toLowerCase()
      if (ext[key] === undefined) ext[key] = icon
    }
  }

  return { ext, name }
}
