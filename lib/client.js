// @wszhoho/dsh-file-attachment 浏览器半（client 半，全部功能在此）。
// 拖放/粘贴文件进输入框：
// 1) 纯图片 —— 不拦截事件，原样交给既有图片拖放路径（行为零变化）；
// 2) 文档（非图片文件）—— capture 阶段接管：浏览器端读取全文 → base64 →
//    fetch POST /dsh-file-attachment/save 落盘到 <会话工作区>/.dsh-file-attachment/ →
//    在草稿光标处插入 @绝对路径 引用；粘贴文件走同一核心；
// 3) 目录 —— 拒绝并 toast 提示「不支持拖入目录」（需求确认：不插引用）；
// 4) 纯文本粘贴（含目录路径字符串）—— 完全原生，不做任何改写。
// 5) 拖入任何文件时在 capture 阶段拦截应用自带「拖入图片…」DropOverlay 浮层。
// 通知：shell.overlay 浮动 toast（frame-wide，fixed 定位，点击穿透，不破坏布局）。
window.__ModuleLoader__.load({
	id: 'dsh-file-attachment-local-fixed',
	factory: (require) => {
		const module = { exports: {} }
		const exports = module.exports
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
		const react = require('react')

//
// 桌面端（Electron）的 preload 暴露 window.__DSH_HOST_PATHS__.pathFor(file)，
// 底层是 electron.webUtils.getPathForFile；Electron 39 已移除 File.path，
// 这是官方替代品。浏览器端没有该能力，只能走 base64 上传拷贝。
//
// 这层存在的意义：让"零拷贝引用 vs 拷贝"的判断集中在一处，
// 其余模块只问 isDesktop() / hostPathOf(file)，不自己嗅探全局对象。

/**
 * 当前是否运行在 DeepSeek Harness 桌面端（Electron）。
 * 依据 preload 注入的宿主路径桥；浏览器端该对象不存在。
 * @returns {boolean}
 */
function isDesktop() {
	if (typeof window === 'undefined') return false
	const bridge = window.__DSH_HOST_PATHS__
	return bridge !== null && bridge !== undefined && typeof bridge.pathFor === 'function'
}

/**
 * 取一个 File 对象的本地绝对路径（仅桌面端可用）。
 * 浏览器端、或该 File 不来自真实文件系统时返回 null。
 *
 * @param {File} file 拖入/选择的文件
 * @returns {string|null} 绝对路径（Windows 形如 C:\\dir\\a.md）
 */
function hostPathOf(file) {
	if (file === null || file === undefined) return null
	if (!isDesktop()) return null
	try {
		const p = window.__DSH_HOST_PATHS__.pathFor(file)
		if (typeof p !== 'string' || p === '') return null
		return p
	} catch (err) {
		// 剪贴板图片、合成 File 等没有底层路径，取不到是正常情况而非错误。
		return null
	}
}

/**
 * 平台标识，用于设置页文案与默认值。
 * @returns {'desktop'|'web'}
 */
function platformKind() {
	return isDesktop() ? 'desktop' : 'web'
}

//
// 目标：让卡片上的名字能被人一眼认出来源内容，而不是一串时间戳。
// 做法：优先从正文里提取"标题候选"，清洗成安全文件名；提不出就回退时间戳。
//
// 规则（自上而下，先命中先用）：
//   1. 首行（按 \n 切）去空白后非空，且长度 >= 2 → 取首行
//   2. 首行太短/为空 → 取第一个非空行
//   3. 全文没有换行 → 取第一句（按 。！？.!? 切）
//   4. 首行像代码/无意义符号 → 跳过，用第一句
//   5. 都提不出 → 回退 "粘贴文本-<时间戳>"
//
// 清洗：换行/制表→空格，去掉 Windows 非法字符 <>:"/\|?* 和末尾句点空格，
// 折叠连续空格。长度上限 20 字符，超出截断并补 …（不补扩展名前）。

/** 文件名允许的最大字符数（不含 .txt）。 */
const TITLE_MAX = 20
/** 首行短于此长度视为无意义，改用下一候选。 */
const TITLE_MIN = 2

/** Windows 文件名非法字符（含保留字符与路径分隔符）。 */
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]/g

/**
 * 清洗一个标题候选为安全文件名。
 *
 * @param {string} raw 原始候选
 * @returns {string} 清洗后的名字，可能为空字符串（表示不可用）
 */
function cleanTitle(raw) {
	let s = String(raw === null || raw === void 0 ? '' : raw)
	// 换行、制表、全角空格统一成半角空格
	s = s.replace(/[\r\n\t\u3000]+/gu, ' ')
	// 去掉 Markdown 标题前缀与列表符号
	s = s.replace(/^[#>\-*+\s]+/u, '')
	// 去掉非法字符
	s = s.replace(ILLEGAL, ' ')
	// 折叠空白并去首尾
	s = s.replace(/\s+/gu, ' ').trim()
	// Windows 不允许文件名以句点或空格结尾
	s = s.replace(/[.\s]+$/u, '')
	return s
}

/**
 * 按字符数截断，超出补省略号。
 * 用 Array.from 按码点切，避免把 emoji 或代理对切坏。
 *
 * @param {string} s
 * @param {number} max
 * @returns {string}
 */
function clipTitle(s, max) {
	const chars = Array.from(s)
	if (chars.length <= max) return s
	return chars.slice(0, max - 1).join('') + '…'
}

/**
 * 判断候选是否像"无意义内容"（纯符号、纯数字、代码碎片）。
 *
 * @param {string} s 已清洗的候选
 * @returns {boolean} true 表示应跳过
 */
function looksMeaningless(s) {
	if (s === '') return true
	// 至少要有 2 个文字类字符（中日韩、字母、数字）
	const meaningful = s.match(/[\p{L}\p{N}]/gu)
	if (meaningful === null || meaningful.length < 2) return true
	// 纯数字（如 "123456"）不当标题：多是编号、时间、日志前缀
	if (/^\d+$/u.test(s)) return true
	// 形如标签碎片的纯 ASCII 单词 + 数字（如 "html body code"）可保留，
	// 但必须含字母，否则上面的分支已拦下。
	return false
}

/**
 * 从粘贴文本中提取标题候选，按优先级返回第一个可用项。
 *
 * @param {string} text 剪贴板原文
 * @returns {string} 清洗并截断后的标题，'' 表示无法提取
 */
function titleOf(text) {
	const src = String(text === null || text === void 0 ? '' : text)
	if (src.trim() === '') return ''

	const lines = src.split(/\r?\n/u)

	// 1/2. 依次尝试首个非空行（跳过过短的、纯数字的）。
	// 注意：单行文本整段就是"首行"，此时若它含多个句子，应取第一句而不是整段。
	for (const line of lines) {
		const c = cleanTitle(line)
		if (c.length < TITLE_MIN || looksMeaningless(c)) continue
		// 该行本身就是全文（无换行）且包含句末标点 → 下沉到取第一句
		const isOnlyLine = lines.length === 1
		if (isOnlyLine && /[。！？!?;；]/u.test(c)) break
		return clipTitle(c, TITLE_MAX)
	}

	// 3. 没有可用行（或单行多句）→ 取第一句。中英文句末标点都要切，
	// 切完把残留的逗号/冒号清掉，避免名字以标点结尾。
	const flat = cleanTitle(src.slice(0, 400))
	const firstSentence = flat.split(/[。！？!?;；]/u)[0].replace(/[，,、:：]+$/u, '')
	const sentence = cleanTitle(firstSentence)
	if (sentence.length >= TITLE_MIN && !looksMeaningless(sentence)) return clipTitle(sentence, TITLE_MAX)

	return ''
}

/**
 * 生成文本卡片的显示名。
 *
 * @param {string} text 剪贴板原文
 * @param {Date} [now] 用于时间戳（便于测试注入）
 * @returns {string} 形如 "会议纪要.txt" 或 "粘贴文本-2026-12-05-1830.txt"
 */
function textCardName(text, now) {
	const d = now instanceof Date ? now : new Date()
	const p = (n) => String(n).padStart(2, '0')
	const stamp = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
		+ '-' + p(d.getHours()) + p(d.getMinutes())

	const title = titleOf(text)
	return (title === '' ? '粘贴文本-' + stamp : title) + '.txt'
}

		// ---- 图标主题：运行期从宿主路由按需加载，不内联进本文件 ----
		// 主题数据位于插件包 themes/*.json，由 lib/index.js 的
		// GET /dsh-file-attachment/theme 路由下发（带目录与默认主题）。
		// 这样 client.js 只含代码，主题作为插件资源独立存在、可单独替换。
		let faThemeCache = null
		let faThemeLoading = null
		/** 已加载的主题包；未就绪时返回空骨架。 */
		function faThemeData() {
			return faThemeCache === null ? { catalog: [], themes: {}, defaultTheme: '' } : faThemeCache
		}
		/**
		 * 取指定主题（缺省为目录默认主题），带本地缓存。
		 * @param {string} [id] 主题 id
		 * @returns {Promise<{ id: string, catalog: Array, theme: object|null }>}
		 */
		function faThemeLoad(id) {
			const want = typeof id === 'string' && id !== '' ? id : iconThemeId
			if (faThemeCache !== null && faThemeCache.themes[want] !== void 0) {
				return Promise.resolve({ id: want, catalog: faThemeCache.catalog, theme: faThemeCache.themes[want] })
			}
			if (faThemeLoading !== null && faThemeLoading.id === want) return faThemeLoading.promise
			const promise = (async () => {
				try {
					const url = route('theme') + (want !== '' ? '?id=' + encodeURIComponent(want) : '')
					const res = await fetch(url)
					const env = await res.json()
					if (!env || env.ok !== true || env.value === null || typeof env.value !== 'object') {
						throw new Error('theme route returned no value')
					}
					const payload = env.value
					// 目录与主题一起缓存：一次请求即可支撑设置页与渲染。
					if (faThemeCache === null) faThemeCache = { catalog: [], themes: {}, defaultTheme: '' }
					if (Array.isArray(payload.catalog)) faThemeCache.catalog = payload.catalog
					if (typeof payload.defaultTheme === 'string') faThemeCache.defaultTheme = payload.defaultTheme
					if (payload.theme !== null && typeof payload.theme === 'object') {
						faThemeCache.themes[payload.id] = payload.theme
					}
					return { id: payload.id, catalog: faThemeCache.catalog, theme: faThemeCache.themes[payload.id] || null }
				} catch (err) {
					if (typeof console !== 'undefined' && console.warn) console.warn('[dsh-file-attachment] theme load failed', err)
					return { id: want, catalog: faThemeCache === null ? [] : faThemeCache.catalog, theme: null }
				} finally {
					faThemeLoading = null
				}
			})()
			faThemeLoading = { id: want, promise }
			return promise
		}
		/** 触发一次默认主题加载（apply 时调用，登录后首屏即有图标）。 */
		// 主题到达通知：图标依赖异步取回，视图据此重渲染一次。
		const faThemeSubs = new Set()
		function faThemeNotify() {
			for (const fn of faThemeSubs) { try { fn() } catch (err) { /* 忽略 */ } }
		}
		function faThemeWarmup() {
			void faThemeLoad(iconThemeId).then(() => {
				// 主题到达后重建 provider 并刷新所有已挂载视图。
				faProviderCache = null
				faProviderKey = ''
				for (const fn of attachedListeners) { try { fn() } catch (err) { /* 忽略 */ } }
				faThemeNotify()
			})
		}

//
// 设计目标：插件其余部分只依赖本文件的接口，永远不直接认识某一家图标库。
// 于是「换主题」「换图标库」都退化为换一个 provider 实现，而不是改渲染代码。
//
// 适配器契约（IconProvider）：
//   id            稳定标识，存进配置文件
//   name          设置页显示名
//   variants      可选变体列表 [{ id, name }]，空数组表示该库无变体
//   resolve(fileName, variantId) -> { svg: { box, body } } | null
//   buildIndex(variantId)        -> [{ ext, icon, body, box }]，供设置页预览
//
// 解析优先级与 VS Code 文件图标主题一致：精确文件名 → 扩展名 → 兜底图标。
// 用户自定义绑定（bindings）优先于主题内置映射，允许为任意扩展名指定图标。

/**
 * 用一份主题数据（build/icons.json 的结构）构造 provider。
 *
 * @param {object} data 主题数据：{ icons, themes, defaultIcon, version, source }
 * @param {object} meta provider 元信息：{ id, name, variants }
 * @returns {object} IconProvider
 */
function createThemeProvider(data, meta) {
	const themes = data.themes || {}
	const icons = data.icons || {}

	function themeOf(variantId) {
		if (variantId !== void 0 && themes[variantId] !== void 0) return themes[variantId]
		if (themes.default !== void 0) return themes.default
		const first = Object.keys(themes)[0]
		return first === void 0 ? { fileExtensions: {}, fileNames: {} } : themes[first]
	}

	/** 按图标名直接取几何（用户绑定到具体图标时用）。 */
	function iconByName(iconName) {
		const icon = icons[iconName]
		if (icon === void 0) return null
		return { name: iconName, box: icon.box, body: icon.body }
	}

	/**
	 * 解析一个文件名对应的图标。
	 * @param {string} fileName 文件名或路径
	 * @param {string} [variantId] 变体 id
	 * @returns {{ name: string, box: string, body: string } | null}
	 */
	function resolve(fileName, variantId) {
		const theme = themeOf(variantId)
		const raw = String(fileName === null || fileName === void 0 ? '' : fileName)
		// 只取文件名部分，兼容 Windows 反斜杠路径
		const base = raw.replace(/^.*[\\/]/u, '').toLowerCase()
		let iconName = null
		if (base !== '') {
			if (theme.fileNames[base] !== void 0) iconName = theme.fileNames[base]
			else {
				const dot = base.lastIndexOf('.')
				if (dot > 0 && dot < base.length - 1) {
					const byExt = theme.fileExtensions[base.slice(dot + 1)]
					if (byExt !== void 0) iconName = byExt
				}
			}
		}
		if (iconName === null) iconName = data.defaultIcon || 'file'
		return iconByName(iconName)
	}

	/**
	 * 严格解析：只在文件名/扩展名**精确命中**映射时返回图标，
	 * 不回退到主题的兜底图标。调用方据此决定是否渲染备选徽标。
	 * @param {string} fileName 文件名或路径
	 * @param {string} [variantId] 变体 id
	 * @returns {{ name: string, box: string, body: string } | null}
	 */
	function resolveExact(fileName, variantId) {
		const theme = themeOf(variantId)
		const raw = String(fileName === null || fileName === void 0 ? '' : fileName)
		const base = raw.replace(/^.*[\\/]/u, '').toLowerCase()
		if (base === '') return null
		const byName = theme.fileNames[base]
		if (byName !== void 0) return iconByName(byName)
		const dot = base.lastIndexOf('.')
		if (dot > 0 && dot < base.length - 1) {
			const byExt = theme.fileExtensions[base.slice(dot + 1)]
			if (byExt !== void 0) return iconByName(byExt)
		}
		return null
	}

	/** 全部已知扩展名（设置页预览与「已知类型」判断用，已排序去重）。 */
	function knownExtensions() {
		const set = new Set()
		for (const theme of Object.values(themes)) {
			for (const ext of Object.keys(theme.fileExtensions)) set.add(ext)
		}
		return Array.from(set).sort()
	}

	/** 全部已定义图标名。 */
	function iconNames() {
		return Object.keys(icons).sort()
	}

	/**
	 * 生成预览索引：每个扩展名一条，含解析后的图标几何。
	 * @param {string} [variantId]
	 * @returns {Array<{ ext: string, icon: string, box: string, body: string }>}
	 */
	function buildIndex(variantId) {
		const theme = themeOf(variantId)
		const out = []
		for (const [ext, iconName] of Object.entries(theme.fileExtensions)) {
			const icon = icons[iconName]
			if (icon === void 0) continue
			out.push({ ext, icon: iconName, box: icon.box, body: icon.body })
		}
		out.sort((a, b) => (a.ext < b.ext ? -1 : a.ext > b.ext ? 1 : 0))
		return out
	}

	return {
		id: meta.id,
		name: meta.name,
		variants: meta.variants || [],
		version: data.version || '',
		source: data.source || '',
		resolve,
		resolveExact,
		iconByName,
		buildIndex,
		knownExtensions,
		iconNames,
	}
}

/** 用户自定义绑定：ext/name 键 → 图标名或内联 SVG。 */
const BINDING_PREFIX = 'custom:'

/**
 * 把一条用户绑定编码成 provider 可识别的值。
 * 自定义绑定把 SVG 存在绑定表里，导出时一并带出，换机器也能复现。
 * @param {{ box: string, body: string }} svg
 * @returns {string}
 */
function encodeCustomBinding(svg) {
	return BINDING_PREFIX + JSON.stringify({ box: svg.box, body: svg.body })
}

/** 判断一个绑定值是否为自定义 SVG。 */
function isCustomBinding(value) {
	return typeof value === 'string' && value.startsWith(BINDING_PREFIX)
}

/** 解出自定义绑定的 SVG 几何。 */
function decodeCustomBinding(value) {
	if (!isCustomBinding(value)) return null
	try {
		const parsed = JSON.parse(value.slice(BINDING_PREFIX.length))
		if (parsed !== null && typeof parsed === 'object'
			&& typeof parsed.box === 'string' && typeof parsed.body === 'string') return parsed
	} catch (err) { /* 坏数据按未绑定处理 */ }
	return null
}

/**
 * 在 provider 之上叠加用户绑定，返回最终的解析器。
 *
 * @param {object} provider 见 createThemeProvider
 * @param {object} bindings { ext: 图标名或 custom:... , name: 同 }
 * @param {string} [variantId]
 * @returns {{ name: string, box: string, body: string } | null}
 */
function resolveWithBindings(provider, bindings, fileName, variantId) {
	const raw = String(fileName === null || fileName === void 0 ? '' : fileName)
	const base = raw.replace(/^.*[\\/]/u, '').toLowerCase()
	const table = bindings || {}

	/** 把一个绑定值落到具体几何：custom: 前缀是内联 SVG，否则按图标名查。 */
	function apply(value) {
		if (typeof value !== 'string' || value === '') return null
		const custom = decodeCustomBinding(value)
		if (custom !== null) return { name: 'custom', box: custom.box, body: custom.body }
		return provider.iconByName(value)
	}

	// 1) 精确文件名绑定（最高优先，允许为 readme.md 单独指定）
	if (table.name && base !== '') {
		const hit = apply(table.name[base])
		if (hit !== null) return hit
	}

	// 2) 扩展名绑定
	const dot = base.lastIndexOf('.')
	const ext = dot > 0 && dot < base.length - 1 ? base.slice(dot + 1) : ''
	if (ext !== '' && table.ext) {
		const hit = apply(table.ext[ext])
		if (hit !== null) return hit
	}

	// 3) 回退到主题自身的解析
	return provider.resolve(fileName, variantId)
}

		// ---- 宿主路由契约：唯一来源 ----
		//
		// 这个前缀在**客户端与宿主各写死过一遍**（客户端 11 处 fetch、宿主
		// lib/index.js 的 registerRoutes 里 12 处字符串比较）。两边必须逐字相同：
		// 改一边而漏另一边 → 请求打到不存在的路径 → 静默 404（fetch 的 catch
		// 会把它当"宿主没开日志"吞掉），表现为「保存失败但什么也没提示」。
		//
		// 收拢到这里后，客户端只有一个常量；宿主侧同名常量在 lib/index.js。
		// **改路由名时两端一起改**，并跑 test-audit-pipeline（它断言了产物里
		// 的埋点与路由字面量）。
		const ROUTE_PREFIX = '/dsh-file-attachment'
		/** 拼一条宿主路由，如 route('save') → '/dsh-file-attachment/save'。 */
		function route(name) { return ROUTE_PREFIX + '/' + name }

		// Client 服务依赖：槽位 / 输入机 / 会话。
		// 保存文件不走 remote，而是 fetch POST 宿主 webServer 路由（见 route()）。
		const inject = [
			"slots",
			"conversation",
			"sessions",
			"locale",
			// 用于聊天区 chip 的「用系统程序打开文件」：ctx.remote.session.openWorkspacePath，
			// 与官方 @deepseek-ai/dsh-client-ui-open-in-app 同一套远程能力。
			"remote",
			// session 作用域的远程命名空间：openWorkspacePath / canOpenWorkspacePath 都在这里，
			// 不在 remote.path 上（踩过坑，见 HANDOFF §6.6）。
			"remote.session",
			// 右侧边栏：chip / 文件卡点击的**首选**打开方式。
			// 官方输入机的 openFile 走的就是 ctx.sidebarRight.openResource(地址)，
			// 见 app.asar 内 dsh-client-ui-chat 的 inject：(path) => { ... openResource(url) }。
			"sidebarRight"
		]

		// ---- 模块级状态：document 监听器 / dock 槽（同步桥）/ overlay 槽（toast）共享 ----
		let ctxRef = null // apply 时记下 ctx，供远程调用与降级判断
		const bridge = {
			shell: null,          // 输入机 shell（insertText/snapshot），来自当前会话
			actions: null,        // InputActions（setDraft/addImages...），来自当前会话
			input: undefined,     // 最新 InputState（draft/phase...），随渲染刷新
			conversation: undefined, // conversation 服务：登记草稿图片
			mounted: false,
			sessionId: '',        // 当前会话 id，宿主据此解析工作区根
			noticeText: null,     // 当前 toast 文本（模块级广播）
			noticeSub: null,      // toast 组件订阅的 setter
		}
		let noticeTimer = null
		const NOTICE_MS = 4000
		const MAX_BYTES = 50 * 1024 * 1024
		// 粘贴文本超过该长度才转成文本卡片；短文本保持原生粘贴，不做任何包装。
		//
		// 2000 字符的来历：约一屏半，再长贴进输入框就会挤占草稿区。
		// **但这是"用户偏好"而非"物理常量"**，原先写死导致 3000 字的技术文档
		// 被强制转成附件、用户想直接编辑原文时没有退路。
		// 现在可经 ~/.dsh/file-attachment.json 的 pasteTextThreshold 覆盖
		// （宿主 /config 下发，见 10-settings.js 的配置页）。
		const PASTE_TEXT_THRESHOLD_DEFAULT = 2000
		let pasteTextThreshold = PASTE_TEXT_THRESHOLD_DEFAULT
		const MAX_DIM = 640 // 图片缩放：宽或高任一边 >640 时等比缩小（GIF 例外，原样保动画）
		// chip 从草稿消失后，卡片持续这么久才移除（毫秒）。
		// 时间窗而非"轮询次数"：订阅驱动下 tick 频率不固定，数轮次会让
		// 消失延迟随事件密度漂移，用户能感觉到卡片"慢半拍"。
		// 160ms 足够过滤编辑器投影的瞬时抖动，又快到让人觉得是即时的。
		const CHIP_GONE_MS = 160
		// 上传不限制扩展名：任何类型（文档/代码/配置/视频/音频/压缩包…）都可以拖入。
		// 历史上这里是「文档/代码/配置」三张白名单，现已取消——图标库覆盖 1393 种扩展名，
		// 白名单只会挡住用户的正常文件，没有收益。
		// 多模态 VLM 识别参数（仅当前模型非多模态时调用）：baseURL/apiKey/model/thinkingType/timeout
		let vlmCfg = { baseURL: 'https://api.xiaomimimo.com/v1', apiKey: '', model: 'mimo-v2.5', thinkingType: 'disabled', timeout: 60 }
		// 图标主题配置：主题 id、变体 id、用户自定义绑定（扩展名/文件名 → 图标名或内联 SVG）
		let iconThemeId = 'material'
		// 变体显示名：各主题的变体集合不同（material 有 light/highContrast，其余只有 default）。
		//
		// 这是「显示层字典」，不是「能力清单」：主题新增变体时这里没跟上，
		// 界面上就会直接露出英文 id（`highContrast` 而不是「高对比度」）。
		// 所以取值一律走 variantLabel()，**未知变体回退成首字母大写的 id**，
		// 至少比裸 id 可读，且不会因为漏登记而显示成 undefined。
		const VARIANT_LABELS = { default: '默认', light: '浅色', highContrast: '高对比度', dark: '深色' }
		function variantLabel(id) {
			if (typeof id !== 'string' || id === '') return ''
			const known = VARIANT_LABELS[id]
			if (typeof known === 'string' && known !== '') return known
			// 未知：把 camelCase / kebab-case 拆开，首字母大写
			return id.replace(/[-_]/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())
		}
		let iconVariantId = 'default'
		let iconBindings = { ext: {}, name: {} }
		// 落盘方式：'zero-copy'（桌面端直接引用原路径，默认）| 'copy'（复制进工作区）。
		// 浏览器端、剪贴板内容、合成 File 没有真实路径，一律走 copy；该值只对桌面端生效。
		let attachMode = 'zero-copy'
		let acceptString = '*/*' // 文件选择器 <input accept>；不按扩展名过滤
		function buildAccept() {
			// 不限类型：文件选择器展示全部文件。
			return '*/*'
		}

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

		// ---- 官方附件卡片样式：逐条复刻 @deepseek-ai/dsh-client-ui-attachment ----
		// 来源：本机 D:\dsh\resources\app.asar 内
		//   dsh/node_modules/@deepseek-ai/dsh-client-ui-attachment/lib/client.js
		// 的 FileCard 模块（类前缀 GjTS2W_）与 AttachmentRail（类前缀 Mrat-G_）。
		// 本插件不能 import dsh 包，故把官方 CSS 原文复制进来，类前缀改为 dfa-；
		// 设计令牌沿用官方同名 CSS 变量，fallback 取 dsh-client-ui-theme 的实际值：
		//   --dsw-radius-lg 16px / --dsw-radius-xl 20px / --dsw-static-deepseek-500 #4176e6
		//   --dsw-alias-border-l2 #0000001f / --dsw-alias-label-tertiary #00000073
		const FA_CSS = '.dfa-root{min-width:0;position:relative;width:100%;box-sizing:border-box}'
			+ '.dfa-rail{scrollbar-width:none;align-items:stretch;gap:10px;display:flex;overflow:auto hidden;width:100%;box-sizing:border-box}'
			+ '.dfa-rail::-webkit-scrollbar{display:none}'
			+ '.dfa-arrow{z-index:2;background:var(--dsw-specific-input-major,#fff);width:24px;height:24px;color:var(--dsw-alias-label-secondary,#4b5563);box-shadow:0 2px 8px rgba(0,0,0,.16);border:.5px solid var(--dsw-alias-border-l2,#0000001f);cursor:pointer;border-radius:999px;justify-content:center;align-items:center;padding:0;display:inline-flex;position:absolute;top:50%;transform:translateY(-50%)}'
			+ '.dfa-arrow:hover{background:var(--dsw-alias-interactive-bg-hover-solid,#e9ecef)}'
			+ '.dfa-arrowLeft{left:4px}'
			+ '.dfa-arrowRight{right:4px}'
			+ '.dfa-item{flex:none;height:64px;position:relative}'
			+ '.dfa-thumb{border:.5px solid var(--dsw-alias-border-l2-darkmode-thin,#0000001a);border-radius:var(--dsw-radius-xl,20px);background:var(--dsw-alias-interactive-bg-hover,#2631480f);cursor:zoom-in;width:64px;height:64px;padding:0;overflow:hidden;box-sizing:border-box;display:block}'
			+ '.dfa-thumb img{object-fit:cover;width:100%;height:100%;display:block}'
			+ '.dfa-card{border:.5px solid var(--dsw-alias-border-l2,#0000001f);border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-specific-input-major,transparent);box-sizing:border-box;text-align:left;align-items:center;gap:10px;width:240px;height:64px;padding:0 12px;display:inline-flex;position:relative}'
			+ '.dfa-icon{flex:none;justify-content:center;align-items:center;width:28px;height:28px;display:inline-flex}'
			+ '.dfa-body{flex-direction:column;flex:1;min-width:0;padding:8px 0;display:flex}'
			+ '.dfa-name{white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-primary,#0f1115);font-size:14px;font-weight:500;line-height:22px;overflow:hidden}'
			+ '.dfa-meta{white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary,#00000073);font-size:12px;line-height:15px;overflow:hidden}'
			+ '.dfa-remove{z-index:1;background:var(--dsw-alias-button-contrast-fill,#000000b8);width:18px;height:18px;color:var(--dsw-alias-label-primary-inverted,#fff);cursor:pointer;opacity:0;border:none;border-radius:50%;justify-content:center;align-items:center;padding:0;transition:opacity .2s ease-in-out;display:inline-flex;position:absolute;box-sizing:border-box}'
			+ '.dfa-item .dfa-remove{top:4px;right:4px}'
			+ '.dfa-card .dfa-remove{top:6px;right:6px}'
			+ '.dfa-item:hover .dfa-remove,.dfa-card:hover .dfa-remove,.dfa-remove:focus-visible{opacity:1}'
			+ '@media (pointer:coarse){.dfa-remove{opacity:1}}'
			+ '@media (prefers-reduced-motion:reduce){.dfa-remove{transition:none}}'
			+ '@keyframes dfa-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}'
			+ '.dfa-card:hover .dfa-name,.dfa-card:focus-within .dfa-name{padding-right:18px}'
			// 图标缺失时的备选徽标：透明背景 + 淡蓝色扩展名文字；
			// 系统深色模式下换成另一种蓝，保证深底上仍有对比度。
			// 文本卡片：点整卡看正文；「填入到输入框」是次要操作，
			// 悬停才出现**蓝色虚线下划线**，明确表达"这里可以点"。
			+ '.dfa-text-card{cursor:pointer}'
			+ '.dfa-text-card:hover{background:var(--dsw-alias-interactive-bg-hover,#2631480f)}'
			+ '.dfa-meta-action{color:var(--dsw-alias-state-business-primary,#4d6bfe)}'
			// 可点击提示：默认无装饰，悬停时下划线由虚线绘制。
			// text-underline-offset 让它离文字有一点呼吸，不贴住笔画。
			//
			// **align-self:flex-start 是点击范围的关键（0.29.5 修）。**
			// 父级 .dfa-body 是 column 方向的 flex 容器，子项默认
			// align-items:stretch，于是这一行会被**拉满整行宽度**——
			// 用户把鼠标放在卡片最右侧、明明没有任何文字，却仍落在
			// 可点击区域内，点下去会触发「填入输入框」，
			// 与他以为的「点卡片看文件」相互冲突。
			// 改成按内容宽度收缩后，可点击区域就等于文字本身（含一点内边距）。
			+ '.dfa-action-link{align-self:flex-start;cursor:pointer;text-decoration:none;text-underline-offset:3px}'
			+ '.dfa-action-link:hover,.dfa-action-link:focus-visible{'
			+ 'text-decoration:underline;text-decoration-style:dashed;'
			+ 'text-decoration-color:var(--dsw-alias-state-business-primary,#4d6bfe);'
			+ 'text-decoration-thickness:1px}'
			// 命中区域不额外扩大：只保留文字自身的框。
			// 之前 stretch 让它横向吃掉整行，视觉上"没字也能点"，是唯一的歧义来源。
			// 保留 2px 上下内边距，让细字也有可点的余量，但不左右扩张。
			+ '.dfa-text-card .dfa-action-link{padding:2px 0;margin:0;max-width:100%}'
			// 已发送 chip 上的可点击引用：同样用蓝色虚线表达可点，
			// 与「填入到输入框」保持同一种视觉语言，用户不必学两套。
			+ '.dfa-chip-link{cursor:pointer;text-decoration:none;text-underline-offset:3px}'
			+ '.dfa-chip-link:hover,.dfa-chip-link:focus-visible{'
			+ 'text-decoration:underline;text-decoration-style:dashed;'
			+ 'text-decoration-color:var(--dsw-alias-state-business-primary,#4d6bfe);'
			+ 'text-decoration-thickness:1px}'
			+ '.dfa-fallback{color:var(--dfa-fallback-fg,#4a86e8)}'
			+ '@media (prefers-color-scheme:dark){.dfa-fallback{color:var(--dfa-fallback-fg-dark,#5b9bf8)}}'
			// ---- 上传中「临时接管」（0.28.0 重做）----
			//
			// 语义：上传期间**临时**把发送键的显示权拿过来，上传一结束立刻交还。
			// 动机只有一条：防止用户在半成品状态下误发。
			//
			// **这次是真接管，不是叠一层皮。**
			// 接管时把官方子节点整体挪进一个隐藏容器（不删除、不叠加），
			// 换上插件自己的弧线 spinner；交还时把原节点原样放回去。
			// 这样既没有"官方箭头和转圈叠在一起"的重影，
			// 也不会像 0.25.x 那样抹掉官方内容后还原不回来。
			//
			// 弧线而非缺口圆环：SVG stroke-dasharray 画一段约 30% 的弧，
			// 与 dsh 官方 spinner 的视觉语言一致。
			+ '[data-dfa-uploading="1"]{position:relative;pointer-events:none;'
			+ 'background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 55%,transparent);'
			+ 'overflow:hidden}'
			// 官方原内容：留在 DOM 里（便于原样还原），但不显示、不占位
			+ '[data-dfa-uploading="1"]>.dfa-takeover-held{display:none!important}'
			// 插件接管层：绝对定位盖满，只放 spinner
			+ '[data-dfa-uploading="1"]>.dfa-takeover-visual{'
			+ 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center}'
			+ '[data-dfa-uploading="1"]>.dfa-takeover-visual svg{display:block}'
			+ '@media (prefers-reduced-motion:reduce){'
			+ '[data-dfa-uploading="1"]>.dfa-takeover-visual svg{animation:none!important}}'
		// 幂等注入：同一 profile 内多次加载只留一个 style 节点（官方同款 data-plugin-css 去重）。
		function ensureFaCss() {
			if (typeof document === 'undefined' || document.head === null) return
			const tag = 'dsh-file-attachment-local-fixed'
			if (document.querySelector('style[data-plugin-css="' + tag + '"]') !== null) return
			const el = document.createElement('style')
			el.dataset.plugin = 'dsh-file-attachment-local-fixed'
			el.dataset.pluginCss = tag
			el.textContent = FA_CSS
			document.head.appendChild(el)
		}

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

		// ---- 设置页：图标主题 / 变体 / 自定义绑定 ----
		// 上传类型不再可配置（任何文件都接受），这一页只负责图标呈现。
		// 预览直接调用适配器，因此换主题或换图标库时这一页无需改动。
		function FaSettingsPage() {
			const [themeId, setThemeId] = react.useState(iconThemeId)
			const [mode, setMode] = react.useState(attachMode)
			const [variantId, setVariantId] = react.useState(iconVariantId)
			const [vlmBaseURL, setVlmBaseURL] = react.useState('')
			const [vlmApiKey, setVlmApiKey] = react.useState('')
			const [vlmModel, setVlmModel] = react.useState('')
			const [vlmThinking, setVlmThinking] = react.useState(false)
			const [vlmTimeout, setVlmTimeout] = react.useState('30')
			const [filter, setFilter] = react.useState('')
			const [saved, setSaved] = react.useState(false)
			const [saving, setSaving] = react.useState(false)
			const [themeTick, setThemeTick] = react.useState(0) // 主题体到达后强制刷新
			// 订阅主题到达：切换到尚未加载的主题时，数据回来后重渲染预览。
			react.useEffect(() => {
				const fn = () => setThemeTick(n => n + 1)
				faThemeSubs.add(fn)
				return () => { faThemeSubs.delete(fn) }
			}, [])
			react.useEffect(() => {
				let live = true
				loadConfig().then(() => {
					if (!live) return
					setThemeId(iconThemeId)
					setMode(attachMode)
					setVariantId(iconVariantId)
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
						attachMode: mode,
						vlm: {
							baseURL: vlmBaseURL, apiKey: vlmApiKey, model: vlmModel,
							thinkingType: vlmThinking ? 'enabled' : 'disabled',
							timeout: Math.min(600, Math.max(1, Math.floor(Number(vlmTimeout) || 60))),
						},
					}
					const r = await fetch(route('config'), {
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
			// 预览索引：随「选中的主题」「选中的变体」「过滤词」重建。
			// 关键：这里必须用 themeId / variantId（组件本地状态），不能用已保存的
			// iconThemeId，否则点击更换图标库后预览不会立即刷新。
			const index = react.useMemo(() => {
				const provider = faCurrentProvider(themeId, variantId)
				const rows = provider.buildIndex(variantId)
				const q = filter.trim().toLowerCase()
				const filtered = q === '' ? rows : rows.filter(r => r.ext.includes(q) || r.icon.includes(q))
				return filtered.slice(0, 600)
			}, [themeId, variantId, filter, themeTick])
			const provider = faCurrentProvider(themeId, variantId)
			const variants = provider.variants
			return react.createElement('div', { style: { padding: '16px', maxWidth: '760px' } },
				// ---- 落盘方式 ----
				react.createElement('div', { style: { marginBottom: '10px', fontSize: '13px', fontWeight: '600' } }, '落盘方式'),
				isDesktop()
					? react.createElement('div', null,
						react.createElement('div', { style: { marginBottom: '8px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
							'零拷贝直接引用原文件，不复制、不占空间（原文件移动或删除后引用会失效）；拷贝会把文件复制到工作区 .dsh-file-attachment/ 下，原文件变更无影响。'),
						react.createElement('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' } },
							[{ id: 'zero-copy', label: '零拷贝（推荐）' }, { id: 'copy', label: '拷贝' }].map(o => react.createElement('button', {
								key: o.id, type: 'button',
								onClick: () => setMode(o.id),
								style: {
									padding: '7px 16px', borderRadius: '8px', fontSize: '13px', cursor: 'pointer',
									border: '1px solid ' + (mode === o.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
									background: mode === o.id ? 'rgba(80,120,220,0.12)' : 'transparent',
									color: 'inherit',
								},
							}, o.label)),
						),
					)
					: react.createElement('div', { style: { marginBottom: '14px', fontSize: '12px', lineHeight: '1.5', color: 'var(--dsw-alias-label-tertiary, rgba(128,128,128,0.9))' } },
						'浏览器端无法获取本地文件路径，一律复制到工作区 .dsh-file-attachment/ 下。剪切板内容（图片、长文本）同样需要复制。'),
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
							padding: '7px 16px', borderRadius: '8px', fontSize: '13px', border: '1px solid ' + (themeId === c.id ? 'rgba(80,120,220,0.9)' : 'var(--dsw-alias-border-l2, rgba(128,128,128,0.3))'),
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
						const shown = { box: row.box, body: row.body }
						return react.createElement('div', {
							key: row.ext,
							title: '.' + row.ext + ' → ' + row.icon,
							style: { display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 6px', borderRadius: '8px', cursor: 'pointer', background: 'transparent', minWidth: 0 },
						},
							shown === null ? null : react.createElement('span', {
								style: { width: '20px', height: '20px', flex: 'none', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
								dangerouslySetInnerHTML: { __html: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="' + shown.box + '" aria-hidden="true">' + shown.body + '</svg>' },
							}),
							react.createElement('span', { style: { fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'inherit' } }, '.' + row.ext),
						)
					}),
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
			// 	fetch(route('version')).then(r => r.json()).then(d => {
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

		function apply(ctx) {
			ctxRef = ctx
			// 聊天区 chip 的打开文件功能需要 ctx（取 remote 服务）
			chatCtxRef = ctx
			// 注入官方附件卡片样式（幂等，一个 profile 只留一个 style 节点）
			try { ensureFaCss() } catch (err) { /* 忽略：样式注入失败不影响功能 */ }
			if (typeof console !== 'undefined' && console.log) console.log('[dsh-file-attachment] apply', { hasSlots: ctx.get('slots') !== undefined, hasConversation: ctx.get('conversation') !== undefined })
			// 接入即拉持久化配置（幂等）：让自定义类型每次会话生效，而非仅打开设置页才加载
			void loadConfig()
			// 配置读取后预取当前主题：主题在插件 themes/ 内，由宿主路由按需下发。
			void configSettled().then(() => faThemeWarmup())
			// 注册设置页文案（zh/en）
			ctx.effect(() => ctx.locale.register('dsh-file-attachment', {
				zh: {
					'card.title': '文件附件',
					'card.description': '拖拽、粘贴或上传文件与图片，可配置文件类型与多模态识别参数。',
					'settings.title': '文件附件',
					'settings.hint': '用于设置聊天中可发送的文件类型。图片恒可发送；以下三类按扩展名校验文档/代码/配置文件（扩展名不带点、小写，如 pdf、py）。',
					'doc.title': '文档',
					'code.title': '代码',
					'config.title': '配置文件',
					'vlm.title': '多模态识别参数',
					'vlm.hint': '会话开始与模型切换时自动检测模型能力：不支持图片输入的会话注册 describe_image 识别工具（走此 VLM）并隐藏原生 read_image（避免必然的报错）；支持图片输入的会话则隐藏 describe_image，模型直接看图；能力未知时两者都保留。',
					'vlm.baseURL': 'Base URL',
					'vlm.apiKey': 'API Key',
					'vlm.model': '模型',
					'vlm.thinking': '启用思考模式（默认禁用）',
					'vlm.timeout': '超时（秒）',
					'vlm.timeoutHint': '图片识别超时时间，默认 60 秒；识别慢或卡顿时可调大',
					'save': '保存',
					'saving': '保存中…',
					'saved': '已保存',
				},
				en: {
					'card.title': 'File Attachments',
					'card.description': 'Drag, paste or upload files and images. Configure file types and multimodal recognition.',
					'settings.title': 'File Attachments',
					'settings.hint': 'Set which file types can be sent in chat. Images are always allowed; the lists below gate documents / code / config files by extension (no dot, lowercase, e.g. pdf, py).',
					'doc.title': 'Documents',
					'code.title': 'Code',
					'config.title': 'Config Files',
					'vlm.title': 'Multimodal VLM',
					'vlm.hint': 'Model capability is checked at session start and on model switch: text-only models get the describe_image tool (routed through this VLM) while the native read_image is hidden for them (it would always error); image-capable models have describe_image hidden and read images directly; unknown capability keeps both.',
					'vlm.baseURL': 'Base URL',
					'vlm.apiKey': 'API Key',
					'vlm.model': 'Model',
					'vlm.thinking': 'Enable thinking mode (disabled by default)',
					'vlm.timeout': 'Timeout (s)',
					'vlm.timeoutHint': 'Image recognition timeout, default 60s; increase if recognition is slow or hangs',
					'save': 'Save',
					'saving': 'Saving…',
					'saved': 'Saved',
				},
			}), 'dsh-file-attachment: dictionaries')
			const slots = ctx.get('slots')
			if (slots !== undefined) {
				// input.dock：hero（首轮空白无底部栏）态也渲染；inject 在渲染前经会话作用域直取输入机 shell
				slots.inject('conversation.input.dock', () => slots.register(
					{
						name: 'conversation.input.dock',
						id: 'dsh-file-attachment',
						order: 300,
						inject: (sessionId) => {
							// 只传 sessionId（string 可靠）；shell/addImages 由 FaBridge 组件经 ctxRef 自行计算
							if (sessionId === void 0) return {}
							return { sessionId }
						}
					},
					FaBridge
				))
				// 输入框内附件条：shadow 原生 ComposerAttachments（priority -100 < ui-attachment 的 0，
				// lowest wins），图片缩略图预览 / 文件条目（无预览），发送后清空
				slots.inject('conversation.input.attachments', () => slots.register(
					{ name: 'conversation.input.attachments', id: 'dsh-file-attachment-attachments', priority: -100 },
					FaAttachments
				))
				// 聊天区用户消息：shadow 原生 UserMessageNodeView（keyed 'user'，priority -100 < 0，
				// lowest wins；Reusing a key replaces that node renderer），@图片路径→缩略图预览，
				// @文件路径→chip（无预览）
				slots.inject('conversation.chat.node', () => slots.register(
					{ name: 'conversation.chat.node', key: 'user', priority: -100 },
					FaUserMessage
				))
				slots.inject('shell.overlay', () => slots.register(
					{ name: 'shell.overlay', id: 'dsh-file-attachment-toast', order: 100 },
					FaToast
				))
				// 图片放大预览（Lightbox）：list 槽，与 toast 共存（order 200 渲染在 toast 之上）
				slots.inject('shell.overlay', () => slots.register(
					{ name: 'shell.overlay', id: 'dsh-file-attachment-lightbox', order: 200 },
					FaLightbox
				))
				// 拖放遮罩：官方 DropOverlay 被插件拦截后用户没有任何视觉反馈，
				// 这里补一个文案与真实能力一致的遮罩（order 150，在 toast 之上、lightbox 之下）。
				slots.inject('shell.overlay', () => slots.register(
					{ name: 'shell.overlay', id: 'dsh-file-attachment-dropmask', order: 150 },
					FaDropMask
				))
				// 设置左侧独立菜单：settings.section（label 显示在左侧菜单，内容区渲染表单）
				slots.inject('settings.section', () => [
					slots.register({
						name: 'settings.section',
						id: 'dsh-file-attachment-settings',
						order: 120,
						label: () => ctx.locale.bind('dsh-file-attachment')('settings.title'),
					}, () => react.createElement(FaSettingsPage, {})),
				])
			}
			bridge.conversation = ctx.get('conversation')
			// 劫持 dsh 原生📎：让上传入口位于与 dsh 本体一致的位置（hero/composer 两模式同一按钮），
			// 点击改走本插件文件选择器；MutationObserver 随 ctx.effect 生命周期清理
			ctx.effect(() => {
				const h = installNativeAttachHijack()
				return () => {
					if (h !== null && h !== void 0) {
						try { h.mo.disconnect() } catch (err) { /* 忽略 */ }
					}
				}
			}, 'dsh-file-attachment: native attach hijack')
			// 上传中把发送键换成"弧线转圈 + 淡蓝底"，防止误发半成品。
			//
			// 曾经因为"排查困难"停用过一个版本，现在重新启用，因为这层接管已经做了
			// 三条硬约束（都是前两轮事故换来的）：
			//   1. **不改 aria-label**，只加 data-dfa-uploading 属性 ——
			//      改 label 会让下一轮扫描认不出按钮，永远走不到还原分支（一直转圈）
			//   2. **超时强制还原**（SEND_UPLOAD_MAX_MS）—— 宁可早还原，不可永久禁用
			//   3. **countUploading()===0 无条件还原**，不做二次判断
			//
			// 另外键盘路径（回车发送）仍由 onKeyDownCap 独立拦截，不依赖这层样式接管。
			ctx.effect(() => {
				const h = installSendButtonSync()
				return () => {
					if (h !== null && h !== void 0) {
						try { h.observer.disconnect() } catch (err) { /* 忽略 */ }
						// timer 是「到期唤醒」而非轮询：可能为 null（无上传态时不排）
						try { if (h.timer !== null && h.timer !== void 0) clearTimeout(h.timer) } catch (err) { /* 忽略 */ }
					}
					attachedListeners.delete(syncSendButton)
					// 卸载时还原可能还处于上传态的按钮，别把转圈留在界面上
					syncSendButton()
				}
			}, 'dsh-file-attachment: send button upload state')
			// document 级 capture 监听：dragenter/dragover/drop/paste 都先于既有 bubble 监听器；随 Fiber 停止
			// dragover 必须注册：只有在其回调里 preventDefault，浏览器才允许投放并派发 drop。
			ctx.effect(() => {
				document.addEventListener('dragenter', onDragEnterCap, true)
				document.addEventListener('dragover', onDragOverCap, true)
				document.addEventListener('dragleave', onDragLeaveCap, true)
				document.addEventListener('drop', onDrop, true)
				document.addEventListener('paste', onPaste, true)
				// 上传中拦回车发送：pointer-events:none 只挡鼠标，挡不住键盘提交。
				document.addEventListener('keydown', onKeyDownCap, true)
				return () => {
					document.removeEventListener('dragenter', onDragEnterCap, true)
					document.removeEventListener('dragover', onDragOverCap, true)
					document.removeEventListener('dragleave', onDragLeaveCap, true)
					document.removeEventListener('drop', onDrop, true)
					document.removeEventListener('paste', onPaste, true)
					document.removeEventListener('keydown', onKeyDownCap, true)
				}
			}, 'dsh-file-attachment: document dragenter/dragover/dragleave/drop/paste/keydown listeners')
		}

		exports.apply = apply
		exports.inject = inject
		return module.exports
	}
})
