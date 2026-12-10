// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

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
