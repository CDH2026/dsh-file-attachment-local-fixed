// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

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
