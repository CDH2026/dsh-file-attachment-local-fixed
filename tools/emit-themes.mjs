// Emit themes/ (catalog.json + one file per theme) as plugin assets.
//
// The client fetches a theme at runtime through the host route
// /dsh-file-attachment/theme, so the plugin ships themes as files inside the
// package instead of inlining megabytes into lib/client.js.
import fs from 'node:fs'
import path from 'node:path'

const SRC = process.argv[2] || 'build/themes'
const OUT = process.argv[3] || 'themes'

const CATALOG = [
  {
    id: 'material',
    name: 'Material Icon Theme',
    note: 'VS Code 上最主流的文件图标主题，含 default / light / highContrast 三套变体。',
  },
  {
    id: 'vscode',
    name: 'VS Code Icons',
    note: 'vscode-icons 全套图标，覆盖 VS Code 全部语言与框架，图标最丰富。',
  },
  {
    id: 'seti',
    name: 'Seti UI',
    note: 'Seti 风格的单色线框图标，克制、适合深色界面。',
  },
]

fs.mkdirSync(OUT, { recursive: true })

const catalog = []
for (const entry of CATALOG) {
  const file = path.join(SRC, entry.id + '.json')
  if (!fs.existsSync(file)) {
    console.log('SKIP', entry.id, '(missing build output)')
    continue
  }
  const theme = JSON.parse(fs.readFileSync(file, 'utf8'))
  const target = path.join(OUT, entry.id + '.json')
  fs.writeFileSync(target, JSON.stringify(theme))
  const variants = Object.keys(theme.variants || {})
  const first = theme.variants[variants[0]] || { fileExtensions: {}, fileNames: {} }
  catalog.push({
    id: entry.id,
    name: entry.name,
    note: entry.note,
    version: theme.version,
    license: theme.license,
    source: theme.source,
    variants,
    iconCount: Object.keys(theme.icons || {}).length,
    extCount: Object.keys(first.fileExtensions || {}).length,
    nameCount: Object.keys(first.fileNames || {}).length,
  })
  console.log(
    entry.id.padEnd(10),
    String(catalog[catalog.length - 1].iconCount).padStart(5), 'icons |',
    String(catalog[catalog.length - 1].extCount).padStart(5), 'ext  |',
    (fs.statSync(target).size / 1024).toFixed(0) + ' KB',
  )
}

fs.writeFileSync(
  path.join(OUT, 'catalog.json'),
  JSON.stringify({ version: 1, defaultTheme: catalog[0]?.id || 'material', catalog }, null, 2) + '\n',
)
console.log('themes/ written:', catalog.map((c) => c.id).join(', '))
