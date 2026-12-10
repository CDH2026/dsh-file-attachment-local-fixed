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

		// ---- 客户端审计：把「客户端的决定」也写进同一份日志 ----
		//
		// 三次同类 bug 全在客户端（卡片重复 / 图片消失 / 发送键被改坏），
		// 而旧日志只有宿主侧 7 个埋点，客户端做了什么完全查不到。
		//
		// 设计约束：
		//   1. **绝不影响主流程**：攒批 + 异步发，任何异常静默吞掉
		//   2. 不刷屏：同一 (action+key) 在 CLIENT_AUDIT_DEDUPE_MS 内只记一次
		//      （tick 每 200ms 跑一次，不去重会瞬间写满日志）
		//   3. 上限保护：队列超过 CLIENT_AUDIT_MAX 条就丢弃最旧的
		const CLIENT_AUDIT_DEDUPE_MS = 1500
		const CLIENT_AUDIT_MAX = 200
		const CLIENT_AUDIT_FLUSH_MS = 800
		let clientAuditQueue = []
		let clientAuditTimer = null
		const clientAuditLastAt = new Map() // dedupeKey -> 上次记录时间
		// prune.enter 的「状态变化」判据：只有签名变了才记。
		// 不用 ca() 的时间窗去重——tick 是周期性的，时间窗对它永远失效。
		let lastPruneSig = ''

		/**
		 * 记一条客户端审计事件。
		 * @param {string} action 事件名（会自动加 client. 前缀）
		 * @param {object} data 任意可序列化字段（保持扁平，避免日志难读）
		 * @param {string} [dedupeKey] 去重键；同键在窗口内只记一次
		 */
		function ca(action, data, dedupeKey) {
			try {
				const now = Date.now()
				if (typeof dedupeKey === 'string' && dedupeKey !== '') {
					const last = clientAuditLastAt.get(dedupeKey)
					if (last !== void 0 && now - last < CLIENT_AUDIT_DEDUPE_MS) return
					clientAuditLastAt.set(dedupeKey, now)
				}
				clientAuditQueue.push({ action, data: data === void 0 ? {} : data })
				if (clientAuditQueue.length > CLIENT_AUDIT_MAX) clientAuditQueue = clientAuditQueue.slice(-CLIENT_AUDIT_MAX)
				if (clientAuditTimer === null) {
					clientAuditTimer = setTimeout(() => { clientAuditTimer = null; flushClientAudit() }, CLIENT_AUDIT_FLUSH_MS)
				}
			} catch (err) { /* 审计失败绝不影响主流程 */ }
		}

		/** 把攒下的客户端事件一次性发给宿主落盘。失败静默丢弃（不重试、不阻塞）。 */
		function flushClientAudit() {
			if (clientAuditQueue.length === 0) return
			const items = clientAuditQueue
			clientAuditQueue = []
			try {
				void fetch(route('audit'), {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ items }),
				}).catch(() => { /* 忽略：宿主没开日志或网络异常 */ })
			} catch (err) { /* 忽略 */ }
		}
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
		/**
		 * 把任意形态的路径规范成**唯一键**。
		 *
		 * 这是 0.27.0 的结构性改造核心：以前「同一个文件」的判定是
		 * `e.path !== p` 的字符串精确比较，而路径至少有四种形态：
		 *   1. 宿主返回的绝对反斜杠路径  C:\ws\a.png
		 *   2. 正斜杠形态               C:/ws/a.png
		 *   3. 官方 @ 补全插入的相对路径  a.png / sub/b.txt
		 *   4. 反斜杠相对路径            a.png（同上，但可能带 .\ 前缀）
		 * 任一处不同，去重就失效 → 同一文件建出两张卡。
		 *
		 * 规范化规则（只做**不会改变指向**的变换）：
		 *   - 反斜杠统一成正斜杠（Windows 路径分隔符等价）
		 *   - 去掉开头的 ./（相对路径的等价写法）
		 *   - 折叠连续分隔符（C://a 与 C:/a 等价）
		 *   - 盘符统一大写（c: 与 C: 等价）
		 *   - 去掉尾部斜杠（目录 /a/ 与 /a 等价）
		 *
		 * **不做** resolve/realpath：那需要同步 IO 且会因文件不存在失败。
		 * 相对路径与绝对路径**不合并**（语义不同，且相对路径要会话根才能解析），
		 * 但它们各自的等价写法会被归并。
		 *
		 * @param {string} p 任意形态的路径
		 * @returns {string} 规范化后的键；非法输入返回 ''
		 */
		function canonicalPath(p) {
			if (typeof p !== 'string') return ''
			let s = p.trim()
			if (s === '') return ''
			// 引号包裹（官方 @"path" 形态）先剥掉
			if (s.charAt(0) === '"') {
				s = s.slice(1)
				if (s.charAt(s.length - 1) === '"') s = s.slice(0, -1)
			}
			// 反斜杠 → 正斜杠
			s = s.replace(/\\/g, '/')
			// 去开头 ./（可能多层）
			s = s.replace(/^(?:\.\/)+/, '')
			// 折叠连续分隔符（但保留 UNC 的前导 //）
			const unc = s.startsWith('//')
			s = s.replace(/\/{2,}/g, '/')
			if (unc) s = '/' + s
			// 去掉尾部斜杠（根路径除外）
			if (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.replace(/\/+$/, '')
			// 盘符统一大写（c:/x → C:/x）
			if (/^[a-z]:\//i.test(s)) s = s.charAt(0).toUpperCase() + s.slice(1)
			return s
		}

		/**
		 * 把「工作区相对路径」解析成绝对路径（按会话工作区根拼接）。
		 *
		 * **为什么需要它（0.29.0 用户要求）：**
		 * 官方 `@` 补全插入的是工作区**相对**路径（`src/a.md`），而官方 file 引用的
		 * `codec.serialize` 是**恒等映射** `ref => ref` —— 实测确认：
		 *   codec: { clipboardText: (ref) => ref, serialize: (ref) => Promise.resolve(ref) }
		 * 也就是说模型拿到消息正文时看到的就是 chip 的 ref 原文，相对路径原样进模型。
		 * 模型在不知道工作区根的情况下要自己猜，实测多次为了定位文件反复试探、耗掉上下文。
		 *
		 * **只做拼接，不做 realpath**：与 canonicalPath 同一原则——relpath 解析
		 * 不需要触碰文件系统，也就不会因为文件不存在/权限失败而失手。
		 *
		 * @param {string} p 任意形态路径
		 * @param {string} root 会话工作区根（绝对路径）；缺失时原样返回规范形态
		 * @returns {string} 绝对路径；无法解析时返回规范形态的 p（绝不返回空串吞掉值）
		 */
		function absolutePath(p, root) {
			const c = canonicalPath(p)
			if (c === '') return ''
			// 已是绝对：盘符形式 / UNC / 以 / 开头（含 /posix）
			if (/^[A-Za-z]:\//.test(c) || c.startsWith('//') || c.charAt(0) === '/') return c
			const r = canonicalPath(root)
			if (r === '') return c
			// 去掉相对路径开头的 ../：越界的相对路径不该被硬拼成畸形字符串，
			// 交给调用方按"无法解析"处理（保持原样更诚实）。
			if (c === '..' || c.startsWith('../')) return c
			return r + '/' + c
		}

		// 路径键 → 卡片 id 的双向索引。
		//
		// 为什么需要它：`attached` 是按 uuid 索引的，按路径查找必须遍历全表，
		// 而遍历时用的又是字符串精确比较（见 canonicalPath 的说明）。
		// 有了这张表，去重是 O(1)，且**唯一真相源就是规范键**。
		//
		// 键的构成带上 sessionId：不同会话引用同一路径可各自成卡（语义上合理），
		// 但同一会话内同一路径只允许一张。
		const attachedByKey = new Map() // `${sid}\u0000${canonicalPath}` -> cardId

		// 合并时被丢弃的 id → 保留的 id。
		//
		// 为什么需要：上传流程在建卡时拿到 entryId，之后 fill 完成才用
		// `setEntryStatus(entryId, {url, size})` 回填缩略图与大小。
		// 若这张卡在合并里被丢弃，那个 entryId 就成了悬空引用，
		// 回填会静默落空 —— 表现为"缩略图一直是破损图标"。
		// 这里记下别名，让所有按 id 的操作都能找到真身。
		const aliasIds = new Map() // 旧 id -> 保留 id

		/** 把（可能已被合并掉的）id 解析成真实存在的卡片 id。 */
		function resolveId(id) {
			let cur = id
			// 防御环状别名（正常不会出现，但别让脏数据把 UI 卡死）
			for (let i = 0; i < 8; i += 1) {
				const next = aliasIds.get(cur)
				if (next === void 0 || next === cur) break
				cur = next
			}
			return cur
		}

		/** 生成索引键。@param {string} p 路径 @param {string} sid 会话 id */
		function pathKey(p, sid) {
			const c = canonicalPath(p)
			if (c === '') return ''
			return String(sid || '') + '\u0000' + c
		}

		/** 按路径查已登记的条目（O(1)，走规范键索引）。 */
		function findAttachedByPath(p, sid) {
			const k = pathKey(p, sid)
			if (k === '') return null
			const id = attachedByKey.get(k)
			if (id !== void 0) {
				const e = attached.get(id)
				if (e !== void 0) return e
				// 索引指向已不存在的条目 → 清掉脏键（防御）
				attachedByKey.delete(k)
			}
			// 兜底：空 sessionId 与具体 sessionId 互认（桥未就绪时粘贴的场景）
			if (sid === '') {
				for (const [k2, id2] of attachedByKey) {
					const sep = k2.indexOf('\u0000')
					if (sep < 0) continue
					if (k2.slice(sep + 1) !== canonicalPath(p)) continue
					const e2 = attached.get(id2)
					if (e2 !== void 0) return e2
				}
			}
			return null
		}

		/** 登记索引键。索引冲突时**保留先登记者**（先到先得，防止后建卡抢索引）。 */
		function indexCard(entry) {
			if (entry === null || entry === void 0) return
			const k = pathKey(entry.path, entry.sessionId)
			if (k === '' || !attachedByKey.has(k)) {
				if (k !== '') attachedByKey.set(k, entry.id)
			}
		}

		/** 摘索引键（仅当当前指向该条目时才删，避免误删别人的索引）。 */
		function unindexCard(entry) {
			if (entry === null || entry === void 0) return
			const k = pathKey(entry.path, entry.sessionId)
			if (k === '') return
			if (attachedByKey.get(k) === entry.id) attachedByKey.delete(k)
		}

		/**
		 * 登记一张附件卡。
		 *
		 * **0.27.0：这里补上了去重守卫。**（图片双卡的直接根因）
		 *
		 * 历史上只有 `attachReferencedPath` 有守卫，`attachFile` 没有。
		 * 于是两条建卡路径顺序一对调（`syncReferencedCards` 抢跑在上传建卡之前），
		 * 同一路径就会建出两张卡——日志实证 fa3(fa3) + fa4，6ms 内两张。
		 *
		 * 现在统一规则：**同一会话 + 同一规范路径，永远只有一张卡**。
		 * 已存在时不新建，而是把「更完整的信息」合并进去：
		 * 上传卡比引用卡多 url / 真实 size / upload 状态，所以以上传入参为准；
		 * 同时把 `referenced` 降级为 false —— 它现在是插件上传的副本，
		 * 该由上传生命周期管理，不再是"永不回收"的外部引用。
		 *
		 * @param {object} entry 待登记的卡片
		 * @returns {object} 实际生效的卡片（可能是已存在那张）
		 */
		function attachFile(entry) {
			// 上传状态：'uploading' | 'ready' | 'failed'
			// 用占位机制后，卡片在上传开始前就存在，因此必须能表达"内容还没到位"。
			if (entry.status === void 0) entry.status = 'ready'
			if (entry.seen === void 0) entry.seen = false
			if (entry.misses === void 0) entry.misses = 0
			// referenced=true 表示这张卡来自「用户用 @ 引用的外部文件」，
			// 不是本插件上传的副本。两者在回收语义上完全相反：
			//   副本     → 草稿里没人引用了就可以删（释放空间）
			//   外部引用 → **永远不删**，那是用户自己的文件
			if (entry.referenced === void 0) entry.referenced = false

			// ---- 去重守卫（本次改造的关键）----
			const existing = findAttachedByPath(entry.path, entry.sessionId)
			// **合并方向必须以「上传卡」为准，但旧实现做不到。**
			//
			// 旧实现的守卫是「先找到已有卡 → 把新条目并进去」，于是合并方向
			// 完全由「谁先建卡」决定。而建卡顺序是：@ 引用卡（syncReferencedCards
			// 每 200ms 扫一遍草稿）经常抢在上传卡之前建出来，此时 existing 是
			// 引用卡，upload 卡反而被丢弃——与注释承诺的「以上传卡为准」相反。
			//
			// 后果（日志 12-06 15:27:27 实证）：
			//   attach-ref fa2  hasUrl=true   ← 引用卡的 url 是 /api/file 占位路由
			//   merge-upload    kept=fa2 dropped=fa3
			//   fill.ok         size=38084    ← 真实内容此时才写入
			// 被保留的 fa2 挂着一条「内容还不存在」的 url，<img> 立刻解码失败
			// → 界面上先出现**破损缩略图**；等 base64 回填覆盖才变好。
			//
			// 现在按「身份」而不是「先后」决定合并方向：
			//   referenced=true（引用卡，无本地副本） + 新来的 referenced=false（上传卡）
			//   → **保留上传卡，把引用卡并进来**，并把引用卡的 id 重定向到上传卡。
			if (existing !== null && existing.referenced === true && entry.referenced === false) {
				// 上传卡信息更全（真实 size、uploading 状态、稍后回填 base64 url）。
				// **绝不继承引用卡的 url。**
				// 上传卡此刻指向的是 0 字节占位（reserve 已建、fill 未完成），
				// 而引用卡 url 是 /api/file?path=<同一路径> → 服务端读到 0 字节
				// → <img> 解码失败 → 破损图标。
				// 正确做法是留空 url，等 fill 完成回填 base64 缩略图（见 runFillTask）。
				// 这也顺带修掉「先破后好」的视觉过程：破损态根本不会出现。
				if (typeof existing.size === 'number' && existing.size > 0 && !(typeof entry.size === 'number' && entry.size > 0)) {
					entry.size = existing.size
				}
				// 引用卡退出表：它的身份被上传卡接管，绝不能再留一张（双卡根因）。
				unindexCard(existing)
				attached.delete(existing.id)
				aliasIds.set(existing.id, entry.id)
				ca('card.merge-ref-into-upload', {
					keptId: entry.id, droppedId: existing.id, path: entry.path,
					total: attached.size,
				}, 'merge-ref:' + entry.path)
			} else if (existing !== null) {
				// 合并方向：**以上传卡为准**，因为它的信息更全
				// （url 是本地生成的 base64 缩略图、size 是真实字节数、status 有上传态）。
				//
				// 0.27.2 修：这里以前只补 size，不补 url。
				// 引用卡先建时它的 url 是 `/api/file?path=...`，而上传卡建卡时
				// url 还是 null（缩略图要等 fill 完才生成），于是合并保留了
				// 那条 /api/file —— 那个路由对附件目录路径不可用，
				// <img> 加载失败，界面上就是**破损缩略图**。
				// 现在改成：上传卡只要给了 url 就覆盖。
				if (typeof entry.url === 'string' && entry.url !== '') existing.url = entry.url
				if (typeof entry.size === 'number' && entry.size > 0) existing.size = entry.size
				if (entry.status === 'uploading') existing.status = 'uploading'
				else if (existing.status === 'uploading' && entry.status === 'ready') existing.status = 'ready'
				if (entry.referenced === false) existing.referenced = false
				// **关键：把旧 id 重定向到保留的卡片。**
				// 上传流程后续会用 `setEntryStatus(旧id, ...)` 回填 url/size/status，
				// 而旧 id 在合并后已从 attached 里消失 → 那些回填全部落空，
				// 缩略图永远写不进去。这里记下别名，让 setEntryStatus 能找到真身。
				if (entry.id !== existing.id) aliasIds.set(entry.id, existing.id)
				ca('card.merge-upload', {
					keptId: existing.id, droppedId: entry.id, path: entry.path,
					size: existing.size, hasUrl: typeof existing.url === 'string' && existing.url !== '',
					total: attached.size,
				}, 'merge-up:' + entry.path)
				emitAttached()
				return existing
			}

			attached.set(entry.id, entry)
			indexCard(entry)
			ca('card.attach', {
				id: entry.id, name: entry.name, path: entry.path,
				isImage: entry.isImage === true, hasUrl: typeof entry.url === 'string' && entry.url !== '',
				size: entry.size, referenced: entry.referenced === true, status: entry.status,
				total: attached.size,
			}, 'attach:' + entry.path)
			emitAttached()
			return entry
		}
		/**
		 * 为「用户用 @ 引用、但不是插件上传」的文件补一张卡片。
		 *
		 * 用户的要求是：不管文件是拖进来的还是 @ 引用的，
		 * 只要在输入框里存在这份引用，就该有对应的卡片。
		 *
		 * **安全底线（这是本函数唯一有风险的地方）：**
		 * 这样建出来的卡必须标 `referenced: true`，
		 * `requestRelease` / `pruneAttached` 见到它就绝不删文件。
		 * 否则用户随手 @ 一下自己的源文件、再删掉 chip，
		 * 就会把那个文件真删掉 —— 正面撞上 §6.1 的数据丢失雷区。
		 *
		 * @param {string} p 引用路径（绝对路径，或工作区相对路径）
		 * @param {string} sid 会话 id
		 * @param {string} label 显示名
		 * @returns {object|null} 新建或已有的条目
		 */
		function attachReferencedPath(p, sid, label) {
			if (typeof p !== 'string' || p === '') return null
			if (typeof sid !== 'string' || sid === '') return null
			// **入口归一化（0.29.0）：一律先转成绝对路径。**
			// 两个原因：
			//  1. 官方 @ 补全给的是相对路径，而模型看到的就是 chip.ref
			//     （官方 codec 是恒等映射），相对路径会让模型猜工作区根；
			//  2. 本函数的 image url 走宿主 /api/file，而 serveFile 明确要求
			//     `isAbsolute(path)`，相对路径直接 400 → 缩略图破损。
			// 无法解析时 absolutePath 原样返回，退化为改造前行为。
			const absPath = absolutePath(p, currentWorkspaceRoot(sid))
			// 已经由插件上传过（副本或零拷贝）→ 卡片已在，不重复建。
			const existing = findAttachedByPath(absPath, sid)
			if (existing !== null) return existing
			const name = typeof label === 'string' && label !== '' ? label : (refBasename(p) || p)
			const img = isImagePath(absPath)
			const entry = {
				id: 'fa' + (++faSeq),
				name,
				path: absPath,
				isImage: img,
				// **图片必须给 url，否则附件条会退化成文件卡。**
				// 渲染分支是 `if (e.isImage && e.url)` → 缩略图，否则 → 240×64 文件卡。
				// @ 引用原先 url 恒为 null，于是同一张图在聊天区是缩略图、
				// 在输入框附件条里却显示成一张"文件卡"，视觉上重复且不像图片。
				// 这里用宿主文件路由给缩略图（引用的是用户原文件，没有本地 base64 副本）。
				// **必须传绝对路径**：宿主 serveFile 的第一道校验就是 isAbsolute，
				// 相对路径会直接 400，<img> 拿到错误响应 → 破损缩略图。
				url: img ? ('/api/file?path=' + encodeURIComponent(absPath)) : null,
				// @ 引用只拿得到路径，大小要等失效探测（/stat）回来补。
				// 走函数取值而不是直接读 refSizes 常量：该常量声明在 09-chat-render.js，
				// 位置在本文件之后，直接访问会撞上 const 的暂时性死区（ReferenceError）。
				size: knownRefSize(absPath),
				sessionId: sid,
				status: 'ready',
				// 关键：标记为外部引用，永不回收
				referenced: true,
			}
			attached.set(entry.id, entry)
			indexCard(entry)
			ca('card.attach-ref', {
				id: entry.id, name: entry.name, path: entry.path,
				canonical: canonicalPath(entry.path),
				isImage: entry.isImage === true, hasUrl: entry.url !== null,
				size: entry.size, total: attached.size,
			}, 'attach-ref:' + entry.path)
			emitAttached()
			// **建卡后立即探测大小（force=true 绕过去重 TTL）。**
			//
			// size 的唯一来源是 /stat（引用卡只有路径，本地没有文件句柄）。
			// 旧实现只在聊天区渲染时触发探测，于是草稿阶段的卡片
			// 永远拿不到大小，界面上一律显示 "0B"。
			//
			// force 是必须的：TTL 的本意是省掉"重复确认存在性"的请求，
			// 但这里要补的是**已知缺失的 size**，目的不同。
			// 不绕 TTL 时，刚建卡的探测会被上一次探测挡掉，
			// 表现就是"大小过好几秒才蹦出来"。
			try { probeMissingRefs([absPath], true) } catch (err) { /* 忽略：探测失败不影响建卡 */ }
			return entry
		}
		function detachFile(id) {
			const realId = resolveId(id)
			const e = attached.get(realId)
			if (e !== void 0) unindexCard(e)
			// 一并清掉指向它的别名，避免别名表长期膨胀
			if (aliasIds.has(id)) aliasIds.delete(id)
			for (const [from, to] of aliasIds) if (to === realId) aliasIds.delete(from)
			if (attached.delete(realId)) emitAttached()
		}
		/** 改一条附件的上传状态并触发重渲染（支持合并遗留的旧 id）。 */
		function setEntryStatus(id, status, extra) {
			// 走别名解析：合并后旧 id 已不在 attached 里，
			// 但上传流程仍拿它来回填 url/size —— 不解析就会静默落空。
			const realId = resolveId(id)
			const e = attached.get(realId)
			if (e === void 0) return
			e.status = status
			if (extra !== void 0 && extra !== null && typeof extra === 'object') {
				for (const k of Object.keys(extra)) {
					// 缩略图优先用非空值：合并时保留的可能是占位的 /api/file，
					// 而上传卡回填的才是真正可用的 base64 缩略图。
					if (k === 'url' && (extra[k] === null || extra[k] === undefined)) continue
					e[k] = extra[k]
				}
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
			if (!isManagedCopy(p)) {
				// 外部路径（不在附件目录）从不回收，但记一条便于区分
				// "是被拦住了" 还是 "根本没走到这里"
				ca('release.skip-external', { path: p, reason: reason || '' }, 'rel-skip:' + p)
				return
			}
			// **外部引用（@ 来的文件）永不回收。**
			// 这类条目指向的是用户自己的文件，不是插件建的副本。
			// 只要还有一条这样的卡指着它，就不能删——
			// 哪怕同一个路径上恰好也有插件上传的副本（极罕见），也宁可留着。
			for (const e of attached.values()) {
				if (e.path === p && e.referenced === true) {
					ca('release.skip-referenced', { path: p, reason: reason || '', cardId: e.id }, 'rel-ref:' + p)
					return
				}
			}
			// 仍有其它条目指向同一路径 → 不能删（宿主侧计数兜底，这里先短路省一次请求）
			let refs = 0
			for (const e of attached.values()) if (e.path === p) refs += 1
			if (refs > 0) {
				ca('release.skip-refs', { path: p, reason: reason || '', refs }, 'rel-refs:' + p)
				return
			}
			// 真正要删了：这是最关键的一条——记录谁、为什么、调用栈
			ca('release.request', {
				path: p, reason: reason || '',
				stack: (() => { try { return String(new Error().stack || '').split('\n').slice(1, 6).join(' | ') } catch (e) { return '' } })(),
			})
			void fetch(route('release'), {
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
		// 现行判据：**不在这里判断发送与否**。(a) 与 (b) 的区分交给
		// queueSweep → runPendingSweep 的「是否在聊天区出现过」判据
		// （见 08-icons.js 的 hasSentCanonical）。本函数只负责把"草稿里
		// 已不再出现的卡片"摘掉，并区分要不要进回收队列。
		//
		// @param {string} sid 会话 id
		// @param {Array} occ 草稿 occurrences
		//
		// **第三个参数 `sending` 已移除（0.28.2）。**
		// 它是 0.18.x「用 phase 判断是否发送」的残留：那条判据在普通发送路径上
		// 恒为 plain，必然失败（两次数据丢失事故的根因，见 HANDOFF §6.1）。
		// 后来判据换成了 chatSentRefs，参数却没删，而是被调用方恒定传 true
		// 「掩盖」——比没有这个参数更危险：下一个读代码的人会误以为
		// 「发送中」是个有效判据，然后照着它写新逻辑（审查报告 P2-8）。
		// 现在彻底移除；若将来真需要发送态，应作为一个**有真实来源**的入参重新引入。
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
			// 这张快照是排查「卡片重复 / 图片消失」的核心证据：
			// live 里有什么、卡片判断"在不在草稿里"，一眼可见。
			//
			// **只在状态真正变化时记一条（0.28.2 修）。**
			// 旧实现依赖 ca() 的 1500ms 时间窗去重，而 tick 每 200ms 一跳：
			// 状态一动不动，窗口一过就再记一条 → 实测 1944 条，占日志 80%，
			// 把 sweep.* / card.* 这些真正的信号淹没了。
			// 「时间窗去重」对周期性轮询天然无效，必须换成「状态变化去重」。
			const pruneSig = 'prune:' + sid + ':' + [...attached.keys()].join(',') + ':' + [...live].join('|')
			if (pruneSig !== lastPruneSig) {
				lastPruneSig = pruneSig
				ca('prune.enter', {
					sid, occCount: occ.length,
					liveCount: live.size,
					cards: [...attached.values()].map((e) => ({
						name: e.name, seen: e.seen === true, ref: e.referenced === true,
					})).slice(0, 10),
				}, pruneSig)
			}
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
				// 外部引用（@ 来的文件）只摘卡、**绝不进 doomed**：
				// doomed 是「要回收文件」的名单，而这不是插件建的副本。
				if (e.referenced !== true) doomed.push(e)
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
			// **按规范键比对，不能精确比较字符串（0.29.3 修）。**
			// 卡片里的 path 是 absolutePath 归一化后的正斜杠形态，
			// 而 chip 的 clipboardText 来自宿主返回的路径（Windows 上是反斜杠），
			// 两者形态不同 → 精确比较永远匹配不上 → 叉掉卡片时 chip 删不掉，
			// 表现为「卡片消失了但 chip 还在」，随后再删那个空格时
			// syncReferencedCards 又按 chip 重建卡片 → 卡片"复活"。
			//
			// 这与 §4.1 的约定一致：任何"按路径找东西"的比较都必须过 canonicalPath。
			const wantKey = canonicalPath(path)
			const samePath = (clip) => {
				if (typeof clip !== 'string' || clip === '') return false
				let body = clip
				if (body.charAt(0) === '@') body = body.slice(1)
				if (body.charAt(0) === '"') {
					body = body.slice(1)
					if (body.charAt(body.length - 1) === '"') body = body.slice(0, -1)
				}
				return canonicalPath(body) === wantKey
			}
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
					if (!samePath(o.clipboardText)) continue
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
				// 2) 退化为纯文本引用（chip 已被拍平，或用户手工输入的 @路径）。
				// 这里也按规范键找：回到扫描 token 再用 samePath 判定，
				// 避免「反斜杠 chip 文本 vs 正斜杠卡片路径」再次错过。
				let hit = null
				try {
					const tokens = scanRefTokens(draft)
					for (const tk of tokens) {
						if (tk === null || typeof tk !== 'object') continue
						if (tk.kind === 'session') continue
						if (!samePath(tk.raw)) continue
						hit = tk
						break
					}
				} catch (err) { hit = null }
				if (hit === null) return
				let endIdx = hit.end
				if (draft.charCodeAt(endIdx) === 32) endIdx += 1
				const start = faDetectIndexOf(snap, hit.start)
				const end = faDetectIndexOf(snap, endIdx)
				if (typeof shell.insertText === 'function') {
					const ok = shell.insertText('', { draftRev: snap.draftRev, start, end })
					if (ok === false) return
				} else if (typeof shell.setDraft === 'function') {
					// 兜底路径：无 insertText 的旧宿主才整篇重写（会拍平 chip，属已知代价）
					shell.setDraft(draft.slice(0, hit.start) + draft.slice(endIdx))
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
			const value = await postJson(route('save'), { name: fileName, data: b64, sessionId })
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
			return postJson(route('reserve'), { name: fileName, sessionId, hash: typeof hash === 'string' ? hash : '' })
		}
		/**
		 * 把内容填进预留的占位路径。
		 * @returns {Promise<object>} { path, size, filled } 或 { path, missing: true }
		 */
		async function fillFileOnHost(path, b64, sessionId) {
			return postJson(route('fill'), { path, data: b64, sessionId })
		}