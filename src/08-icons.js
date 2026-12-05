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
		// 官方移除按钮：18px 圆形，悬停卡片时出现（CSS 控制），触摸设备常显
		function FaRemoveButton(onClick, title) {
			const label = title !== void 0 ? title : '移除'
			return react.createElement('button', {
				type: 'button', className: 'dfa-remove', title: label, 'aria-label': label,
				onClick: (ev) => { if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation(); onClick() },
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
			// 发送后清空 + 草稿侧删除同步：两者都靠轮询输入机快照判定
			//   1) occurrences 由有→无 = 已发送 → 清空本会话全部卡片
			//   2) occurrences 里已不含某路径 = 用户在输入框删了该 chip → 只移除对应卡片
			const hadOcc = react.useRef(false)
			react.useEffect(() => {
				const timer = setInterval(() => {
					const snap = readShellSnapshot(bridge.shell)
					const occ = snap && Array.isArray(snap.occurrences) ? snap.occurrences : null
					const sid = bridge.sessionId
					if (occ === null || sid === '') return
					const has = occ.length > 0
					if (has) hadOcc.current = true
					else if (hadOcc.current && sid) { hadOcc.current = false; clearAttachedFor(sid); return }
					// 2) 精确同步：草稿中已无该路径的 @引用 → 卡片移除
					if (has) pruneAttached(sid, occ)
				}, 400)
				return () => clearInterval(timer)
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
					const onRemove = () => { releaseEntry(e, e.kind !== 'text', 'card-x') }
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
					if (e.kind === 'text') {
						const injectText = () => {
							const shell = bridge.shell
							if (shell === null) {
								announce('输入框不可用')
								return
							}
							const snap = readShellSnapshot(shell)
							// 发送进行中不动草稿：此刻插入的文字会落在正在提交的草稿上。
							// runBatch 有同样的 phase 前置检查，这里保持一致。
							const phase = snap === void 0 || snap === null ? 'plain' : snap.phase
							if (phase !== 'plain' && phase !== 'command' && phase !== 'claimed') {
								announce('输入框正忙')
								return
							}
							const cur = snap && typeof snap.draft === 'string' ? snap.draft : ''
							// 另起一行：当前草稿非空且不以换行结尾时补一个换行。
							const lead = cur === '' || cur.endsWith('\n') ? '' : '\n'
							const payload = lead + e.text
							try {
								// 必须走 insertText 而不是 setDraft：setDraft 会 root.clear() 后重建段落，
								// 草稿里已有的 @引用 chip 会被全部拍平成纯文本（HANDOFF §6.3）。
								// 插入点取 caretSpan()（detect 坐标），与 runBatch 插入 chip 同款。
								if (typeof shell.insertText === 'function') {
									let span
									if (typeof shell.caretSpan === 'function') {
										const cs = shell.caretSpan()
										span = { draftRev: snap.draftRev, start: cs.start, end: cs.end }
									} else {
										span = { draftRev: snap.draftRev, start: snap.draft.length, end: snap.draft.length }
									}
									const ok = shell.insertText(payload, span)
									if (ok === false) {
										announce('填入失败')
										return
									}
								} else if (typeof shell.setDraft === 'function') {
									// 兜底：无 insertText 的旧宿主才整篇重写（会拍平 chip，属已知代价）
									shell.setDraft(cur + payload)
								} else {
									announce('输入框不可用')
									return
								}
							} catch (err) {
								announce('填入失败')
								return
							}
							// 内容已进草稿 → 卡片使命结束。移除卡片并回收落盘副本
							// （同一文件若还被别的卡片共用，requestRelease 会因计数>0 而保留）。
							// 不弹「已填入输入框」：文字已经出现在输入框里，用户看得见，
							// 再说一遍纯属噪音。
							releaseEntry(e, false, 'text-card-inject')
						}
						return react.createElement('div', {
							key: e.id,
							className: 'dfa-card dfa-text-card',
							title: '点击把内容填入输入框',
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
					const meta = [ext, faSizeText(e.size)].filter(Boolean).join(' ')
					return react.createElement('div', { key: e.id, className: 'dfa-card', title: e.name },
						react.createElement('span', { className: 'dfa-icon', 'aria-hidden': true }, FaFileIcon(e.name)),
						react.createElement('span', { className: 'dfa-body' },
							react.createElement('span', { className: 'dfa-name' }, e.name),
							react.createElement('span', { className: 'dfa-meta' }, meta),
						),
						FaRemoveButton(onRemove),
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
