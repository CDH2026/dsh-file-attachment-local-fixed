// 平台探测与本地路径获取。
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
export function isDesktop() {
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
export function hostPathOf(file) {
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
export function platformKind() {
	return isDesktop() ? 'desktop' : 'web'
}
