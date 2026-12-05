// 客户端回收：卡片被移除且草稿不再引用该文件时，通知宿主删除副本。
//
// 触发条件必须严格，否则会删掉聊天记录还需要的文件：
//   1. 该文件是插件保存的副本（在 .dsh-file-attachment 下），零拷贝的原文件永不删
//   2. 草稿里已不存在指向它的 @引用
//   3. 其他已登记的附件条目也不再指向同一路径
// 任一不满足就跳过，宁可留下垃圾也不误删。
import fs from 'node:fs'

const FILE = 'C:/Users/user/.dsh/plugins/dsh-file-attachment-local-fixed/src/05-intake.js'
let s = fs.readFileSync(FILE, 'utf8')

if (s.includes('function requestRelease')) {
  console.log('release client already present')
  process.exit(0)
}

const anchor = '\t\tfunction detachFile(id) { if (attached.delete(id)) emitAttached() }'
if (!s.includes(anchor)) throw new Error('detachFile anchor not found')

const helper = `${anchor}
		/**
		 * 判定一个路径是否是插件保存的副本（可回收）。
		 * 零拷贝引用的原始文件位于用户自己的目录，绝不回收。
		 */
		function isManagedCopy(p) {
			if (typeof p !== 'string' || p === '') return false
			return p.indexOf('.dsh-file-attachment') >= 0
		}
		/**
		 * 请求宿主删除一个不再被引用的附件副本。
		 *
		 * 调用前必须已确认：草稿不再引用该路径、且没有其它附件条目指向它。
		 * 失败只记日志，不影响移除操作本身。
		 *
		 * @param {string} p 附件绝对路径
		 */
		function requestRelease(p) {
			if (!isManagedCopy(p)) return
			// 仍有其它条目指向同一路径 → 不能删
			for (const e of attached.values()) if (e.path === p) return
			void fetch('/dsh-file-attachment/release', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ path: p, sessionId: bridge.sessionId }),
			}).then((r) => r.json()).then((env) => {
				if (typeof console !== 'undefined' && console.log) {
					console.log('[dsh-file-attachment] release', p, env && env.ok ? env.value : env)
				}
			}).catch((err) => {
				if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] release failed', err)
			})
		}`

s = s.replace(anchor, helper)
fs.writeFileSync(FILE, s)
console.log('release client added:', s.includes('function requestRelease'))
