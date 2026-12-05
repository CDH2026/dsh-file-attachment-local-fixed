// Make chat message rendering subscribe to theme arrival, so icons in history
// appear as soon as the theme finishes loading.
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/lib/client.js'
let s = fs.readFileSync(FILE, 'utf8')
const T = '\t'

const marker = 'function FaUserMessage(props) {'
const at = s.indexOf(marker)
if (at < 0) throw new Error('FaUserMessage not found')

if (!s.slice(at, at + 900).includes('faThemeSubs.add')) {
  // Insert a rerender hook right after the function's first line.
  const lineEnd = s.indexOf('\n', at) + 1
  const hook = [
    T + T + T + '// 主题异步到达后重渲染一次，保证历史消息里的图标能补上。',
    T + T + T + 'const [, faThemeTick] = react.useState(0)',
    T + T + T + 'react.useEffect(() => {',
    T + T + T + T + 'const fn = () => faThemeTick(n => n + 1)',
    T + T + T + T + 'faThemeSubs.add(fn)',
    T + T + T + T + 'return () => { faThemeSubs.delete(fn) }',
    T + T + T + '}, [])',
  ].join('\n') + '\n'
  s = s.slice(0, lineEnd) + hook + s.slice(lineEnd)
}

fs.writeFileSync(FILE, s)
console.log('FaUserMessage subscribed:', s.slice(at, at + 900).includes('faThemeSubs.add'))
