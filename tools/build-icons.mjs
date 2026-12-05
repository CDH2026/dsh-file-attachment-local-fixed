// Build the theme payload with shared icon bodies de-duplicated.
//
// Three variants repeat almost every icon body (light only overrides ~47 of 590).
// Storing geometry once and referencing it from each theme keeps the JSON small
// while preserving per-theme maps.
import fs from 'node:fs'
import path from 'node:path'

const PKG = process.argv[2] || 'package'
const OUT = process.argv[3] || 'build/icons.json'

const manifest = JSON.parse(fs.readFileSync(path.join(PKG, 'dist/material-icons.json'), 'utf8'))
const version = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).version

function readIcon(name) {
  const def = manifest.iconDefinitions[name]
  if (!def || !def.iconPath) return null
  const file = path.join(PKG, def.iconPath.replace('./../', ''))
  if (!fs.existsSync(file)) return null
  const svg = fs.readFileSync(file, 'utf8')
  const boxMatch = /viewBox=["']([^"']+)["']/.exec(svg)
  const box = boxMatch ? boxMatch[1] : '0 0 32 32'
  const m = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)
  if (!m) return null
  return { box, body: m[1].replace(/\s+/g, ' ').trim() }
}

const overlays = {
  default: { ext: {}, name: {} },
  light: {
    ext: { ...(manifest.light?.fileExtensions || {}) },
    name: { ...(manifest.light?.fileNames || {}) },
  },
  highContrast: {
    ext: { ...(manifest.highContrast?.fileExtensions || {}) },
    name: { ...(manifest.highContrast?.fileNames || {}) },
  },
}

// One geometry table shared by every theme.
const icons = {}
const themes = {}

for (const [variant, overlay] of Object.entries(overlays)) {
  const ext = { ...manifest.fileExtensions, ...overlay.ext }
  const name = { ...manifest.fileNames, ...overlay.name }

  const used = new Set([...Object.values(ext), ...Object.values(name), manifest.file])
  for (const iconName of used) {
    if (icons[iconName] !== void 0) continue
    const icon = readIcon(iconName)
    if (icon !== null) icons[iconName] = icon
  }

  const keptExt = {}
  const keptName = {}
  for (const [k, v] of Object.entries(ext)) if (icons[v] !== void 0) keptExt[k] = v
  for (const [k, v] of Object.entries(name)) if (icons[v] !== void 0) keptName[k] = v

  themes[variant] = { fileExtensions: keptExt, fileNames: keptName }
}

const payload = {
  version,
  license: 'MIT',
  source: 'material-extensions/vscode-material-icon-theme',
  defaultIcon: manifest.file in icons ? manifest.file : 'file',
  icons,
  themes,
}

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, JSON.stringify(payload))

for (const [name, theme] of Object.entries(themes)) {
  console.log(
    name.padEnd(13),
    'ext:', String(Object.keys(theme.fileExtensions).length).padStart(5),
    '| name:', String(Object.keys(theme.fileNames).length).padStart(5),
  )
}
console.log('shared icons:', Object.keys(icons).length)
console.log('written:', OUT, (fs.statSync(OUT).size / 1024).toFixed(1) + ' KB')
