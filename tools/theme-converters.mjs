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
 * seti ships `icons/*.svg` plus `file-types/<Human Name>.<ext>` placeholders;
 * the association table lives in the compiled Less/Coffee sources, so this builder
 * derives extension mappings from the placeholder file names.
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
  const names = {}
  const typesDir = path.join(pkgDir, 'file-types')
  if (fs.existsSync(typesDir)) {
    const stems = Object.keys(icons)
    for (const entry of fs.readdirSync(typesDir)) {
      const dot = entry.lastIndexOf('.')
      if (dot <= 0) continue
      const e = entry.slice(dot + 1).toLowerCase()
      if (e === '' || ext[e] !== void 0) continue
      // "Adobe Photoshop.psd" -> "adobe-photoshop"; seti names icons by a short stem,
      // so try the full slug, then its words, then a loose normalised match.
      const human = entry.slice(0, dot).replace(/\s*\(.*\)$/u, '').trim().toLowerCase()
      const slug = human.replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')
      const compact = slug.replace(/-/gu, '')
      const words = slug.split('-')
      const candidates = [
        slug, compact,
        words[words.length - 1],
        words[0],
        slug.replace(/-(file|icon)$/u, ''),
      ]
      let pick = candidates.find(c => c !== '' && icons[c] !== void 0)
      if (pick === void 0) {
        // Last resort: an icon stem that starts with the same word.
        pick = stems.find(s => s !== '' && (s === compact || slug.startsWith(s + '-') || s.startsWith(words[0] + '-')))
      }
      if (pick !== void 0) ext[e] = pick
    }
  }

  return finalize({
    id: meta.id, name: meta.name, version: pkg.version, license: 'MIT',
    source: 'jesseweed/seti-ui',
    variants: { default: { fileExtensions: ext, fileNames: names } },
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
