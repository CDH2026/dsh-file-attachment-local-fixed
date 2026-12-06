// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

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
