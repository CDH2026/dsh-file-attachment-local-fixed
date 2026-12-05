// Final wiring for runtime themes:
//   1. apply() warms the theme up after config is read
//   2. the settings theme button loads that theme before switching
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')
const T = '\t'

// 1. warm-up during apply
const cfgMarker = 'void loadConfig()'
const cfgAt = s.indexOf(cfgMarker)
if (cfgAt < 0) throw new Error('loadConfig call not found')
if (!s.includes('void faThemeWarmup()')) {
  const lineEnd = s.indexOf('\n', cfgAt) + 1
  const warm = [
    T + T + T + '// 配置读取后预取当前主题：主题在插件 themes/ 内，由宿主路由按需下发。',
    T + T + T + 'void configSettled().then(() => faThemeWarmup())',
  ].join('\n') + '\n'
  s = s.slice(0, lineEnd) + warm + s.slice(lineEnd)
}

// 2. theme button loads the theme before switching
const btnOld = "onClick: () => setThemeId(c.id),"
const btnNew = "onClick: () => { setThemeId(c.id); void faThemeLoad(c.id).then(() => faThemeNotify()) },"
if (s.includes(btnOld)) s = s.replace(btnOld, btnNew)

// 3. expose a settled promise for config, reused by warm-up
if (!s.includes('function configSettled')) {
  const loadFn = 'function loadConfig() {'
  const at = s.indexOf(loadFn)
  if (at < 0) throw new Error('loadConfig not found')
  let lineStart = s.lastIndexOf('\n', at - 1) + 1
  const helper = [
    T + T + '/** 等配置读取完成（含失败），供主题预热使用。 */',
    T + T + 'function configSettled() {',
    T + T + T + 'return loadConfig().then(() => void 0, () => void 0)',
    T + T + '}',
    '',
  ].join('\n')
  s = s.slice(0, lineStart) + helper + s.slice(lineStart)
}

fs.writeFileSync(FILE, s)
console.log('wiring:', {
  warmup: s.includes('configSettled().then(() => faThemeWarmup())'),
  themeButton: s.includes('void faThemeLoad(c.id)'),
  configSettled: s.includes('function configSettled()'),
})
