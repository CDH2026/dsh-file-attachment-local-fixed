// Replace the inlined theme bundle with a runtime fetch of /dsh-file-attachment/theme.
//
// The data now lives in themes/*.json inside the package and is served by the
// host route, so client.js shrinks back to code only.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')

const startMark = '\t\t// >>> BEGIN inlined icon themes'
const endMark = '\t\t// <<< END inlined icon themes'
const b = s.indexOf(startMark)
const e = s.indexOf(endMark)
if (b < 0 || e < 0) throw new Error('inlined theme block not found')

// Keep the adapter layer: it sits inside the same block after the data.
const block = s.slice(b, e + endMark.length)

const adaptersStart = block.indexOf('\t\t// ---- 图标适配器层')
if (adaptersStart < 0) throw new Error('adapter section not found inside block')
const adapters = block.slice(adaptersStart)

const replacement = `\t\t// ---- 图标主题：运行期从宿主路由按需加载，不内联进本文件 ----
\t\t// 主题数据位于插件包 themes/*.json，由 lib/index.js 的
\t\t// GET /dsh-file-attachment/theme 路由下发（带目录与默认主题）。
\t\t// 这样 client.js 只含代码，主题作为插件资源独立存在、可单独替换。
\t\tlet faThemeCache = null
\t\tlet faThemeLoading = null
\t\t/** 已加载的主题包；未就绪时返回空骨架。 */
\t\tfunction faThemeData() {
\t\t\treturn faThemeCache === null ? { catalog: [], themes: {}, defaultTheme: '' } : faThemeCache
\t\t}
\t\t/**
\t\t * 取指定主题（缺省为目录默认主题），带本地缓存。
\t\t * @param {string} [id] 主题 id
\t\t * @returns {Promise<{ id: string, catalog: Array, theme: object|null }>}
\t\t */
\t\tfunction faThemeLoad(id) {
\t\t\tconst want = typeof id === 'string' && id !== '' ? id : iconThemeId
\t\t\tif (faThemeCache !== null && faThemeCache.themes[want] !== void 0) {
\t\t\t\treturn Promise.resolve({ id: want, catalog: faThemeCache.catalog, theme: faThemeCache.themes[want] })
\t\t\t}
\t\t\tif (faThemeLoading !== null && faThemeLoading.id === want) return faThemeLoading.promise
\t\t\tconst promise = (async () => {
\t\t\t\ttry {
\t\t\t\t\tconst url = '/dsh-file-attachment/theme' + (want !== '' ? '?id=' + encodeURIComponent(want) : '')
\t\t\t\t\tconst res = await fetch(url)
\t\t\t\t\tconst env = await res.json()
\t\t\t\t\tif (!env || env.ok !== true || env.value === null || typeof env.value !== 'object') {
\t\t\t\t\t\tthrow new Error('theme route returned no value')
\t\t\t\t\t}
\t\t\t\t\tconst payload = env.value
\t\t\t\t\t// 目录与主题一起缓存：一次请求即可支撑设置页与渲染。
\t\t\t\t\tif (faThemeCache === null) faThemeCache = { catalog: [], themes: {}, defaultTheme: '' }
\t\t\t\t\tif (Array.isArray(payload.catalog)) faThemeCache.catalog = payload.catalog
\t\t\t\t\tif (typeof payload.defaultTheme === 'string') faThemeCache.defaultTheme = payload.defaultTheme
\t\t\t\t\tif (payload.theme !== null && typeof payload.theme === 'object') {
\t\t\t\t\t\tfaThemeCache.themes[payload.id] = payload.theme
\t\t\t\t\t}
\t\t\t\t\treturn { id: payload.id, catalog: faThemeCache.catalog, theme: faThemeCache.themes[payload.id] || null }
\t\t\t\t} catch (err) {
\t\t\t\t\tif (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] theme load failed', err)
\t\t\t\t\treturn { id: want, catalog: faThemeCache === null ? [] : faThemeCache.catalog, theme: null }
\t\t\t\t} finally {
\t\t\t\t\tfaThemeLoading = null
\t\t\t\t}
\t\t\t})()
\t\t\tfaThemeLoading = { id: want, promise }
\t\t\treturn promise
\t\t}
\t\t/** 触发一次默认主题加载（apply 时调用，登录后首屏即有图标）。 */
\t\tfunction faThemeWarmup() {
\t\t\tvoid faThemeLoad(iconThemeId).then(() => {
\t\t\t\t// 主题到达后重建 provider 并刷新所有已挂载视图。
\t\t\t\tfaProviderCache = null
\t\t\t\tfaProviderKey = ''
\t\t\t\tfor (const fn of attachedListeners) { try { fn() } catch (err) { /* 忽略 */ } }
\t\t\t})
\t\t}

${adapters}`

s = s.slice(0, b) + replacement + s.slice(e + endMark.length)
fs.writeFileSync(FILE, s)
console.log('inlined themes replaced with runtime fetch')
