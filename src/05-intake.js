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
		function attachFile(entry) {
			// 上传状态：'uploading' | 'ready' | 'failed'
			// 用占位机制后，卡片在上传开始前就存在，因此必须能表达"内容还没到位"。
			if (entry.status === void 0) entry.status = 'ready'
			if (entry.seen === void 0) entry.seen = false
			if (entry.misses === void 0) entry.misses = 0
			attached.set(entry.id, entry)
			emitAttached()
		}
		function detachFile(id) { if (attached.delete(id)) emitAttached() }
		/** 改一条附件的上传状态并触发重渲染。 */
		function setEntryStatus(id, status, extra) {
			const e = attached.get(id)
			if (e === void 0) return
			e.status = status
			if (extra !== void 0 && extra !== null && typeof extra === 'object') {
				for (const k of Object.keys(extra)) e[k] = extra[k]
			}
			emitAttached()
		}
		/**
		 * 失败重试表：entryId -> 重新执行上传的函数。
		 *
		 * 上传失败时卡片保留（状态 failed），用户点卡片上的重试按钮即可再跑一次。
		 * 重试不需要用户重新拖文件——原始 File/Blob 还被这个闭包持有。
		 */
		const retryHandlers = new Map()

		// 当前有几条附件还在上传中。发送按钮据此变成转圈，防止用户误发半成品。
		function countUploading() {
			let n = 0
			for (const e of attached.values()) if (e.status === 'uploading') n += 1
			return n
		}

		/**
		 * 重试一条上传失败的附件。
		 *
		 * 卡片一直保留着原始 File（在 retryHandlers 的闭包里），所以重试
		 * 不需要用户重新拖一遍文件；chip 和路径也都没变，重试成功即可直接可用。
		 */
		function retryEntry(e) {
			if (e === null || e === void 0) return
			const fn = retryHandlers.get(e.id)
			if (typeof fn !== 'function') { announce('无法重试，请重新添加'); return }
			setEntryStatus(e.id, 'uploading', { error: null })
			void fn()
		}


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
		 * （见 releaseEntry 的调用顺序）。失败只记 console，不影响移除操作本身。
		 *
		 * @param {string} p 附件绝对路径
		 * @param {string} reason 触发原因（只用于 console 排查，不上报）
		 */
		function requestRelease(p, reason) {
			if (!isManagedCopy(p)) return
			// 仍有其它条目指向同一路径 → 不能删（宿主侧计数兜底，这里先短路省一次请求）
			let refs = 0
			for (const e of attached.values()) if (e.path === p) refs += 1
			if (refs > 0) return
			void fetch('/dsh-file-attachment/release', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					path: p,
					sessionId: bridge.sessionId,
					refs: 0,
					// reason + 调用栈让宿主审计日志能直接定位到代码路径，
					// 而不是只知道"某个东西删了它"。
					reason: typeof reason === 'string' ? reason : '',
					stack: (() => { try { return String(new Error().stack || '').slice(0, 1200) } catch (e) { return '' } })(),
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
		 * @param {string} [reason] 触发原因（只用于 console 排查）
		 */
		function releaseEntry(e, reason) {
			if (e === null || e === void 0) return
			try { removeDraftRefs(e.path) } catch (err) { /* 忽略：引用清理失败不阻塞移除 */ }
			detachFile(e.id)
			try { requestRelease(e.path, reason || 'releaseEntry') } catch (err) { /* 忽略：回收失败不阻塞移除 */ }
		}



		/**
		 * 发送完成后的清理：卡片全部消失，**文件一个都不删**。
		 *
		 * 发送后草稿清空、occurrences 归零，但**那条已发出的消息里仍是 `@绝对路径`**。
		 * 删了它，聊天记录里就留下永久失效的链接——用户刚发出去的东西反而打不开。
		 * 「草稿里没有引用了」≠「没人再需要这个文件」，发送恰恰是它对文件产生长期依赖的时刻。
		 *
		 * 回收只发生在**用户主动否认**的两个动作：
		 *   1. 发送前点卡片上的 ×
		 *   2. 发送前把草稿里的 chip 删掉（且草稿里还有别的 chip，证明不是发送）
		 * 这两条都由 releaseEntry / pruneAttached 处理。
		 *
		 * @param {string} sid 会话 id
		 */
		function clearAttachedFor(sid) {
			let changed = false
			for (const [id, e] of attached) {
				if (e.sessionId !== sid) continue
				attached.delete(id)
				changed = true
			}
			if (changed) emitAttached()
		}
		// 草稿侧删除同步：occ 为当前草稿的 chip 投影；某卡片路径已无对应 @引用 chip 时移除该卡片。
		// 只比对 clipboardText（chip 投影为 @路径 / @"路径"），避免误删仍在草稿中的条目。
		//
		// 前提：**所有附件（含粘贴文本）都会插 @引用**，所以这里不区分条目类型。
		//
		// `occ.length === 0` 的处理是本函数最容易写错的地方，见 HANDOFF §6.1：
		// 「草稿里一个 chip 都没有」有两种完全不同的原因，必须区分：
		//   a) 刚刚**发送**了一条消息 → 文件已被那条消息引用，**不能删**
		//   b) 用户手动把 chip 全删光（或全选退格）→ 文件没有任何引用了，**应该删**
		// 早期实现一律按 (a) 处理，于是 (b) 会留下永久孤儿文件（附件池残留）。
		// 现在由调用方把"是否处于发送流程"作为 sending 传进来判定。
		//
		// @param {string} sid 会话 id
		// @param {Array} occ 草稿 occurrences
		// @param {boolean} sending 本会话是否处于发送流程（submitting/adjudicating）
		function pruneAttached(sid, occ, sending) {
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
				// 没有路径的条目不该按引用判定（正常情况下不会有）。
				if (typeof e.path !== 'string' || e.path === '') continue
				const plain = '@' + e.path
				const quoted = '@"' + e.path + '"'
				if (live.has(plain) || live.has(quoted) || live.has(e.path)) { e.seen = true; e.misses = 0; e.missSince = 0; continue }
				// 还没在草稿里见过它 → 可能 chip 尚未落进投影，再给一次机会，别急着判死。
				if (e.seen !== true) continue
				const now = Date.now()
				// 用**时间窗**而不是"轮了几次"：订阅驱动下 tick 频率不固定，
				// 数轮次会让消失延迟随事件密度变化，用户能感觉到卡顿。
				// 时间窗保证无论多少帧，卡片都在 CHIP_GONE_MS 后消失。
				if (e.missSince === 0 || e.missSince === void 0) e.missSince = now
				if (now - e.missSince < CHIP_GONE_MS) continue
				attached.delete(id)
				doomed.push(e)
				changed = true
			}
			if (changed) emitAttached()
			// ---- 什么时候才真正删文件 ----
			//
			// 历史教训：这里曾按 "是否正在发送" 决定删不删，而那个判据在普通发送下
			// 永远为 false（dsh 的 phase 对普通发送恒为 plain，见 08-icons.js 的说明），
			// 结果每次发送都把用户刚上传的文件全删掉（0.18.0/0.18.1 两次事故）。
			//
			// 现在的原则：**只有草稿里确实还有别的 chip 时，才认为被丢掉的那个是
			// 用户主动删掉的引用**（他在有内容的情况下动手删了某一条）。
			// 草稿彻底清空时无法区分"发送"和"全选删除"，一律保守：只摘卡片、不删文件。
			// 孤儿副本可以由后续的按 mtime 清理兜底，而误删是不可逆的。
			if (occ.length === 0) return
			// 还有条目正在上传时也先不删：内容可能刚落盘，状态尚未稳定。
			const uploading = [...attached.values()].some((x) => x.status === 'uploading')
			if (uploading) return
			for (const e of doomed) {
				try { requestRelease(e.path, 'pruneAttached:chip-removed') } catch (err) { /* 忽略：回收失败不影响清理 */ }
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
		/**
		 * 把草稿里指向某路径的 @chip **就地替换为正文文本**。
		 *
		 * 与 removeDraftRefs 的区别：那个是删除（替换为空串），这个是把 chip 节点
		 * 换成一整段文本。用于文本卡片的「填入到输入框」——替换完成后草稿里
		 * 只有可编辑正文，不再有指向已删文件的 @路径。
		 *
		 * **换行规则**：正文前后各补一个空行，让它独立成段。
		 * 若紧贴着上文替换，用户消息会变成「半句话 + 突然一大段」，前后逻辑断裂，
		 * 人读着费劲，模型也容易误判这属于哪个意图。空一行是明确的分段信号。
		 *
		 * 只换第一个匹配（一张卡片对应一个 chip）。
		 *
		 * @param {string} path 附件绝对路径
		 * @param {string} text 正文
		 * @returns {boolean} 是否成功替换（false 时调用方应走追加兜底）
		 */
		function replaceDraftRefWithText(path, text) {
			const shell = bridge.shell
			if (shell === null || typeof shell.insertText !== 'function') return false
			if (typeof path !== 'string' || path === '') return false
			const plain = '@' + path
			const quoted = '@"' + path + '"'
			const snap = readShellSnapshot(shell)
			if (snap === null || snap === void 0 || typeof snap.draft !== 'string') return false
			if (snap.phase === 'adjudicating' || snap.phase === 'submitting') return false
			const occ = Array.isArray(snap.occurrences) ? snap.occurrences : []
			let target = null
			for (let i = 0; i < occ.length; i++) {
				const o = occ[i]
				if (o === null || typeof o !== 'object') continue
				if (typeof o.clipboardText !== 'string' || typeof o.offset !== 'number') continue
				if (o.clipboardText !== plain && o.clipboardText !== quoted) continue
				target = o
				break
			}
			if (target === null) return false
			const start = faDetectIndexOf(snap, target.offset)
			// chip 在 detect 文本里只占 1 个字符（U+FFFC）。
			// 后面若跟着插入时补的分隔空格，一并吃掉：正文自带空行，不需要额外空格。
			let end = start + 1
			const tail = target.offset + target.length
			if (snap.draft.charCodeAt(tail) === 32) end += 1
			// 前后补空行：把正文隔离成一个独立段落。
			// 前面不加空行 → 与上文黏连；后面不补 → 后续输入紧接正文尾部。
			const payload = '\n\n' + text + '\n\n'
			try {
				return shell.insertText(payload, { draftRev: snap.draftRev, start, end }) !== false
			} catch (err) {
				return false
			}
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

		/**
		 * 计算一段字节的内容指纹（SHA-256 十六进制）。
		 *
		 * 用途：在 reserve（占位）之前就把指纹告诉宿主，
		 * 让"同名同内容"在上传阶段就直接复用已有副本，
		 * 而不是先建一个空占位、事后才靠 `-1/-2` 区分。
		 *
		 * 优先用 WebCrypto（127.0.0.1 / https 都是安全上下文）；
		 * 极端情况下（不可用）返回空串，宿主会退化成"不去重"，
		 * 功能不受影响，只是多出一份副本。
		 *
		 * @param {Uint8Array} bytes 内容
		 * @returns {Promise<string>} 十六进制摘要，失败时 ''
		 */
		async function sha256Hex(bytes) {
			try {
				const subtle = typeof crypto !== 'undefined' && crypto !== null ? crypto.subtle : null
				if (subtle === null || typeof subtle.digest !== 'function') return ''
				const buf = await subtle.digest('SHA-256', bytes)
				const arr = new Uint8Array(buf)
				let out = ''
				for (let i = 0; i < arr.length; i += 1) out += arr[i].toString(16).padStart(2, '0')
				return out
			} catch (err) {
				return ''
			}
		}

		// ---- 宿主调用：统一走 postJson 解 { ok, value } 信封 ----
		/**
		 * POST 一个 JSON 请求并解包 { ok, value } 信封。
		 * 所有宿主调用共用这一条路径，保证错误文案一致。
		 */
		async function postJson(url, payload) {
			if (typeof fetch !== 'function') throw new Error('当前环境无 fetch，无法上传')
			let response
			try {
				response = await fetch(url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload),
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
				return record.value
			}
			const errMsg = record !== null && typeof record.error === 'string' && record.error !== '' ? record.error : '宿主请求失败（HTTP ' + response.status + '）'
			throw new Error(errMsg)
		}
		// 一次性保存（保留给不经过占位的老路径 / 小文件）
		async function saveFileToHost(fileName, b64, sessionId) {
			const value = await postJson('/dsh-file-attachment/save', { name: fileName, data: b64, sessionId })
			if (typeof value.path !== 'string' || value.path === '') throw new Error('宿主保存返回缺少 path')
			return value
		}
		/**
		 * 预留一个空文件占位，立刻拿到可 @引用 的路径。
		 *
		 * 拷贝模式下的上传分两步：先 reserve 拿路径（毫秒级），插 chip 建卡片，
		 * 再后台 fill 写入真实内容。这样"上传耗时"与"草稿绑定"解耦：
		 * 上传期间用户改草稿/发送/全选删除，都不会让已开始的这条上传变成孤儿。
		 */
		async function reserveFileOnHost(fileName, sessionId, hash) {
			return postJson('/dsh-file-attachment/reserve', { name: fileName, sessionId, hash: typeof hash === 'string' ? hash : '' })
		}
		/**
		 * 把内容填进预留的占位路径。
		 * @returns {Promise<object>} { path, size, filled } 或 { path, missing: true }
		 */
		async function fillFileOnHost(path, b64, sessionId) {
			return postJson('/dsh-file-attachment/fill', { path, data: b64, sessionId })
		}