// 宿主插件**完整 import** 验证：把 lib/index.js 复制到 profile 目录旁边，
// 让 Node 能解析 peer 依赖（schemastery），但 @deepseek-ai/dsh-tools 由宿主提供、
// 磁盘上不存在，因此这里用一个临时 node_modules 桩补上它。
//
// 目标：证明「import 成功」这件事本身 —— 这正是 0.29.0 出事的那一环。
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const PROFILE = 'C:/Users/user/.dsh/profiles/desktop'
const work = path.join(PROFILE, '.dfa-loadcheck')

// 1) 清理并准备目录
fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(path.join(work, 'node_modules', '@deepseek-ai'), { recursive: true })

// 2) 把插件入口放进去（保持相对 import 不变，它只 import 包名）
const pluginSrc = fs.readFileSync('C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/index.js', 'utf8')
fs.writeFileSync(path.join(work, 'index.mjs'), pluginSrc)
fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: 'dfa-loadcheck', type: 'module' }, null, 2))

// 3) 桩掉 @deepseek-ai/dsh-tools（宿主注入的 peer，磁盘不存在）
const toolsDir = path.join(work, 'node_modules', '@deepseek-ai', 'dsh-tools')
fs.mkdirSync(toolsDir, { recursive: true })
fs.writeFileSync(path.join(toolsDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0', type: 'module', main: 'index.mjs' }, null, 2))
fs.writeFileSync(path.join(toolsDir, 'index.mjs'), 'export function defineTool(x) { return x }\nexport const defineToolAlias = defineTool\n')

// 4) 让 schemastery 解析到 profile：在 work/node_modules 里建软链
const schemSrc = path.join(PROFILE, 'node_modules', '@deepseek-ai', 'schemastery')
const schemDst = path.join(work, 'node_modules', '@deepseek-ai', 'schemastery')
let linked = false
try {
  fs.symlinkSync(schemSrc, schemDst, 'junction')
  linked = true
} catch (e) {
  // 没有软链权限就整个目录复制（只复制入口）
  try {
    fs.cpSync(schemSrc, schemDst, { recursive: true })
    linked = true
  } catch (e2) { console.log('SKIP 无法准备 schemastery 依赖：' + e2.message) }
}

if (!linked) {
  console.log('无法搭建隔离环境，跳过')
  process.exit(0)
}

// 5) 真实 import
let mod = null
let err = null
try {
  mod = await import('file:///' + path.join(work, 'index.mjs').replace(/\\/g, '/'))
} catch (e) {
  err = e
}

ok('宿主 lib/index.js 能被完整 import（模块顶层不抛错）', err === null,
  err === null ? '' : err.name + ': ' + err.message)

if (err !== null) {
  console.log('\n顶层错误：')
  console.log(String(err.stack).split('\n').slice(0, 8).join('\n'))
} else {
  ok('name 导出正确', mod.name === 'dsh-file-attachment', String(mod.name))
  ok('inject 含 webServer', Array.isArray(mod.inject) && mod.inject.includes('webServer'), JSON.stringify(mod.inject))
  ok('inject 含 tools', Array.isArray(mod.inject) && mod.inject.includes('tools'), JSON.stringify(mod.inject))
  ok('apply 是函数', typeof mod.apply === 'function')
}

// 清理
try { fs.rmSync(work, { recursive: true, force: true }) } catch (e) {}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
