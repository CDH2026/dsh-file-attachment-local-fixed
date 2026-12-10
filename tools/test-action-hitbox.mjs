// 「填入到输入框」可点击范围必须只覆盖文字本身，不能横向拉满整行。
//
// 失效原因（0.29.4 及更早）：
//   .dfa-body 是 display:flex; flex-direction:column 的容器，
//   子项默认 align-items:stretch → .dfa-action-link 被拉满整行宽度。
//   于是鼠标停在卡片**最右侧、明明没有任何文字**的地方，仍落在可点区域内，
//   点下去触发「填入输入框」，与用户以为的「点卡片看文件」冲突。
//
// 本测试检查产物 CSS 里这两条关键约束是否还在：
//   1. 该元素不拉伸（align-self 非 stretch / flex-start）
//   2. 命中区域不横向扩张（无 width:100%、无左右 padding）
import fs from 'node:fs'

let pass = 0
function ok(label, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + label) }
  else { console.log('FAIL  ' + label + (detail ? '  → ' + detail : '')); process.exitCode = 1 }
}

const ROOT = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed'
const uiSrc = fs.readFileSync(`${ROOT}/lib/client.js`, 'utf8')

// 提取 .dfa-action-link 的基础规则体（不含 :hover 段）
function ruleBody(css, selector) {
  const at = css.indexOf(selector + '{')
  if (at < 0) return null
  const end = css.indexOf('}', at)
  return css.slice(at + selector.length + 1, end)
}

const base = ruleBody(uiSrc, '.dfa-action-link')
ok('产物里存在 .dfa-action-link 基础规则', base !== null)

if (base !== null) {
  // 必须**显式**声明 align-self 且值不是 stretch/auto：
  // 只写「不是 stretch」不够——完全不声明时规则里也没有 stretch，
  // 那种写法会让"删掉 align-self"的回归照样通过（第一版就假绿在这里）。
  const m = /\balign-self\s*:\s*([^;}]+)/.exec(base)
  ok('显式声明了 align-self（打破 column flex 的默认拉伸）', m !== null,
    'body=' + base)
  ok('align-self 的值不是 stretch/auto（那等于不干预）',
    m !== null && !/^(stretch|auto)$/i.test(m[1].trim()),
    'align-self=' + (m ? m[1] : '未声明'))
  ok('没有 width:100%（那会横向吃满）',
    !/width\s*:\s*100%/.test(base), base)
  ok('没有 display:block（块级会占满整行）',
    !/display\s*:\s*block/.test(base), base)
}

// 文本卡片上的命中区微调：只给上下内边距，不给左右
const tuned = ruleBody(uiSrc, '.dfa-text-card .dfa-action-link')
ok('存在文本卡内的命中区微调规则', tuned !== null, String(tuned))
if (tuned !== null) {
  const m = /padding\s*:\s*([^;}]+)/.exec(tuned)
  ok('padding 只作用于上下（左右为 0）', m !== null && /^2px\s+0$/.test(m[1].trim()),
    'padding=' + (m ? m[1] : '未声明'))
  // max-width:100% 是**限制**上限，不是加宽，应当允许；
  // 真正要禁的是 min-width 与百分比 width（那才会把命中区撑开）。
  ok('没有额外加宽（无 min-width / 非 max-width 的百分比宽度）',
    !/min-width/.test(tuned) && !/(^|[^-])width\s*:\s*\d+%/.test(tuned), tuned)
}

// 结构性确认：该元素确实是 .dfa-body（column flex）的子项 —— 这是拉伸的前提
const hasBodyFlex = /\.dfa-body\{[^}]*flex-direction:column/.test(uiSrc)
ok('.dfa-body 确为 column 方向 flex 容器（拉伸问题的前提）', hasBodyFlex)

console.log('')
console.log(pass + ' 项通过' + (process.exitCode === 1 ? '，有失败' : '，全部通过'))
