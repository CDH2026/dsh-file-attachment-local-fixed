// Curated vscode-icons associations, verified against the REAL icon stems in
// the @iconify-json/vscode-icons collection.
//
// Why this file exists: the upstream vscode-icons-js npm table covers only ~420
// extensions and omits hot ones (md/py/js/ts/jsx). Mapping from the collection's
// own icon stems closes those gaps; a stem that does not exist is skipped, so the
// file degrades safely when the upstream set changes.
//
// Extensions with no upstream icon at all (torrent, ics, vcf, rpm, dmg, msi,
// fits, hdf5, nc, mobi) are intentionally absent: they fall through to the
// extension badge, which is the designed behaviour for unrepresented types.

export const LANGUAGE_EXTENSIONS = {
  // ---- languages ----
  markdown: ['md', 'mdx', 'markdown', 'mdown', 'mkd'],
  python: ['py', 'pyi', 'pyw', 'pyx'],
  js: ['js', 'mjs', 'cjs', 'es6', 'es'],
  reactjs: ['jsx'],
  typescript: ['ts', 'mts', 'cts'],
  reactts: ['tsx'],
  typescriptdef: ['d.ts'],
  java: ['java', 'jav'],
  c: ['c', 'h'],
  cpp: ['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx', 'inl', 'ipp', 'tpp'],
  csharp: ['cs', 'csx'],
  go: ['go'],
  rust: ['rs'],
  ruby: ['rb', 'rake', 'gemspec', 'ru'],
  php: ['php', 'php3', 'php4', 'php5', 'phtml', 'phps'],
  swift: ['swift'],
  kotlin: ['kt', 'kts'],
  scala: ['scala', 'sc'],
  dartlang: ['dart'],
  lua: ['lua'],
  perl: ['pl', 'pm', 'pod'],
  r: ['r', 'rdata', 'rds'],
  rmd: ['rmd'],
  julia: ['jl'],
  matlab: ['m'],
  objectivec: ['mm'],
  sql: ['sql', 'psql', 'pgsql', 'mysql'],
  shell: ['sh', 'bash', 'zsh', 'ksh', 'csh', 'tcsh', 'fish', 'command'],
  powershell: ['ps1', 'psm1', 'psd1'],
  bat: ['bat'],
  vue: ['vue'],
  svelte: ['svelte'],
  astro: ['astro'],
  elm: ['elm'],
  elixir: ['ex', 'exs'],
  erlang: ['erl', 'hrl'],
  haskell: ['hs', 'lhs'],
  clojure: ['clj', 'cljs', 'cljc', 'edn'],
  groovy: ['groovy', 'gvy'],
  gradle: ['gradle'],
  solidity: ['sol'],
  zig: ['zig'],
  nim: ['nim', 'nims'],
  crystal: ['cr'],
  fsharp: ['fs', 'fsi', 'fsx', 'fsscript'],
  vb: ['vb', 'vbs'],
  assembly: ['asm'],
  assemblyscript: ['s'],

  // ---- data / config ----
  json: ['json', 'jsonc', 'json5', 'jsonl', 'ndjson'],
  yaml: ['yaml', 'yml'],
  toml: ['toml'],
  xml: ['xml', 'xsd', 'xsl', 'xslt'],
  svg: ['svg'],
  ini: ['ini', 'conf', 'cfg', 'properties', 'prefs'],
  editorconfig: ['editorconfig'],
  dotenv: ['env'],
  npm: ['npmrc', 'npmignore'],
  yarn: ['yarnrc'],
  pnpm: ['pnpmfile'],
  babel: ['babelrc'],
  eslint: ['eslintrc', 'eslintignore'],
  prettier: ['prettierrc', 'prettierignore'],
  browserslist: ['browserslistrc'],
  git: ['gitignore', 'gitattributes', 'gitmodules', 'gitkeep'],
  docker: ['dockerignore'],
  htaccess: ['htaccess'],

  // ---- web ----
  html: ['html', 'htm', 'xhtml'],
  css: ['css'],
  sass: ['sass'],
  scss: ['scss'],
  less: ['less'],
  stylus: ['styl'],

  // ---- documents ----
  text: ['txt', 'text', 'log'],
  word: ['doc', 'docx', 'rtf', 'odt', 'pages'],
  excel: ['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'numbers', 'csv', 'tsv'],
  powerpoint: ['ppt', 'pptx', 'odp', 'key'],
  pdf: ['pdf'],
  epub: ['epub'],

  // ---- media ----
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'avif', 'heic', 'heif', 'ico', 'icns'],
  video: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'mpg', 'mpeg', 'wmv', 'flv'],
  audio: ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma', 'aiff'],
  font: ['woff', 'woff2', 'ttf', 'otf', 'eot'],

  // ---- archives / binaries ----
  zip: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz4', 'lzma', 'cab'],
  jar: ['jar', 'war', 'ear'],
  debian: ['deb'],
  android: ['apk'],
  binary: ['exe', 'dll', 'sys', 'com', 'bin', 'so', 'dylib'],
  app: ['app'],

  // ---- data formats ----
  database: ['db', 'sqlite', 'sqlite3', 'mdb'],
  parquet: ['parquet'],
  avro: ['avro'],
  jupyter: ['ipynb'],
  numpy: ['npy', 'npz'],
  matlabdata: ['mat'],
  python: ['py'],

  // ---- misc ----
  diff: ['diff', 'patch'],
  map: ['gpx'],
  geojson: ['kml'],
  backup: ['bak', 'old', 'orig', 'rej'],
  temp: ['tmp', 'temp', 'swp', 'swo'],
}
