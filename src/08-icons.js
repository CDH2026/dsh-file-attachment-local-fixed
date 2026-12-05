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
					variants: (entry.variants || ['default']).map(v => ({ id: v, name: VARIANT_LABELS[v] || v })),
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

		/**
		 * 判断一个按钮是不是 composer 的主提交键（发送/停止）。
		 *
		 * dsh 的 primaryLabel 有 5 种可能，靠 aria-label 文案匹配要覆盖全：
		 *   发送消息 / Send message
		 *   排队发送 / Queue message
		 *   插话发送 / Steer message
		 *   停止生成 / Stop generating     ← 这个是"停止"，不是发送，必须排除
		 *
		 * 只匹配"发送/send"会漏掉英文的 Queue message 与 Steer message；
		 * 只匹配 send|stop 又会把停止键也算进来。因此按语义分两组：
		 *   发送组：发送 | send | queue | steer
		 *   排除组：停止 | stop
		 *
		 * @param {object} btn 按钮元素
		 * @returns {boolean}
		 */
		function isSendLikeButton(btn) {
			// 已被本插件接管过 → 一定是我们认定的那个按钮，直接认。
			// （不能靠 aria-label 回判：接管期间 label 会变，见下面的说明。）
			if (btn.getAttribute('data-dfa-uploading') === '1') return true
			const label = String(btn.getAttribute('aria-label') || '')
			if (label === '') return false
			// 停止键不参与（上传中也不该把它改成转圈，那是另一套交互）
			if (/停止|stop/i.test(label)) return false
			return /发送|send|queue|steer|排队|插话/i.test(label)
		}


		/** 该按钮是否正被本插件置为上传态。 */
		function isPatchedSendButton(btn) {
			return btn.getAttribute('data-dfa-uploading') === '1'
		}


		/** 生成一段弧线转圈 SVG（白色描边，与按钮前景一致）。 */
		function sendSpinnerSvg() {
			const NS = 'http://www.w3.org/2000/svg'
			const svg = document.createElementNS(NS, 'svg')
			svg.setAttribute('width', '18')
			svg.setAttribute('height', '18')
			svg.setAttribute('viewBox', '0 0 12 12')
			svg.setAttribute('aria-hidden', 'true')
			svg.style.display = 'block'
			svg.style.animation = 'dfa-spin 0.75s linear infinite'
			// 底环
			const track = document.createElementNS(NS, 'circle')
			track.setAttribute('cx', '6')
			track.setAttribute('cy', '6')
			track.setAttribute('r', '5')
			track.setAttribute('fill', 'none')
			track.setAttribute('stroke', 'rgba(255,255,255,0.28)')
			track.setAttribute('stroke-width', '1.8')
			svg.appendChild(track)
			// 弧段：圆周长 2πr = 31.42，取 30% ≈ 9.42，圆头收尾
			const arc = document.createElementNS(NS, 'circle')
			arc.setAttribute('cx', '6')
			arc.setAttribute('cy', '6')
			arc.setAttribute('r', '5')
			arc.setAttribute('fill', 'none')
			arc.setAttribute('stroke', '#fff')
			arc.setAttribute('stroke-width', '1.8')
			arc.setAttribute('stroke-linecap', 'round')
			arc.setAttribute('stroke-dasharray', '9.42 21.99')
			arc.setAttribute('transform', 'rotate(-90 6 6)')
			svg.appendChild(arc)
			return svg
		}

		// 上传态最长保持时间：超时强制还原，防止任何漏还原把发送键永久锁死。
		// 发送控件必须"宁可早还原，也不可一直禁用"——用户发不出消息比误发严重得多。
		const SEND_UPLOAD_MAX_MS = 120000

		/**
		 * 把一个发送按钮置为上传态。
		 * 记录足够的快照以便完整还原（含 aria-label 与 title）。
		 *
		 * @param {object} btn 按钮元素
		 */
		function applyUploadingToSendButton(btn) {
			const prev = sendBtnPatched.get(btn)
			if (prev !== void 0) return
			sendBtnPatched.set(btn, {
				html: btn.innerHTML,
				background: btn.style.background,
				opacity: btn.style.opacity,
				pointerEvents: btn.style.pointerEvents,
				ariaLabel: btn.getAttribute('aria-label'),
				startedAt: Date.now(),
			})
			// 淡蓝底：与蓝色 chip 同色系，一眼看出"在忙"
			btn.style.background = 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #4d6bfe) 55%, transparent)'
			btn.style.opacity = '1'
			// 关键：禁掉点击，防止误发半成品
			btn.style.pointerEvents = 'none'
			// 标记用独立属性，**不改 aria-label**：改掉它会让下一轮扫描
			// 认不出这是发送键，永远走不到还原分支。
			btn.setAttribute('data-dfa-uploading', '1')
			btn.innerHTML = ''
			btn.appendChild(sendSpinnerSvg())
		}

		/**
		 * 把发送按钮还原成上传前的样子。
		 * @param {object} btn 按钮元素
		 */
		function restoreSendButton(btn) {
			const prev = sendBtnPatched.get(btn)
			if (prev === void 0) {
				// 没有快照（例如插件热重载前留下的残态）：至少要解除禁用
				btn.removeAttribute('data-dfa-uploading')
				btn.style.pointerEvents = ''
				return
			}
			try { btn.innerHTML = prev.html } catch (err) { /* 忽略 */ }
			btn.style.background = prev.background
			btn.style.opacity = prev.opacity
			btn.style.pointerEvents = prev.pointerEvents
			if (typeof prev.ariaLabel === 'string' && prev.ariaLabel !== '') btn.setAttribute('aria-label', prev.ariaLabel)
			btn.removeAttribute('data-dfa-uploading')
			sendBtnPatched.delete(btn)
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
		function syncSendButton() {
			if (typeof document === 'undefined') return
			const busy = countUploading() > 0
			let cards = []
			try { cards = Array.from(document.querySelectorAll('[data-composer-card]')) } catch (err) { cards = [] }
			const now = Date.now()
			for (const card of cards) {
				let btns = []
				try { btns = Array.from(card.querySelectorAll('button[aria-label]')) } catch (err) { btns = [] }
				for (const btn of btns) {
					const patched = isPatchedSendButton(btn)
					if (!patched && !isSendLikeButton(btn)) continue
					const prev = sendBtnPatched.get(btn)
					// 超时强制还原：任何情况下都不允许永久转圈
					const expired = prev !== void 0 && (now - prev.startedAt) > SEND_UPLOAD_MAX_MS
					if (busy && !expired) {
						applyUploadingToSendButton(btn)
					} else if (patched || prev !== void 0) {
						restoreSendButton(btn)
					}
				}
			}
		}


		/**
		 * 安装发送按钮状态同步。
		 * 附件条每帧都可能变，因此两条触发路径：
		 *   1) attachedListeners —— 上传状态变化时立刻刷新
		 *   2) MutationObserver + 定时 —— dsh 自己重渲染按钮后重新施加
		 *
		 * @returns {{ observer: object, timer: number }|null}
		 */
		function installSendButtonSync() {
			if (typeof document === 'undefined' || document.body === null) return null
			const observer = new MutationObserver(() => syncSendButton())
			try { observer.observe(document.body, { childList: true, subtree: true }) } catch (err) { /* 忽略 */ }
			const timer = setInterval(syncSendButton, 500)
			// 上传状态一变就同步，不等观察器
			attachedListeners.add(syncSendButton)
			syncSendButton()
			return { observer, timer }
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
			pendingSweepState = { sid, entries, at: Date.now() }
		}

		function runPendingSweep(onlyWhenDue) {
			const pend = pendingSweepState
			if (pend === null) return
			if (onlyWhenDue === true && (Date.now() - pend.at) < CONFIRM_MS) return
			pendingSweepState = null
			for (const e of pend.entries) {
				// 这条路径已经在聊天区出现过 → 那条消息里引用了它，绝不能删。
				if (sentPaths.has(e.path)) continue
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
						pruneAttached(sid, occ, true)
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
				let unsubscribe = null
				try {
					const st = bridge.shell === null ? null : bridge.shell.state
					if (st !== null && st !== void 0 && typeof st.subscribe === 'function') {
						unsubscribe = st.subscribe(tick)
					}
				} catch (err) { unsubscribe = null }
				const timer = setInterval(tick, 200)
				return () => {
					clearInterval(timer)
					if (typeof unsubscribe === 'function') { try { unsubscribe() } catch (err) { /* 忽略 */ } }
				}
			}, [])



			const sid = bridge.sessionId
			const entries = Array.from(attached.values()).filter(e => {
				// 正常按会话过滤；但粘贴/拖入可能发生在会话桥就绪前（sessionId 为空），
				// 这类条目属于"当前会话"，不能因空 id 与 sid 不匹配而隐藏。
				if (sid === '') return true
				return e.sessionId === sid || e.sessionId === ''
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
							title: '点击把内容填入输入框（卡片与文件会一并移除）',
							// 整卡点击 = 填入。× 按钮内部先 stopPropagation，
							// 所以点叉不会冒泡到这里触发两次操作。
							onClick: injectText,
							role: 'button',
							tabIndex: 0,
							onKeyDown: (ev) => {
								if (ev && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); injectText() }
							},
						},
							react.createElement('span', { className: 'dfa-icon', 'aria-hidden': true }, FaFileIcon(e.name)),
							react.createElement('span', { className: 'dfa-body' },
								react.createElement('span', { className: 'dfa-name' }, e.name),
								react.createElement('span', { className: 'dfa-meta dfa-meta-action' }, '填入到输入框 · ' + faSizeText(e.size)),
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
					const titleText = failedState ? (e.error ? e.name + '\n上传失败：' + e.error : e.name + '\n上传失败，点击重试') : e.name
					return react.createElement('div', { key: e.id, className: 'dfa-card', title: titleText, style: cardStyle },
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
