// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

		// ---- 劫持 dsh 原生📎按钮（hero / composer 两模式同一 InputBar，按钮都在加号右侧、modes 左侧）----
		// 插件不再渲染自己的上传按钮；而是 capture 阶段拦截原生📎 click，改走本插件文件选择器，
		// ---- 接管 dsh 原生📎：上传入口位于与 dsh 本体完全一致的位置（hero/composer 两模式同一按钮）----
		// 方案：不劫持📎 click（原生 onClick 会打开 dsh 自己的 fileInput，files 可靠），
		// 改为劫持 dsh 原生 fileInput 的 change 事件（元素级监听先于 React 冒泡，stopImmediatePropagation 阻断 onPickFiles），
		// 读 files 后改走本插件 runBatch 管线。修复：自建隐藏 input 的 files 在某些浏览器返回空（count:0）导致上传失效。
		const hijackedInputs = new WeakSet() // 已挂拦截的原生 fileInput
		let uploadBusy = false // 文件选择中防重入
		const nativeFileInputSelector = '[data-composer-card] input[type="file"], [data-composer-card] input[type=file]'
		function onNativeFileChange(e) {
			const el = e.currentTarget
			if (el === null || el === void 0) return
			const list = el.files
			if (typeof console !== 'undefined' && console.log) console.log('[dsh-file-attachment] native fileInput change', { count: list === null ? 0 : list.length })
			if (list === null || list.length === 0) return
			e.preventDefault()
			e.stopImmediatePropagation()
			// FileList 是活对象：el.value='' 会把它清空（length 变 0），必须先快照成数组
			const files = Array.prototype.slice.call(list)
			try { el.value = '' } catch (err) { /* 忽略 */ }
			const images = []
			const docs = []
			for (let i = 0; i < files.length; i++) {
				const f = files[i]
				if (f.type && f.type.indexOf('image/') === 0) { images.push(f); continue }
				docs.push({ path: null, name: f.name, isDir: false, file: f })
			}
			if (typeof console !== 'undefined' && console.log) console.log('[dsh-file-attachment] native change classified', { images: images.length, docs: docs.length })
			if (images.length === 0 && docs.length === 0) return
			uploadBusy = true
			try {
				runBatch(images, docs).catch((err) => {
					console.error('[dsh-file-attachment] runBatch rejected:', err)
					announce('文件处理失败: ' + (err !== null && err !== void 0 && err.message ? err.message : String(err)))
				})
			} finally { uploadBusy = false }
		}
		function hijackFileInput(el) {
			if (hijackedInputs.has(el)) return
			hijackedInputs.add(el)
			el.addEventListener('change', onNativeFileChange)
		}
		// ---- 移动端双📎兼容：dsh-web-mobile 向 conversation.input.left 注入 file-upload 回形针，
		// 其设计前提是 host（0.1.6-alpha.2+）已删除 composer 原生📎；在 0.1.5-rc.x 上该前提不成立——
		// 该代 host 仍渲染原生📎（即 hidden fileInput 的前邻 button），移动端窄屏下两枚并排出现
		//（PC 宽屏被 dsh-web-mobile 的 pointer:fine 隐藏规则覆盖，故仅移动端可见）。
		// 此处按 host 原生📎是否存在对调：原生📎在 → 内联 display:none!important 隐藏 mobile 注入的
		//（压过其 display:grid!important）；原生📎不在（0.1.6+）→ 移除内联声明交还 CSS，保留为唯一入口。
		// 两枚按钮点击后都触发 host 的 hidden fileInput，change 已被本插件劫持走 runBatch，功能不受影响。
		function cardHasNativeClip(card) {
			let inputs
			try { inputs = card.querySelectorAll('input[type="file"], input[type=file]') } catch (err) { return false }
			for (let i = 0; i < inputs.length; i++) {
				const inp = inputs[i]
				if (typeof inp.hidden !== 'undefined' && !inp.hidden) continue // 只认 host 的 hidden fileInput
				let prev = inp.previousElementSibling
				while (prev !== null && prev.tagName !== 'BUTTON') prev = prev.previousElementSibling
				if (prev !== null) return true
			}
			return false
		}
		function reconcileMobileFileUpload() {
			let cards
			try { cards = Array.from(document.querySelectorAll('[data-composer-card]')) } catch (err) { cards = [] }
			for (let i = 0; i < cards.length; i++) {
				const hideMobile = cardHasNativeClip(cards[i])
				let btns
				try { btns = cards[i].querySelectorAll('[data-mobile-nav="file-upload"]') } catch (err) { btns = [] }
				for (let j = 0; j < btns.length; j++) {
					const curHidden = btns[j].style.display === 'none'
					if (hideMobile !== curHidden) btns[j].style.setProperty('display', hideMobile ? 'none' : '', 'important')
				}
			}
		}
		function installNativeAttachHijack() {
			if (typeof document === 'undefined' || document.body === null || document.body === undefined) return
			let body
			try { body = document.body } catch (err) { return }
			if (!(body instanceof Node)) return
			const scan = () => {
				let all = []
				try { all = Array.from(body.querySelectorAll(nativeFileInputSelector)) } catch (err) { all = [] }
				for (let i = 0; i < all.length; i++) hijackFileInput(all[i])
				reconcileMobileFileUpload() // 双📎对调：host 原生📎在则隐藏 dsh-web-mobile 注入的
			}
			scan()
			// 事件驱动：只在 DOM 真正变化时重扫。
			//
			// 旧实现另有一个 `setInterval(scan, 1500)` 兜底，注释说
			// "MutationObserver 偶发漏报（同一帧内大段替换）时保底"。
			// 但观察配置已经是 { childList: true, subtree: true }——
			// 整棵子树的新增/删除都会触发，不存在"同一帧替换收不到"的情形
			// （同帧多次变更会被合并成一次回调，但那次回调一定会来）。
			// 那个 1500ms 定时器实质上是在空转：每 1.5 秒遍历一次全文档
			// 查 file input，绝大多数时候什么也没变。去掉它不损失任何正确性。
			const mo = new MutationObserver(() => scan())
			try { mo.observe(body, { childList: true, subtree: true }) } catch (err) { /* 忽略 */ }
			return { mo }
		}
		// 客户端侧多模态参数规范化（空值回退默认，与 host normalizeVlm 一致）
		function normalizeVlmClient(raw) {
			const d = { baseURL: 'https://api.xiaomimimo.com/v1', apiKey: '', model: 'mimo-v2.5', thinkingType: 'disabled', timeout: 60 }
			if (raw === null || typeof raw !== 'object') return d
			const pick = (k) => (typeof raw[k] === 'string' && raw[k] !== '') ? raw[k] : d[k]
			// 超时（秒）：正整数 1~600，非法回退默认
			const t = Number(raw && raw.timeout)
			const timeout = Number.isFinite(t) && t >= 1 && t <= 600 ? Math.floor(t) : d.timeout
			return { baseURL: pick('baseURL'), apiKey: pick('apiKey'), model: pick('model'), thinkingType: raw.thinkingType === 'enabled' ? 'enabled' : 'disabled', timeout }
		}
		// 应用配置：图标主题/变体/自定义绑定 + VLM 参数。上传类型不再受限，故无需重建白名单。
		function applyConfig(cfg) {
			const src = cfg !== null && typeof cfg === 'object' ? cfg : {}
			// 图标主题：主题 id（当前只有 material）、变体 id、自定义绑定
			if (typeof src.iconTheme === 'string' && src.iconTheme !== '') iconThemeId = src.iconTheme
			if (typeof src.iconVariant === 'string' && src.iconVariant !== '') iconVariantId = src.iconVariant
			iconBindings = normalizeBindings(src.bindings)
			// 落盘方式：桌面端可零拷贝；浏览器端强制拷贝（没有真实路径可取）。
			attachMode = src.attachMode === 'copy' ? 'copy' : 'zero-copy'
			if (!isDesktop()) attachMode = 'copy'
			vlmCfg = normalizeVlmClient(src.vlm || src.mimo)
			// 粘贴转卡片的字符阈值：可调（0 = 永不转卡片，纯文本一律原生粘贴）
			if (typeof src.pasteTextThreshold === 'number' && isFinite(src.pasteTextThreshold) && src.pasteTextThreshold >= 0) {
				pasteTextThreshold = Math.floor(src.pasteTextThreshold)
			} else {
				pasteTextThreshold = PASTE_TEXT_THRESHOLD_DEFAULT
			}
			acceptString = buildAccept()
			faProviderCache = null // 主题或变体变化后重建 provider
			faProviderKey = ''
		}
		// 绑定表规范化：只接受 { ext: {...}, name: {...} } 里字符串键值
		function normalizeBindings(raw) {
			const out = { ext: {}, name: {} }
			if (raw === null || typeof raw !== 'object') return out
			for (const kind of ['ext', 'name']) {
				const table = raw[kind]
				if (table === null || typeof table !== 'object') continue
				for (const [k, v] of Object.entries(table)) {
					const key = String(k).trim().toLowerCase().replace(/^\./u, '')
					if (key === '' || typeof v !== 'string' || v === '') continue
					out[kind][kind === 'name' ? String(k).trim().toLowerCase() : key] = v
				}
			}
			return out
		}
		// 拉取持久化配置；成功覆盖默认，失败保留默认。幂等（复用同一 Promise）
		let configPromise = null
		/** 等配置读取完成（含失败），供主题预热使用。 */
		function configSettled() {
			return loadConfig().then(() => void 0, () => void 0)
		}
		function loadConfig() {
			if (configPromise === null) {
				configPromise = (async () => {
					let cfg = null
					try {
						const r = await fetch(route('config'))
						const env = await r.json()
						if (env && env.ok === true && env.value && typeof env.value === 'object') cfg = env.value
					} catch (err) { /* 无配置接口时保留默认 */ }
					if (cfg) applyConfig(cfg)
					else acceptString = buildAccept()
					return { iconTheme: iconThemeId, iconVariant: iconVariantId, bindings: iconBindings }
				})()
			}
			return configPromise
		}
		acceptString = buildAccept()
