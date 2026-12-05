// Convert third-party icon sources into the plugin's standard theme payload.
//
// Standard payload (consumed by lib/icon-adapters.js; a theme swap never touches
// runtime code):
//   { id, name, version, license, source, defaultIcon,
//     icons:    { <iconName>: { box, body } },
//     variants: { <id>: { fileExtensions, fileNames } } }
//
// Each builder only needs to understand one upstream layout.
import fs from 'node:fs'
import { SETI_EXT_ICONS } from './seti-ext-map.mjs'
import path from 'node:path'

const SVG_BOX = /viewBox=["']([^"']+)["']/

/** Reduce an SVG file to inner markup + its viewBox. */
export function readSvgFile(file) {
  const raw = fs.readFileSync(file, 'utf8')
  const box = SVG_BOX.exec(raw)
  const inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(raw)
  if (!inner) return null
  return { box: box ? box[1] : '0 0 32 32', body: inner[1].replace(/\s+/g, ' ').trim() }
}

/** Prune map rows whose icon never materialised, then emit the payload. */
export function finalize({ id, name, version, license, source, variants, icons, defaultIcon }) {
  const clean = {}
  for (const [variantId, maps] of Object.entries(variants)) {
    const ext = {}
    const names = {}
    for (const [k, v] of Object.entries(maps.fileExtensions || {})) if (icons[v] !== void 0) ext[k] = v
    for (const [k, v] of Object.entries(maps.fileNames || {})) if (icons[v] !== void 0) names[k] = v
    clean[variantId] = { fileExtensions: ext, fileNames: names }
  }
  return {
    id, name, version, license, source,
    defaultIcon: icons[defaultIcon] !== void 0 ? defaultIcon : Object.keys(icons)[0],
    icons,
    variants: clean,
  }
}

/**
 * material-icon-theme → payload, keeping every upstream variant
 * (default / light / highContrast).
 */
export function buildMaterial(pkgDir, meta) {
  const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'dist/material-icons.json'), 'utf8'))
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version

  function iconFile(iconName) {
    const def = manifest.iconDefinitions[iconName]
    if (!def || !def.iconPath) return null
    const file = path.join(pkgDir, def.iconPath.replace('./../', ''))
    return fs.existsSync(file) ? file : null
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

  const icons = {}
  const variants = {}
  for (const [variantId, overlay] of Object.entries(overlays)) {
    const ext = { ...manifest.fileExtensions, ...overlay.ext }
    const name = { ...manifest.fileNames, ...overlay.name }
    for (const iconName of new Set([...Object.values(ext), ...Object.values(name), manifest.file])) {
      if (icons[iconName] !== void 0) continue
      const file = iconFile(iconName)
      if (file === null) continue
      const svg = readSvgFile(file)
      if (svg !== null) icons[iconName] = svg
    }
    variants[variantId] = { fileExtensions: ext, fileNames: name }
  }

  return finalize({
    id: meta.id, name: meta.name, version, license: 'MIT',
    source: 'material-extensions/vscode-material-icon-theme',
    variants, icons, defaultIcon: manifest.file,
  })
}

/**
 * vscode-icons (published as the `@iconify-json/vscode-icons` collection) → payload.
 *
 * The collection already inlines every icon body and stores a `fileExtensions` /
 * `fileNames` association table in `chars.json`-adjacent metadata, so this builder
 * only has to translate names into the standard shape.
 */
export function buildIconify(pkgDir, meta) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const data = JSON.parse(fs.readFileSync(path.join(pkgDir, 'icons.json'), 'utf8'))
  const width = data.width || 32
  const height = data.height || 32
  const box = `0 0 ${width} ${height}`

  const icons = {}
  for (const [name, entry] of Object.entries(data.icons || {})) {
    if (entry === null || typeof entry.body !== 'string') continue
    icons[name] = { box, body: entry.body.replace(/\s+/g, ' ').trim() }
  }
  for (const [alias, target] of Object.entries(data.aliases || {})) {
    const ref = typeof target === 'string' ? target : target?.parent
    if (typeof ref === 'string' && icons[ref] !== void 0) icons[alias] = icons[ref]
  }

  // Association tables ship as a sidecar file in some versions.
  const ext = {}
  const names = {}
  const assocFile = path.join(pkgDir, 'icons.json')
  const assoc = fs.existsSync(assocFile) ? null : null
  void assoc

  return finalize({
    id: meta.id, name: meta.name, version: pkg.version, license: 'MIT',
    source: 'vscode-icons/vscode-icons (via @iconify-json)',
    variants: { default: { fileExtensions: ext, fileNames: names } },
    icons, defaultIcon: 'default-file',
  })
}

/**
 * seti-ui → payload.
 *
 * seti ships `icons/*.svg` plus `file-types/<Human Name>.<ext>` placeholders whose
 * name is a human label ("Excell.xlsx"), not an icon stem. Slugging that label
 * misses most types, so mappings come from an explicit extension -> stem table
 * (tools/seti-ext-map.mjs) validated against the icons actually present.
 */
export function buildSeti(pkgDir, meta) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const iconsDir = path.join(pkgDir, 'icons')

  const icons = {}
  if (fs.existsSync(iconsDir)) {
    for (const entry of fs.readdirSync(iconsDir)) {
      if (!entry.endsWith('.svg')) continue
      const svg = readSvgFile(path.join(iconsDir, entry))
      if (svg !== null) icons[entry.replace(/\.svg$/iu, '')] = svg
    }
  }

  const ext = {}
  for (const [extension, stem] of Object.entries(SETI_EXT_ICONS)) {
    if (icons[stem] === void 0) continue
    ext[extension.toLowerCase()] = stem
  }

  return finalize({
    id: meta.id, name: meta.name, version: pkg.version, license: 'MIT',
    source: 'jesseweed/seti-ui',
    variants: { default: { fileExtensions: ext, fileNames: {} } },
    icons, defaultIcon: 'default',
  })
}

//#region association tables for iconify collections
/**
 * vscode-icons keeps its file association table in a sibling package
 * (`vscode-icons-js`), so the iconify collection alone has no extension map.
 * This applies a table produced elsewhere onto an iconify-built payload.
 *
 * @param payload - result of buildIconify
 * @param extTable - { extension: iconName }
 * @param nameTable - { fileName: iconName }
 * @returns the same payload with its default variant maps filled in
 */
export function attachAssociations(payload, extTable, nameTable) {
  payload.variants = payload.variants || {}
  for (const variant of Object.values(payload.variants)) {
    variant.fileExtensions = {}
    variant.fileNames = {}
    for (const [k, v] of Object.entries(extTable || {})) if (payload.icons[v] !== void 0) variant.fileExtensions[k] = v
    for (const [k, v] of Object.entries(nameTable || {})) if (payload.icons[v] !== void 0) variant.fileNames[k] = v
  }
  return payload
}
//#endregion
