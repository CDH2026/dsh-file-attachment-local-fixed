// 粘贴文本的命名规则。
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
export function titleOf(text) {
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
export function textCardName(text, now) {
	const d = now instanceof Date ? now : new Date()
	const p = (n) => String(n).padStart(2, '0')
	const stamp = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
		+ '-' + p(d.getHours()) + p(d.getMinutes())

	const title = titleOf(text)
	return (title === '' ? '粘贴文本-' + stamp : title) + '.txt'
}
