// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 聊天区用户消息渲染器（shadow conversation.chat.node keyed 'user'）----
		// 需求：图片在聊天区也要预览（缩略图 + 点击放大）；文件自始至终不需要预览（保持 chip）。
		// 方案 B 下用户消息以 @绝对路径 文本形式落库（无原生附件块），故核心是扫描 text 块内的
		// @路径：图片路径 → /api/file?path= 缩略图（宿主既有文件服务路由，同 AssistantMarkdown
		// localPathMediaUrl 机制）；文件路径 → 复刻 dsh projectUserText 的 refChip 样式（无预览）。
		// 原生 image/file 附件块（多模态模型场景）→ 尽力渲染（renderMessageImages / 文件卡片）。
		// 本插件自包含（无法 import dsh 包），全部 react.createElement + 内联样式复刻。

		// 图片扩展名集合 —— **多来源契约点，改动必须先看三处**。
		//
		// 1. 宿主 lib/index.js 的 IMAGE_EXT（VLM /describe 的准入闸门）
		// 2. 官方 @ 引用的引用素材（dsh-client-ui-reference）
		// 3. 浏览器能否解码 <img>（这才是本集合真正的边界）
		//
		// 之前只有 6 种（png/jpg/jpeg/gif/webp/bmp），于是 svg / ico / avif
		// 这类「浏览器明明能显示」的图会被降级成文件卡——用户看到的是
		// 「我传了张图，插件说它是文件」。
		//
		// 现在按**浏览器可解码**为准扩充；宿主 IMAGE_EXT 是 VLM 准入，
		// 那是另一件事（不认识格式就不送模型），不要求与本表相同。
		// heic/heif 例外：Chromium 默认不解码，放进来会得到破图，
		// 所以仍归文件卡（要显示需转码，不在本插件职责内）。
		const IMAGE_EXT_SET = new Set([
			'png', 'jpg', 'jpeg', 'jfif', 'jpe', 'gif', 'webp', 'bmp', 'dib',
			'svg', 'svgz', 'ico', 'cur', 'avif', 'apng', 'tif', 'tiff',
		])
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
		// 扫描用户消息正文里的引用 token。
		//
		// **这里必须与官方 dsh 的引用语法对齐，否则会抢走不属于本插件的引用。**
		// 官方的引用共有三种形态（源码见 app.asar 内 dsh-client-ui-reference
		// 与 dsh-session-reference）：
		//
		//   1. 会话 / 子智能体：`@[标签](dsh-session:<uri>)`   ← wire 格式，**不归本插件**
		//   2. 普通文件：       `@C:/a/b.md`  或  `@"C:/a/my file.md"`
		//   3. 文件夹：         `@C:/a/dir/`  或  `@"C:/a/my dir/`（**只有前引号，不闭合**）
		//
		// 第 3 种是最容易踩的坑：官方 formatFileMention 对带空格的目录返回
		// `@"${path}`（注意没有收尾引号，好让补全继续下钻）。
		// 旧的 `/@"[^"\n]+"/` 要求引号闭合 → 匹配失败 → 退到 `@[^\s]+`
		// → 路径在第一个空格处被截断成 `@"C:/a/my`，既丢了后半截、引号也没剥掉，
		// 最后去 stat/打开一个不存在的路径。
		//
		// 返回 [{ start, end, raw, path, kind, label }]：
		//   kind='session' → 调用方必须原样放行（交还官方渲染）
		//   kind='folder'  → 目录引用（预留：暂按文件 chip 展示，位置留着扩展）
		//   kind='file'    → 普通文件引用
		function scanRefTokens(text) {
			const out = []
			if (typeof text !== 'string' || text === '') return out
			// 会话引用先整体吃掉，避免被下面的路径分支误切。
			// 官方 wire 正则：/@\[([^\]\n]+)\]\(dsh-session:[^)\s]+\)/uy
			const sessionRe = /@\[([^\]\n]+)\]\(dsh-session:[^)\s]*\)/gu
			const taken = []
			let sm = null
			while ((sm = sessionRe.exec(text)) !== null) {
				taken.push([sm.index, sm.index + sm[0].length])
				out.push({
					start: sm.index, end: sm.index + sm[0].length,
					raw: sm[0], path: '', kind: 'session', label: sm[1],
				})
			}
			const overlapsSession = (a, b) => {
				for (const r of taken) if (a < r[1] && b > r[0]) return true
				return false
			}
			// 路径分支：
			//   /@"[^"\n]*"?/  引号可选闭合（兼容官方的开引号目录形态）
			//   /@[^\s]+/      无引号普通路径
			// **`@` 前的边界判定（0.29.0 修）**：
			// 旧写法是 `(^|\s)` —— 要求 @ 前是行首或空白。两个后果：
			//   1. 中文紧邻 @（用户输入常态，如「但有6张文件卡@C:\...\image-6.png」）
			//      匹配失败 → 路径没被登记 → 已发出的附件被当孤儿真删（§6.2 事故）；
			//   2. 括号、引号、逗号等标点紧邻 @ 时同样丢失。
			//
			// 改成「@ 前不能是标识符字符」的否定后行断言：
			//   a@b.com   → @ 前是 'a'（标识符）→ 不匹配（邮箱不被当引用）
			//   卡@C:/x   → @ 前是 '卡'（非标识符）→ 匹配（中文场景修好）
			//   (见@a.md  → @ 前是 '见' → 匹配
			const re = /(?<![A-Za-z0-9_.+\-])(@"[^"\n]*"?|@[^\s]+)/gu
			let m = null
			while ((m = re.exec(text)) !== null) {
				const tokenStart = m.index
				const raw = m[1]
				if (typeof raw !== 'string' || raw.charAt(0) !== '@') continue
				if (overlapsSession(tokenStart, tokenStart + raw.length)) continue
				let path = raw.slice(1)
				// 剥掉引号：闭合的 `"x"` 与官方的开引号 `"x` 都要处理
				if (path.charAt(0) === '"') {
					path = path.slice(1)
					if (path.charAt(path.length - 1) === '"') path = path.slice(0, -1)
				}
				if (path === '') continue
				const kind = path.charAt(path.length - 1) === '/' ? 'folder' : 'file'
				out.push({ start: tokenStart, end: tokenStart + raw.length, raw, path, kind, label: '' })
			}
			out.sort((a, b) => a.start - b.start)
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

		// 引用路径 → 文件字节数。
		//
		// 「@ 引用」建的卡片本来只有一个路径，拿不到大小（卡片上显示空）。
		// 失效探测本来就要 stat 一遍，顺手把 size 带回来填上，零额外成本。
		// 建卡后若该路径已有已知大小，直接取用，省一次异步等待。
		const refSizes = new Map()
		// 宿主判定为目录的路径（规范键）。
		// 用来在上传前拦掉"把文件夹当文件"的情形。
		const knownDirs = new Set()
		// 宿主确认为「普通文件」的路径（规范键）：与 knownDirs 互斥，
		// 用来避免对同一路径反复探测。
		const knownFiles = new Set()
		/**
		 * 该路径是否已被宿主确认为目录。
		 * @param {string} p 路径
		 * @returns {boolean}
		 */
		function isKnownDir(p) {
			const k = canonicalPath(p)
			return k !== '' && knownDirs.has(k)
		}

		/**
		 * 同步等待一次目录探测：把 paths 里确实是目录的记进 knownDirs。
		 *
		 * 与 probeMissingRefs 的区别：那个是"发出去就不管"的后台探测，
		 * 这个**必须等结果**——上传流程要立刻知道该不该跳过。
		 * 所以单独实现，不污染后台探测的排队逻辑。
		 *
		 * 失败时静默返回（宁可按原逻辑放行，也不因为探测失败挡住用户上传）。
		 *
		 * @param {string[]} paths 待判定路径
		 * @returns {Promise<void>}
		 */
		async function probeDirs(paths) {
			const list = (Array.isArray(paths) ? paths : [])
				.filter((p) => typeof p === 'string' && p !== '')
				.slice(0, 500)
			// 已知的直接跳过，避免重复问
			const need = list.filter((p) => {
				const k = canonicalPath(p)
				return k !== '' && !knownDirs.has(k) && !knownFiles.has(k)
			})
			if (need.length === 0) return
			try {
				const res = await fetch(route('stat'), {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ paths: need, root: currentWorkspaceRoot(chatSessionId) || '' }),
				})
				const env = await res.json()
				const v = env && env.ok === true ? env.value : null
				if (v === null) return
				const dirSet = new Set((Array.isArray(v.dirs) ? v.dirs : []).map(canonicalPath))
				const fileSet = new Set((Array.isArray(v.present) ? v.present : [])
					.filter((p) => !dirSet.has(canonicalPath(p))).map(canonicalPath))
				for (const k of dirSet) if (k !== '') knownDirs.add(k)
				for (const k of fileSet) if (k !== '') knownFiles.add(k)
			} catch (err) { /* 探测失败：按原逻辑放行 */ }
		}
		/**
		 * 取某个引用路径的已知大小（未知返回 0）。
		 *
		 * 提供这个函数而不是让 05-intake.js 直接读 refSizes：
		 * 05 在本文件之前求值，直接引用 const 会撞暂时性死区。
		 * 函数声明会提升，且真正调用发生在建卡时（远晚于模块求值），因此安全。
		 * @param {string} p 绝对路径
		 * @returns {number} 字节数，未知为 0
		 */
		function knownRefSize(p) {
			if (typeof p !== 'string' || p === '') return 0
			// **按规范键查（0.29.0）。** 宿主回的路径形态（反斜杠/相对）与
			// 建卡时存的形态可能不同，精确比较会查不到 → 卡片显示 0B。
			const v = refSizes.get(canonicalPath(p))
			return typeof v === 'number' && v >= 0 ? v : 0
		}

		// 聊天区**渲染过的引用路径**集合。
		//
		// 这是"这条附件是否真的发出去了"的唯一可靠证据：
		// 消息发出后才会被渲染，渲染时才会登记到这里。
		// 草稿里手动删光 chip 不会产生新消息，因而这些路径永远不会出现在这里。
		//
		// 用途见 08-icons.js 的 pendingSweep：草稿清空后延迟确认，
		// 只有**没进过聊天区**的条目才回收，从而在不误删发送文件的前提下
		// 也能清理"全选删除"留下的孤儿。
		//
		// **0.27.0：存规范键而不是原始字符串。**
		// 旧实现存原样字符串，而删除判据也用原样字符串比对；同一文件
		// 在"渲染时看到的形态"和"建卡时存的形态"不一致就永久判错误删。
		// 现在两处都走 canonicalPath()，写与读用同一把尺子。
		const sentPaths = new Set()
		/** 登记一个已在聊天区渲染过的引用路径（存规范键）。 */
		function markSentPath(p) {
			const k = canonicalPath(p)
			if (k !== '') sentPaths.add(k)
		}
		/** 该路径是否曾出现在聊天区（按规范键比对）。 */
		function hasSentCanonical(p) {
			const k = canonicalPath(p)
			if (k === '') return false
			return sentPaths.has(k)
		}
		const PROBE_OK_TTL = 60 * 1000        // 存在的：1 分钟内不重复问
		const PROBE_MISS_TTL = 5 * 1000       // 失效的：5 秒后重验（可能是刚补回来的）
		let statInFlight = false
		// 探测飞行中攒下的待查路径（见 probeMissingRefs 的排队说明）
		let pendingProbe = []
		// 下一次探测是否绕过去重 TTL（建卡补 size 时用）
		let pendingProbeForce = false
		// 本次探测的发出时刻：用于「卡死自愈」——
		// 若某次 fetch 因为宿主重启/网络异常一直没有 settle，
		// statInFlight 会永久为真，之后所有探测都被挡掉（size 再也补不上）。
		// 超过 STAT_INFLIGHT_MAX_MS 就强制放行一次。
		let statStartedAt = 0
		const STAT_INFLIGHT_MAX_MS = 15000
		/** 复位探测排队状态（仅供测试；生产不需要调用）。 */
		function pendingProbeReset() {
			pendingProbe = []
			pendingProbeForce = false
			statInFlight = false
			statStartedAt = 0
		}
		const statSubscribers = new Set() // 失效集合变化时触发重渲染

		/** 通知所有订阅者：失效集合变了。 */
		function emitMissingChange() {
			for (const fn of statSubscribers) { try { fn() } catch (err) { /* 忽略 */ } }
		}
		/**
		 * 批量探测引用是否存在（并顺带取回大小）。
		 *
		 * **0.27.0：并发时不丢请求，改为排队合并。**
		 *
		 * 旧实现开头是 `if (statInFlight) return` —— 有探测在飞就**直接丢弃**
		 * 本次请求。以前只有聊天区渲染会调用，频率低所以问题不明显；
		 * 现在每次建引用卡都要探测拿 size，一丢就等于 size 永远补不上
		 * （界面上一直是 "0B"）。
		 *
		 * 改成：飞行中就把路径攒进 pendingProbe，等本次返回后再发一次。
		 *
		 * @param {string[]} paths 绝对路径
		 * @param {boolean} [force] 是否绕过 TTL（建卡补 size 时传 true）
		 */
		function probeMissingRefs(paths, force) {
			if (typeof paths !== 'undefined' && Array.isArray(paths)) {
				for (const p of paths) {
					if (typeof p === 'string' && p !== '') pendingProbe.push(p)
				}
			}
			if (force === true) pendingProbeForce = true
			if (statInFlight) {
				// 卡死自愈：上一次 fetch 迟迟不 settle 时，不能让队列永久堵住。
				const stuck = statStartedAt !== 0 && (Date.now() - statStartedAt) > STAT_INFLIGHT_MAX_MS
				if (!stuck) return // 正常飞行中：已入队，等回来再发
				// 判定为卡死 → 放行本次，重置状态
				statInFlight = false
				statStartedAt = 0
			}
			// 从待发队列取，去重后按 TTL 过滤
			const queued = pendingProbe
			pendingProbe = []
			const bulk = pendingProbeForce
			pendingProbeForce = false
			const now = Date.now()
			const fresh = []
			const seen = new Set()
			for (const p of queued) {
				if (typeof p !== 'string' || p === '') continue
				if (seen.has(p)) continue
				seen.add(p)
				const last = probedAt.get(p)
				// bulk=true（新建卡片触发）：绕过 TTL。
				// 这类探测的目的是**补已知缺失的信息（size）**，
				// 而 TTL 的本意是省掉"重复确认存在性"的请求，两者目的不同。
				// 不去掉 TTL 会让"刚建卡"的探测被上一次探测挡掉，size 迟迟不出现。
				if (last !== void 0 && !bulk) {
					// 失效的要频繁重验，存在的可以久一点。
					const ttl = missingRefs.has(p) ? PROBE_MISS_TTL : PROBE_OK_TTL
					if (now - last < ttl) continue
				}
				probedAt.set(p, now)
				fresh.push(p)
			}
			if (fresh.length === 0) return
			statInFlight = true
			statStartedAt = Date.now()
			void fetch(route('stat'), {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				// root：官方 @ 补全插入的是工作区**相对**路径，宿主需要它来解析。
				// 之前没带这个字段 → 相对路径按宿主进程 cwd 解析 → 必然 ENOENT
				// → 用户明明引用的是个活文件，chip 却被标成"已失效"（删除线）。
				body: JSON.stringify({ paths: fresh.slice(0, 500), root: currentWorkspaceRoot(chatSessionId) || '' }),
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
				// 记录宿主判定的目录。
				//
				// 用途：粘贴/拖入时若把文件夹当成文件，会建出 0 字节占位孤儿。
				// 客户端拿到这份清单后，就能在**上传前**把真目录挑出来，
				// 不再靠扩展名或名字去猜。
				if (Array.isArray(v.dirs)) {
					for (const p of v.dirs) {
						if (typeof p !== 'string' || p === '') continue
						const k = canonicalPath(p)
						if (k !== '') knownDirs.add(k)
					}
				}
				// 回填文件大小：@ 引用建的卡片只拿到路径，本来不知道多大。
				// 宿主这次 stat 已经拿到 size，顺手带回来就不用再请求一次。
				if (v.sizes !== null && typeof v.sizes === 'object') {
					for (const p of Object.keys(v.sizes)) {
						const size = v.sizes[p]
						if (typeof size !== 'number' || size < 0) continue
						refSizes.set(canonicalPath(p), size)
						// 该路径若已有卡片且卡片还没有大小 → 补上并重渲染。
						// **按规范键比对**：宿主回的 path 与卡片里存的 path
						// 可能一个正斜杠一个反斜杠，精确比较会漏掉。
						const kp = canonicalPath(p)
						for (const e of attached.values()) {
							if (canonicalPath(e.path) !== kp) continue
							if (e.size === 0 || e.size === void 0) {
								e.size = size
								changed = true
							}
						}
					}
				}
				if (changed) {
					// **两条订阅通道都要通知。**
					//
					// 旧实现只调 emitMissingChange()，那个只通知 statSubscribers
					// （聊天区 chip 的失效标记）。而输入框附件条 FaAttachments
					// 订阅的是 attachedListeners，收不到这条通知——
					// 于是卡片大小要等下一次 emitAttached（tick/prune 顺带触发）才刷新，
					// 用户看到的效果就是"大小过一会儿才蹦出来"。
					// 这不是网络慢，是通知发错了频道。
					emitMissingChange()
					emitAttached()
				}
			}).catch((err) => { /* 探测失败就当全部存在，不打扰用户 */ })
				.finally(() => {
					statInFlight = false
					// **关键：飞行中攒下的路径要接着发。**
					// 少了这一步，并发期间的探测请求会被永久搁置，
					// 表现就是"卡片大小一直是 0B"。
					if (pendingProbe.length > 0) probeMissingRefs([])
				})
		}

		/**
		 * 渲染一个文件的 @引用 chip（聊天区已发出的消息里）。
		 *
		 * 交互（0.23.0 起）：
		 *   - 单击 → **在 dsh 右侧边栏预览**（与官方 @路径 语义一致）
		 *   - Ctrl/⌘ + 单击 → 在文件管理器中显示（定位到该文件）
		 *   - 文件夹 → 单击直接在文件管理器打开（侧边栏没法预览目录）
		 *   - 已失效 → 点击无害提示，不尝试打开
		 *
		 * 之前 chip 是纯展示（不可点），用户只能复制路径自己去打开，
		 * 这对"发完之后想再看一眼"的场景很不友好。
		 *
		 * @param {string} raw 原始 token（含 @）
		 * @param {string} path 绝对路径
		 * @param {'file'|'folder'|'session'} [kind] 扫描器判定的引用类型
		 */
		function renderRefChip(raw, path, kind) {
			const name = refBasename(path)
			// kind 由 scanRefTokens 统一判定（已处理官方的开引号目录形态）。
			// 兜底再按末尾斜杠判一次，兼容只拿到裸路径的调用。
			const isFolder = kind === 'folder'
				|| raw.charAt(raw.length - 1) === '/' || path.charAt(path.length - 1) === '/'
			const missing = !isFolder && missingRefs.has(path)
			const onClick = (ev) => {
				if (ev !== null && ev !== void 0 && typeof ev.stopPropagation === 'function') ev.stopPropagation()
				if (missing) {
					announce('这个文件已不存在：' + path)
					return
				}
				const reveal = ev !== null && ev !== void 0 && (ev.ctrlKey === true || ev.metaKey === true)
				// 0.23.0：文件夹与 Ctrl+点击走系统；其余**先给侧边栏预览**。
				// 之前这里直接 openPathInSystem，点 .html 就弹外部 Edge —— 那不是用户的意图。
				if (isFolder || reveal) openRefTarget(path, 'reveal')
				else openRefTarget(path, 'auto')
			}
			const tip = missing
				? raw + '\n（文件已不存在）'
				: raw + (isFolder ? '\n点击在文件管理器中打开' : '\n点击在侧边栏预览 · Ctrl+点击在文件夹中显示')
			return react.createElement('span', {
				title: tip,
				onClick,
				// 已发送的可点击引用：悬停出现**蓝色虚线下划线**（0.29.3）。
				// 与输入框里「填入到输入框」用同一种视觉语言：虚线=可点，
				// 用户不必为两处交互学两套暗示。
				// 失效引用不挂这个类——它已经用删除线表示"不可用"，再叠一层会打架。
				className: missing ? void 0 : 'dfa-chip-link',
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
					// 失效用删除线；正常态的装饰交给 .dfa-chip-link 的 CSS（悬停虚线）。
					// 这里**不能**写 textDecoration:'none'——内联样式优先级高于类样式，
					// 会把悬停时那条虚线一起压掉。
					...(missing ? { textDecoration: 'line-through' } : {}),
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
		 * 正在渲染的那条消息所属的会话 id。
		 *
		 * 为什么不直接用 bridge.sessionId：那个值由输入框的 FaBridge 组件写入，
		 * 只在输入框挂载时有效。聊天区渲染走的是 ChatNode 槽，宿主直接给了
		 * props.sessionId（standardProps 里的 `sessionId: SessionId`），
		 * 比桥更直接、也更准确（历史消息滚动时不会错位到别的会话）。
		 */
		let chatSessionId = ''

		// ---- 在 dsh 右侧边栏打开文件（0.23.0 起的**首选**方式）----
		//
		// 官方输入机里点 @路径 走的就是这条路，源码在 app.asar 内
		// dsh-client-ui-chat/lib/client.js 的会话作用域 inject：
		//
		//     openFile: async (path, options) => {
		//       const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
		//       const url = fileAddressFor(sessionId, cwd, path)
		//       ctx.sidebarRight.openResource(url)
		//     }
		//
		// 也就是「把路径编译成 dsh-resource:// 地址 → 交给 sidebarRight 认领」。
		// 之前插件直接调 openWorkspacePath（系统默认程序），对 .html/.pdf/.png
		// 这类有系统关联的扩展名就会弹外部浏览器——那不是用户要的语义。

		/** 当前会话的工作区根（sidebarRight 地址需要它把绝对路径收敛成会话相对路径）。 */
		function currentWorkspaceRoot(sid) {
			try {
				const ctx = chatCtxRef
				if (ctx === null || ctx === void 0 || typeof ctx.get !== 'function') return void 0
				if (typeof sid !== 'string' || sid === '') return void 0
				const sessions = ctx.get('sessions')
				if (sessions === null || sessions === void 0 || !sessions.list) return void 0
				const snap = sessions.list.getSnapshot()
				const summary = snap && snap.byId ? snap.byId[sid] : void 0
				const cwd = summary ? summary.cwd : void 0
				return typeof cwd === 'string' && cwd !== '' ? cwd : void 0
			} catch (err) { return void 0 }
		}

		/**
		 * 把本地路径编译成 dsh-resource://file/session/<sid>/<path> 地址。
		 *
		 * 逐字复刻 app.asar 内 util/workspace-path 的 fileAddressFor：
		 *   - 反斜杠统一成 /，去掉前导 ./
		 *   - 绝对路径若落在工作区内 → 收敛成相对路径
		 *   - 绝对路径在区外 / 无工作区 → 原样保留（仍是 session 作用域）
		 *   - 路径按段 encodeURIComponent，但 `:` 保留字面量（盘符不能被编码）
		 */
		function fileResourceAddress(sessionId, cwd, p) {
			const enc = (s) => encodeURIComponent(s).replace(/%3A/gi, ':')
			const norm = String(p).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
			const isAbs = /^[A-Za-z]:\//.test(norm) || norm.startsWith('//') || norm.startsWith('/')
			let rel = norm
			if (isAbs && typeof cwd === 'string' && cwd !== '') {
				const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
				if (root !== '' && norm === root) rel = ''
				else if (root !== '' && norm.startsWith(root + '/')) rel = norm.slice(root.length + 1)
			}
			return 'dsh-resource://file/session/' + enc(String(sessionId)) + '/' + rel.split('/').map(enc).join('/')
		}

		/**
		 * 在右侧边栏打开一个文件（与 dsh 官方 @路径 / 文件链接同一套语义）。
		 * @param {string} p 绝对路径
		 * @returns {boolean} 是否成功把请求交给了侧边栏
		 */
		/**
		 * 解析「当前应当用于构造资源地址」的会话 id。
		 *
		 * 两个来源各有盲区，必须按**可用性**而不是固定优先级来选：
		 *   • chatSessionId —— 只有聊天区渲染过才有值。用户在输入框里点卡片时，
		 *     若本会话还没渲染过任何消息，它就是空（或停留在上一个会话的值）。
		 *   • bridge.sessionId —— 由输入框 FaBridge 写入。聊天区渲染可能早于
		 *     输入框挂载，此时它是空。
		 *
		 * 旧实现写死「优先 chatSessionId」，于是**在输入框里点文本卡/附件卡**时
		 * 可能拿不到正确会话（或拿到上一个会话），侧边栏就打不开对应文件。
		 * 现在：谁能给出非空值就用谁，两者都有值时优先 bridge（因为它跟着
		 * 当前输入框走，切换会话后刷新更及时）。
		 *
		 * @returns {string} 会话 id；都不可用时返回 ''
		 */
		function resolveSidebarSessionId() {
			const fromBridge = typeof bridge.sessionId === 'string' ? bridge.sessionId : ''
			if (fromBridge !== '') return fromBridge
			return typeof chatSessionId === 'string' ? chatSessionId : ''
		}

		function openPathInSidebar(p) {
			if (typeof p !== 'string' || p === '') return false
			const ctx = chatCtxRef
			if (ctx === null || ctx === void 0 || typeof ctx.get !== 'function') return false
			let sidebar = null
			try { sidebar = ctx.get('sidebarRight') } catch (err) { sidebar = null }
			if (sidebar === null || sidebar === void 0 || typeof sidebar.openResource !== 'function') return false
			const sid = resolveSidebarSessionId()
			if (typeof sid !== 'string' || sid === '') return false
			try {
				sidebar.openResource(fileResourceAddress(sid, currentWorkspaceRoot(sid), p))
				return true
			} catch (err) { return false }
		}

		/**
		 * 打开一个引用目标的统一入口。
		 *
		 * 语义分层（这是 0.23.0 修正的核心）：
		 *   - 文件夹 / 强制 reveal（Ctrl+点击）→ 交给系统文件管理器，侧边栏没法预览目录
		 *   - 其余一律**先走侧边栏预览**，侧边栏不可用才退回系统默认程序
		 *
		 * 0.22.x 直接把「点击」接到系统默认程序，导致点 .html 弹出 Edge，
		 * 而用户的意图是「在 dsh 里看一眼这个文件」。
		 *
		 * @param {string} p 绝对路径
		 * @param {'auto'|'system'|'reveal'} mode auto=侧边栏优先；system=强制系统程序；reveal=文件管理器定位
		 */
		// ---- 侧边栏打开的「排队等待」（0.29.4 用户要求）----
		//
		// 场景：刚启动 / 刚切到某个会话时点卡片。此刻 bridge.sessionId 还没写入、
		// chatSessionId 也可能为空，于是构造不出 dsh-resource 地址，侧边栏打不开。
		//
		// 用户明确要求：**不提示失败、不回退到外部程序，而是排队等**。
		// 所以这里把请求暂存，等会话就绪后自动补开一次。
		//
		// 唤醒策略与 tick 一致（订阅优先、轮询兜底）：
		//   • 有 shell.state.subscribe → 订阅，一次会话就绪就触发
		//   • 没有订阅能力 → 用 setInterval 轮询（200ms，最多 8 秒后放弃）
		// 放弃时**静默**：用户只是点了一下卡片，弹错误反而更打扰。
		//
		// 只保留最近一次请求：用户连点多张卡片时，应当打开最后点的那一张，
		// 而不是依次弹出好几张把侧边栏刷花。
		let pendingOpen = null // { path, at }
		let pendingOpenTimer = null
		let pendingOpenUnsub = null
		const PENDING_OPEN_MAX_MS = 8000

		function clearPendingOpen() {
			if (pendingOpenTimer !== null) { clearInterval(pendingOpenTimer); pendingOpenTimer = null }
			if (typeof pendingOpenUnsub === 'function') { try { pendingOpenUnsub() } catch (err) { /* 忽略 */ } }
			pendingOpenUnsub = null
			pendingOpen = null
		}

		/** 尝试打开排队中的请求；成功则清队列。@returns {boolean} 是否已完成 */
		function flushPendingOpen() {
			const req = pendingOpen
			if (req === null) return true
			if (Date.now() - req.at > PENDING_OPEN_MAX_MS) { clearPendingOpen(); return true }
			if (resolveSidebarSessionId() === '') return false
			const ok = openPathInSidebar(req.path)
			if (ok) clearPendingOpen()
			return ok
		}

		function queueOpen(p) {
			// 先清掉上一次排队与它的唤醒器，避免堆叠
			if (pendingOpenTimer !== null) { clearInterval(pendingOpenTimer); pendingOpenTimer = null }
			if (typeof pendingOpenUnsub === 'function') { try { pendingOpenUnsub() } catch (err) { /* 忽略 */ } pendingOpenUnsub = null }
			pendingOpen = { path: p, at: Date.now() }

			// 优先订阅：会话就绪那一刻就触发（比轮询快、也不会白跑）
			let subscribed = false
			try {
				const st = bridge.shell === null ? null : bridge.shell.state
				if (st !== null && st !== void 0 && typeof st.subscribe === 'function') {
					pendingOpenUnsub = st.subscribe(() => { flushPendingOpen() })
					subscribed = true
				}
			} catch (err) { pendingOpenUnsub = null }
			// 兜底轮询：订阅不可用、或订阅后迟迟没有事件时，仍能补上
			pendingOpenTimer = setInterval(() => {
				if (flushPendingOpen()) return
			}, 200)
		}

		/**
		 * 侧边栏能力是否**根本不可用**（与「暂时没就绪」区分开）。
		 *
		 * 这两个失败原因必须分开处理：
		 *   • 会话 id 还没写入 → 等待即可恢复（排队）
		 *   • 宿主没有 sidebarRight 服务 → 永远等不到（排队就是空转）
		 * 分不清就会陷入「点了没反应，也没有任何提示」的死角。
		 */
		function sidebarUnavailable() {
			const ctx = chatCtxRef
			if (ctx === null || ctx === void 0 || typeof ctx.get !== 'function') return true
			let sidebar = null
			try { sidebar = ctx.get('sidebarRight') } catch (err) { sidebar = null }
			return !(sidebar !== null && sidebar !== void 0 && typeof sidebar.openResource === 'function')
		}

		function openRefTarget(p, mode) {
			if (typeof p !== 'string' || p === '') return
			if (mode === 'reveal') { void openPathInSystem(p, 'reveal'); return }
			if (mode === 'system') { void openPathInSystem(p, 'open'); return }
			if (openPathInSidebar(p)) return
			// 侧边栏能力存在、只是会话还没就绪 → **排队等，不提示、不回退**
			if (!sidebarUnavailable()) { queueOpen(p); return }
			// 宿主确实没有侧边栏能力 → 排队没有意义，按原降级链走
			void openPathInSystem(p, 'open')
		}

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
				// 会话 / 子智能体引用：**原样放行，绝不接管**。
				//
				// 这类引用的 wire 形态是 `@[标签](dsh-session:<uri>)`，
				// 由官方 dsh-session-reference 管理，渲染成官方 Session chip。
				// 插件曾把它整串当成文件路径渲染（算出 `[标签](dsh-session:...)`
				// 还配了个文件图标），既是错误的展示，也根本不该由插件负责。
				if (tk.kind === 'session') {
					parts.push(react.createElement('span', { key: 's' + tk.start }, tk.raw))
					cursor = tk.end
					continue
				}
				if (isImagePath(tk.path)) {
					refPaths.push(tk.path)
					parts.push(react.createElement('span', { key: 'i' + tk.start }, renderImageThumb(tk.path, tk.raw)))
				} else {
					// 图片也参与失效探测：缩略图加载失败时同样难看，先统一收集。
					refPaths.push(tk.path)
					parts.push(react.createElement('span', { key: 'r' + tk.start }, renderRefChip(tk.raw, tk.path, tk.kind)))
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
			// 记录本条消息所属会话：chip / 文件卡点击时用它构造 dsh-resource 地址。
			// 只在渲染期赋值——chip 的点击回调远晚于渲染，读到的一定是最近一次渲染的值。
			if (props && typeof props.sessionId === 'string' && props.sessionId !== '') chatSessionId = props.sessionId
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
