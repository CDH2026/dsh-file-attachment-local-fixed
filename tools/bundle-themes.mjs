// Bundle every built theme into lib/theme-data.js so the client can serve them
// without network access. The catalog drives the settings dropdown.
import fs from 'node:fs'
import path from 'node:path'

const SRC = process.argv[2] || 'build/themes'
const OUT = process.argv[3] || 'build/theme-bundle.json'

const CATALOG = [
  { id: 'material', name: 'Material Icon Theme', note: 'VS Code 上最主流的文件图标主题；含 default / light / highContrast 三套变体。' },
  { id: 'vscode', name: 'VS Code Icons', note: 'vscode-icons 全套图标（1777 个图形），覆盖 VS Code 全部语言与框架。' },
  { id: 'seti', name: 'Seti UI', note: 'Seti 风格的单色线框图标，克制、适合深色界面。' },
]

const themes = {}
for (const entry of CATALOG) {
  const file = path.join(SRC, entry.id + '.json')
  if (!fs.existsSync(file)) {
    console.log('SKIP', entry.id, '(missing)')
    continue
  }
  themes[entry.id] = JSON.parse(fs.readFileSync(file, 'utf8'))
}

const payload = {
  catalog: CATALOG.filter(c => themes[c.id] !== void 0).map(c => {
    const t = themes[c.id]
    return {
      id: c.id,
      name: c.name,
      note: c.note,
      version: t.version,
      license: t.license,
      source: t.source,
      variants: Object.keys(t.variants),
      iconCount: Object.keys(t.icons).length,
    }
  }),
  themes,
}

fs.writeFileSync(OUT, JSON.stringify(payload))
console.log('bundled themes:', Object.keys(themes).join(', '))
console.log('written:', OUT, (fs.statSync(OUT).size / 1024).toFixed(0) + ' KB')
