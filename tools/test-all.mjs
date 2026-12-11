#!/usr/bin/env node
// 全量门禁：构建 + 跑完所有 tools/test-*.mjs，任一失败即非 0 退出。
//
// 为什么需要它：package.json 此前没有 scripts，也没有 CI。
// "16 套测试全绿"是一句自述 —— 没有可机器验证的入口，下一位接手者只能相信文字。
// 本脚本让这句话变成一个退出码。
//
// 用法：
//   node tools/test-all.mjs            # 全量
//   node tools/test-all.mjs --list     # 只列出会跑哪些套件
//
// 纪律（见 HANDOFF §8.3）：
//   - 不吞掉子进程的输出，失败时原样打印，便于定位。
//   - 不用 shell 通配（Windows/Unix 行为不同），自己 readdir 排序。
//   - 顺序执行，不并行：部分套件会写临时目录，并行可能互相污染。
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join, basename } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)

/** 收集所有测试套件，按文件名排序保证可复现。 */
function collect() {
  const self = basename(fileURLToPath(import.meta.url))
  return readdirSync(HERE)
    .filter((f) => f.startsWith('test-') && f.endsWith('.mjs'))
    // 排除自己：本文件也叫 test-all.mjs，不排除会无限递归直到超时。
    .filter((f) => f !== self)
    .sort()
}

const suites = collect()

if (process.argv.includes('--list')) {
  for (const s of suites) console.log(s)
  process.exit(0)
}

if (suites.length === 0) {
  console.error('test-all: 没有找到任何 tools/test-*.mjs')
  process.exit(1)
}

console.log(`test-all: ${suites.length} 套件`)
console.log('')

const failed = []
const started = Date.now()

for (const [i, file] of suites.entries()) {
  const label = basename(file, '.mjs')
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [join(HERE, file)], {
    cwd: ROOT,
    encoding: 'utf8',
    // 给足余量：test-host-dedupe 有并发落盘用例，弱机可能要几秒。
    timeout: 180_000,
  })
  const ms = Date.now() - t0
  const ok = r.status === 0 && !r.error
  if (ok) {
    console.log(`PASS  ${String(i + 1).padStart(2)}/${suites.length}  ${label}  (${ms}ms)`)
    continue
  }
  failed.push({ label, status: r.status, signal: r.signal, error: r.error, ms })
  console.log(`FAIL  ${String(i + 1).padStart(2)}/${suites.length}  ${label}  (${ms}ms)`)
  // 失败时原样打印，不裁剪：定位问题需要完整输出。
  if (r.stdout) process.stdout.write(indent(r.stdout))
  if (r.stderr) process.stderr.write(indent(r.stderr))
  if (r.error) console.error('       spawn error: ' + r.error.message)
  if (r.signal) console.error('       killed by signal: ' + r.signal)
}

const totalMs = Date.now() - started
console.log('')

if (failed.length === 0) {
  console.log(`test-all: 全部通过（${suites.length} 套，${(totalMs / 1000).toFixed(1)}s）`)
  process.exit(0)
}

console.error(`test-all: ${failed.length}/${suites.length} 套失败（${(totalMs / 1000).toFixed(1)}s）`)
for (const f of failed) {
  const why = f.error ? 'spawn error' : f.signal ? 'signal ' + f.signal : 'exit ' + f.status
  console.error(`  - ${f.label}: ${why}`)
}
process.exit(1)

/** 给子进程输出加缩进，避免与 PASS/FAIL 行混在一起。 */
function indent(text) {
  return text
    .split('\n')
    .map((line) => (line === '' ? line : '      | ' + line))
    .join('\n')
    .replace(/\n$/, '') + '\n'
}
