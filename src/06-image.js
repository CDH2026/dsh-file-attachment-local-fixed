// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 图片处理：扩展名 / GIF 判定 / 加载 / 缩放（宽或高任一边 >MAX_DIM 时处理，GIF 原样保动画，PNG 保透明） ----
		function fileExt(name) {
			const s = String(name == null ? '' : name)
			const dot = s.lastIndexOf('.')
			return dot > 0 ? s.slice(dot + 1).toLowerCase() : ''
		}
		// GIF 判定：走扩展名，**不看 MIME**。
		//
		// 为什么删掉 MIME 分支：这个分支唯一的作用是"png 等格式若被错误标成
		// image/gif 就按 GIF 处理"，但那只会让本就该缩放的图免于缩放。
		// 而剪贴板来的 File.type 常为空或是错的（见 HANDOFF §6.10），
		// 依赖它反而制造不确定性。扩展名是用户可见、可预期的事实。
		function isGif(file) {
			return fileExt(file && file.name) === 'gif'
		}
		function loadImage(url) {
			return new Promise((resolve, reject) => {
				const img = new Image()
				img.onload = () => resolve(img)
				img.onerror = () => reject(new Error('图片解码失败'))
				img.src = url
			})
		}
		// 缩放：宽或高任一边 > maxDim 时等比缩小（两边都不超过 maxDim 时原样）；返回 { data, name }（data 为 Blob/File）。
		// GIF 原样（canvas 取首帧丢动画 + 不支持 gif 输出）；PNG 输出 PNG 保透明；其余 JPEG 0.85。
		// 缩放失败/无需缩放时回退原文件。
		async function downscaleImage(file, maxDim) {
			if (isGif(file)) return { data: file, name: file.name }
			let url = ''
			try {
				url = URL.createObjectURL(file)
				const img = await loadImage(url)
				const w = img.naturalWidth || img.width || 0
				const h = img.naturalHeight || img.height || 0
				if (!w || !h) return { data: file, name: file.name }
				const scale = Math.min(1, maxDim / Math.max(w, h))
				if (scale >= 1) return { data: file, name: file.name } // 已够小，原样
				const nw = Math.max(1, Math.round(w * scale))
				const nh = Math.max(1, Math.round(h * scale))
				const canvas = document.createElement('canvas')
				canvas.width = nw
				canvas.height = nh
				canvas.getContext('2d').drawImage(img, 0, 0, nw, nh)
				const isPng = String(file.type || '').toLowerCase() === 'image/png' || fileExt(file.name) === 'png'
				const mime = isPng ? 'image/png' : 'image/jpeg'
				const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.85))
				if (!blob) return { data: file, name: file.name }
				// 输出 mime 决定扩展名（png→.png，jpeg→.jpg）；文件名主体保留
				const base = file.name.lastIndexOf('.') > 0 ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name
				const name = base + (mime === 'image/png' ? '.png' : '.jpg')
				return { data: blob, name }
			} catch (err) {
				return { data: file, name: file.name } // 缩放失败回退原文件
			} finally {
				if (url !== '') URL.revokeObjectURL(url)
			}
		}

		// 复刻 dsh-file-reference 的 formatFileMention：
		// 目录补尾斜杠；含不可表示字符返回 undefined；含空白走引号形式（目录引号保持开启）
		function hasBadChar(p) {
			for (let i = 0; i < p.length; i++) {
				const c = p.charCodeAt(i)
				if (c === 34 || c < 32 || (c >= 127 && c <= 159)) return true
			}
			return false
		}
		// 等价于 /\s/u 的空白判定（含不可见分隔符）
		function isSpace(c) {
			return c === 9 || c === 10 || c === 11 || c === 12 || c === 13 || c === 32 || c === 160 || c === 5760
				|| (c >= 8192 && c <= 8202) || c === 8232 || c === 8233 || c === 8239 || c === 8287 || c === 12288 || c === 65279
		}
		function formatMention(path, isDir) {
			const p = isDir ? path + '/' : path
			if (hasBadChar(p)) return undefined
			for (let i = 0; i < p.length; i++) {
				if (isSpace(p.charCodeAt(i))) return isDir ? '@"' + p : '@"' + p + '"'
			}
			return '@' + p
		}

		// 把浏览器提供的路径源（webkitGetAsEntry().fullPath / file.path）规范化为绝对路径
		function isDrivePath(p) {
			if (p.length < 3) return false
			const c0 = p.charCodeAt(0); const c1 = p.charCodeAt(1); const c2 = p.charCodeAt(2)
			const isLetter = (c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122)
			return isLetter && c1 === 58 && (c2 === 47 || c2 === 92)
		}
		function resolveDropPath(raw) {
			if (typeof raw !== 'string' || raw === '') return null
			// Chrome 虚拟文件系统会给盘符路径加前导斜杠：/C:/... 或 /C:\...
			let p = raw
			if (p.length > 3 && p.charCodeAt(0) === 47 && p.charCodeAt(2) === 58
				&& (p.charCodeAt(3) === 47 || p.charCodeAt(3) === 92)) p = p.slice(1)
			if (isDrivePath(p) || (p.length > 0 && p.charCodeAt(0) === 47)) return p
			return null
		}
		// 取路径最后一段（等价 split(/[\\/]/).filter(Boolean).pop()，charCode 版防转义损坏）
		function lastSegment(s) {
			let seg = ''
			let cur = ''
			for (let i = 0; i < s.length; i++) {
				const c = s.charCodeAt(i)
				if (c === 47 || c === 92) { if (cur !== '') { seg = cur; cur = '' } }
				else cur += s.charAt(i)
			}
			if (cur !== '') seg = cur
			return seg
		}

		/** 取相对路径的最后一段（"src/a/index.md" → "index.md"）。 */
		function relBaseName(rel) {
			if (typeof rel !== 'string' || rel === '') return rel
			const seg = lastSegment(rel)
			return seg === '' ? rel : seg
		}

		// 输入机快照读取：兼容两代 dsh。
		// 旧版（纯文本机，alpha.2 之前）：shell.snapshot 直接是 InputState；
		// 新版（Lexical composer，alpha.2 起）：shell.state 是 SnapshotStore，经
		// getSnapshot() 取值（字段不变：draft/draftRev/phase/occurrences）。
		function readShellSnapshot(shell) {
			if (shell === null || shell === void 0) return undefined
			const st = shell.state
			if (st !== null && st !== void 0 && typeof st.getSnapshot === 'function') {
				return st.getSnapshot()
			}
			return shell.snapshot
		}

		// 找可写的 composer 输入表面：可见、未禁用、未只读、phase 为 plain；
		// 多个候选时优先文本与桥内草稿一致的那一个（排除审批弹窗里的同名元素）。
		// 双代兼容：旧版 textarea（[data-composer-card] textarea）；
		// 新版 Lexical contenteditable（[data-composer-card] [data-composer-input]）。
		function findComposerInput() {
			const list = Array.from(document.querySelectorAll('[data-composer-card] textarea, [data-composer-card] [data-composer-input]'))
			const live = list.filter((ta) => {
				if (ta.disabled || ta.readOnly) return false
				const phase = ta.getAttribute('data-phase')
				if (phase !== null && phase !== 'plain') return false
				return ta.getClientRects().length > 0
			})
			if (live.length === 0) return null
			const draft = bridge.input !== void 0 ? bridge.input.draft : undefined
			const textOf = (el) => (el.tagName === 'TEXTAREA' ? el.value : (el.textContent || ''))
			if (typeof draft === 'string') {
				for (let i = 0; i < live.length; i++) {
					if (textOf(live[i]) === draft) return live[i]
				}
			}
			return live[0]
		}

		// 在光标（或选区）处插入文本；setDraft 是唯一的草稿写路径
		function insertTextAtCaret(ta, actions, text) {
			const draft = ta.value
			let start = ta.selectionStart
			let end = ta.selectionEnd
			if (typeof start !== 'number' || start < 0 || start > draft.length) start = draft.length
			if (typeof end !== 'number' || end < start) end = start
			const before = draft.slice(0, start)
			const after = draft.slice(end)
			const padStart = before.length > 0 && !isSpace(before.charCodeAt(before.length - 1)) ? ' ' : ''
			const padEnd = after.length > 0 && !isSpace(after.charCodeAt(0)) ? ' ' : ''
			const next = before + padStart + text + padEnd + after
			const caret = start + padStart.length + text.length + padEnd.length
			actions.setDraft(next)
			// React 重渲染会覆盖光标，下一帧校验写入成功后回填 selectionRange（同既有输入路径模式）
			if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
				window.requestAnimationFrame(() => {
					if (ta.value !== next) return // 写入被输入机拒绝，不动光标
					try {
						ta.focus({ preventScroll: true })
						ta.setSelectionRange(caret, caret)
					} catch (err) { /* 忽略：光标回填失败不影响草稿内容 */ }
				})
			}
		}

		function hasFiles(dataTransfer) {
			const types = dataTransfer && dataTransfer.types
			if (!types) return false
			for (let i = 0; i < types.length; i++) if (types[i] === 'Files') return true
			return false
		}

		// 手动 3 字节 base64（不依赖 btoa，纯 JS；50MB 上限内拼接安全）
		const B64C = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
		function bytesToBase64(bytes) {
			let out = ''
			for (let i = 0; i < bytes.length; i += 3) {
				const a = bytes[i]
				const b = i + 1 < bytes.length ? bytes[i + 1] : 0
				const c = i + 2 < bytes.length ? bytes[i + 2] : 0
				out += B64C.charAt(a >> 2)
				out += B64C.charAt(((a & 3) << 4) | (b >> 4))
				out += i + 1 < bytes.length ? B64C.charAt(((b & 15) << 2) | (c >> 6)) : '='
				out += i + 2 < bytes.length ? B64C.charAt(c & 63) : '='
			}
			return out
		}

		// File → dataURL（base64 data: 前缀），供 host /describe 的 VLM 识别
		// 触发应用自身 drop 浮层的关闭：应用在 window 上监听 dragend 执行 reset()。
		// 从 OS 拖入时浏览器不派发 dragend，且我们拦截 drop 后应用的 drop 监听收不到事件，浮层会残留。
		function dismissDropOverlay() {
			try { window.dispatchEvent(new Event('dragend')) } catch (err) { /* 尽力而为 */ }
		}

		// ---- 拖放遮罩（C）----
		//
		// 背景：插件在 capture 阶段拦截了官方 DropOverlay（它的文案是「文件或图片拖动
		// 到此处即可添加」，对现在的拖入文件夹/任意类型能力来说既不准确也说不全），
		// 拦截后官方提示不再出现，用户拖到界面上没有任何视觉反馈。
		//
		// 这里自建一个遮罩：只在"正在拖文件经过窗口"时显示，文案覆盖当前真实能力。
		// 用 shell.overlay 槽渲染成 fixed 层，pointer-events:none，不影响投放本身。
		let dragActive = 0 // dragenter/leave 计数：进入子元素也会触发 leave，必须计数抵消
		let dragMaskSub = null
		/**
		 * 更新遮罩可见性。
		 * @param {boolean} on 是否显示
		 */
		function setDragMask(on) {
			if (dragMaskSub !== null) { try { dragMaskSub(on) } catch (err) { /* 忽略 */ } }
		}
		/** shell.overlay 槽：拖放遮罩。 */
		function FaDropMask() {
			const state = react.useState(false)
			const visible = state[0]
			const setVisible = state[1]
			react.useEffect(() => {
				dragMaskSub = setVisible
				return () => { if (dragMaskSub === setVisible) dragMaskSub = null }
			})
			if (!visible) return null
			return react.createElement('div', {
				style: {
					position: 'fixed', inset: '0', zIndex: 1900,
					// 关键：不拦截指针事件，否则遮罩自己会挡住 drop 目标。
					pointerEvents: 'none',
					background: 'rgba(15, 17, 21, 0.55)',
					backdropFilter: 'blur(2px)',
					display: 'flex', alignItems: 'center', justifyContent: 'center',
					transition: 'opacity 0.15s ease-out',
				},
			}, react.createElement('div', {
				style: {
					border: '2px dashed rgba(255,255,255,0.5)',
					borderRadius: '16px',
					padding: '28px 40px',
					background: 'rgba(20, 24, 35, 0.86)',
					color: '#f2f4f8',
					fontSize: '15px',
					lineHeight: 1.7,
					textAlign: 'center',
					maxWidth: 'min(520px, calc(100vw - 64px))',
					boxShadow: '0 10px 40px rgba(0,0,0,0.35)',
				},
			},
				react.createElement('div', { style: { fontSize: '17px', fontWeight: 600, marginBottom: '8px' } }, '松手即可添加'),
				react.createElement('div', { style: { opacity: 0.85, fontSize: '13px' } },
					'文件、图片、粘贴文本都可以 · 拖入文件夹会递归展开里面的所有文件'),
			))
		}

		// capture 阶段拦截 dragenter：应用自身 DropOverlay 文案固定为「拖入图片…」，
		// 拖入任何文件都会误提示；这里阻止应用注册的 dragenter 监听执行，
		// 改由插件自己的 FaDropMask 显示（文案与真实能力一致）。
		function onDragEnterCap(e) {
			const dt = e.dataTransfer
			if (dt === null || dt === undefined || !hasFiles(dt)) return
			e.preventDefault()
			e.stopImmediatePropagation()
			// 计数抵消：dragenter 会为每个子元素冒泡触发一次，dragleave 会对应减少。
			dragActive += 1
			setDragMask(true)
		}

		/** 拖出窗口或被投下时收起遮罩。 */
		function endDragMask() {
			dragActive = 0
			setDragMask(false)
		}

		// capture 阶段接管 dragover：浏览器只有在 dragover 里 preventDefault 才允许投放，
		// 否则光标显示红色禁止符且 drop 事件永不派发（官方 drop-events.js 同样在此处理，
		// 并按是否接受投放设置 dropEffect）。
		function onDragOverCap(e) {
			const dt = e.dataTransfer
			if (dt === null || dt === undefined || !hasFiles(dt)) return
			e.preventDefault()
			e.stopImmediatePropagation()
			// 有输入桥才接受投放；hero/空白态或无 shell 时显示不可投放
			const canAccept = bridge.shell !== null && typeof bridge.shell.insertReference === 'function'
			try { dt.dropEffect = canAccept ? 'copy' : 'none' } catch (err) { /* 只读 DataTransfer 时忽略 */ }
		}

		/** capture 阶段 dragleave：计数归零才真正离开窗口。 */
		function onDragLeaveCap(e) {
			const dt = e.dataTransfer
			if (dt === null || dt === undefined || !hasFiles(dt)) return
			dragActive -= 1
			if (dragActive <= 0) endDragMask()
		}

		// ---- 文件夹拖入：递归展开为文件列表 ----
		//
		// 只有桌面端/Chromium 的 DataTransferItem.webkitGetAsEntry() 能拿到目录句柄，
		// 再用 FileSystemDirectoryReader 逐层枚举。浏览器端拿不到目录内容，只能拒绝
		// （官方文案也承认这是平台限制）。
		//
		// 展开是递归的：子目录里的文件也会被平铺出来，路径用原始相对结构拼接，
		// 保证同名文件（如 a/index.md 与 b/index.md）不会互相覆盖——真正的冲突
		// 交给宿主 handleSave 的 -1/-2 后缀处理。

		/** 单次展开的文件数上限：防止误拖一个 node_modules 把浏览器卡死。 */
		const DIR_FLATTEN_LIMIT = 500

		/**
		 * 递归读取一个目录句柄下的所有文件。
		 *
		 * @param {FileSystemDirectoryEntry} dirEntry 目录句柄
		 * @param {string} prefix 相对前缀（用于给同名文件加区分）
		 * @param {Array} out 收集结果 [{ file, entry, relPath }]
		 * @returns {Promise<void>}
		 */
		async function flattenDirectory(dirEntry, prefix, out) {
			const reader = dirEntry.createReader()
			// readEntries 每次最多返回 100 项，必须循环读到空数组为止
			// （这是规范行为，不是实现 bug；少循环会静默丢文件）。
			for (;;) {
				const batch = await new Promise((resolve) => {
					try { reader.readEntries(resolve, () => resolve([])) } catch (err) { resolve([]) }
				})
				if (!batch || batch.length === 0) break
				for (const entry of batch) {
					if (out.length >= DIR_FLATTEN_LIMIT) return
					if (entry.isDirectory) {
						await flattenDirectory(entry, prefix + entry.name + '/', out)
						continue
					}
					if (!entry.isFile) continue
					const file = await new Promise((resolve) => {
						try { entry.file(resolve, () => resolve(null)) } catch (err) { resolve(null) }
					})
					if (file === null) continue
					out.push({ file, entry, relPath: prefix + entry.name })
				}
			}
		}

		/**
		 * 把 DataTransfer 拆成「文件」与「目录展开后的文件」两部分。
		 *
		 * 目录在桌面端会被递归展开、逐项当作普通文件走后续落盘/引用流程；
		 * 展开数量超限时截断并提示，避免卡死界面。
		 *
		 * @param {Array} items DataTransferItem 列表
		 * @param {Array} files File 列表
		 * @returns {Promise<{ files: Array, dirs: number, truncated: boolean }>}
		 */
		async function expandDroppedItems(items, files) {
			const plain = []
			const fromDirs = []
			let dirs = 0
			let truncated = false
			// **不再用 items[i] 配 files[i]。**
			//
			// 原来的按下标配对假设两个列表等长且顺序一致，但 DataTransferItemList
			// 里可能混入非文件项（例如粘贴时还有 text/plain），于是下标错位，
			// webkitGetAsEntry() 拿到别的项或 null → 目录被当成普通文件。
			// 现场：Ctrl+C 复制三个文件夹粘贴，其中两个成了 0 字节孤儿文件。
			//
			// 改为：先把 items 里所有**可枚举的目录项**按 name 建索引，
			// 再按文件名去匹配。匹配不到就还按位置兜底（保持旧行为不倒退）。
			const dirEntriesByName = new Map()
			const itemFiles = []
			if (items !== null && items !== undefined) {
				for (let k = 0; k < items.length; k++) {
					const it = items[k]
					if (!it || typeof it.webkitGetAsEntry !== 'function') continue
					let en = null
					try { en = it.webkitGetAsEntry() } catch (err) { en = null }
					if (en === null || en === undefined) continue
					if (typeof it.kind === 'string' && it.kind !== 'file') continue
					if (en.isDirectory) {
						// 同名目录只记第一个（剪贴板不会同时给两个同名同层目录）
						if (!dirEntriesByName.has(en.name)) dirEntriesByName.set(en.name, en)
					} else {
						itemFiles.push(it)
					}
				}
			}
			const usedEntryNames = new Set()
			for (let i = 0; i < files.length; i++) {
				const file = files[i]
				// 1) 优先按名字匹配目录项
				let entry = null
				const byName = dirEntriesByName.get(file.name)
				if (byName !== undefined && !usedEntryNames.has(byName.name)) {
					entry = byName
					usedEntryNames.add(byName.name)
				} else {
					// 2) 兜底：退回按下标配对（旧行为，保证不倒退）
					const item = items ? items[i] : null
					if (item && typeof item.webkitGetAsEntry === 'function') {
						try { entry = item.webkitGetAsEntry() } catch (err) { entry = null }
					}
				}
				if (entry !== null && entry !== void 0 && entry.isDirectory) {
					dirs += 1
					const collected = []
					try {
						// 用目录名做前缀：拖两个都含 index.md 的目录时不会互相覆盖。
						await flattenDirectory(entry, entry.name + '/', collected)
					} catch (err) { /* 枚举失败按空处理，不阻塞其它文件 */ }
					if (collected.length >= DIR_FLATTEN_LIMIT) truncated = true
					for (const c of collected) {
						// 平铺后的显示名带上相对路径，让用户知道它来自哪个子目录。
						fromDirs.push({ file: c.file, relPath: c.relPath })
					}
					continue
				}
				plain.push({ file, item: items ? items[i] : null })
			}
			return { files: plain, fromDirs, dirs, truncated }
		}


		// 拖放/粘贴文件共用核心。source：'drop' | 'paste'
		// 返回是否已接管事件（false = 纯图片拖放/粘贴，原样交给既有图片路径）
		async function handleFilesEvent(e, files, items, source) {
			const images = []
			const docs = [] // { path, localPath, name, isDir, file, relPath }
			// 先把目录递归展开成文件：桌面端拖文件夹时，浏览器只给一个目录句柄，
			// 里头的文件必须自己枚举，否则整个目录会被当成"不可处理"丢弃。
			const expanded = await expandDroppedItems(items, files)
			const flatFiles = expanded.files.map((x) => x.file).concat(expanded.fromDirs.map((x) => x.file))
			const relPathOf = new Map()
			for (const d of expanded.fromDirs) relPathOf.set(d.file, d.relPath)
			for (let i = 0; i < flatFiles.length; i++) {
				const file = flatFiles[i]
				// File.type 在**剪贴板截图**场景下通常为空（浏览器不填 MIME）。
				// 必须回退到 DataTransferItem.type，否则截图会被当成普通文档：
				// 既不走图片缩放，也不会建图片卡片——表现就是"粘贴的图没了"。
				// 这是 0.14.0 重写 handleFilesEvent 时丢失的一段逻辑。
				const origItem = expanded.files.find((x) => x.file === file)
				const itemType = origItem !== null && origItem !== undefined && origItem.item ? origItem.item.type : ''
				const effType = file.type || itemType || ''
				if (effType.indexOf('image/') === 0) {
					// file.type 为空时用 item.type 补全，生成带正确 MIME 的 File 副本，
					// 保证后续 downscaleImage / 缩略图 data URL 的 mime 正确。
					images.push(file.type ? file : new File([file], file.name || 'image.png', { type: effType }))
					continue
				}
				// 兜底：有些来源既没有 file.type 也没有 item.type，
				// 但文件名带图片扩展名（截图工具常直接给 .png）。按图片处理。
				const extName = String(file.name || '').toLowerCase()
				if (file.type === '' && /\.(png|jpe?g|gif|webp|bmp)$/.test(extName)) {
					const guess = extName.endsWith('.png') ? 'image/png'
						: extName.endsWith('.gif') ? 'image/gif'
						: extName.endsWith('.webp') ? 'image/webp'
						: extName.endsWith('.bmp') ? 'image/bmp' : 'image/jpeg'
					images.push(new File([file], file.name, { type: guess }))
					continue
				}
				// 桌面端优先取真实绝对路径：既用于显示，也用于零拷贝引用。
				// webUtils.getPathForFile 对剪贴板/合成 File 返回空，属正常情况。
				const hostPath = hostPathOf(file)
				const rel = relPathOf.get(file) || null
				const name = rel !== null ? rel : file.name
				docs.push({ path: null, localPath: hostPath, name, isDir: false, file, relPath: rel })
			}
			// 无输入桥（hero/blank 未就绪）：纯图片交原生图片路径保留行为；含文档则提示不可用
			if (bridge.shell === null) {
				if (docs.length === 0) return false
				e.preventDefault()
				e.stopImmediatePropagation()
				dismissDropOverlay()
				announce('输入框不可用')
				return true
			}
			// 有输入桥：接管全部（图片与文档统一落盘 → @路径 纯文本，方案 B 绕开 dsh image 能力检查）
			e.preventDefault()
			e.stopImmediatePropagation()
			dismissDropOverlay()
			// 目录展开被截断时说一声，避免用户以为文件丢了
			if (expanded.truncated) announce('目录文件过多，只展开前 ' + DIR_FLATTEN_LIMIT + ' 个')
			void runBatch(images, docs)
			return true
		}

		// 异步批处理：文档 + 图片统一落盘 → shell.insertReference chip（label=短文件名显示，clipboardText=@完整路径发送）。
		// 图片不走 dsh 草稿附件链路（方案 B：文本模型被 dsh 拒绝 image 附件），改与文档同链路：落盘 → chip 引用 → 附件条登记。
		// 目录拒绝；扩展名按配置校验（图片恒允许）。
		async function runBatch(images, docs) {
			const shell = bridge.shell
			if (typeof console !== 'undefined' && console.log) console.log('[dsh-file-attachment] runBatch start', { images: images.length, docs: docs.length, shell: shell === null ? 'null' : 'ok', mounted: bridge.mounted })
			if (shell === null || typeof shell.insertReference !== 'function') {
				announce(`输入框不可用 [mounted:${bridge.mounted} shell:${shell === null ? 'null' : 'ok'} addImg:${typeof bridge.addImages}]`)
				return
			}
			// **上传前主动问一次宿主：这些路径里哪些其实是目录。**
			//
			// 不能等"以后某次 /stat 顺带告诉我"——那可能永远等不到，
			// 于是目录还是会被当文件上传（0 字节孤儿 + .dfa-pending）。
			// /stat 是批量接口（一次 500 条），探测成本可忽略。
			try {
				const probe = []
				for (const it of (Array.isArray(docs) ? docs : [])) {
					if (typeof it.localPath === 'string' && it.localPath !== '') probe.push(it.localPath)
				}
				if (probe.length > 0) await probeDirs(probe)
			} catch (err) { /* 探测失败不阻塞上传，按原逻辑走 */ }
			const snap0 = readShellSnapshot(shell)
			const phase = snap0 ? snap0.phase : 'plain'
			if (phase !== 'plain' && phase !== 'command' && phase !== 'claimed') {
				announce('输入框正忙')
				return
			}
			// 汇总待上传项：目录已在 handleFilesEvent 展开成文件，这里一视同仁
			const items = []
			for (let i = 0; i < docs.length; i++) {
				const d = docs[i]
				items.push({ file: d.file, name: d.name, relPath: d.relPath || null, isImage: false, isDir: d.isDir, localPath: d.localPath || null })
			}
			for (let i = 0; i < images.length; i++) {
				const f = images[i]
				items.push({ file: f, name: f.name, isImage: true, isDir: false, localPath: hostPathOf(f) })
			}
			// 不再过滤任何类型：图片、文档、目录展开后的文件一律接受，
			// 由图标库按扩展名决定显示哪个图标（未知类型回退通用图标）。
			// 目录已在 handleFilesEvent 里递归展开成文件，这里不再需要拒绝分支。
			const pending = items.slice()
			let inserted = 0
			let failed = 0
			let duplicate = 0
			
			// ---- 三阶段并行上传 ----
			//
			// 阶段 A（并行）：批量 reserve 占位。占位是纯文件系统操作，彼此独立，
			//   串行做 N 次会让"第一个卡片出现"的时间随文件数线性增长。
			// 阶段 B（串行）：逐个插 chip。**必须串行**——每次插入都会改编辑器状态，
			//   并发插会互相踩 draftRev，导致 chip 丢失。但这一步是纯内存操作，很快。
			// 阶段 C（并行）：后台 fill 写内容。互相独立，并发数受限于浏览器连接池，
			//   这里用并发上限 FILL_CONCURRENCY 控制，避免一次性打爆宿主。
			const FILL_CONCURRENCY = 4
			
			// 阶段 A：先算好每项要不要占位、叫什么名，然后并行 reserve。
			const plans = []
			let skippedDirs = 0
			for (let i = 0; i < pending.length; i++) {
				const it = pending[i]
				const isImg = it.isImage === true
				const name = it.name
				const baseName = isImg ? name : relBaseName(name)
				// 拦掉"把文件夹当文件"的情形。
				//
				// 现场（2026-12-06 15:54）：Ctrl+C 复制三个文件夹再粘贴，
				// 其中两个被当成文件上传 → 建出 0 字节占位 + .dfa-pending 标记
				// → 内容永远写不进来 → 留下孤儿文件。
				//
				// 判定依据是**宿主已经 stat 过的事实**（knownDirs），
				// 不是靠扩展名或名字猜。宿主没确认过时放行（宁可放过也不误拦）。
				const probePath = typeof it.localPath === 'string' && it.localPath !== '' ? it.localPath : ''
				if (probePath !== '' && isKnownDir(probePath)) {
					skippedDirs += 1
					continue
				}
				const useZeroCopy = attachMode === 'zero-copy' && typeof it.localPath === 'string' && it.localPath !== ''
				// 去重（仅文档、仅零拷贝可直接判定）：原路径已在卡片里 → 跳过。
				if (!isImg && useZeroCopy && findAttachedByPath(it.localPath, bridge.sessionId) !== null) {
					duplicate += 1
					continue
				}
				plans.push({ it, isImg, name, baseName, useZeroCopy, savedPath: useZeroCopy ? it.localPath : null, error: null })
			}
			// 被拦下的目录要说一声，避免用户以为文件丢了
			if (skippedDirs > 0) announce('已跳过 ' + skippedDirs + ' 个文件夹（暂不支持整夹上传）')
			// 并行 reserve：只对需要占位的项发请求。
			const reserveJobs = []
			for (const plan of plans) {
				if (plan.useZeroCopy) continue
				reserveJobs.push((async () => {
					try {
						// 先读字节算指纹：宿主据「指纹+文件名」判断能否复用已有副本。
						// 这样"同名同内容"在上传阶段就合并，不会先建占位再靠 -1 后缀区分。
						let hash = ''
						try {
							const buf = await plan.it.file.arrayBuffer()
							hash = await sha256Hex(new Uint8Array(buf))
						} catch (err) {
							hash = '' // 算不出指纹就退化成不去重，功能不受影响
						}
						plan.hash = hash
						const reserved = await reserveFileOnHost(plan.baseName, bridge.sessionId, hash)
						if (typeof reserved.path !== 'string' || reserved.path === '') throw new Error('占位返回缺少 path')
						plan.savedPath = reserved.path
						// 命中去重索引时宿主直接返回已有路径（pending:false）—— 内容已在，不必再 fill。
						plan.alreadyFilled = reserved.deduped === true || reserved.pending === false
					} catch (err) {
						plan.error = err
					}
				})())
			}
			await Promise.all(reserveJobs)
			
			// 阶段 B：串行插 chip + 建卡片，并收集待 fill 的任务。
			const fillTasks = []
			for (const plan of plans) {
				const it = plan.it
				const isImg = plan.isImg
				const name = plan.name
				if (plan.error !== null) { failed += 1; continue }
				if (typeof plan.savedPath !== 'string' || plan.savedPath === '') { failed += 1; continue }
				const savedPath = plan.savedPath
				// 占位可能撞上已有卡片（同名同内容并发）→ 放弃这条。
				//
				// **绝不能在重复分支里 requestRelease。**（0.17.2 修的事故）
				// 命中 findAttachedByPath 说明这张卡片正在用这个路径；
				// 此时回收会把它真删掉，卡片和已发出的消息里的 @路径 立刻失效
				// （表现：聊天区显示「删除线 + 已失效」）。
				// 重复条目本身只是个"多余的计划"，没有任何文件属于它，
				// 直接丢弃计划即可 —— 那份占位文件归已有卡片所有。
				if (findAttachedByPath(savedPath, bridge.sessionId) !== null) {
					duplicate += 1
					continue
				}
				try {
					const m = formatMention(savedPath, false)
					const clipboardText = m !== undefined ? m : '@' + savedPath
					const snap = readShellSnapshot(shell)
					// 前导分隔空格：聊天记录 @引用 渲染要求 @ 前是行首或空白。
					if (snap !== void 0 && typeof snap.draft === 'string' && snap.draft !== ''
							&& !isSpace(snap.draft.charCodeAt(snap.draft.length - 1))) {
						const leadSpan = { draftRev: snap.draftRev, start: snap.draft.length, end: snap.draft.length }
						if (typeof shell.insertText === 'function') {
							try { shell.insertText(' ', leadSpan) } catch (err) { /* 忽略：补空格失败不阻塞插入 */ }
						} else if (typeof shell.setDraft === 'function') {
							try { shell.setDraft(snap.draft + ' ') } catch (err) { /* 忽略 */ }
						}
					}
					const snap2 = readShellSnapshot(shell)
					let span
					if (typeof shell.caretSpan === 'function') {
						try {
							const cs = shell.caretSpan()
							span = { draftRev: snap2.draftRev, start: cs.start, end: cs.end }
						} catch (err) {
							span = { draftRev: snap2.draftRev, start: snap2.draft.length, end: snap2.draft.length }
						}
					} else {
						span = { draftRev: snap2.draftRev, start: snap2.draft.length, end: snap2.draft.length }
					}
					const okInsert = shell.insertReference({ source: 'reference', ref: clipboardText, label: name, appearance: 'file', clipboardText: clipboardText }, span)
					if (!okInsert) {
						if (!plan.useZeroCopy) { try { requestRelease(savedPath, 'chip-insert-failed') } catch (err) { /* 忽略 */ } }
						failed += 1
						continue
					}
					inserted += 1
					const entryId = 'fa' + (++faSeq)
					// 上传中只发生在"内容还没写入"的占位；命中去重的路径内容已经在了。
					const uploading = !plan.useZeroCopy && plan.alreadyFilled !== true
					attachFile({
						id: entryId,
						name,
						path: savedPath,
						isImage: isImg,
						url: null,
						size: typeof it.file.size === 'number' ? it.file.size : 0,
						sessionId: bridge.sessionId,
						status: uploading ? 'uploading' : 'ready',
					})
					if (uploading) fillTasks.push({ entryId, plan, savedPath, isImg, name })
				} catch (err) {
					failed += 1
					if (!plan.useZeroCopy) { try { requestRelease(savedPath, 'chip-insert-error') } catch (e2) { /* 忽略 */ } }
					if (typeof console !== 'undefined' && console.error) console.error('[dsh-file-attachment] insert failed', name, err)
				}
			}
			
			// 阶段 C：并行 fill。并发上限 FILL_CONCURRENCY，避免同时打开过多请求。
			async function runFillTask(task) {
				const { entryId, plan, savedPath, isImg, name } = task
					const it = plan.it
				const fillOnce = async () => {
					setEntryStatus(entryId, 'uploading')
					try {
						let bytes = null
						let thumbB64 = null
						let mime = it.file && it.file.type ? it.file.type : 'application/octet-stream'
						if (isImg) {
							const sized = await downscaleImage(it.file, MAX_DIM)
							const data = sized.data
							if (data === null || typeof data.size !== 'number' || data.size === 0) throw new Error('文件为空')
							if (data.size > MAX_BYTES) throw new Error('文件超过上限')
							const buf = await data.arrayBuffer()
							bytes = new Uint8Array(buf)
							thumbB64 = bytesToBase64(bytes)
							mime = data.type && data.type !== '' ? data.type : mime
						} else {
							if (it.file === null || typeof it.file.size !== 'number' || it.file.size === 0) throw new Error('文件为空')
							if (it.file.size > MAX_BYTES) throw new Error('文件超过上限')
							const buf = await it.file.arrayBuffer()
							bytes = new Uint8Array(buf)
						}
						const res = await fillFileOnHost(savedPath, bytesToBase64(bytes), bridge.sessionId)
						if (res && (res.missing === true || res.cancelled === true)) {
							// 占位已被回收（用户叉掉卡片 / 删掉 chip），或写入期间用户刚放弃它。
							// 两种都表示"这条不要了"→ 摘卡、不重试、不留孤儿。
							detachFile(entryId)
							retryHandlers.delete(entryId)
							return
						}
						setEntryStatus(entryId, 'ready', {
							size: typeof res.size === 'number' && res.size > 0 ? res.size : (bytes ? bytes.length : 0),
							url: isImg && thumbB64 !== null ? ('data:' + mime + ';base64,' + thumbB64) : null,
						})
						retryHandlers.delete(entryId)
					} catch (err) {
						setEntryStatus(entryId, 'failed', { error: err && err.message ? err.message : String(err) })
						retryHandlers.set(entryId, fillOnce)
						if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] fill failed', name, err)
					}
				}
				await fillOnce()
			}
			// 分批并发执行，每批最多 FILL_CONCURRENCY 个。
			void (async () => {
				for (let i = 0; i < fillTasks.length; i += FILL_CONCURRENCY) {
					await Promise.all(fillTasks.slice(i, i + FILL_CONCURRENCY).map((t) => runFillTask(t)))
				}
			})()
			// 成功路径**一律不弹提示**：卡片出现在附件条上就是最好的确认，
			// 再弹一个 toast 只是噪音（尤其拖入多个文件时会连成一串）。
			// 只有「用户以为做成了、实际没做成」才需要说话：纯重复、纯失败。
			if (inserted === 0) {
				if (duplicate > 0 && failed === 0) { announce('已在附件条里'); return }
				announce('文件处理失败')
				return
			}
			// 部分成功：说清楚哪些没进来，但别把"已插入 N 个"这种废话再念一遍。
			if (failed > 0) announce(failed + ' 个文件未能添加')
			else if (duplicate > 0) announce(duplicate + ' 个已在附件条里')
		}

		// document 级 drop（capture）：保证先于图片路径的 document 级 bubble 监听器执行
		function onDrop(e) {
			// 投下即收起遮罩（无论后续是否成功处理）。
			endDragMask()
			const dt = e.dataTransfer
			if (!dt || !hasFiles(dt)) return
			const files = Array.prototype.slice.call(dt.files)
			if (files.length === 0) return
			void handleFilesEvent(e, files, dt.items, 'drop')
		}

		/**
		 * capture 阶段拦截"上传中按回车发送"。
		 *
		 * 为什么需要单独拦键盘：给发送按钮加 pointer-events:none 只挡住鼠标，
		 * 回车走的是输入机的键盘提交，完全不经过那个按钮。用户实测"按钮在转圈
		 * 但回车照样发出去"就是这个原因。
		 *
		 * 只拦 Enter / NumpadEnter 且**不带修饰键**（Shift+Enter 是换行，
		 * Ctrl/Cmd+Enter 等组合留给用户自己决定，不干预）。
		 * 且只在 composer 输入区里生效，不影响页面其它地方的输入。
		 *
		 * @param {KeyboardEvent} e
		 */
		function onKeyDownCap(e) {
			if (e === null || e === void 0) return
			if (e.key !== 'Enter' && e.key !== 'NumpadEnter') return
			if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return
			if (e.isComposing === true) return // 中文输入法选词时的回车不是提交
			if (countUploading() === 0) return
			// 只在 composer 卡片内的输入目标上拦截
			const t = e.target
			if (t === null || t === void 0 || typeof t.closest !== 'function') return
			let inComposer = null
			try { inComposer = t.closest('[data-composer-card]') } catch (err) { inComposer = null }
			if (inComposer === null) return
			e.preventDefault()
			e.stopImmediatePropagation()
			announce('还有附件在上传，请稍候再发送')
		}

		// document 级 paste（capture）：仅当粘贴目标就是 composer 输入表面时接管文件；
		// 纯文本（含目录路径字符串）完全原生，不改写。
		function onPaste(e) {
			const t = e.target
			const ta = findComposerInput()
			if (ta === null || (t !== ta && !(ta.contains && ta.contains(t)))) return
			const cd = e.clipboardData
			if (cd === null || cd === void 0) return
			const files = Array.prototype.slice.call(cd.files)
			if (files.length > 0) {
				void handleFilesEvent(e, files, cd.items, 'paste')
				return
			}
			// 大段纯文本：超过阈值转成"文本卡片"，避免直接把几千行灌进输入框。
			// 小段文本不干预，保持原生粘贴行为。
			const text = typeof cd.getData === 'function' ? cd.getData('text/plain') : ''
			if (typeof text !== 'string' || text.length < pasteTextThreshold) return
			e.preventDefault()
			e.stopImmediatePropagation()
			void attachTextCard(text)
		}
		/**
		 * 把一大段剪贴板文本挂成卡片。
		 *
		 * **它不是特殊物种：就是一次普通的 .txt 文件附着。**
		 * 做成卡片而不是直接贴进输入框，唯一目的是不让 18KB 正文灌进输入框干扰打字
		 * ——不是"暂存备忘"，更不是"等你决定要不要用"。
		 *
		 * 因此它和拖入文件的链路完全一致：
		 *   落盘 → 插 @path chip → 附件条登记卡片
		 * 于是发送检测（occurrences 由有→无）、删 chip 同步、去重、回收
		 * 全部复用同一套逻辑，不需要任何 `kind === 'text'` 分支。
		 *
		 * 落盘失败时不建卡片，改为把正文以代码块**追加到输入框末尾**，
		 * 保证内容不丢（用户仍可正常编辑与发送）。
		 *
		 * @param {string} text 剪贴板纯文本
		 */
		async function attachTextCard(text) {
			// 名字优先取正文首行/首句（见 src/00-text-name.js），提不出才回退时间戳。
			const name = textCardName(text)
			const sid = bridge.sessionId
			const shell = bridge.shell
			// 落盘：路径是卡片存在的凭据，也是插 chip / 回收的依据。
			let saved = null
			try {
				const bytes = new TextEncoder().encode(text)
				if (bytes.length > MAX_BYTES) throw new Error('size')
				saved = await saveFileToHost(name, bytesToBase64(bytes), sid)
			} catch (err) {
				if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] text card save failed', err)
				saved = null
			}
			// 落盘失败 → 降级：正文以代码块追加到输入框末尾，不建卡片。
			// 此时等价于"原生粘贴"，内容不丢，也不会产生无人引用的孤儿文件。
			if (saved === null || typeof saved.path !== 'string' || saved.path === '') {
				appendTextBlockToDraft(text)
				return
			}
			const path = saved.path
			const size = typeof saved.size === 'number' && saved.size > 0 ? saved.size : text.length
			// 同一路径已在附件条里 → 不重复建卡（拷贝模式下宿主会按内容去重返回同一路径）。
			if (findAttachedByPath(path, sid) !== null) {
				announce('这段文本已经在附件条里了')
				return
			}
			if (shell === null || typeof shell.insertReference !== 'function') {
				announce('输入框不可用')
				return
			}
			// 与 runBatch 插 chip 的流程保持一致：先补分隔空格，再按 caretSpan 插入。
			const m = formatMention(path, false)
			const clipboardText = m !== undefined ? m : '@' + path
			const snap = readShellSnapshot(shell)
			if (snap !== void 0 && typeof snap.draft === 'string' && snap.draft !== ''
				&& !isSpace(snap.draft.charCodeAt(snap.draft.length - 1))) {
				const leadSpan = { draftRev: snap.draftRev, start: snap.draft.length, end: snap.draft.length }
				if (typeof shell.insertText === 'function') {
					try { shell.insertText(' ', leadSpan) } catch (err) { /* 忽略：补空格失败不阻塞插入 */ }
				}
			}
			const snap2 = readShellSnapshot(shell)
			let span
			if (typeof shell.caretSpan === 'function') {
				try {
					const cs = shell.caretSpan()
					span = { draftRev: snap2.draftRev, start: cs.start, end: cs.end }
				} catch (err) {
					span = { draftRev: snap2.draftRev, start: snap2.draft.length, end: snap2.draft.length }
				}
			} else {
				span = { draftRev: snap2.draftRev, start: snap2.draft.length, end: snap2.draft.length }
			}
			const ok = shell.insertReference({ source: 'reference', ref: clipboardText, label: name, appearance: 'file', clipboardText }, span)
			if (!ok) {
				// chip 没插进去 → 这张卡片就没有引用，留着会变成孤儿。
				// 撤回副本，并把正文降级写进输入框末尾，内容不丢。
				try { requestRelease(path, 'text-card-insert-failed') } catch (err) { /* 忽略 */ }
				appendTextBlockToDraft(text)
				return
			}
			// 成功不提示：卡片本身就是反馈。
			attachFile({
				id: 'fa' + (++faSeq),
				name,
				path,
				kind: 'text',
				text,
				isImage: false,
				url: null,
				size,
				sessionId: sid,
			})
		}
		/**
		 * 把正文以代码块追加到输入框末尾（落盘失败 / 插 chip 失败时的降级路径）。
		 *
		 * 为什么不直接 setDraft：那会把草稿里已有的 @引用 chip 全部拍平成纯文本
		 * （HANDOFF §6.3）。这里同样走 insertText + caretSpan。
		 *
		 * @param {string} text 正文
		 */
		function appendTextBlockToDraft(text) {
			const shell = bridge.shell
			if (shell === null) { announce('输入框不可用，文本未能插入'); return }
			const snap = readShellSnapshot(shell)
			const phase = snap === void 0 || snap === null ? 'plain' : snap.phase
			if (phase !== 'plain' && phase !== 'command' && phase !== 'claimed') { announce('输入框正忙，文本未能插入'); return }
			const cur = snap && typeof snap.draft === 'string' ? snap.draft : ''
			// 空一行再拼：正文是独立的一段，紧贴上文会让两段逻辑黏在一起，
			// 用户读着断裂，模型解析也容易误判归属。
			const lead = cur === '' ? '' : (cur.endsWith('\n\n') ? '' : (cur.endsWith('\n') ? '\n' : '\n\n'))
			const payload = lead + '```\n' + text + '\n```'
			try {
				if (typeof shell.insertText === 'function') {
					let span
					if (typeof shell.caretSpan === 'function') {
						const cs = shell.caretSpan()
						span = { draftRev: snap.draftRev, start: cs.start, end: cs.end }
					} else {
						span = { draftRev: snap.draftRev, start: snap.draft.length, end: snap.draft.length }
					}
					if (shell.insertText(payload, span) === false) { announce('文本未能插入输入框'); return }
				} else if (typeof shell.setDraft === 'function') {
					shell.setDraft(cur + payload)
				} else {
					announce('输入框不可用，文本未能插入')
					return
				}
			} catch (err) {
				announce('文本未能插入输入框')
				return
			}
			announce('文本已以代码块形式插入输入框')
		}

		// shell.overlay 槽：frame-wide 浮动层（官方定位：badge / toast / status pill）。
		// 通知在此渲染为底部浮动 toast，自动消失、点击穿透、不破坏布局。
		function FaToast(props) {
			const state = react.useState(null)
			const text = state[0]
			const setText = state[1]
			react.useEffect(() => {
				if (bridge.noticeText !== null) setText(bridge.noticeText)
				bridge.noticeSub = setText
				if (typeof console !== 'undefined' && console.log) console.log('[dsh-file-attachment] FaToast mounted')
				return () => { if (bridge.noticeSub === setText) bridge.noticeSub = null }
			})
			if (text === null || text === '') return null
			return react.createElement('div', {
				style: {
					position: 'fixed',
					bottom: '24px',
					left: '50%',
					transform: 'translateX(-50%)',
					zIndex: 2000,
					maxWidth: 'min(640px, calc(100vw - 48px))',
					background: 'rgba(20, 24, 35, 0.92)',
					color: '#f2f4f8',
					padding: '10px 16px',
					borderRadius: '10px',
					fontSize: '13px',
					lineHeight: '1.5',
					boxShadow: '0 6px 24px rgba(0, 0, 0, 0.28)',
					pointerEvents: 'none',
				},
			}, text)
		}

		// input.dock 槽：比 composer.dock 更早且不受 hero（首轮空白无底部栏）限制，
		// 仅同步桥（actions/input/sessionId/conversation），不渲染可见文本。
		// ---- 发送前把相对 @路径 接力补成绝对路径（0.29.0 用户要求）----
		//
		// 为什么需要它：官方 @ 补全插入的是**工作区相对路径**（src/a.txt），
		// 而官方 file 引用的 codec 是恒等映射：
		//     codec: { clipboardText: (ref) => ref, serialize: (ref) => Promise.resolve(ref) }
		// 也就是说模型收到的消息正文里就是 @src/a.txt —— 模型不知道工作区根，
		// 只能先猜再试，实测反复试探、耗掉大量上下文。
		//
		// **不动官方的插入，只在交付前接力。** 所有发送路径最终都汇聚到
		// shell.deps.defaultSink(text, ...) 这一个函数（官方源码里 commitSend
		// 的 3 条分支全部走它），因此这里改写是唯一的、也是最小的介入点：
		// 草稿、chip、界面、撤销全部不受影响。
		//
		// 只改**看起来像工作区相对路径**的 token：
		//   绝对路径（C:/…、//unc、/posix）→ 原样
		//   会话引用（@[x](dsh-session:…)）→ 原样
		//   带协议的 URL                  → 原样
		//   越界（../）或解析失败          → 原样（宁可不动，也不能编错路径）
		const ABSOLUTE_SINK_KEY = '__dfaAbsSinkInstalled'
		function rewriteRefsToAbsolute(text, sid) {
			if (typeof text !== 'string' || text === '') return text
			if (text.indexOf('@') < 0) return text
			const root = currentWorkspaceRoot(sid)
			if (typeof root !== 'string' || root === '') return text
			let tokens
			try { tokens = scanRefTokens(text) } catch (err) { return text }
			if (!Array.isArray(tokens) || tokens.length === 0) return text
			let out = ''
			let cursor = 0
			let changed = false
			for (const tk of tokens) {
				if (tk === null || typeof tk !== 'object') continue
				if (tk.kind === 'session') continue
				if (typeof tk.path !== 'string' || tk.path === '') continue
				// 已是绝对路径 / URL → 跳过
				if (/^[A-Za-z]:[\\/]/.test(tk.path) || tk.path.startsWith('//') || tk.path.charAt(0) === '/') continue
				if (/^[a-z][a-z0-9+.-]*:/i.test(tk.path)) continue
				const abs = absolutePath(tk.path, root)
				// absolutePath 解析不出来时原样返回：与输入相同就不算改动
				if (typeof abs !== 'string' || abs === '' || abs === canonicalPath(tk.path)) continue
				const mention = formatMention(abs, tk.kind === 'folder')
				if (mention === undefined) continue
				out += text.slice(cursor, tk.start) + mention
				cursor = tk.end
				changed = true
			}
			if (!changed) return text
			out += text.slice(cursor)
			return out
		}
		/**
		 * 给一个 shell 实例装上 defaultSink 包装。
		 *
		 * 幂等：同一个 shell 只装一次（标记在 shell.deps 上）。
		 * 失败静默：任何异常都退回原始 sink，绝不因为改写路径让消息发不出去。
		 */
		function installAbsoluteSink(shell, sid) {
			try {
				const deps = shell !== null && shell !== void 0 ? shell.deps : void 0
				if (deps === null || deps === void 0 || typeof deps.defaultSink !== 'function') return
				if (deps[ABSOLUTE_SINK_KEY] === true) return
				const original = deps.defaultSink
				deps[ABSOLUTE_SINK_KEY] = true
				deps.defaultSink = function patchedDefaultSink(text, attachmentIds, mode, signal) {
					let next = text
					try { next = rewriteRefsToAbsolute(text, sid) } catch (err) { next = text }
					return original.call(this, next, attachmentIds, mode, signal)
				}
			} catch (err) { /* 忽略：装不上就维持官方行为 */ }
		}

		function FaBridge(props) {
			const sessionId = props.sessionId !== void 0 ? props.sessionId : ''
			// inject 只传 sessionId（string 可靠）；shell/addImages 由本组件经 ctxRef 自行计算（dsh slot 对 inject 返回的 object/function 会丢失）
			let shell = null
			let addImages = null
			try {
				const ctx = ctxRef
				if (ctx !== null && sessionId !== '') {
					const conversation = ctx.get('conversation')
					const actx = ctx.sessions.scope(sessionId)
					if (conversation !== void 0 && actx !== void 0) {
						shell = conversation.input.for(actx)
						if (shell !== null) {
							// 不再注册 dsh 原生附件（createDrafts + addAttachments 会导致原生附件条重复显示）
							// 插件已接管图片落盘 + chip 引用 + 自定义附件条（FaAttachments）
							addImages = (files) => { return null }
						}
					}
				}
			} catch (err) { shell = null; addImages = null }
			const input = readShellSnapshot(shell)
			react.useEffect(() => {


				bridge.shell = shell
					// 发送前把相对 @路径 补成绝对（接力，不改官方插入）
					installAbsoluteSink(shell, sessionId)
				bridge.addImages = addImages
				bridge.input = input
				bridge.sessionId = sessionId
				bridge.mounted = true
				return () => {
					bridge.shell = null
					bridge.addImages = null
					bridge.input = undefined
					bridge.sessionId = ''
					bridge.mounted = false
				}
			})
			return null
		}
