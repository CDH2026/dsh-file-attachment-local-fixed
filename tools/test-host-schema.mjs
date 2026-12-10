// **宿主 schema 顶层求值**测试。
//
// 为什么需要它（0.29.0 的真实事故）：
// FaAttachmentSchema 是**模块顶层常量**，import 时立即求值。
// 我写了 `z.number().int().min(0)`，而这里的 z 是 **schemastery，没有 .int()**，
// 于是 import 阶段就抛 "S.number(...).int is not a function"：
//   → 宿主插件加载失败
//   → 所有 /dsh-file-attachment/* 路由未注册
//   → 客户端请求全部 404
//   → 界面表现为「插件完全失效 + 官方原生拖放遮罩层重新出现」
//
// 这个测试直接拿**产物里的真实 schema 源码**求值，并用真实的 schemastery
// 校验，能拦住所有「用了 schemastery 不存在的链式方法」这类错误。
import fs from 'node:fs'
import assert from 'node:assert'
import { createRequire } from 'node:module'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

// 从 profile 目录解析 schemastery（插件目录本身不含该 peer）
const requireFromProfile = createRequire('C:/Users/user/.dsh/profiles/desktop/package.json')
let S = null
try {
  const m = requireFromProfile('@deepseek-ai/schemastery')
  S = m && m.default ? m.default : m
} catch (e) {
  console.log('SKIP  无法解析 schemastery：' + e.message)
  process.exit(0)
}
ok('schemastery 可用', typeof S === 'function' || typeof S === 'object')

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const src = fs.readFileSync(`${ROOT}/lib/index.js`, 'utf8')

// 抽出 FaAttachmentSchema 的构造表达式
const startMark = 'const FaAttachmentSchema = z ? z.object({'
const at = src.indexOf(startMark)
ok('产物里能找到 FaAttachmentSchema', at >= 0)

if (at >= 0) {
  // 找配平的结束 "})" 或 "}) : null"
  let depth = 0, i = src.indexOf('z.object({', at) + 'z.object('.length
  const from = src.indexOf('z.object({', at)
  let end = -1
  for (let k = from; k < src.length; k++) {
    const ch = src[k]
    if (ch === '(') depth++
    else if (ch === ')') { depth--; if (depth === 0) { end = k + 1; break } }
  }
  const expr = src.slice(from, end)
  console.log('  抽取长度:', expr.length, '字符')

  // VLM_DEFAULTS 依赖：从产物里取真实值
  const vlmMatch = /const VLM_DEFAULTS = (\{[\s\S]*?\})/.exec(src)
  const VLM_DEFAULTS = vlmMatch ? (0, eval)('(' + vlmMatch[1] + ')') : {
    baseURL: '', apiKey: '', model: '', thinkingType: 'disabled', timeout: 60,
  }

  let built = null
  let buildErr = null
  try {
    const factory = new Function('z', 'VLM_DEFAULTS', 'return (' + expr + ')')
    built = factory(S, VLM_DEFAULTS)
  } catch (e) {
    buildErr = e
  }

  ok('FaAttachmentSchema 能被 schemastery 求值（顶层不抛错）', buildErr === null,
    buildErr === null ? '' : buildErr.name + ': ' + buildErr.message)

  if (built !== null) {
    // schemastery 的 schema 是**可调用函数**（既是 schema 也是构造函数），
    // 不能按普通对象断言。这里认两种形态：函数 或 含默认值的对象。
    ok('schema 是 schemastery 可调用形态',
      typeof built === 'function' || (typeof built === 'object'),
      'typeof=' + typeof built)
    // 关键字段必须存在且带默认值
    let resolved = null
    try {
      resolved = typeof built === 'function' ? built({}) : built
    } catch (e) { /* ignore */ }
    if (resolved && typeof resolved === 'object') {
      ok('pasteTextThreshold 默认 2000', resolved.pasteTextThreshold === 2000,
        'got=' + JSON.stringify(resolved.pasteTextThreshold))
      ok('iconTheme 默认 material', resolved.iconTheme === 'material', String(resolved.iconTheme))
      ok('vlm 是对象', resolved.vlm !== null && typeof resolved.vlm === 'object')
    }
  }

  // 附加守卫：产物里不允许出现 schemastery 不存在的方法链
  const badChains = [
    ['.int(', 'schemastery 没有 .int()'],
    ['.integer(', 'schemastery 没有 .integer()'],
    ['.nonempty(', 'schemastery 没有 .nonempty()'],
    ['.positive(', 'schemastery 没有 .positive()'],
  ]
  for (const [needle, why] of badChains) {
    // 先剥掉注释再做检查：说明文字里出现 '.int()' 不代表真的调用了它。
    // 用逐行剥离，避免正则转义出错。
    const codeOnly = expr
      .split('\n')
      .map((ln) => {
        const t = ln.indexOf('//')
        return t >= 0 ? ln.slice(0, t) : ln
      })
      .join('\n')
    const idx = codeOnly.indexOf(needle)
    ok('schema 不包含 ' + needle + '（' + why + '）', idx < 0,
      idx >= 0 ? '出现位置 ' + idx : '')
  }
}

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
