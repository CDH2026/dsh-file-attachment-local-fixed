// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 通知广播：composer/dock 与 overlay toast 之间共享文本，自动消失 ----
		function publishNotice(text) {
			bridge.noticeText = text
			if (bridge.noticeSub !== null) bridge.noticeSub(text)
		}
		function announce(text) {
			publishNotice(text)
			if (noticeTimer !== null) clearTimeout(noticeTimer)
			noticeTimer = setTimeout(() => { noticeTimer = null; if (bridge.noticeText === text) publishNotice(null) }, NOTICE_MS)
		}

		// ---- 已附加文件（待发送）：runBatch 插入 @路径 成功后登记，FaAttachments（输入框内附件条）渲染，发送后清空 ----
		let faSeq = 0
		const attached = new Map() // id -> { id, name, path, isImage, url, sessionId, kind?, text? }
		const attachedListeners = new Set() // 变化订阅（FaAttachments 重渲染）
		function emitAttached() { for (const fn of attachedListeners) { try { fn() } catch (err) { /* 忽略 */ } } }
		/**
		 * 按路径查已登记的条目（去重判定用）。
		 *
		 * 路径本身就是「内容 + 文件名」的规范化结果：
		 * 拷贝模式下宿主按 sha256+文件名去重后返回同一路径；零拷贝模式下路径就是原文件。
		 * 因此两条同路径 = 同一个附件，不该再建第二张卡片。
		 *
		 * @param {string} p 绝对路径
		 * @param {string} sid 当前会话 id
		 * @returns {object|null} 命中的条目
		 */
		function findAttachedByPath(p, sid) {
			if (typeof p !== 'string' || p === '') return null
			for (const e of attached.values()) {
				if (e.path !== p) continue
				// 同一会话内算重复；空 sessionId（桥未就绪时粘贴）一律视为当前会话。
				if (sid !== '' && e.sessionId !== '' && e.sessionId !== sid) continue
				return e
			}
			return null
		}
		function attachFile(entry) { attached.set(entry.id, entry); emitAttached() }
		function detachFile(id) { if (attached.delete(id)) emitAttached() }

		/**
		 * 判定一个路径是否是插件保存的副本（可回收）。
		 * 零拷贝引用的原始文件位于用户自己的目录，绝不回收。
		 */
		function isManagedCopy(p) {
			if (typeof p !== 'string' || p === '') return false
			return p.indexOf('.dsh-file-attachment') >= 0
		}
		/**
		 * 请求宿主删除一个不再被引用的附件副本（真删除，释放空间）。
		 *
		 * 调用前必须已确认：草稿不再引用该路径、且没有其它附件条目指向它
		 * （见 releaseEntry 的调用顺序）。失败只记日志，不影响移除操作本身。
		 *
		 * 每次调用都把 `reason`（谁触发的）、`entryKind`（file/image/text）和
		 * 调用栈一并送给宿主，由宿主写进 ~/.dsh/file-attachment-audit.log。
		 * 这是排查"附件莫名消失"的唯一可靠手段：日志按时间对齐现象即可定位代码路径。
		 *
		 * @param {string} p 附件绝对路径
		 * @param {string} reason 触发原因（定位用）
		 * @param {string} entryKind 条目类型
		 */
		function requestRelease(p, reason, entryKind) {
			if (!isManagedCopy(p)) return
			// 仍有其它条目指向同一路径 → 不能删（宿主侧计数兜底，这里先短路省一次请求）
			let refs = 0
			for (const e of attached.values()) if (e.path === p) refs += 1
			if (refs > 0) return
			let stack = ''
			try { stack = String(new Error('release-trace').stack || '').slice(0, 2000) } catch (err) { /* 忽略 */ }
			void fetch('/dsh-file-attachment/release', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					path: p,
					sessionId: bridge.sessionId,
					refs: 0,
					reason: typeof reason === 'string' ? reason : '',
					entryKind: typeof entryKind === 'string' ? entryKind : '',
					stack,
				}),
			}).then((r) => r.json()).then((env) => {
				if (typeof console !== 'undefined' && console.log) {
					console.log('[dsh-file-attachment] release', reason, p, env && env.ok ? env.value : env)
				}
			}).catch((err) => {
				if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] release failed', err)
			})
		}
		/**
		 * 移除一张卡片，并回收它独占的工作区副本。
		 *
		 * 顺序是硬约束（见 HANDOFF §6.2）：先把条目从 attached 里摘掉，
		 * 再请求回收——否则 requestRelease 遍历 attached 时永远能看见自己。
		 *
		 * @param {object} e 附件条目
		 * @param {boolean} [sweepDraft] 是否顺带清掉草稿里指向它的 @引用
		 * @param {string} [reason] 触发原因（写进审计日志）
		 */
		function releaseEntry(e, sweepDraft, reason) {
			if (e === null || e === void 0) return
			if (sweepDraft === true) {
				try { removeDraftRefs(e.path) } catch (err) { /* 忽略：引用清理失败不阻塞移除 */ }
			}
			const entryKind = e.kind === 'text' ? 'text' : (e.isImage ? 'image' : 'file')
			detachFile(e.id)
			try { requestRelease(e.path, reason || 'releaseEntry', entryKind) } catch (err) { /* 忽略：回收失败不阻塞移除 */ }
		}


		/**
		 * 发送完成后的清理。
		 *
		 * **所有卡片都必须消失**——发送意味着这一轮草稿结束了，附件条不该留着上一轮的东西。
		 * 但"卡片消失"和"文件删除"是两件事，必须分开判断：
		 *
		 *   文件 / 图片卡片：草稿里插过 `@绝对路径`，**那条已发出的消息里就是这个路径**。
		 *     删了它，聊天记录里就留下永久失效的链接，用户刚发出去的东西反而打不开。
		 *     → 只摘卡片，**保留文件**。（这正是 0.12.0 出过的事故。）
		 *
		 *   文本卡片：从不插 `@引用`，正文没进过草稿，所以这次发送**并没有把它发出去**。
		 *     用户既然发了消息，这张没被采用的卡片就该清理掉——连同它落盘的副本，
		 *     否则工作区里会永久堆着没人引用的 .txt。这就是回收要解决的"空间占用"。
		 *     → 摘卡片 + **删除文件**。
		 *
		 * @param {string} sid 会话 id
		 */
		function clearAttachedFor(sid) {
			let changed = false
			const textDoomed = []
			for (const [id, e] of attached) {
				if (e.sessionId !== sid) continue
				attached.delete(id)
				changed = true
				// 只有文本卡片的副本可以删：它没被发出去。
				if (e.kind === 'text') textDoomed.push(e)
			}
			if (changed) emitAttached()
			// 先全部摘除再回收：requestRelease 需要看到"其余条目已不在"，才能判定独占。
			for (const e of textDoomed) {
				try { requestRelease(e.path, 'clearAttachedFor:send-text', 'text') } catch (err) { /* 忽略 */ }
			}
		}
		// 草稿侧删除同步：occ 为当前草稿的 chip 投影；某卡片路径已无对应 @引用 chip 时移除该卡片。
		// 只比对 clipboardText（chip 投影为 @路径 / @"路径"），避免误删仍在草稿中的条目。
		//
		// 回收条件里有一个 `occ.length > 0` 的硬前提：草稿里**还有别的 chip**，
		// 说明这是一次「删掉其中某个引用」的手工操作，而不是发送导致的整体清空。
		// occ 为空时一律不回收——那可能刚刚发出去一条消息，见 clearAttachedFor 的说明。
		function pruneAttached(sid, occ) {
			const live = new Set()
			for (let i = 0; i < occ.length; i++) {
				const o = occ[i]
				if (o === null || typeof o !== 'object') continue
				if (typeof o.clipboardText === 'string' && o.clipboardText !== '') live.add(o.clipboardText)
				if (typeof o.ref === 'string' && o.ref !== '') live.add(o.ref)
			}
			let changed = false
			const doomed = []
			for (const [id, e] of attached) {
				if (e.sessionId !== sid) continue
				// 文本卡片从不插 @引用，草稿里永远看不到它，所以它不参与本判定。
				// （它的清理由 clearAttachedFor / releaseEntry 负责，见各自的说明。）
				if (e.kind === 'text') continue
				// 没有路径的条目同样不该按引用判定。
				if (typeof e.path !== 'string' || e.path === '') continue
				const plain = '@' + e.path
				const quoted = '@"' + e.path + '"'
				if (live.has(plain) || live.has(quoted) || live.has(e.path)) { e.seen = true; e.misses = 0; continue }
				// 还没在草稿里见过它 → 可能 chip 尚未落进投影，再等几轮，别急着判死。
				if (e.seen !== true) continue
				e.misses = (e.misses || 0) + 1
				// 连续 3 轮（约 1.2s）都没见到才认定用户删了引用，容忍编辑器投影的抖动。
				if (e.misses < 3) continue
				attached.delete(id)
				doomed.push(e)
				changed = true
			}
			if (changed) emitAttached()
			// 只有「草稿里还有其它 chip」时，才把被删引用的副本当成用户主动放弃而回收。
			// occ 为空说明很可能是发送清空，此时回收会删掉刚发出消息所引用的文件
			// （发送路径由 clearAttachedFor 处理，它只删文本卡片的副本）。
			if (occ.length === 0) return
			for (const e of doomed) {
				try { requestRelease(e.path, 'pruneAttached:chip-removed', e.isImage ? 'image' : 'file') } catch (err) { /* 忽略：回收失败不影响清理 */ }
			}
		}


		// 附件条移除时清除草稿中指向给定路径的引用。
		// 关键事实（dsh-client-ui-conversation 的 $composerLayout）：每个 @引用 chip 是独立
		// Lexical 节点，在 detect 文本里只占 1 个字符（U+FFFC），而投影文本 snap.draft 里
		// 是完整的 @路径。旧实现用 setDraft 重写整篇草稿 → 所有 chip 节点被拍平成纯文本，
		// 于是「叉掉一个卡片，其余蓝色 chip 全部失效」。本实现改为按 chip 的 detect span
		// 精确替换为空串：shell.insertText('', span) 走编辑器 replaceText，只删该节点。
		// detect 偏移 = 投影偏移 − Σ(此前每个 chip 的 (投影长度−1))。
		function faDetectIndexOf(snap, clipIndex) {
			let shift = 0
			const occ = Array.isArray(snap.occurrences) ? snap.occurrences : []
			for (let i = 0; i < occ.length; i++) {
				const o = occ[i]
				if (o === null || typeof o !== 'object') continue
				if (typeof o.offset !== 'number' || typeof o.length !== 'number') continue
				if (o.offset + o.length <= clipIndex) shift += o.length - 1
			}
			return clipIndex - shift
		}
		function removeDraftRefs(path) {
			const shell = bridge.shell
			if (shell === null || typeof path !== 'string' || path === '') return
			const plain = '@' + path
			const quoted = '@"' + path + '"'
			for (let n = 0; n < 64; n++) {
				const snap = readShellSnapshot(shell)
				if (snap === null || snap === void 0 || typeof snap.draft !== 'string') return
				// 发送进行中不动草稿（此时 @引用 会随发送完成清空）
				if (snap.phase === 'adjudicating' || snap.phase === 'submitting') return
				const draft = snap.draft
				const occ = Array.isArray(snap.occurrences) ? snap.occurrences : []
				// 1) 优先按 chip 节点删除：只移除该引用，其余 chip 原样保留
				let target = null
				for (let i = 0; i < occ.length; i++) {
					const o = occ[i]
					if (o === null || typeof o !== 'object') continue
					if (typeof o.clipboardText !== 'string' || typeof o.offset !== 'number') continue
					if (o.clipboardText !== plain && o.clipboardText !== quoted) continue
					target = o
					break
				}
				if (target !== null && typeof shell.insertText === 'function') {
					const start = faDetectIndexOf(snap, target.offset)
					let end = start + 1
					// chip 后紧跟插入时补的分隔空格时一并吃掉，避免残留双空格
					if (draft.charCodeAt(target.offset + target.length) === 32) end += 1
					const ok = shell.insertText('', { draftRev: snap.draftRev, start, end })
					if (ok === false) return
					continue
				}
				// 2) 退化为纯文本引用（chip 已被拍平，或用户手工输入的 @路径）
				let idx = -1
				let token = plain
				for (let i = 0; i <= draft.length; i++) {
					const p = draft.indexOf(plain, i)
					if (p === -1) break
					if (p === 0 || isSpace(draft.charCodeAt(p - 1))) { idx = p; break }
				}
				if (idx === -1) {
					for (let i = 0; i <= draft.length; i++) {
						const p = draft.indexOf(quoted, i)
						if (p === -1) break
						if (p === 0 || isSpace(draft.charCodeAt(p - 1))) { idx = p; token = quoted; break }
					}
				}
				if (idx === -1) return
				let endIdx = idx + token.length
				if (draft.charCodeAt(endIdx) === 32) endIdx += 1
				const start = faDetectIndexOf(snap, idx)
				const end = faDetectIndexOf(snap, endIdx)
				if (typeof shell.insertText === 'function') {
					const ok = shell.insertText('', { draftRev: snap.draftRev, start, end })
					if (ok === false) return
				} else if (typeof shell.setDraft === 'function') {
					// 兜底路径：无 insertText 的旧宿主才整篇重写（会拍平 chip，属已知代价）
					shell.setDraft(draft.slice(0, idx) + draft.slice(endIdx))
				} else return
			}
		}

		// ---- 宿主保存调用：fetch POST 宿主 webServer 路由----
		async function saveFileToHost(fileName, b64, sessionId) {
			if (typeof fetch !== 'function') throw new Error('当前环境无 fetch，无法上传')
			let response
			try {
				response = await fetch('/dsh-file-attachment/save', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ name: fileName, data: b64, sessionId: sessionId }),
				})
			} catch (err) {
				throw new Error('无法连接宿主上传服务（网络错误）')
			}
			let envelope
			try {
				envelope = await response.json()
			} catch (err) {
				throw new Error('宿主返回非 JSON（HTTP ' + response.status + '）')
			}
			const record = envelope !== null && typeof envelope === 'object' ? envelope : null
			if (record !== null && record.ok === true && record.value !== null && typeof record.value === 'object') {
				const value = record.value
				if (typeof value.path === 'string' && value.path !== '') return value
				throw new Error('宿主保存返回缺少 path')
			}
			const errMsg = record !== null && typeof record.error === 'string' && record.error !== '' ? record.error : '宿主保存失败（HTTP ' + response.status + '）'
			throw new Error(errMsg)
		}
