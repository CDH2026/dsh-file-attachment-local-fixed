// 在宿主配置里加入 attachMode（零拷贝 / 拷贝），并补上回收路由。
//
// attachMode:
//   'zero-copy' 桌面端直接引用原路径，不复制（默认）
//   'copy'      复制进工作区 .dsh-file-attachment/<日期>/
// 浏览器端没有路径能力，无论配置如何都走拷贝；该值只对桌面端有意义。
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/index.js'
let s = fs.readFileSync(FILE, 'utf8')

// 1. readConfig / writeConfig 加入 attachMode
s = s.replace(
  '    iconVariant: normalizeIconVariant(stored.iconVariant),',
  '    iconVariant: normalizeIconVariant(stored.iconVariant),\n    attachMode: normalizeAttachMode(stored.attachMode),',
)
s = s.replace(
  '    iconVariant: normalizeIconVariant(src.iconVariant),',
  '    iconVariant: normalizeIconVariant(src.iconVariant),\n    attachMode: normalizeAttachMode(src.attachMode),',
)

// 2. schema 加字段
s = s.replace(
  "  iconVariant: z.string().default('default'),",
  "  iconVariant: z.string().default('default'),\n  attachMode: z.string().default('zero-copy'),",
)

// 3. 规范化函数放在 normalizeIconVariant 之后
const anchor = '/** 图标变体 id 规范化：default / light / highContrast，其余回退 default。 */'
if (!s.includes(anchor)) throw new Error('normalizeIconVariant anchor not found')
const helper = `/**
 * 落盘方式规范化。
 * 'zero-copy' 桌面端直接引用原路径（默认）；'copy' 一律复制进工作区。
 * 浏览器端无路径能力，客户端会忽略该值走拷贝。
 */
function normalizeAttachMode(raw) {
  return raw === 'copy' ? 'copy' : 'zero-copy'
}

`
s = s.replace(anchor, helper + anchor)

fs.writeFileSync(FILE, s)
console.log('attachMode added:', {
  read: s.includes('attachMode: normalizeAttachMode(stored.attachMode)'),
  write: s.includes('attachMode: normalizeAttachMode(src.attachMode)'),
  schema: s.includes("attachMode: z.string().default('zero-copy')"),
  helper: s.includes('function normalizeAttachMode'),
})
