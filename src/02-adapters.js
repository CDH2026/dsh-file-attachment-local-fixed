// 由 tools/build-client.mjs 从 lib/icon-adapters.js 自动生成，请勿手改。
// 适配器层以 ES 模块形式编写（便于单独验证），组装时去掉 export 关键字内联进产物。

// 图标适配器层（icon adapter）。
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
