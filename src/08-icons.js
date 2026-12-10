// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 图标渲染：只依赖适配器接口，不认识具体图标库 ----
		// provider 由 buildIconProvider() 按当前配置构造；解析顺序为
		// 用户绑定 → 主题文件名映射 → 主题扩展名映射 → 兜底图标。
		let faProviderCache = null
		let faProviderKey = ''
		/**
		 * 取当前主题的 provider。
		 * @param {string} [themeOverride] 显式指定主题 id（设置页预览用：它要在保存前
		 *        就按"选中的主题"渲染，而不能读已保存的 iconThemeId）。
		 * @param {string} [variantOverride] 显式指定变体 id，同上。
		 * @returns {object} IconProvider
		 */
		function faCurrentProvider(themeOverride, variantOverride) {
			const wantTheme = typeof themeOverride === 'string' && themeOverride !== '' ? themeOverride : iconThemeId
			const wantVariant = typeof variantOverride === 'string' && variantOverride !== '' ? variantOverride : iconVariantId
			const key = wantTheme + '\u0000' + wantVariant
			if (faProviderCache !== null && faProviderKey === key) return faProviderCache
			const bundle = faThemeData()
			const themes = bundle.themes || {}
			// 主题缺失（配置指向已移除的主题）时回退到目录里第一个可用主题，绝不白屏。
			let id = wantTheme
			if (themes[id] === void 0) {
				const first = (bundle.catalog || []).find(c => themes[c.id] !== void 0)
				id = first !== void 0 ? first.id : Object.keys(themes)[0]
			}
			const data = themes[id] === void 0
				? { icons: {}, variants: {}, defaultIcon: 'file' }
				: themes[id]
			const entry = (bundle.catalog || []).find(c => c.id === id) || { id, name: id, variants: ['default'] }
			const provider = createThemeProvider(
				// 适配器契约里变体映射叫 themes，主题数据里叫 variants；在此对齐，运行时只认一种。
				{ icons: data.icons, themes: data.variants, defaultIcon: data.defaultIcon, version: entry.version, source: entry.source },
				{
					id: entry.id,
					name: entry.name,
					variants: (entry.variants || ['default']).map(v => ({ id: v, name: variantLabel(v) })),
				},
			)
			// 只有"当前生效"的组合才进缓存；预览用的临时 provider 不污染缓存。
			if (key === iconThemeId + '\u0000' + iconVariantId) {
				faProviderCache = provider
				faProviderKey = key
			}
			return provider
		}
		// 官方 fileSizeText：B / KB / MB / GB，单位不带空格，10 以下保留 1 位小数
		function faSizeText(bytes) {
			if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return ''
			if (bytes < 1024) return bytes + 'B'
			const kb = bytes / 1024
			if (kb < 1024) return (kb < 10 ? kb.toFixed(1) : String(Math.round(kb))) + 'KB'
			const mb = kb / 1024
			if (mb < 1024) return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + 'MB'
			const gb = mb / 1024
			return (gb < 10 ? gb.toFixed(1) : String(Math.round(gb))) + 'GB'
		}
		// ---- 图标缺失时的备选徽标 ----
		// 主题里没有对应图标（未知扩展名、或该库未收录）时不渲染空白方块，
		// 改为透明背景 + 淡蓝色扩展名文字；系统深色模式下自动转为深蓝色。
		// 配色用 CSS 变量定义在 FA_CSS 里，跟随 prefers-color-scheme 切换。
		function faExtLabel(name) {
			const raw = String(name === null || name === void 0 ? '' : name)
				// 只取文件名部分（兼容 Windows 反斜杠路径）
				.replace(/^.*[\\/]/u, '')
			const dot = raw.lastIndexOf('.')
			const ext = dot > 0 && dot < raw.length - 1 ? raw.slice(dot + 1) : ''
			const label = ext === '' ? (raw === '' ? 'FILE' : raw) : ext
			return label.toUpperCase().slice(0, 4)
		}
		/**
		 * 判断某文件是否被用户显式绑定过图标（文件名绑定或扩展名绑定）。
		 * 绑定是显式配置，即使主题没有该类型也应生效。
		 * @param {{ ext: object, name: object }} bindings
		 * @param {string} name 文件名
		 * @returns {boolean}
		 */
		function iconHasBinding(bindings, name) {
			if (bindings === null || typeof bindings !== 'object') return false
			const base = String(name === null || name === void 0 ? '' : name).replace(/^.*[\\/]/u, '').toLowerCase()
			if (base === '') return false
			if (bindings.name && typeof bindings.name[base] === 'string' && bindings.name[base] !== '') return true
			const dot = base.lastIndexOf('.')
			if (dot <= 0 || dot >= base.length - 1) return false
			const ext = base.slice(dot + 1)
			return !!(bindings.ext && typeof bindings.ext[ext] === 'string' && bindings.ext[ext] !== '')
		}
		/**
		 * 渲染扩展名文字徽标（无图标时的备选）。
		 * @param {string} name 文件名
		 * @param {number} s 边长（px）
		 * @returns {object} React 元素
		 */
		function FaExtBadge(name, s) {
			const label = faExtLabel(name)
			// 字号随字符数与边长收敛，保证短边不溢出
			const base = label.length >= 4 ? 0.27 : label.length === 3 ? 0.3 : 0.34
			return react.createElement('span', {
				'aria-hidden': true,
				className: 'dfa-fallback',
				style: {
					width: s + 'px', height: s + 'px', flex: 'none',
					display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
					fontSize: Math.max(8, Math.round(s * base)) + 'px',
					fontWeight: 600, lineHeight: 1, letterSpacing: '0.02em',
					background: 'transparent',
				},
			}, label)
		}
		// 图标渲染：几何（viewBox + 图形体）来自适配器，渲染细节与具体库无关。
		function FaFileIcon(name, size) {
			const s = typeof size === 'number' && size > 0 ? size : 28
			// 主题尚未取回时先渲染占位并触发一次加载；数据到达后订阅者会重渲染。
			if (faThemeCache === null) void faThemeWarmup()
			let icon = null
			try {
				const provider = faCurrentProvider()
				const bindings = iconBindings
				// 用户绑定优先：绑定是显式指定，命中即用。
				const bound = resolveWithBindings(provider, bindings, name, iconVariantId)
				// 但只有"精确命中"才算该库认识这个文件；仅靠主题兜底图标说明它没有对应图标，
				// 此时改渲染备选徽标（透明背景 + 扩展名文字），与用户要求一致。
				const exact = typeof provider.resolveExact === 'function'
					? provider.resolveExact(name, iconVariantId)
					: null
				const hasBinding = iconHasBinding(bindings, name)
				icon = (exact !== null || hasBinding) ? bound : null
			} catch (err) { icon = null }
			if (icon === null) return FaExtBadge(name, s)
			return react.createElement('span', {
				'aria-hidden': true,
				style: {
					width: s + 'px', height: s + 'px', flex: 'none',
					display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
				},
				dangerouslySetInnerHTML: {
					__html: '<svg xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s
						+ '" viewBox="' + icon.box + '" aria-hidden="true" focusable="false">' + icon.body + '</svg>',
				},
			})
		}
		// 上传中：小转圈。纯 CSS 动画，不引入额外依赖。
		// 上传中：**弧线**转圈（SVG stroke-dasharray），不是 border 四分之一圆。
		//
		// 为什么用 SVG：border 方案本质是"一个方框只有上边有色"，转起来边角是
		// 直的、首尾有硬切口，看着廉价。真圆环用 circle + dasharray 能画出平滑的
		// 弧段，配上 round 线帽首尾都是圆头，视觉上干净得多。
		//
		// @param {number} size 直径（px）
		function FaSpinner(props) {
			// 作为 React 组件使用时首参是 props；直接调用时也允许传数字。
			const raw = typeof props === 'number' ? props : (props && typeof props.size === 'number' ? props.size : 14)
			const s = raw > 0 ? raw : 14
			const sw = Math.max(1.6, Math.round(s * 0.14 * 10) / 10)
			// 半径按线宽内缩，否则描边会被 viewBox 裁掉一半
			const r = (12 - sw) / 2
			const c = 2 * Math.PI * r
			return react.createElement('svg', {
				width: s, height: s, viewBox: '0 0 12 12', 'aria-label': '上传中', role: 'img',
				style: { display: 'inline-block', flex: 'none', animation: 'dfa-spin 0.75s linear infinite' },
			},
			// 底环：低透明度，给出完整的圆形轮廓，让缺口看起来是"进度"而非"残缺"
			react.createElement('circle', {
				cx: 6, cy: 6, r,
				fill: 'none',
				stroke: 'currentColor',
				strokeWidth: sw,
				opacity: 0.18,
			}),
			// 弧段：取圆周的 30%，round 线帽让两端是圆头
			react.createElement('circle', {
				cx: 6, cy: 6, r,
				fill: 'none',
				stroke: 'currentColor',
				strokeWidth: sw,
				strokeLinecap: 'round',
				strokeDasharray: (c * 0.3).toFixed(2) + ' ' + (c * 0.7).toFixed(2),
				// 把弧段起点挪到 12 点方向，视觉上更自然
			transform: 'rotate(-90 6 6)',
			}),
			)
		}
		// 重试按钮：上传失败时替代 ×，点它重新执行一次 fill。
		function FaRetryButton(props) {
			const fn = props !== null && props !== void 0 && typeof props.onClick === 'function' ? props.onClick : () => {}
			return react.createElement('button', {
				type: 'button', className: 'dfa-retry', title: '重试上传', 'aria-label': '重试上传',
				onClick: (ev) => {
					if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
					fn()
				},
				style: {
					position: 'absolute', top: '6px', right: '6px', zIndex: 1,
					width: '20px', height: '20px', padding: 0,
					borderRadius: '50%', border: 'none', cursor: 'pointer',
					background: 'var(--dsw-alias-state-error-primary, #e5484d)',
					color: '#fff', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
				},
			}, react.createElement('svg', { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
				react.createElement('path', { d: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7', stroke: 'currentColor', strokeWidth: '2.2', strokeLinecap: 'round', strokeLinejoin: 'round' }),
			))
		}
		// 官方移除按钮：18px 圆形，悬停卡片时出现（CSS 控制），触摸设备常显
		//
		// 只接受**真实用户点击**（ev.isTrusted）。历史上审计日志出现过 reason=card-x
		// 但用户坚称没点叉的情况——正常浏览器事件是不可伪造的，所以这一层能挡住
		// 程序化合成的事件（例如父级 onClick 冒泡、或测试/自动化误触）。
		function FaRemoveButton(onClick, title) {
			const label = title !== void 0 ? title : '移除'
			return react.createElement('button', {
				type: 'button', className: 'dfa-remove', title: label, 'aria-label': label,
				onClick: (ev) => {
					if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
					if (ev && typeof ev.preventDefault === 'function') ev.preventDefault()
					// isTrusted 为 false 说明不是真人点出来的 → 忽略，避免误删附件。
					if (ev && ev.isTrusted === false) return
					onClick()
				},
			},
				react.createElement('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
					react.createElement('path', { d: 'M2.4 2.4 9.6 9.6M9.6 2.4 2.4 9.6', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round' }),
				),
			)
		}
		// 文件类型图标（旧版灰底扩展名缩写），保留给非卡片场景
		function fileGlyph(name) {
			const ext = (fileExt(name) || '').toUpperCase().slice(0, 4) || 'FILE'
			return react.createElement('svg', { width: 18, height: 20, viewBox: '0 0 18 20', 'aria-hidden': true, style: { display: 'block' } },
				react.createElement('path', { d: 'M3 1h8l4 4v14a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1z', fill: 'rgba(128,128,128,0.22)', stroke: 'currentColor', strokeWidth: 1 }),
				react.createElement('path', { d: 'M11 1v4h4', fill: 'none', stroke: 'currentColor', strokeWidth: 1 }),
				react.createElement('text', { x: 9, y: 14, textAnchor: 'middle', fontSize: 5.5, fill: 'currentColor', fontFamily: 'monospace' }, ext),
			)
		}

		// 输入框内附件条（conversation.input.attachments 槽，shadow 原生 ComposerAttachments）：
		// 视觉与 @deepseek-ai/dsh-client-ui-attachment 的官方附件条一致：
		//   图片 = 64×64 圆角缩略图；文档 = 240×64 文件卡（28px 类型徽标 + 文件名 + 「扩展名 大小」）；
		//   移除按钮 18px 圆形、悬停出现；整条横向排列、溢出横向滚动、滚动条隐藏。
		// 溢出翻页：垂直滚轮转为横向滚动（非 passive 监听才可 preventDefault），
		// 两端按滚动几何渲染圆形箭头按钮，行为对齐官方 AttachmentRail。
		// 双向同步：草稿里的 @引用 chip 被删后，对应卡片自动消失（见下方 prune 轮询）。
		// ---- 上传中的发送按钮反馈（用户第 4 条）----
		//
		// 目标：上传进行中时，右下角的发送键变成"弧线转圈 + 淡蓝底"，
		// 既给出进度，又让用户一眼看出此刻不该发（半成品发出去模型读到的是空文件）。
		//
		// 为什么用 DOM 接管而不是 slot：发送按钮由 dsh 自己渲染，没有可替换的槽；
		// 我们只能就地改它的样式与内容，并在 UI 重渲染后重新施加。
		// 用 MutationObserver + 定时兜底维持效果，与原生📎的劫持同款套路。
		const sendBtnPatched = new WeakMap() // button -> 原始 HTML/样式快照

		// WeakMap 不可迭代、也没有 size，而「到期唤醒」需要知道
		// 「还有没有按钮处于上传态」和「最早什么时候到期」。
		// 用两个标量补上这两个信息，比换成 Map 更安全（不会拉住 DOM 节点）。
		let sendPatchedCount = 0
		let sendPatchedAt = 0
		/**
		 * 把「最近一次进入上传态的时间」往前拨。
		 *
		 * 唯一用途是让回归测试能在不真等 120 秒的前提下验证到期唤醒。
		 * 必须同时调所有已打补丁按钮的 startedAt：syncSendButton 判定过期
		 * 用的是每个按钮自己的 prev.startedAt，而到期唤醒用的是
		 * scheduleExpiryWake 里的 sendPatchedAt。两者若不同步，
		 * 定时器醒了但 syncSendButton 仍认为"没过期"——什么都不会发生。
		 * 生产代码从不调用。
		 * @param {number} t 时间戳
		 */
		function __setSendPatchedAtForTest(t) {
			if (typeof t !== 'number' || !Number.isFinite(t)) return
			sendPatchedAt = t
		}

		/**
		 * 判断一个按钮是不是 composer 的主提交键（发送 / 停止）。
		 *
		 * **0.26.0 的关键修正：身份判定不再只靠 aria-label。**
		 *
		 * 旧实现的病灶：官方在对话进行中把按钮从「发送消息」换成
		 * 「停止生成」，而这里 `/停止|stop/ → return false`。
		 * 于是官方一换文案，插件就**认不出那个按钮了**——
		 * 已施加的临时态再也撤销不掉，界面永久卡在转圈 + 不可点。
		 *
		 * 改用**元素身份**做第一判据（`sendBtnPatched` 里记着接手过的元素），
		 * aria-label 只作为「首次发现新按钮」时的辅助线索。
		 * 这样官方怎么换文案都不影响撤销路径。
		 *
		 * @param {object} btn 按钮元素
		 * @returns {boolean}
		 */
		function isSendLikeButton(btn) {
			// 1) 本插件正在接管这个元素 → 无条件认它（撤销必须能走到）
			if (sendBtnPatched.has(btn)) return true
			// 2) 兼容旧标记（热重载前留下的残态）
			if (btn.getAttribute('data-dfa-uploading') === '1') return true
			// 3) 首次发现：才退回到 aria-label 文案匹配
			const label = String(btn.getAttribute('aria-label') || '')
			if (label === '') return false
			// 停止键不参与**首次接管**（上传中不该把停止键改成转圈），
			// 但它一旦被接管过，第 1 条就会让它走撤销路径。
			if (/停止|stop/i.test(label)) return false
			return /发送|send|queue|steer|排队|插话/i.test(label)
		}


		/** 该按钮是否正被本插件置为上传态。 */
		function isPatchedSendButton(btn) {
			return btn.getAttribute('data-dfa-uploading') === '1'
		}


		// （0.26.0 删除）此处原有 sendSpinnerSvg()：手工拼一段 SVG 塞进按钮。
		// 既然接管已改为纯 CSS（::after 伪元素画环），这个函数没有调用方了。
		// 留着它就是审查报告点名的"碎片代码"——死函数会让后来者以为还有第二条视觉路径。

		// 上传态最长保持时间：超时强制还原，防止任何漏还原把发送键永久锁死。
		// 发送控件必须"宁可早还原，也不可一直禁用"——用户发不出消息比误发严重得多。
		const SEND_UPLOAD_MAX_MS = 120000

		/**
		 * 画一段弧线 spinner（真弧线，不是缺口圆环）。
		 *
		 * 用 SVG stroke-dasharray 画约 30% 周长的弧，圆头收尾，
		 * 与 dsh 官方转圈的视觉语言一致。
		 * @returns {object} SVG 元素
		 */
		function sendArcSpinner() {
			const NS = 'http://www.w3.org/2000/svg'
			const svg = document.createElementNS(NS, 'svg')
			svg.setAttribute('width', '18')
			svg.setAttribute('height', '18')
			svg.setAttribute('viewBox', '0 0 12 12')
			svg.setAttribute('aria-hidden', 'true')
			svg.setAttribute('data-dfa-spinner', '1')
			svg.style.display = 'block'
			svg.style.animation = 'dfa-spin 0.75s linear infinite'
			// 周长 2πr = 2π·5 ≈ 31.42；弧长取 ~30% ≈ 9.4，余下留空，
			// 转起来才看得出是"一段弧在跑"而不是缺口圆环。
			const arc = document.createElementNS(NS, 'circle')
			arc.setAttribute('cx', '6')
			arc.setAttribute('cy', '6')
			arc.setAttribute('r', '5')
			arc.setAttribute('fill', 'none')
			arc.setAttribute('stroke', 'currentColor')
			arc.setAttribute('stroke-width', '1.8')
			arc.setAttribute('stroke-linecap', 'round')
			arc.setAttribute('stroke-dasharray', '9.4 22')
			arc.setAttribute('transform', 'rotate(-90 6 6)')
			svg.appendChild(arc)
			return svg
		}

		/**
		 * 把一个发送按钮置为「上传中」，**真正接管**它的显示。
		 *
		 * 与 0.26/0.27 的区别（用户明确指出两者的不同）：
		 *   之前：只加一个属性，用 CSS `::after` 在官方图标**旁边**画个圈
		 *         → 官方箭头还在，视觉上是「箭头 + 圈」叠在一起（用户截图所见）
		 *   现在：把官方子节点整体挪进隐藏容器，换上自己的弧线 spinner
		 *         → 画面上只有弧线在转，没有重影
		 *
		 * 但仍守「临时」二字：
		 *   - 官方节点**不销毁**，只是暂存在 .dfa-takeover-held 里
		 *   - 交还时原样放回（顺序、属性都不变）
		 *   - 上传一结束立刻交还
		 *
		 * @param {object} btn 按钮元素
		 */
		function applyUploadingToSendButton(btn) {
			const prev = sendBtnPatched.get(btn)
			if (prev !== void 0) return
			// 快照官方内容：把现有子节点挪进隐藏容器（不删除）
			const held = document.createElement('span')
			held.className = 'dfa-takeover-held'
			held.setAttribute('aria-hidden', 'true')
			let moved = 0
			try {
				// 显式摘下再挂上，**不依赖 appendChild 的隐式搬移语义**。
				// 真实 DOM 里 appendChild 会自动把节点从原父节点移除，
				// 但那是个隐式副作用；一旦宿主/测试环境的行为不完全一致
				// （例如桩没有自动移除），这里就会变成死循环或残留节点。
				// 显式 removeChild + appendChild 才是确定的。
				while (btn.firstChild !== null && btn.firstChild !== undefined) {
					const node = btn.firstChild
					try { btn.removeChild(node) } catch (err) { break }
					held.appendChild(node)
					moved += 1
				}
			} catch (err) { moved = 0 }
			// 接管层：只放弧线
			const visual = document.createElement('span')
			visual.className = 'dfa-takeover-visual'
			visual.appendChild(sendArcSpinner())
			try {
				btn.appendChild(held)
				btn.appendChild(visual)
			} catch (err) { /* 忽略：结构异常时退化为纯样式接管 */ }

			sendBtnPatched.set(btn, {
				background: btn.style.background,
				opacity: btn.style.opacity,
				pointerEvents: btn.style.pointerEvents,
				held, visual, moved,
				startedAt: Date.now(),
			})
			sendPatchedCount += 1
			sendPatchedAt = Date.now()
			btn.setAttribute('data-dfa-uploading', '1')
			ca('send.apply', {
				aria: btn.getAttribute('aria-label') || '',
				heldChildren: moved,
			}, 'send-apply:' + (btn.getAttribute('aria-label') || ''))
		}

		/**
		 * 交还发送键：把官方原节点原样放回，清掉插件痕迹。
		 *
		 * 接管时只是「挪走」而非「删除」，所以这里放回去就能恢复原状，
		 * 不需要重画图标、也不需要记快照 HTML。
		 *
		 * @param {object} btn 按钮元素
		 */
		function restoreSendButton(btn) {
			const prev = sendBtnPatched.get(btn)
			if (prev !== void 0) {
				try {
					// 先摘掉自己的接管层
					if (prev.visual !== undefined && prev.visual.parentNode === btn) btn.removeChild(prev.visual)
					// 再把官方节点挪回来（保持原顺序）——同样显式移除
					while (prev.held.firstChild !== null && prev.held.firstChild !== undefined) {
						const node = prev.held.firstChild
						try { prev.held.removeChild(node) } catch (err) { break }
						btn.appendChild(node)
					}
					if (prev.held.parentNode === btn) btn.removeChild(prev.held)
				} catch (err) { /* 忽略：交还失败也必须继续清标记 */ }
				btn.style.background = prev.background
				btn.style.opacity = prev.opacity
				btn.style.pointerEvents = prev.pointerEvents
				sendBtnPatched.delete(btn)
				sendPatchedCount = Math.max(0, sendPatchedCount - 1)
				if (sendPatchedCount === 0) sendPatchedAt = 0
			}
			btn.removeAttribute('data-dfa-uploading')
		}

		/**
		 * 按当前上传状态刷新发送按钮外观。
		 *
		 * 安全约束（发送控件，必须保守）：
		 *  1. 只要还有上传在跑，就保持上传态；
		 *  2. 没有任何上传（countUploading()===0）时**必须还原**，不做二次判断；
		 *  3. 上传态超过 SEND_UPLOAD_MAX_MS 强制还原——宁可让用户发出半成品，
		 *     也不能让他彻底发不出消息；
		 *  4. 只加强制兜底：visibilitychange / 定时 都会走这里。
		 */
		/**
		 * 按当前上传状态刷新发送按钮。
		 *
		 * **临时接管的三条硬规则（0.26.0 重申）：**
		 *
		 *  1. **只有上传在跑时才接管**（`busy`）。上传一结束立刻撤销，
		 *     不做"顺手留着""等下一次再说"这类延后。
		 *  2. **只接管还没进入其它语义的发送键。** 官方在对话进行中会把按钮
		 *     换成「停止生成」——那是**另一套交互**，此时上传早已结束，
		 *     插件不该、也不能把它改成转圈。所以施加前先看它当前语义。
		 *  3. **接管过的元素必须能被找回并撤销。** 除了按 label 扫，
		 *     还扫一遍 `data-dfa-uploading`，确保身份漂移后残留态也能清掉。
		 *
		 * 为什么第 2 条重要：旧实现 `busy` 为真时无差别接管所有匹配按钮，
		 * 把用户正在等的「停止生成」也覆盖成转圈——那不是保护，是干扰。
		 */
		function syncSendButton() {
			if (typeof document === 'undefined') return
			const busy = countUploading() > 0
			const now = Date.now()
			let cards = []
			try { cards = Array.from(document.querySelectorAll('[data-composer-card]')) } catch (err) { cards = [] }
			for (const card of cards) {
				let btns = []
				try {
					// 同时扫两类：带 aria-label 的候选 + 任何残留接管标记的按钮。
					// 后者保证"官方把按钮换掉/换文案"后，残留态仍能被撤销。
					btns = Array.from(card.querySelectorAll('button[aria-label], [data-dfa-uploading="1"]'))
				} catch (err) { btns = [] }
				for (const btn of btns) {
					const prev = sendBtnPatched.get(btn)
					// 已经接管过（元素身份还在）→ 只判断"继续 / 撤销"
					if (prev !== void 0) {
						const expired = sendPatchedAt !== 0 && (now - sendPatchedAt) > SEND_UPLOAD_MAX_MS
						if (busy && !expired) continue
						restoreSendButton(btn)
						continue
					}
					// **残留接管标记**（元素身份已丢：官方重建过按钮，或插件热重载）
					// → 必须无条件撤销。这条判据必须排在身份判定**之前**，
					// 否则像「停止生成」这种 label 会被 isSendLikeButton 直接否掉，
					// 残留的 pointer-events:none / 转圈就永远清不掉。
					if (isPatchedSendButton(btn)) {
						restoreSendButton(btn)
						continue
					}
					// 从未接管 → 必须通过身份判定，且必须是"发送类"而非"停止类"
					if (!isSendLikeButton(btn)) continue
					// 只有上传进行中才施加；空闲时不占位
					if (!busy) continue
					// 停止键是"中断生成"，不是"发送"。上传期间它也不该被占位。
					// （isSendLikeButton 已排除，这里再挡一次：两道判据都在，
					//  任何一道未来被改动都不会让停止键被误接管。）
					const label = String(btn.getAttribute('aria-label') || '')
					if (/停止|stop/i.test(label)) continue
					applyUploadingToSendButton(btn)
				}
			}
		}


		/**
		 * 安装发送按钮状态同步。
		 *
		 * 三条事件驱动路径，**不含定时轮询**：
		 *   1) attachedListeners —— 上传状态（countUploading）变化时立刻刷新
		 *   2) MutationObserver    —— dsh 自己重渲染按钮后重新施加
		 *   3) SEND_UPLOAD_MAX_MS   —— 到点触发一次强制还原（见下）
		 *
		 * 旧实现另有一个 `setInterval(syncSendButton, 500)`，理由写的是
		 * "dsh 自己重渲染按钮后重新施加"。但观察器已经是
		 * `{ childList: true, subtree: true }`，按钮重渲染必然产生
		 * 子节点增删 → 观察器一定被触发。那个定时器唯一还在做的事是
		 * **让超时判断有机会执行**（过期还原依赖 time 流逝而非 DOM 变化）。
		 *
		 * 所以这里不保留定时器，改成：只有确实存在"已打补丁但未还原"的按钮时，
		 * 才为那个按钮排一次到期唤醒。没有上传态时完全不占定时器。
		 *
		 * @returns {{ observer: object, timer: number|null }|null}
		 */
		function installSendButtonSync() {
			if (typeof document === 'undefined' || document.body === null) return null
			const observer = new MutationObserver(() => syncSendButton())
			try { observer.observe(document.body, { childList: true, subtree: true }) } catch (err) { /* 忽略 */ }
			// 上传状态一变就同步，不等观察器
			attachedListeners.add(syncSendButton)
			syncSendButton()
			// 只为"当前正处上传态"的按钮排一次到期唤醒。
			// 没有补丁态时返回 null，生命周期清理里 clearInterval(null) 是安全的。
			const timer = scheduleExpiryWake()
			return { observer, timer }
		}

		/**
		 * 若存在已打补丁的发送按钮，安排一次到期唤醒（唯一必要的定时）。
		 *
		 * 这不是轮询：它只在**确实有按钮处于上传态**时排一次，
		 * 到点执行一次还原判断后就结束。没有上传态时根本不排。
		 *
		 * 注意 sendBtnPatched 是 WeakMap，**不可迭代**，所以这里不能在
		 * 一张表上遍历求最早到期时刻。改用两个模块级标量记录：
		 *   sendPatchedCount —— 当前有多少按钮处于上传态（WeakMap 不支持 size）
		 *   sendPatchedAt    —— 最近一次进入上传态的时间（所有补丁同步开始）
		 *
		 * @returns {number|null} 定时器 id；无需唤醒时为 null
		 */
		function scheduleExpiryWake() {
			if (sendPatchedCount === 0 || sendPatchedAt === 0) return null
			const delay = Math.max(0, (sendPatchedAt + SEND_UPLOAD_MAX_MS) - Date.now()) + 50
			return setTimeout(() => { syncSendButton() }, delay)
		}

		// 待确认清扫的状态。用模块级变量而非 useRef，是为了让测试能直接驱动它
		// （测试环境没有真实 React 生命周期，useRef 里的值不好取）。
		// 草稿清空后：
		//   先摘卡片、保留文件 → 记进 pendingSweep
		//   CONFIRM_MS 后 → 只有**从未在聊天区出现过**的路径才回收
		//
		// 判据是 sentPaths（见 09-chat-render.js）：消息发出后才会被渲染，
		// 渲染时才登记路径。手动删光 chip 不产生新消息，故这些路径不会出现在里面。
		let pendingSweepState = null // { sid, entries:[], at:number }

		// 草稿清空后，等待确认"是否真的发送"的时间窗（毫秒）。
		// 期间卡片先消失、文件保留；到期后没进过聊天区的副本才回收。
		const CONFIRM_MS = 3000

		/**
		 * 执行/检查延迟清扫。
		 * @param {boolean} onlyWhenDue 为 true 时只在 CONFIRM_MS 到期后执行；
		 *        为 false 时立即执行（测试用）。
		 */
		/**
		 * 记下一批"草稿已清空但去向未定"的附件，交给 runPendingSweep 判定。
		 *
		 * 抽成独立函数是为了让测试能直接驱动（不必模拟整个 React 生命周期）。
		 *
		 * @param {string} sid 会话 id
		 * @param {Array} entries 待判定的附件条目
		 */
		function queueSweep(sid, entries) {
			if (!Array.isArray(entries) || entries.length === 0) return
			// 外部引用（@ 来的文件）不进清扫队列：它们指向用户自己的文件，
			// 无论草稿怎么变都不该被删。见 05-intake.js 的 attachReferencedPath。
			const own = entries.filter((e) => e !== null && e !== void 0 && e.referenced !== true)
			// 「图片消失」的关键现场：谁进了待删队列、谁被 referenced 挡下
			ca('sweep.queue', {
				sid, total: entries.length, queued: own.length,
				paths: own.map((e) => e.name).slice(0, 10),
				skippedReferenced: entries.length - own.length,
			})
			if (own.length === 0) return
			pendingSweepState = { sid, entries: own, at: Date.now() }
		}

		/**
		 * 让「草稿里被 @ 引用的文件」也有卡片。
		 *
		 * 用户的要求：引用一个文件，不管是拖进来的还是 @ 来的，
		 * 输入框里都该有对应的卡片。
		 *
		 * 与插件自身上传的卡片的区别，只在 `referenced` 这个标记上：
		 * 这类卡**永不触发文件删除**（见 attachReferencedPath 的说明）。
		 *
		 * 只处理「看起来像本机路径」的引用：
		 *   - 会话引用 @[label](dsh-session:...) → 不是路径，跳过（归官方）
		 *   - 带协议的 URL / 空串       → 跳过
		 * 文件夹引用也建卡，但保持 isFolder 语义（暂按文件卡展示，位置留给后续扩展）。
		 *
		 * @param {string} sid 会话 id
		 * @param {Array} occ 草稿投影里的引用出现位置
		 */
		function syncReferencedCards(sid, occ) {
			if (!Array.isArray(occ) || occ.length === 0) return
			if (typeof sid !== 'string' || sid === '') return
			for (let i = 0; i < occ.length; i++) {
				const o = occ[i]
				if (o === null || typeof o !== 'object') continue
				// 会话 / 子智能体引用：**绝不归本插件管**（用户要求 3）
				if (typeof o.appearance === 'string' && o.appearance === 'session') continue
				// 文本里拿不到可判定的路径就跳过
				const raw = typeof o.ref === 'string' && o.ref !== '' ? o.ref
					: (typeof o.clipboardText === 'string' ? o.clipboardText : '')
				if (raw === '' || raw.charAt(0) !== '@') continue
				let p = raw.slice(1)
				if (p.charAt(0) === '"') {
					p = p.slice(1)
					if (p.charAt(p.length - 1) === '"') p = p.slice(0, -1)
				}
				if (p === '') continue
				// 只看路径形态：排除 URL、会话 wire 格式、以及不像路径的 token
				if (/^[a-z][a-z0-9+.-]*:/i.test(p) && !/^[A-Za-z]:[\\/]/.test(p)) continue
				if (p.indexOf('dsh-session:') >= 0) continue
				// **统一成绝对路径（0.29.0 用户要求）。**
				//
				// 官方 `@` 补全插入的是工作区相对路径（`src/a.md`），而官方
				// file 引用的 codec 是恒等映射（serialize: ref => ref）——
				// 模型最终看到的就是这个相对路径，得自己猜工作区根，
				// 实测因此反复试探、耗掉不少上下文。
				//
				// 解析不出来（无会话根 / 越界 ../）时 absolutePath 原样返回，
				// 此时行为与改造前一致，不会把路径弄坏。
				const abs = absolutePath(p, currentWorkspaceRoot(sid))
				try { attachReferencedPath(abs, sid, refBasename(p)) } catch (err) { /* 忽略：建卡失败不影响输入 */ }
			}
		}

		function runPendingSweep(onlyWhenDue) {
			const pend = pendingSweepState
			if (pend === null) return
			if (onlyWhenDue === true && (Date.now() - pend.at) < CONFIRM_MS) return
			pendingSweepState = null
			for (const e of pend.entries) {
				// ---- 删除判据（0.27.0 改造）----
				//
				// 旧判据是 `sentPaths.has(e.path)`：字符串精确相等，且 sentPaths
				// 只能由聊天区渲染时的正则扫描写入。那个正则要求 `@` 前是空白，
				// 而中文紧邻 `@`（用户输入常态）时匹配失败 → 路径没被登记
				// → 已发出的附件被当孤儿真删（image-6.png 事故的直接原因）。
				//
				// 现在改为按**规范键**比对（canonicalPath），四种路径写法归一，
				// 渲染登记与这里用的是同一把尺子，不再受文本粘连影响。
				const sent = hasSentCanonical(e.path)
				if (sent) {
					ca('sweep.keep-sent', { name: e.name, path: e.path }, 'keep:' + e.path)
					continue
				}
				// **这是「图片消失」的最终判决点。**
				// 判据只有 sentPaths：渲染过 = 发过 = 保留；没渲染过 = 当手动删 = 回收。
				ca('sweep.release', {
					name: e.name, path: e.path,
					seen: e.seen === true,
					waitedMs: Date.now() - pend.at,
					sentPathsSize: sentPaths.size,
				})
				try { requestRelease(e.path, 'draft-cleared-manual') } catch (err) { /* 忽略 */ }
			}
		}

		function FaAttachments() {
			const [, force] = react.useState(0)
			react.useEffect(() => {
				const fn = () => force(n => n + 1)
				attachedListeners.add(fn)
				return () => { attachedListeners.delete(fn) }
			}, [])
			const railRef = react.useRef(null)
			const countRef = react.useRef(null)
			// 边缘箭头可见性：由滚轮/滚动/条目数/尺寸变化共同决定
			const [edges, setEdges] = react.useState({ left: false, right: false })
			function updateEdges() {
				const el = railRef.current
				if (el === null) return
				const left = el.scrollLeft > 1
				const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 1
				setEdges(prev => (prev.left === left && prev.right === right ? prev : { left, right }))
			}
			react.useEffect(() => {
				const el = railRef.current
				if (el === null) return
				let disconnect = () => {}
				if (typeof ResizeObserver !== 'undefined') {
					const observer = new ResizeObserver(updateEdges)
					observer.observe(el)
					disconnect = () => { observer.disconnect() }
				}
				// 垂直滚轮 → 横向平移；deltaMode 三档（像素/行/页）按官方换算
				const onWheel = (ev) => {
					if (ev.deltaY === 0 && ev.deltaX === 0) return
					const mode = ev.deltaMode
					const scale = mode === 1 ? 16 : (mode === 2 ? el.clientWidth : 1)
					ev.preventDefault()
					const left = ev.deltaX !== 0
						? ev.deltaX * scale
						: Math.sign(ev.deltaY) * Math.min(Math.abs(ev.deltaY) * scale, 60)
					el.scrollBy({ left, behavior: 'auto' })
				}
				el.addEventListener('wheel', onWheel, { passive: false })
				el.addEventListener('scroll', updateEdges, { passive: true })
				updateEdges()
				return () => {
					disconnect()
					el.removeEventListener('wheel', onWheel)
					el.removeEventListener('scroll', updateEdges)
				}
			})
			// ---- 草稿清空后：区分「发送」与「手动全选删除」 ----
			//
			// 两者在快照上完全一样（occurrences 变空）。前两轮用 phase 区分，
			// 全部失败 —— 读 dsh 源码后确认：普通发送走 beginDetached，
			// phase 直接就是 "plain"，**只有命令型消息（/xxx）才经过 submitting**。
			// 所以 phase 里根本没有"普通发送中"这个状态。
			//
			// 现在用的判据是**聊天区渲染过的引用集合**（chatSentRefs）：
			// 发送成功后那条消息会被渲染，其中的 @路径 会被 chat 渲染器登记进来。
			// 手动删光 chip 不会产生新消息，因此这些路径从未出现在聊天区。
			//
			//   草稿清空 → 摘卡片、保留文件，进入待确认
			//   CONFIRM_MS 后再看：
			//     路径出现在 chatSentRefs → 确实发出去了，文件保留
			//     路径没出现过            → 手动删除，回收副本
			//
			// 这个判据不依赖 dsh 内部状态机，只依赖"消息里到底有没有这条引用"，
			// 语义上就是我们要问的问题本身。

			const hadOcc = react.useRef(false)

			react.useEffect(() => {
				const tick = () => {
					const snap = readShellSnapshot(bridge.shell)
					const occ = snap && Array.isArray(snap.occurrences) ? snap.occurrences : null
					const sid = bridge.sessionId
					if (occ === null || sid === '') return
					const has = occ.length > 0

					// 到期的待确认清扫（只在时间到了才执行）
					runPendingSweep(true)

					if (has) {
						hadOcc.current = true
						// 先把「@ 引用但还没有卡」的路径补上卡片（用户要求 1）：
						// 不管文件是拖进来的还是 @ 引用的，输入框里有引用就该有卡。
						syncReferencedCards(sid, occ)
						pruneAttached(sid, occ)
						return
					}
					// 草稿清空：先摘卡片、保留文件，等确认。
					if (hadOcc.current) {
						hadOcc.current = false
						const doomed = []
						for (const e of attached.values()) {
							if (e.sessionId !== sid) continue
							doomed.push(e)
						}
						clearAttachedFor(sid)
						if (doomed.length > 0) {
							queueSweep(sid, doomed)
						}
					}
				}
				// ---- 订阅优先，轮询兜底（0.29.0 改造）----
				//
				// tick 读草稿投影里的 occurrences，决定「哪些附件还算被引用」，
				// 是回收判定的唯一输入 —— **漏一次就是数据丢失**（§6.1 三次事故）。
				//
				// 0.28.x 之前这里只有 200ms 轮询，注释写着「官方没有草稿订阅能力」。
				// **那句话是错的**：shell.state 是 createSnapshotStore(compose()) 的产物，
				// 而 createSnapshotStore 返回 { getSnapshot, subscribe, update, set }
				// （已在 app.asar 的 web-frontend 包里核实实现）。
				//
				// 它当时从未生效的真正原因是**挂载顺序**：本 effect 在首次挂载时运行，
				// 而 bridge.shell 由 FaBridge 自己的 effect 稍后才赋值 —— 此刻读到的是 null，
				// 订阅分支直接跳过；随后轮询被无条件装上，于是只有轮询在跑。
				//
				// 现在的策略：
				//   1. 先尽力订阅（bridge.shell 可用时）
				//   2. shell 还没就绪 → 短间隔重试接入，最多 RETRY 次
				//   3. 订阅成功 → **不装轮询**（避免双跑）
				//   4. 订阅始终失败 → 保留轮询兜底（宁可多跑，也不能漏判）
				let unsubscribe = null
				let timer = null
				let retryTimer = null
				let retries = 0
				const RETRY_MAX = 25 // 25 × 120ms ≈ 3s，足够等 FaBridge 挂载
				const trySubscribe = () => {
					if (typeof unsubscribe === 'function') return true
					try {
						const st = bridge.shell === null ? null : bridge.shell.state
						if (st !== null && st !== void 0 && typeof st.subscribe === 'function') {
							unsubscribe = st.subscribe(tick)
							// 订阅已生效：立刻停掉兜底轮询，避免双跑
							if (timer !== null) { clearInterval(timer); timer = null }
							return true
						}
					} catch (err) { unsubscribe = null }
					return false
				}
				// 首次尝试
				if (!trySubscribe()) {
					// shell 尚未就绪：短间隔重试（FaBridge 挂载后就能接上）
					retryTimer = setInterval(() => {
						retries += 1
						if (trySubscribe() || retries >= RETRY_MAX) {
							clearInterval(retryTimer)
							retryTimer = null
							// 放弃订阅 → 确保轮询在跑（兜底）
							if (typeof unsubscribe !== 'function' && timer === null) timer = setInterval(tick, 200)
						}
					}, 120)
					// 兜底轮询也先装上：万一订阅始终接不上，判据仍然有输入
					timer = setInterval(tick, 200)
				}
				return () => {
					if (timer !== null) clearInterval(timer)
					if (retryTimer !== null) clearInterval(retryTimer)
					if (typeof unsubscribe === 'function') { try { unsubscribe() } catch (err) { /* 忽略 */ } }
				}
			}, [])



			const sid = bridge.sessionId
			// **卡片可见性判据（0.29.3 修「切换会话后卡片消失」）**
			//
			// 旧实现只按 `e.sessionId === bridge.sessionId` 过滤，而 bridge.sessionId
			// 由 FaBridge 的 effect 写入 —— 切换会话的瞬间它仍是**上一个会话**的 id，
			// 于是旧会话的卡片被隐藏；切回来时又要等一次 effect 才恢复，
			// 用户看到的就是「卡片没了，等输入框更新才回来」。
			//
			// 真正的判据应该是**当前草稿是否还引用着这个路径**，而不是 ID 是否相等：
			// 只要这份引用还在输入框里，对应的卡片就该在。
			// 这里用草稿 occurrences 做正向确认，ID 只作为「拿不到草稿时」的兜底。
			let liveKeys = null
			try {
				const snap = readShellSnapshot(bridge.shell)
				const occ = snap && Array.isArray(snap.occurrences) ? snap.occurrences : null
				if (occ !== null) {
					liveKeys = new Set()
					for (const o of occ) {
						if (o === null || typeof o !== 'object') continue
						const raw = typeof o.clipboardText === 'string' && o.clipboardText !== '' ? o.clipboardText
							: (typeof o.ref === 'string' ? o.ref : '')
						if (raw === '') continue
						let body = raw.charAt(0) === '@' ? raw.slice(1) : raw
						if (body.charAt(0) === '"') {
							body = body.slice(1)
							if (body.charAt(body.length - 1) === '"') body = body.slice(0, -1)
						}
						const k = canonicalPath(body)
						if (k !== '') liveKeys.add(k)
					}
				}
			} catch (err) { liveKeys = null }
			const entries = Array.from(attached.values()).filter(e => {
				// 拿不到草稿（桥未就绪 / 尚无快照）→ 退回 ID 过滤，保持旧行为
				if (liveKeys === null) {
					if (sid === '') return true
					return e.sessionId === sid || e.sessionId === ''
				}
				// 草稿里正引用着这个路径 → 无论 sessionId 是否已刷新，都显示
				const key = canonicalPath(e.path)
				if (key !== '' && liveKeys.has(key)) return true
				// 上传中（还没插 chip）的卡片也必须可见，否则拖入即消失
				if (e.status === 'uploading') return true
				return false
			})
			if (entries.length === 0) return null
			// 新增条目时滚到末尾（与官方一致），静默处理 scrollLeft
			const grew = countRef.current !== null && entries.length > countRef.current
			countRef.current = entries.length
			if (grew && railRef.current !== null) {
				const el = railRef.current
				requestAnimationFrame(() => { try { el.scrollLeft = el.scrollWidth - el.clientWidth } catch (err) { /* 忽略 */ } })
			}
			const page = (dir) => {
				const el = railRef.current
				if (el === null) return
				const reduce = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
					&& window.matchMedia('(prefers-reduced-motion: reduce)').matches
				el.scrollBy({ left: dir * Math.max(el.clientWidth - 64, 200), behavior: reduce ? 'auto' : 'smooth' })
			}
			const rail = react.createElement('div', { className: 'dfa-rail', ref: railRef },
				entries.map(e => {
					// 移除：清草稿引用 → 摘除条目 → 回收独占副本（顺序见 HANDOFF §6.2）。
					// 文本卡片从不插 @引用，因此不需要扫草稿（sweepDraft=false）：
					// 让它去扫只会白跑，还可能误删用户手工输入的、恰好指向同名 .txt 的引用。
					// 移除：先清草稿里指向它的 @chip，再摘卡片，最后回收副本。
					// 顺序见 HANDOFF §6.2（不先摘自己，requestRelease 永远判定"还有人用"）。
					// 注：审计日志里 card-x 曾被误报为"用户点叉"而实际是事件冒泡——
					// FaRemoveButton 里已做真实点击校验，这里只管执行。
					const onRemove = () => { releaseEntry(e, 'card-x') }
					if (e.isImage && e.url) {
						// 缩略图点击放大：openLightbox 定义在后面的模块里，函数声明会提升，
						// 调用时机（用户点击）远晚于模块求值，因此这里直接引用是安全的。
						const openPreview = () => {
							try { openLightbox(e.url, e.name) } catch (err) { /* 忽略：预览失败不影响附件条 */ }
						}
						return react.createElement('div', { key: e.id, className: 'dfa-item', title: e.name },
							react.createElement('div', {
								className: 'dfa-thumb',
								onClick: openPreview,
								role: 'button',
								tabIndex: 0,
								'aria-label': '预览 ' + e.name,
								onKeyDown: (ev) => {
									if (ev && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); openPreview() }
								},
							},
								react.createElement('img', { src: e.url, alt: e.name, draggable: false }),
							),
							FaRemoveButton(onRemove),
						)
					}
					// 文本卡片：不插引用，点击把全文另起一行注入输入框；注入后卡片消失并回收副本。
					// meta 行显示操作提示与体积，让"点了会发生什么"一眼可见。
					// 文本卡片：点击把正文「就地替换」@path chip。
					//
					// 为什么连 chip 和文件一起清掉：填入之后草稿里已经有了可编辑的正文，
					// 再留着 @路径 就是对同一份内容的重复引用；文件也成了没人需要的副本。
					// 用户若之后又想把正文变回卡片，剪切再粘贴即可（会重新落盘建卡）。
					// 所以「去 chip + 写正文 + 删卡片 + 删文件」是一个连贯动作。
					if (e.kind === 'text') {
						const injectText = () => {
							const shell = bridge.shell
							if (shell === null) {
								announce('输入框不可用')
								return
							}
							const snap = readShellSnapshot(shell)
							// 发送进行中不动草稿：此刻插入的文字会落在正在提交的草稿上。
							const phase = snap === void 0 || snap === null ? 'plain' : snap.phase
							if (phase !== 'plain' && phase !== 'command' && phase !== 'claimed') {
								announce('输入框正忙')
								return
							}
							const text = typeof e.text === 'string' ? e.text : ''
							// 1) 先把指向它的 @chip 换成正文（不是留着 chip 再追加）。
							//    一次操作完成「引用 → 正文」的替换，草稿里不会同时出现两者。
							let replaced = false
							try { replaced = replaceDraftRefWithText(e.path, text) } catch (err) { replaced = false }
							// 2) 没换成（宿主无 insertText 等）→ 追加正文兜底，保证内容一定进得去。
							if (replaced !== true) appendTextBlockToDraft(text)
							// 3) 卡片消失 + 副本删除（草稿已无引用，文件没有存在理由了）。
							detachFile(e.id)
							try { requestRelease(e.path, 'text-card-inject') } catch (err) { /* 忽略 */ }
						}
						return react.createElement('div', {
							key: e.id,
							className: 'dfa-card dfa-text-card',
							// 点击整卡 = **在侧边栏打开这份文本**（用户明确要求）。
							//
							// 文本卡片本身有真实落盘文件：attachTextCard 走 reserve/fill
							// 写了一个 .txt 副本，e.path 指向它。所以它和其它文件卡
							// 走完全同一条打开链路 —— openRefTarget 的 'auto' 分支
							// 优先侧边栏预览，宿主不支持时才退回系统程序。
							//
							// **不要**为此单独造一个浮层预览：那会让「打开文件」
							// 出现两套语义，用户还得记住哪类卡片用哪种。
							title: '点击在侧边栏中打开',
							onClick: () => {
								if (typeof e.path === 'string' && e.path !== '') openRefTarget(e.path, 'auto')
								else announce('这条文本卡片没有落盘文件')
							},
							role: 'button',
							tabIndex: 0,
							onKeyDown: (ev) => {
								if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
									ev.preventDefault()
									if (typeof e.path === 'string' && e.path !== '') openRefTarget(e.path, 'auto')
								}
							},
						},
							react.createElement('span', { className: 'dfa-icon', 'aria-hidden': true }, FaFileIcon(e.name)),
							react.createElement('span', { className: 'dfa-body' },
								react.createElement('span', { className: 'dfa-name' }, e.name),
								// 次要操作：悬停时出现蓝色虚线下划线，点击才执行「填入输入框」。
								// stopPropagation：否则会冒泡到整卡点击、连带打开预览。
								react.createElement('span', {
									className: 'dfa-meta dfa-meta-action dfa-action-link',
									title: '把这段文字填入输入框（卡片与文件会一并移除）',
									onClick: (ev) => { ev.stopPropagation(); injectText() },
								}, '填入到输入框'),
							),
							FaRemoveButton(onRemove),
						)
					}
					const ext = String(fileExt(e.name) || '').toUpperCase().slice(0, 8)
					const uploading = e.status === 'uploading'
					const failedState = e.status === 'failed'
					const meta = [ext, uploading ? '上传中…' : faSizeText(e.size)].filter(Boolean).join(' ')
					const cardStyle = { flex: '0 0 240px' }
					if (uploading) cardStyle.opacity = '0.7'
					if (failedState) { cardStyle.borderColor = 'var(--dsw-alias-state-error-primary, #e5484d)'; cardStyle.background = 'rgba(229,72,77,0.06)' }
					// 整卡点击（0.23.0）：正常态 = 在侧边栏预览，与聊天区 chip 同一语义；
					// 失败态 = 重试上传；上传中 = 不响应（还没有可打开的内容）。
					// 移除按钮内部已 stopPropagation，点叉不会连带触发这里。
					const onCardClick = (ev) => {
						if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation()
						if (ev && ev.isTrusted === false) return
						if (uploading) return
						if (failedState) { retryEntry(e); return }
						if (typeof e.path === 'string' && e.path !== '') openRefTarget(e.path, 'auto')
					}
					const cardInteractive = !uploading
					const titleText = failedState
						? (e.error ? e.name + '\n上传失败：' + e.error : e.name + '\n上传失败，点击重试')
						: (uploading ? e.name + '\n上传中…' : e.name + '\n点击在侧边栏预览')
					return react.createElement('div', {
						key: e.id, className: 'dfa-card', title: titleText,
						style: cardInteractive ? Object.assign({ cursor: 'pointer' }, cardStyle) : cardStyle,
						onClick: cardInteractive ? onCardClick : void 0,
						role: cardInteractive ? 'button' : void 0,
						tabIndex: cardInteractive ? 0 : void 0,
						onKeyDown: cardInteractive ? (ev) => {
							if (ev && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); onCardClick(ev) }
						} : void 0,
					},
						react.createElement('span', { className: 'dfa-icon', 'aria-hidden': true }, FaFileIcon(e.name)),
						react.createElement('span', { className: 'dfa-body' },
											react.createElement('span', { className: 'dfa-name' }, e.name),
											react.createElement('span', { className: 'dfa-meta', style: failedState ? { color: 'var(--dsw-alias-state-error-primary, #e5484d)' } : null }, failedState ? '上传失败 · 点击重试' : meta),
						),
						// 上传中显示一个转圈圈；失败显示重试按钮（整卡也可点重试）。
						uploading ? react.createElement(FaSpinner, { size: 14 }) : null,
						failedState ? react.createElement(FaRetryButton, { onClick: () => retryEntry(e) }) : FaRemoveButton(onRemove),
					)
				}),
			)
			return react.createElement('div', { className: 'dfa-root' },
				rail,
				edges.left && react.createElement('button', {
					type: 'button', className: 'dfa-arrow dfa-arrowLeft', title: '向前', 'aria-label': '向前',
					onClick: () => page(-1),
				}, react.createElement('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
					react.createElement('path', { d: 'M7.5 2.5 4 6l3.5 3.5', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', strokeLinejoin: 'round' }))),
				edges.right && react.createElement('button', {
					type: 'button', className: 'dfa-arrow dfa-arrowRight', title: '向后', 'aria-label': '向后',
					onClick: () => page(1),
				}, react.createElement('svg', { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': true },
					react.createElement('path', { d: 'M4.5 2.5 8 6l-3.5 3.5', stroke: 'currentColor', strokeWidth: '1.6', strokeLinecap: 'round', strokeLinejoin: 'round' }))),
			)
		}
