// Split lib/client.js into src/ modules by its natural section boundaries, and
// teach the assembler to concatenate them back in order.
//
// The runtime still receives ONE module (the client module system cannot import
// sibling files), but the source tree is split by responsibility so edits stay
// local: theme loading, drop/paste intake, attachment rail, chat rendering,
// settings UI, and the lifecycle entry point.
import fs from 'node:fs'
import path from 'node:path'

const CLIENT = 'lib/client.js'
const SRC = 'src'
let s = fs.readFileSync(CLIENT, 'utf8')

// Section starts, in file order. Each entry is [partFile, headerLine, title].
// The header line is the first line of the split; everything up to the next
// section belongs to this part.
const PART_MARKERS = [
  ['01-themes.js', '\t\t// ---- 图标主题：运行期从宿主路由按需加载'],
  ['02-adapters.js', '\t\t// ---- 图标适配器层（lib/icon-adapters.js 内联）----'],
  ['03-state.js', '\t\t// ---- 模块级状态：document 监听器'],
  ['04-native-attach.js', '\t\t// ---- 劫持 dsh 原生📎按钮'],
  ['05-intake.js', '\t\t// ---- 通知广播'],
  ['06-image.js', '\t\t// ---- 图片处理：扩展名'],
  ['07-attachment-ui.js', '\t\t// ---- 官方附件卡片样式'],
  ['08-icons.js', '\t\t// ---- 图标渲染：只依赖适配器接口'],
  ['09-chat-render.js', '\t\t// ---- 聊天区用户消息渲染器'],
  ['10-settings.js', '\t\t// ---- 设置页：图标主题'],
  ['11-apply.js', '\t\tfunction apply(ctx) {'],
]

const starts = []
for (const [file, marker] of PART_MARKERS) {
  const idx = s.indexOf(marker)
  if (idx < 0) throw new Error('marker not found: ' + marker)
  starts.push({ file, idx })
}

// Everything before the first marker is the module prologue (loader wrapper,
// react require, service list). It stays in the wrapper, not in a part.
const prologueEnd = starts[0].idx
const prologue = s.slice(0, prologueEnd)

// Locate the module epilogue (exports + closing braces).
const epilogueMark = '\t\texports.apply = apply'
const epilogueAt = s.indexOf(epilogueMark)
if (epilogueAt < 0) throw new Error('epilogue not found')
const epilogue = s.slice(epilogueAt)

fs.mkdirSync(SRC, { recursive: true })

// Write one part per marker range.
for (let i = 0; i < starts.length; i++) {
  const from = starts[i].idx
  const to = i + 1 < starts.length ? starts[i + 1].idx : epilogueAt
  const body = s.slice(from, to)
  const header = '// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。\n'
    + '// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。\n\n'
  fs.writeFileSync(path.join(SRC, starts[i].file), header + body.trimEnd() + '\n')
  console.log('wrote', starts[i].file, (body.length / 1024).toFixed(1) + ' KB')
}

// Save the prologue and epilogue for the assembler.
fs.writeFileSync(path.join(SRC, '_prologue.js'), prologue)
fs.writeFileSync(path.join(SRC, '_epilogue.js'), epilogue)
console.log('prologue:', (prologue.length / 1024).toFixed(1), 'KB | epilogue:', (epilogue.length / 1024).toFixed(1), 'KB')
console.log('total parts:', starts.length)
