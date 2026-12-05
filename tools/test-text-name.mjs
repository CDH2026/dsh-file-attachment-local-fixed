// 粘贴文本命名规则的回归测试。
//
// 运行的时机：改了 src/00-text-name.js 之后。
//   node tools/test-text-name.mjs
//
// 覆盖点：标题提取优先级、清洗、截断、回退。任何一条不符合预期都会退出码 1。
import { textCardName, titleOf } from '../src/00-text-name.js'

const FIXED_NOW = new Date('2026-12-05T18:30:00')

const CASES = [
  // [输入, 期望文件名(不含.txt), 说明]
  ['# 会议纪要\n今天讨论了三个议题', '会议纪要', 'Markdown 标题前缀被去掉'],
  ['\n\n   \n真正的标题\n内容', '真正的标题', '跳过前导空行'],
  ['123456\n内容', '内容', '纯数字首行跳过，取下一行'],
  ['!!!\n正常标题', '正常标题', '纯符号首行跳过'],
  ['a/b:c*d?e"f<g>h|i\n正文', 'a b c d e f g h i', '非法字符替换为空格'],
  ['只有一个句子。后面还有内容。', '只有一个句子', '无换行时取第一句'],
  ['   ', '粘贴文本-2026-12-05-1830', '全空白回退时间戳'],
]

let failed = 0
for (const [input, expected, label] of CASES) {
  const got = textCardName(input, FIXED_NOW).replace(/\.txt$/u, '')
  const ok = got === expected
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
  if (!ok) console.log(`      got=${JSON.stringify(got)} want=${JSON.stringify(expected)}`)
}

// 长度上限：不管输入多长，名字（不含扩展名）不超过 20 字符（末尾允许一个省略号）
const longName = titleOf('这是一个非常非常非常非常非常非常长的标题超过二十个字了')
const len = Array.from(longName).length
const lenOk = len <= 20
if (!lenOk) failed++
console.log(`${lenOk ? 'PASS' : 'FAIL'}  长度上限 20（实际 ${len}）`)

// 扩展名恒为 .txt
const nameOk = textCardName('标题\n正文', FIXED_NOW).endsWith('.txt')
if (!nameOk) failed++
console.log(`${nameOk ? 'PASS' : 'FAIL'}  扩展名为 .txt`)

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)
