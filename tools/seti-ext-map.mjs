// seti-ui associations.
//
// seti ships `file-types/<Human Name>.<ext>` placeholder files whose NAME is a
// human label, not an icon stem ("Excell.xlsx", "C Sharp.cs"). Deriving icon
// names by slugging that label therefore misses most types. This module reads the
// placeholders for their EXTENSIONS and applies an explicit extension -> seti
// icon stem map, built from seti's own icon inventory.
//
// seti is a deliberately small, generic icon set (169 icons): it groups types
// into families (config, audio, video, zip...). Extensions with no family icon
// fall through to the badge, which is the intended behaviour.
import fs from 'node:fs'

/** extension -> seti icon stem (must exist in icons/). */
export const SETI_EXT_ICONS = {
  // languages
  md: 'markdown', markdown: 'markdown', mdx: 'markdown',
  py: 'python', pyi: 'python', pyw: 'python',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', es6: 'javascript',
  jsx: 'react', tsx: 'typescript', ts: 'typescript', mts: 'typescript', cts: 'typescript',
  java: 'java', c: 'c', h: 'c',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  cs: 'c-sharp', go: 'go', rs: 'rust', rb: 'ruby', php: 'php', ctp: 'php', inc: 'php',
  swift: 'swift', kt: 'kotlin', kts: 'kotlin', scala: 'scala', sc: 'scala',
  dart: 'dart', lua: 'lua', pl: 'perl', pm: 'perl',
  r: 'R', rmd: 'R', jl: 'julia', m: 'c', mm: 'c',
  sql: 'sql', soql: 'sql',
  sh: 'shell', bash: 'shell', zsh: 'shell', fish: 'shell', ksh: 'shell',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  bat: 'batch', cmd: 'batch',
  vue: 'vue', svelte: 'svelte', elm: 'elm',
  ex: 'elixir', exs: 'elixir', erl: 'erlang', hrl: 'erlang',
  hs: 'haskell', lhs: 'haskell',
  clj: 'clojure', cljs: 'clojure', cljc: 'clojure',
  groovy: 'grails', gradle: 'gradle',
  sol: 'solidity', zig: 'zig', nim: 'nim', cr: 'crystal',
  fs: 'f-sharp', fsx: 'f-sharp',
  asm: 'asm', s: 'asm',
  hx: 'haxe', hxml: 'haxe', hxp: 'haxe', hxs: 'haxe',
  tf: 'terraform', tfvars: 'terraform',
  coffee: 'coffee', ls: 'livescript',
  jade: 'jade', pug: 'pug', haml: 'haml', slim: 'slim',
  hbs: 'mustache', mustache: 'mustache', njk: 'nunjucks', twig: 'twig',
  ejs: 'ejs', erb: 'html', liquid: 'liquid', tpl: 'smarty', stache: 'mustache',
  tex: 'tex', ml: 'ocaml', vala: 'vala', d: 'd',
  raml: 'raml', pp: 'puppet', bsl: 'bsl', mdo: 'bsl', apex: 'apex', cls: 'apex',
  component: 'component', cake: 'cake', cu: 'cu', cjsx: 'cjsx',
  cfm: 'coldfusion', em: 'ember', odata: 'odata', springBeans: 'spring',
  sublime: 'sublime',

  // config / data
  json: 'json', jsonc: 'json', json5: 'json',
  yml: 'yml', yaml: 'yml',
  toml: 'toml', ini: 'config', conf: 'config', config: 'config', cfg: 'config',
  xml: 'xml', xsl: 'xml', xsd: 'xml', plist: 'config',
  properties: 'config', env: 'config',
  lock: 'lock', gitignore: 'git', gitattributes: 'git', gitmodules: 'git',
  dockerignore: 'docker', editorconfig: 'config', npmrc: 'npm', babelrc: 'babel',
  eslintrc: 'eslint', mvnw: 'maven',

  // web
  html: 'html', htm: 'html', xhtml: 'html',
  css: 'css', scss: 'sass', sass: 'sass', less: 'less', styl: 'stylus',
  svg: 'svg', svgx: 'svg', ico: 'favicon',

  // documents
  txt: 'text', log: 'text', text: 'text',
  doc: 'word', docx: 'word', rtf: 'word', odt: 'word',
  xls: 'excel', xlsx: 'excel', xlsm: 'excel', csv: 'csv', tsv: 'csv', ods: 'excel',
  ppt: 'powerpoint', pptx: 'powerpoint', odp: 'powerpoint', key: 'key',
  pdf: 'pdf', epub: 'epub',

  // media
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  bmp: 'image', tif: 'image', tiff: 'image', avif: 'image', heic: 'image', psd: 'photoshop', ai: 'illustrator',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video', m4v: 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', aac: 'audio', ogg: 'audio', m4a: 'audio', opus: 'audio',

  // archives / binaries
  zip: 'zip', rar: 'zip', '7z': 'zip', tar: 'zip', gz: 'zip', tgz: 'zip',
  bz2: 'zip', xz: 'zip', zst: 'zip',
  jar: 'jar', war: 'jar',
  exe: 'windows', dll: 'windows', msi: 'windows',
  app: 'apple', dmg: 'apple',
  deb: 'debian', apk: 'android', iso: 'disc',
  so: 'binary', wasm: 'wasm', wat: 'wat',

  // data formats
  db: 'db', sqlite: 'db', sqlite3: 'db',
  ipynb: 'notebook', diff: 'diff', patch: 'diff',
  tmp: 'clock', bak: 'clock', map: 'map', gpx: 'map', kml: 'map',
}

/**
 * Read the extension list declared by seti's `file-types/` placeholders.
 * Used only to discover which extensions seti intends to cover.
 * @param {string} pkgDir seti-ui package root
 * @returns {Set<string>}
 */
export function setiDeclaredExtensions(pkgDir) {
  const out = new Set()
  const dir = pkgDir + '/file-types'
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir)) {
    const dot = entry.lastIndexOf('.')
    if (dot <= 0) continue
    const ext = entry.slice(dot + 1).toLowerCase()
    if (ext !== '') out.add(ext)
  }
  return out
}
