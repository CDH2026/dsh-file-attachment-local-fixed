// 由 tools/split-client.mjs 从单体 client.js 拆出；构建期由 tools/build-client.mjs 按序拼回。
// 拆分只影响可维护性，运行时仍是单一模块（客户端模块系统不支持 import 同包兄弟文件）。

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
					const url = '/dsh-file-attachment/theme' + (want !== '' ? '?id=' + encodeURIComponent(want) : '')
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
