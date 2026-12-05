// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 聊天区用户消息渲染器（shadow conversation.chat.node keyed 'user'）----
		// 需求：图片在聊天区也要预览（缩略图 + 点击放大）；文件自始至终不需要预览（保持 chip）。
		// 方案 B 下用户消息以 @绝对路径 文本形式落库（无原生附件块），故核心是扫描 text 块内的
		// @路径：图片路径 → /api/file?path= 缩略图（宿主既有文件服务路由，同 AssistantMarkdown
		// localPathMediaUrl 机制）；文件路径 → 复刻 dsh projectUserText 的 refChip 样式（无预览）。
		// 原生 image/file 附件块（多模态模型场景）→ 尽力渲染（renderMessageImages / 文件卡片）。
		// 本插件自包含（无法 import dsh 包），全部 react.createElement + 内联样式复刻。

		// 图片扩展名集合（与 host IMAGE_EXT 一致：png/jpg/jpeg/gif/webp/bmp）
		const IMAGE_EXT_SET = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])
		function isImagePath(p) {
			if (typeof p !== 'string' || p === '') return false
			const dot = p.lastIndexOf('.')
			if (dot <= 0) return false
			return IMAGE_EXT_SET.has(p.slice(dot + 1).toLowerCase())
		}
		// 复刻 dsh fileSizeText：字节数 → 人类可读
		function fileSizeText(bytes) {
			if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return ''
			if (bytes < 1024) return bytes + ' B'
			if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(/\.0$/u, '') + ' KB'
			if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/u, '') + ' MB'
			return (bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/u, '') + ' GB'
		}
		// 复刻 dsh contentParts：用户消息 content（块数组）拆 text/attachments/rest
		function contentParts(content) {
			const texts = []
			const attachments = []
			const rest = []
			if (!Array.isArray(content)) {
				return { text: (typeof content === 'string' ? content : ''), attachments, rest }
			}
			for (const block of content) {
				const b = (block !== null && typeof block === 'object') ? block : null
				if (b !== null && b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
				else if (b !== null && b.type === 'image' && b.attachment !== void 0) attachments.push({ type: 'image', image: b.attachment })
				else if (b !== null && b.type === 'file' && b.attachment !== void 0) attachments.push({ type: 'file', file: b.attachment })
				else if (b !== null) rest.push(block)
			}
			return { text: texts.join(''), attachments, rest }
		}
		// 复刻 dsh projectUserText 的 @路径 正则（含引号形式），扫描 text 中的引用 token。
		// 返回 [{ start, end, raw, path }]：raw=完整 token（含@），path=去 @ 与前导引号后的路径。
		function scanRefTokens(text) {
			const out = []
			if (typeof text !== 'string' || text === '') return out
			const re = /(^|\s)(\/[\w-]+(?=\s|$)|@"[^"\n]+"|@[^\s]+)/gu
			let m = null
			while ((m = re.exec(text)) !== null) {
				const tokenStart = m.index + (m[1] || '').length
				const raw = m[2]
				if (typeof raw !== 'string' || raw.charAt(0) !== '@') continue // /name 是 skill/command，保持文本
				let path = raw.slice(1)
				if (path.charAt(0) === '"' && path.length > 1 && path.charAt(path.length - 1) === '"') path = path.slice(1, -1)
				out.push({ start: tokenStart, end: tokenStart + raw.length, raw, path })
			}
			return out
		}
		// 复刻 dsh IconBrowseOutline16 的 SVG path（16×16 viewBox，文件浏览图标，currentColor）
		function fileBrowseGlyph(size) {
			return react.createElement('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': true, style: { display: 'block' } },
				react.createElement('path', { d: 'M11.2426 4.80473V6.10551H4.75819V4.80473H11.2426Z', fill: 'currentColor' }),
				react.createElement('path', { d: 'M9.40858 7.84478V9.14557H4.75819V7.84478H9.40858Z', fill: 'currentColor' }),
				react.createElement('path', {
					d: 'M9.23438 0.546389C10.1941 0.546389 10.9683 0.544914 11.5859 0.611819C12.2161 0.680096 12.7634 0.825745 13.2393 1.17139C13.5172 1.3733 13.7619 1.61812 13.9639 1.896C14.3096 2.37183 14.4551 2.91922 14.5234 3.54932C14.5903 4.16686 14.5889 4.94133 14.5889 5.90088V10.0981C14.5889 11.0576 14.5903 11.8321 14.5234 12.4497C14.4552 13.0798 14.3094 13.6272 13.9639 14.103C13.7619 14.381 13.5172 14.6257 13.2393 14.8276C12.7633 15.1734 12.2163 15.3189 11.5859 15.3872C10.9683 15.4541 10.1942 15.4536 9.23438 15.4536H6.76563C5.80591 15.4536 5.03168 15.4541 4.41407 15.3872C3.78385 15.3189 3.23665 15.1734 2.76074 14.8276C2.48291 14.6257 2.23802 14.3809 2.03614 14.103C1.69066 13.6272 1.54483 13.0798 1.47657 12.4497C1.40973 11.8321 1.41114 11.0576 1.41114 10.0981V5.90088C1.41113 4.94132 1.40966 4.16686 1.47657 3.54932C1.54488 2.91921 1.69042 2.37184 2.03614 1.896C2.2381 1.61807 2.4828 1.37333 2.76074 1.17139C3.23665 0.825682 3.78386 0.680109 4.41407 0.611819C5.03168 0.544905 5.80591 0.546389 6.76563 0.546389H9.23438ZM6.76563 1.896C5.77586 1.896 5.0876 1.89738 4.55957 1.95459C4.0443 2.01043 3.76214 2.11349 3.55469 2.26416C3.39135 2.38284 3.24761 2.52662 3.12891 2.68994C2.97821 2.89736 2.8752 3.17967 2.81934 3.69483C2.76214 4.22279 2.76075 4.91131 2.76074 5.90088V10.0981C2.76074 11.0876 2.76221 11.7762 2.81934 12.3042C2.87516 12.8194 2.97829 13.1026 3.12891 13.3101C3.24754 13.4733 3.39147 13.6172 3.55469 13.7358C3.76213 13.8865 4.04438 13.9896 4.55957 14.0454C5.0876 14.1026 5.77586 14.103 6.76563 14.103H9.23438C10.2242 14.103 10.9124 14.1026 11.4404 14.0454C11.9556 13.9896 12.2379 13.8865 12.4453 13.7358C12.6086 13.6172 12.7525 13.4733 12.8711 13.3101C13.0217 13.1026 13.1248 12.8195 13.1807 12.3042C13.2378 11.7762 13.2393 11.0876 13.2393 10.0981V5.90088C13.2393 4.91131 13.2379 4.22279 13.1807 3.69483C13.1248 3.17969 13.0218 2.89736 12.8711 2.68994C12.7524 2.52667 12.6086 2.38281 12.4453 2.26416C12.2379 2.11355 11.9556 2.01041 11.4404 1.95459C10.9124 1.8974 10.2241 1.896 9.23438 1.896H6.76563Z', fill: 'currentColor' }),
			)
		}
		// 聊天区 @文件路径 → refChip（复刻 dsh css.refChip：inline + 主题色 + 图标 + 末段名；无预览）
		// 路径分隔符须同时认 / 与 \：插件发出的引用是 Windows 绝对路径（反斜杠），
		// 只按 / 切分会切不开，整条长路径被当作文件名显示（即"蓝色字段变成超长字段"）。
		function refBasename(p) {
			const str = String(p === null || p === void 0 ? '' : p)
			const sep = Math.max(str.lastIndexOf('/'), str.lastIndexOf('\\'))
			return sep >= 0 && sep < str.length - 1 ? str.slice(sep + 1) : str
		}
		// ---- 引用失效标记（F） ----
		//
		// 零拷贝引用的是用户自己的原文件；那个文件被移动、改名或删除后，
		// 聊天记录里的 @路径 仍然存在但打不开。以前完全没有提示，用户点开
		// （或模型 read 失败）才发现。
		//
		// 做法：把渲染过的引用路径收集起来，批量问宿主「还在不在」，
		// 不存在的路径记进 missingRefs，下次渲染时把 chip 标灰 + 加删除线 + 改 title。
		//
		// **缓存必须会过期。**（0.19.0 的事故）
		// 曾经的实现用 probedRefs 永久记住"探过了"，于是：
		//   用户上一轮上传的文件被删 → 探测结果 cached 为 missing
		//   → 用户重新上传同名文件（路径完全相同）→ chip 仍显示"已失效"
		// 文件明明就在磁盘上，界面却骗人，比不显示更糟。
		//
		// 现在分两级：
		//   存在的路径  → PROBE_OK_TTL 内不再重复问（省请求）
		//   失效的路径  → PROBE_MISS_TTL 后自动重验（让恢复变得可见）
		const missingRefs = new Map() // path -> 首次发现失效的时间戳
		const probedAt = new Map()    // path -> 上次探测的时间戳（存在或不存在都记）

		// 聊天区**渲染过的引用路径**集合。
		//
		// 这是"这条附件是否真的发出去了"的唯一可靠证据：
		// 消息发出后才会被渲染，渲染时才会登记到这里。
		// 草稿里手动删光 chip 不会产生新消息，因而这些路径永远不会出现在这里。
		//
		// 用途见 08-icons.js 的 pendingSweep：草稿清空后延迟确认，
		// 只有**没进过聊天区**的条目才回收，从而在不误删发送文件的前提下
		// 也能清理"全选删除"留下的孤儿。
		const sentPaths = new Set()
		/** 登记一个已在聊天区渲染过的引用路径。 */
		function markSentPath(p) {
			if (typeof p === 'string' && p !== '') sentPaths.add(p)
		}
		const PROBE_OK_TTL = 60 * 1000        // 存在的：1 分钟内不重复问
		const PROBE_MISS_TTL = 5 * 1000       // 失效的：5 秒后重验（可能是刚补回来的）
		let statInFlight = false
		const statSubscribers = new Set() // 失效集合变化时触发重渲染

		/** 通知所有订阅者：失效集合变了。 */
		function emitMissingChange() {
			for (const fn of statSubscribers) { try { fn() } catch (err) { /* 忽略 */ } }
		}
		/**
		 * 批量探测引用是否存在。
		 * @param {string[]} paths 绝对路径
		 */
		function probeMissingRefs(paths) {
			if (statInFlight) return
			const now = Date.now()
			const fresh = []
			for (const p of paths) {
				if (typeof p !== 'string' || p === '') continue
				const last = probedAt.get(p)
				if (last !== void 0) {
					// 失效的要频繁重验，存在的可以久一点。
					const ttl = missingRefs.has(p) ? PROBE_MISS_TTL : PROBE_OK_TTL
					if (now - last < ttl) continue
				}
				probedAt.set(p, now)
				fresh.push(p)
			}
			if (fresh.length === 0) return
			statInFlight = true
			void fetch('/dsh-file-attachment/stat', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ paths: fresh.slice(0, 500) }),
			}).then((r) => r.json()).then((env) => {
				const v = env && env.ok === true ? env.value : null
				if (v === null || !Array.isArray(v.missing)) return
				let changed = false
				for (const p of v.missing) {
					if (!missingRefs.has(p)) { missingRefs.set(p, Date.now()); changed = true }
				}
				// 之前判失效但后来又出现了（用户放回去了 / 重新上传了同名文件）→ 撤销标记
				for (const p of (Array.isArray(v.present) ? v.present : [])) {
					if (missingRefs.delete(p)) changed = true
				}
				if (changed) emitMissingChange()
			}).catch((err) => { /* 探测失败就当全部存在，不打扰用户 */ })
				.finally(() => { statInFlight = false })
		}

		/**
		 * 渲染一个文件的 @引用 chip（聊天区已发出的消息里）。
		 *
		 * 交互：
		 *   - 单击 → 用系统默认程序打开该文件
		 *   - Ctrl/⌘ + 单击 → 在文件管理器中显示（定位到该文件）
		 *   - 文件夹 → 单击直接在文件管理器打开
		 *   - 已失效 → 点击无害提示，不尝试打开
		 *
		 * 之前 chip 是纯展示（不可点），用户只能复制路径自己去打开，
		 * 这对"发完之后想再看一眼"的场景很不友好。
		 *
		 * @param {string} raw 原始 token（含 @）
		 * @param {string} path 绝对路径
		 */
		function renderRefChip(raw, path) {
			const name = refBasename(path)
			const isFolder = raw.charAt(raw.length - 1) === '/' || path.charAt(path.length - 1) === '/'
			const missing = !isFolder && missingRefs.has(path)
			const onClick = (ev) => {
				if (ev !== null && ev !== void 0 && typeof ev.stopPropagation === 'function') ev.stopPropagation()
				if (missing) {
					announce('这个文件已不存在：' + path)
					return
				}
				const reveal = ev !== null && ev !== void 0 && (ev.ctrlKey === true || ev.metaKey === true)
				void openPathInSystem(path, isFolder || reveal ? 'reveal' : 'open')
			}
			const tip = missing
				? raw + '\n（文件已不存在）'
				: raw + (isFolder ? '\n点击在文件管理器中打开' : '\n点击用默认程序打开 · Ctrl+点击在文件夹中显示')
			return react.createElement('span', {
				title: tip,
				onClick,
				// 让 chip 出现在 Tab 焦点序列里，键盘也能触发
				role: 'button',
				tabIndex: 0,
				onKeyDown: (ev) => {
					if (ev && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); onClick(ev) }
				},
				// 长文件名不撑破气泡：限制最大宽度并省略中间，hover 时 title 显示完整路径。
				style: {
					display: 'inline-flex', alignItems: 'center', verticalAlign: 'baseline',
					maxWidth: '240px', margin: '0 2px',
					// 失效引用标灰 + 删除线：一眼看出这条链接已经断了，
					// 而不是等点开/模型读取失败才发现。
					color: missing ? 'var(--dsw-alias-label-tertiary, #8a8f98)' : 'var(--dsw-alias-state-business-primary)',
					textDecoration: missing ? 'line-through' : 'none',
					fontWeight: missing ? 400 : 500,
					opacity: missing ? 0.75 : 1,
					cursor: missing ? 'not-allowed' : 'pointer',
				},
			},
				react.createElement('span', { style: { display: 'inline-block', width: '1em', height: '1em', marginRight: '4px', flex: 'none', verticalAlign: '-0.125em', color: 'inherit' } },
					fileBrowseGlyph(16)),
				react.createElement('span', {
					style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
				}, name + (isFolder ? '/' : '')),
				missing ? react.createElement('span', {
					style: { marginLeft: '4px', fontSize: '11px', flex: 'none', fontStyle: 'italic' },
				}, '已失效') : null,
			)
		}

		// 图片放大预览（Lightbox）：模块级状态，FaUserMessage 缩略图点击打开，FaLightbox 渲染
		let lightboxSrc = null
		let lightboxName = ''
		let lightboxListener = null
		function openLightbox(src, name) {
			lightboxSrc = src
			lightboxName = name || ''
			if (lightboxListener !== null) lightboxListener()
		}
		function FaLightbox() {
			const [, force] = react.useState(0)
			react.useEffect(() => {
				lightboxListener = () => force(n => n + 1)
				return () => { if (lightboxListener !== null) lightboxListener = null }
			}, [])
			const src = lightboxSrc
			if (src === null || src === '') return null
			const close = () => { openLightbox(null, '') }
			return react.createElement('div', {
				onClick: close,
				style: {
					position: 'fixed', inset: '0', zIndex: 3000,
					background: 'rgba(0,0,0,0.74)', display: 'flex', alignItems: 'center', justifyContent: 'center',
					cursor: 'zoom-out',
				},
			},
				react.createElement('img', { src, alt: lightboxName, style: { maxWidth: '90vw', maxHeight: '90vh', borderRadius: '8px', boxShadow: '0 8px 40px rgba(0,0,0,0.5)' } }),
				react.createElement('span', {
					onClick: (e) => { e.stopPropagation(); close() },
					title: '关闭',
					style: { position: 'absolute', top: '18px', right: '24px', color: '#fff', fontSize: '30px', cursor: 'pointer', lineHeight: '1', userSelect: 'none' },
				}, '×'),
			)
		}
		// ---- 在系统中打开文件（已发出的 chip 可点击）----
		//
		// 走 dsh 官方的远程能力（与 @deepseek-ai/dsh-client-ui-open-in-app 同一套）。
		//
		// **踩过的坑（0.22.0）**：一开始以为 API 是 `ctx.remote.path.open(...)`，
		// 结果运行时提示"remote.path 不可用"——remote 服务里根本没有 path 命名空间。
		// 真正的调用面在 **session 作用域**：
		//     ctx.remote.session.openWorkspacePath({ path, action })   → { ok }
		//     ctx.remote.session.canOpenWorkspacePath()                → { ok, value }
		// 且 inject 里必须同时声明 "remote" 与 "remote.session"。
		//
		// 为什么不用 /api/file：那条路由是给 <img> 预览用的，
		// 直接把路径塞进 window.open 只会让浏览器下载或显示乱码。
		//
		// 降级链：
		//   1. openWorkspacePath({ path })            → 系统默认程序打开
		//   2. 失败时 openWorkspacePath({ path, action: 'reveal' }) → 文件管理器中定位
		//   3. 都失败 → toast 明确提示（不静默吞掉）

		/** 保存 apply 时拿到的 ctx，供打开文件用。 */
		let chatCtxRef = null

		/**
		 * 用系统默认程序打开一个绝对路径。
		 * @param {string} p 绝对路径
		 * @param {'open'|'reveal'} action 打开 / 在文件管理器中显示
		 * @returns {Promise<boolean>} 是否成功
		 */
		async function openPathInSystem(p, action) {
			if (typeof p !== 'string' || p === '') return false
			const ctx = chatCtxRef
			if (ctx === null || ctx === void 0 || typeof ctx.get !== 'function') {
				announce('无法打开：插件未就绪')
				return false
			}
			// 正确的命名空间是 remote.session（不是 remote.path）。
			let ns = null
			try { ns = ctx.get('remote.session') } catch (err) { ns = null }
			if (ns === null || ns === void 0 || typeof ns.openWorkspacePath !== 'function') {
				announce('无法打开：当前环境不支持（需要桌面端）')
				return false
			}
			const wantReveal = action === 'reveal'
			// 第一次按用户意图调用；失败再退化为 reveal。
			const attempts = wantReveal
				? [{ path: p, action: 'reveal' }]
				: [{ path: p }, { path: p, action: 'reveal' }]
			let lastErr = null
			for (const req of attempts) {
				try {
					const res = await ns.openWorkspacePath(req)
					// 官方签名返回 { ok: boolean }；ok 为 false 表示宿主拒绝。
					if (res !== null && res !== void 0 && typeof res === 'object' && 'ok' in res) {
						if (res.ok === true) return true
						continue
					}
					// 某些版本可能直接 resolve 而不返回 ok，视为成功。
					return true
				} catch (err) {
					lastErr = err
				}
			}
			announce('打开失败：' + (lastErr && lastErr.message ? lastErr.message : '系统未响应'))
			return false
		}


		// 宿主文件服务 URL：与 dsh AssistantMarkdown.localPathMediaUrl 同机制
		function imageUrlFor(path) {
			return '/api/file?path=' + encodeURIComponent(path)
		}
		// 聊天区 @图片路径 → 缩略图（<img /api/file?path=> + 点击放大 Lightbox）
		function renderImageThumb(path, raw) {
			const src = imageUrlFor(path)
			return react.createElement('img', {
				src,
				alt: '',
				title: raw,
				onClick: () => { openLightbox(src, path) },
				style: {
					maxWidth: '240px', maxHeight: '240px', width: 'auto', height: 'auto',
					objectFit: 'contain', borderRadius: '12px', display: 'inline-block',
					verticalAlign: 'middle', cursor: 'zoom-in', margin: '2px 2px',
				},
			})
		}
		// text 块 → 节点序列：普通文本 run + @路径（图片→缩略图 / 文件→chip）
		function projectTextWithImages(text) {
			const tokens = scanRefTokens(text)
			if (tokens.length === 0) return react.createElement('span', null, text)
			const parts = []
			let cursor = 0
			// 收集本段里出现的引用路径，交给失效探测（内部会去重 + 只探新路径）。
			const refPaths = []
			for (const tk of tokens) {
				if (tk.start > cursor) parts.push(react.createElement('span', { key: 't' + cursor }, text.slice(cursor, tk.start)))
				if (isImagePath(tk.path)) {
					refPaths.push(tk.path)
					parts.push(react.createElement('span', { key: 'i' + tk.start }, renderImageThumb(tk.path, tk.raw)))
				} else {
					// 图片也参与失效探测：缩略图加载失败时同样难看，先统一收集。
					refPaths.push(tk.path)
					parts.push(react.createElement('span', { key: 'r' + tk.start }, renderRefChip(tk.raw, tk.path)))
				}
				cursor = tk.end
			}
			if (cursor < text.length) parts.push(react.createElement('span', { key: 't' + cursor }, text.slice(cursor)))
			if (refPaths.length > 0) {
				// 登记"这条引用已经在聊天区出现过"——即它所属的消息确实发出去了。
				// 08-icons.js 的延迟清扫据此判断能否回收副本。
				for (const p of refPaths) markSentPath(p)
				probeMissingRefs(refPaths)
			}
			return react.createElement(react.Fragment, null, parts)
		}
		// 聊天区文件附件块 → 官方文件卡（240×64，28px 类型图标 + 文件名 + 「扩展名 大小」）
		function renderFileCard(file, key) {
			const name = file && typeof file.name === 'string' ? file.name : ''
			const ext = (fileExt(name) || '').toUpperCase().slice(0, 8)
			const meta = [ext, faSizeText(file && file.bytes)].filter(Boolean).join(' ')
			return react.createElement('span', {
				key, title: name,
				className: 'dfa-card',
				style: { flex: '0 0 240px' },
			},
				react.createElement('span', { className: 'dfa-icon', 'aria-hidden': true }, FaFileIcon(name)),
				react.createElement('span', { className: 'dfa-body' },
					react.createElement('span', { className: 'dfa-name' }, name),
					react.createElement('span', { className: 'dfa-meta' }, meta),
				),
			)
		}
		// 聊天区用户消息渲染器：气泡 + @图片缩略图预览 / @文件 chip；附件块尽力渲染
		function FaUserMessage(props) {
			// 主题异步到达后重渲染一次，保证历史消息里的图标能补上。
			// 引用失效探测结果返回后也用它触发重渲染（chip 才会变成灰色删除线）。
			const [, faThemeTick] = react.useState(0)
			react.useEffect(() => {
				const fn = () => faThemeTick(n => n + 1)
				faThemeSubs.add(fn)
				statSubscribers.add(fn)
				return () => { faThemeSubs.delete(fn); statSubscribers.delete(fn) }
			}, [])
			const node = props && props.node
			const data = node ? node.data : null
			const content = data ? data.content : []
			const renderMessageImages = props && props.renderMessageImages
			const { text, attachments, rest } = contentParts(content)
			const showBubble = text !== '' || rest.length > 0
			const [copied, setCopied] = react.useState(false)
			const copyTimer = react.useRef(null)
			react.useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current) }, [])
			function onCopy() {
				const doReset = () => { setCopied(false); copyTimer.current = setTimeout(() => setCopied(false), 1000) }
				if (navigator.clipboard && navigator.clipboard.writeText) {
					navigator.clipboard.writeText(text).then(doReset).catch(() => {
						const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
						document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); doReset()
					})
				} else {
					const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
					document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); doReset()
				}
			}
			const rows = []
			// 附件块（image → 原生缩略图画廊 / file → 文件卡片）
			for (let i = 0; i < attachments.length; i++) {
				const a = attachments[i]
				if (a.type === 'image') {
					// 原生 image 附件块：交 dsh 缩略图画廊渲染（ChatNodeOwnerProps.renderMessageImages，
					// 由 CHAT_NODE_INJECT 注入，宿主必有）
					if (typeof renderMessageImages === 'function') {
						rows.push(react.createElement(react.Fragment, { key: 'image:' + i }, renderMessageImages({ images: [{ attachment: a.image }], align: 'end', compact: attachments.length > 1 })))
					}
				} else {
					rows.push(renderFileCard(a.file, 'file:' + i))
				}
			}
			// 气泡（text + rest）
			if (showBubble) {
				rows.push(react.createElement('div', {
					key: 'bubble',
					style: {
						maxWidth: '100%', background: 'var(--dsw-specific-bubble)', borderRadius: '22px',
						padding: '10px 16px', fontSize: 'var(--dsh-content-font-size, 14px)',
						lineHeight: 'calc(22px + var(--dsh-content-font-delta, 0px))',
						whiteSpace: 'pre-wrap', wordBreak: 'break-word',
					},
				},
					projectTextWithImages(text),
					rest.map((block, i) => {
						let label = ''
						try { label = JSON.stringify(block) } catch (err) { label = String(block) }
						if (label.length > 200) label = label.slice(0, 200) + '…'
						return react.createElement('div', { key: 'rest' + i, style: { fontSize: '12px', opacity: 0.75, marginTop: '4px' } }, label)
					}),
				))
			}
			if (rows.length === 0) return null
			// actions 行（时间 + 复制按钮），与原生 MessageIconActions 对齐
			const timeStr = data && data.time ? new Date(data.time).toLocaleTimeString() : ''
			const actionsRow = react.createElement('div', {
				key: 'actions',
				style: { display: 'flex', alignItems: 'center', gap: '8px', height: 'calc(28px + var(--dsh-content-font-delta, 0px))' },
			},
				timeStr && react.createElement('span', { style: { fontSize: 'var(--dsh-content-font-size-secondary, 13px)', color: 'var(--dsw-alias-label-tertiary)', whiteSpace: 'nowrap', paddingRight: '12px' } }, timeStr),
				react.createElement('button', {
					type: 'button', onClick: onCopy, title: copied ? '已复制' : '复制',
					style: {
						width: 'calc(28px + var(--dsh-content-font-delta, 0px))', height: 'calc(28px + var(--dsh-content-font-delta, 0px))',
						borderRadius: 'var(--dsw-radius-sm)', color: 'var(--dsw-alias-label-tertiary)', cursor: 'pointer',
						background: '0 0', border: 'none', display: 'inline-flex', justifyContent: 'center', alignItems: 'center', padding: '6px',
					},
				},
					copied
						? react.createElement('svg', { width: '15', height: '15', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2' }, react.createElement('path', { d: 'M20 6 9 17l-5-5' }))
						: react.createElement('svg', { width: '15', height: '15', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: '2' }, [react.createElement('rect', { key: 'r', x: '9', y: '9', width: '13', height: '13', rx: '2', ry: '2' }), react.createElement('path', { key: 'p', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' })])
				),
			)
			return react.createElement('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px', width: '100%' } },
				react.createElement('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px', minWidth: 0, maxWidth: 'min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%)' } }, rows),
				actionsRow,
			)
		}
