// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 设置页：图标主题 / 变体 / 自定义绑定 ----
		// 上传类型不再可配置（任何文件都接受），这一页只负责图标呈现。
		// 预览直接调用适配器，因此换主题或换图标库时这一页无需改动。
		function FaSettingsPage() {
			const [themeId, setThemeId] = react.useState(iconThemeId)
			const [variantId, setVariantId] = react.useState(iconVariantId)
			const [bindings, setBindings] = react.useState({ ext: {}, name: {} })
			const [vlmBaseURL, setVlmBaseURL] = react.useState('')
			const [vlmApiKey, setVlmApiKey] = react.useState('')
			const [vlmModel, setVlmModel] = react.useState('')
			const [vlmThinking, setVlmThinking] = react.useState(false)
			const [vlmTimeout, setVlmTimeout] = react.useState('30')
			const [filter, setFilter] = react.useState('')
			const [saved, setSaved] = react.useState(false)
			const [saving, setSaving] = react.useState(false)
			const [bindOpen, setBindOpen] = react.useState(null) // 正在绑定的图标名
			react.useEffect(() => {
				let live = true
				loadConfig().then(() => {
					if (!live) return
					setThemeId(iconThemeId)
					setVariantId(iconVariantId)
					setBindings({ ext: { ...iconBindings.ext }, name: { ...iconBindings.name } })
					setVlmBaseURL(vlmCfg.baseURL)
					setVlmApiKey(vlmCfg.apiKey)
					setVlmModel(vlmCfg.model)
					setVlmThinking(vlmCfg.thinkingType === 'enabled')
					setVlmTimeout(String(vlmCfg.timeout || 60))
				})
				return () => { live = false }
			}, [])
			function t(key) {
				if (ctxRef !== null && ctxRef.locale !== void 0 && typeof ctxRef.locale.bind === 'function') {
					try { return ctxRef.locale.bind('dsh-file-attachment')(key) } catch (err) { /* 回退 key */ }
				}
				return key
			}
			async function save() {
				setSaving(true); setSaved(false)
				try {
					const body = {
						iconTheme: themeId,
						iconVariant: variantId,
						bindings: bindings,
						vlm: {
							baseURL: vlmBaseURL, apiKey: vlmApiKey, model: vlmModel,
							thinkingType: vlmThinking ? 'enabled' : 'disabled',
							timeout: Math.min(600, Math.max(1, Math.floor(Number(vlmTimeout) || 60))),
						},
					}
					const r = await fetch('/dsh-file-attachment/config', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(body),
					})
					const env = await r.json()
					if (env && env.ok === true) {
						applyConfig(body)
						setSaved(true)
						setTimeout(() => setSaved(false), 2000)
					} else announce('保存失败')
				} catch (err) { announce('保存失败') } finally { setSaving(false) }
			}
			// 预览索引：随变体变化重建（主题只有一个时额外开销可忽略）
			const index = react.useMemo(() => {
				const provider = faCurrentProvider()
				const rows = provider.buildIndex(variantId)
				const q = filter.trim().toLowerCase()
				const filtered = q === '' ? rows : rows.filter(r => r.ext.includes(q) || r.icon.includes(q))
				return filtered.slice(0, 600)
			}, [variantId, filter])
			// 绑定：把某个扩展名固定到指定图标名
			function setBinding(ext, iconName) {
				setBindings(prev => {
					const next = { ext: { ...prev.ext }, name: { ...prev.name } }
					if (iconName === '') delete next.ext[ext]
					else next.ext[ext] = iconName
					return next
				})
			}
			const provider = faCurrentProvider()
			const variants = provider.variants
			const iconNames = provider.iconNames()
			return react.createElement('div', { style: { padding: '16px', maxWidth: '760px' } },
				// ---- 图标主题 ----
				react.createElement('div', { style: { marginBottom: '10px', fontSize: '13px', fontWeight: '600' } }, '图标主题'),
				react.createElement('div', { style: { marginBottom: '10px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
					'当前：', provider.name, provider.version ? ' v' + provider.version : '', '（' + (provider.source || '') + '，MIT）。上传不限文件类型，图标按扩展名与文件名自动匹配；没有对应图标的类型可在下方为任意扩展名绑定图标。'),
				// 变体按钮组
				// 主题选择：内置三套（material / vscode / seti），切换后预览与聊天区同时生效
				react.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px' } },
					(faThemeData().catalog || []).map(c => react.createElement('button', {
						key: c.id, type: 'button',
						title: c.note || '',
						onClick: () => { setThemeId(c.id); void faThemeLoad(c.id).then(() => faThemeNotify()) },
						style: {
							padding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
							border: '1px solid ' + (themeId === c.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
							background: themeId === c.id ? 'rgba(80,120,220,0.12)' : 'transparent',
							color: 'inherit',
						},
					}, c.name)),
				),
				react.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },
					variants.map(v => react.createElement('button', {
						key: v.id, type: 'button',
						onClick: () => setVariantId(v.id),
						style: {
							padding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
							border: '1px solid ' + (variantId === v.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
							background: variantId === v.id ? 'rgba(80,120,220,0.12)' : 'transparent',
							color: 'inherit',
						},
					}, v.name)),
				),
				// 过滤器
				react.createElement('input', {
					value: filter, onChange: (e) => setFilter(e.target.value),
					placeholder: '搜索扩展名或图标名（如 md、python、zip）',
					style: { width: '100%', boxSizing: 'border-box', padding: '7px 10px', marginBottom: '10px', borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' },
				}),
				react.createElement('div', { style: { marginBottom: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
					'共 ' + provider.knownExtensions().length + ' 种扩展名、' + index.length + ' 条预览（点击图标可为该扩展名绑定其他图标）'),
				// 图标网格
				react.createElement('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))', gap: '6px', maxHeight: '340px', overflowY: 'auto', padding: '8px', borderRadius: '10px', background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04))', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14))' } },
					index.map(row => {
						const bound = bindings.ext[row.ext]
						const shown = bound !== void 0
							? resolveWithBindings(provider, bindings, 'x.' + row.ext, variantId)
							: { box: row.box, body: row.body }
						return react.createElement('div', {
							key: row.ext,
							title: '.' + row.ext + ' → ' + (bound !== void 0 ? bound : row.icon),
							onClick: () => setBindOpen(row.ext),
							style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px', borderRadius: '8px', cursor: 'pointer', background: bindOpen === row.ext ? 'rgba(80,120,220,0.14)' : 'transparent', minWidth: 0 },
						},
							shown === null ? null : react.createElement('span', {
								style: { width: '20px', height: '20px', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
								dangerouslySetInnerHTML: { __html: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="' + shown.box + '" aria-hidden="true">' + shown.body + '</svg>' },
							}),
							react.createElement('span', { style: { fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: bound !== void 0 ? 'rgba(80,140,220,0.95)' : 'inherit' } }, '.' + row.ext),
						)
					}),
				),
				// 绑定对话框
				bindOpen === null ? null : react.createElement('div', { style: { marginTop: '10px', padding: '12px 14px', borderRadius: '10px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
					react.createElement('span', { style: { fontSize: '12px' } }, '为 .' + bindOpen + ' 指定图标：'),
					react.createElement('select', {
						value: bindings.ext[bindOpen] || '',
						onChange: (e) => setBinding(bindOpen, e.target.value),
						style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px', maxWidth: '260px' },
					},
						react.createElement('option', { value: '' }, '跟随主题'),
						iconNames.map(n => react.createElement('option', { key: n, value: n }, n)),
					),
					react.createElement('button', { type: 'button', onClick: () => setBindOpen(null), style: { padding: '5px 12px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: '12px' } }, '完成'),
				),
				// ---- VLM ----
				react.createElement('div', { style: { margin: '18px 0', padding: '14px 16px', borderRadius: '12px', background: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.04))', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.14))' } },
					react.createElement('div', { style: { marginBottom: '8px', fontSize: '13px', fontWeight: '600' } }, t('vlm.title')),
					react.createElement('div', { style: { marginBottom: '10px', fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } }, t('vlm.hint')),
					react.createElement('div', { style: { display: 'grid', gridTemplateColumns: '110px 1fr', gap: '8px 10px', alignItems: 'center' } },
						react.createElement('span', { style: { fontSize: '12px' } }, t('vlm.baseURL')),
						react.createElement('input', { value: vlmBaseURL, onChange: (e) => setVlmBaseURL(e.target.value), placeholder: 'https://api.xiaomimimo.com/v1', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
						react.createElement('span', { style: { fontSize: '12px' } }, t('vlm.apiKey')),
						react.createElement('input', { value: vlmApiKey, onChange: (e) => setVlmApiKey(e.target.value), type: 'password', placeholder: 'sk-...', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
						react.createElement('span', { style: { fontSize: '12px' } }, t('vlm.model')),
						react.createElement('input', { value: vlmModel, onChange: (e) => setVlmModel(e.target.value), placeholder: 'mimo-v2.5', style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
						react.createElement('span', { style: { fontSize: '12px' } }, t('vlm.timeout')),
						react.createElement('input', { value: vlmTimeout, onChange: (e) => setVlmTimeout(e.target.value), placeholder: '60', title: t('vlm.timeoutHint'), style: { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.3))', background: 'transparent', color: 'inherit', fontSize: '12px' } }),
						react.createElement('span', { style: { fontSize: '12px' } }),
						react.createElement('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' } },
							react.createElement('input', { type: 'checkbox', checked: vlmThinking, onChange: (e) => setVlmThinking(e.target.checked) }),
							t('vlm.thinking'),
						),
					),
				),
				// ---- 保存 ----
				react.createElement('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
					react.createElement('button', {
						type: 'button', onClick: save, disabled: saving,
						style: { padding: '8px 20px', borderRadius: '8px', border: 'none', background: 'rgba(80,120,220,0.9)', color: '#fff', cursor: saving ? 'default' : 'pointer', fontSize: '13px', opacity: saving ? 0.6 : 1 },
					}, saving ? t('saving') : t('save')),
					saved ? react.createElement('span', { style: { fontSize: '13px', color: 'rgba(80,160,120,0.95)' } }, t('saved')) : null,
				),
			)
		}

		// 插件配置 tab 卡片：自渲染标题 + 描述 + 展开/收起，展开后承载原有设置表单（FaSettingsPage）。
		// 「插件配置」tab 只派发 settings.plugin.item 槽位，卡片外观完全由插件自绘
		//（与自动继续/插件市场同形）；表单内部仍走 /config 接口读写真实配置。
		function FaSettingsCard() {
			const [open, setOpen] = react.useState(false)
			const [hover, setHover] = react.useState(false)
			const [version, setVersion] = react.useState(null)
			// 【已屏蔽 /version 拉取，保留代码以备后用】
			// react.useEffect(() => {
			// 	fetch('/dsh-file-attachment/version').then(r => r.json()).then(d => {
			// 		if (d.ok && d.version) setVersion(d.version)
			// 	}).catch(() => { /* ignore */ })
			// }, [])
			function t(key) {
				if (ctxRef !== null && ctxRef.locale !== void 0 && typeof ctxRef.locale.bind === 'function') {
					try { return ctxRef.locale.bind('dsh-file-attachment')(key) } catch (err) { /* 回退 key */ }
				}
				return key
			}
			const borderActive = open || hover
			return react.createElement('div', {
				onMouseEnter: () => setHover(true),
				onMouseLeave: () => setHover(false),
				style: {
					borderRadius: '16px',
					border: `0.5px solid ${borderActive ? 'var(--dsw-alias-label-dimmed, var(--dsw-alias-border-l4))' : 'var(--dsw-alias-border-l4)'}`,
					background: open ? 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06))' : 'var(--dsw-alias-bg-layer-3, rgba(128,128,128,0.04))',
					overflow: 'hidden',
					transition: 'border-color 0.16s, background 0.16s',
				},
			},
				react.createElement('button', {
					type: 'button',
					'aria-expanded': open,
					onClick: () => setOpen(!open),
					style: {
						display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px',
						width: '100%', padding: '14px 16px',
						background: 'none', border: 'none', cursor: 'pointer',
						color: 'inherit', textAlign: 'left', boxSizing: 'border-box',
					},
				},
					react.createElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: 1 } },
						react.createElement('div', { style: { fontSize: '15px', fontWeight: 600, lineHeight: '1.4', color: 'var(--dsw-alias-label-primary, inherit)' } },
							t('card.title'),
							version != null ? react.createElement('span', { style: { marginLeft: '1em', fontSize: '11px', fontWeight: 400, color: 'var(--dsw-alias-label-quaternary, rgba(128,128,128,0.55))', verticalAlign: 'middle' } }, 'v' + version) : null,
						),
						react.createElement('div', { style: { fontSize: '13px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.85))' } }, t('card.description')),
					),
					react.createElement('span', {
						style: {
							display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
							color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.7))',
							flex: 'none',
							transition: 'transform 0.16s',
							transform: open ? 'rotate(180deg)' : 'none',
						},
					},
						react.createElement('svg', { width: 14, height: 14, viewBox: '0 0 14 14', 'aria-hidden': true },
							react.createElement('path', { d: 'M3.5 5.5l3.5 3.5 3.5-3.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' })),
					),
				),
				open ? react.createElement('div', { style: { borderTop: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14))', margin: '0 16px', paddingBottom: '8px' } },
					react.createElement(FaSettingsPage, {}),
				) : null,
			)
		}
