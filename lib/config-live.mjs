/**
 * lib/config-live.mjs —— 配置读取的合并规则（纯函数，Issue #22/#23）
 * ============================================================================
 * DSH 的 settings.describe() 给三样东西：
 *   value    = 实际生效值（schema 默认 → 组合基础 → 用户覆盖）
 *   user     = 只有用户显式改过的字段（profile 覆盖层）
 *   revision = 写入时必须带上的乐观锁版本
 *
 * 本插件的 config.json 是插件自己的持久层；读取时按下面的优先级合成：
 *   ① config.json 被外部修改过（mtime 变化）=> 整份以 config.json 为准
 *   ② 用户显式改过的字段（user[k] !== undefined）=> 用 settings.describe().value
 *   ③ 其余字段 => 保留 config.json 的值（它是插件自己写盘的真值）
 *
 * 这样：
 *   - 不再用 apply(ctx, config) 的静态快照当“活的当前值”（Issue #22 的根）；
 *   - 手改 config.json 有明确的最高优先级（Issue #23）；
 *   - 不搞“所有数组字段永远磁盘优先”，不误伤 DSH 原生表单的数组编辑。
 * ============================================================================
 */

function same(a, b) {
  try { return JSON.stringify(a) === JSON.stringify(b) } catch { return a === b }
}

/**
 * @param {object} opts
 * @param {object} opts.saved        config.json 读出的值（已 normalize）
 * @param {object} opts.live         settings.describe().value（已 normalize）
 * @param {object} [opts.user]       settings.describe().user（原始覆盖层）
 * @param {object} opts.defaults     DEFAULTS
 * @param {boolean} [opts.diskChanged] config.json 是否被外部修改
 * @param {string[]} [opts.diskWins] 开关/模式字段：磁盘优先（不让陈旧表单刷停）
 * @returns {object}
 */
export function mergeLiveConfig({ saved, live, user = {}, defaults, diskChanged = false, diskWins = [] } = {}) {
  const out = { ...(saved || {}) }
  if (!defaults || typeof defaults !== 'object') return out
  // ① 外部手改：整份磁盘优先
  if (diskChanged) return out
  // ①′ 开关/模式：磁盘优先（历史事故：宿主表单里的旧 chatWatch:false 会把盯梢刷停）
  for (const k of diskWins) {
    if (saved && saved[k] !== undefined) out[k] = saved[k]
  }
  // ② config.json 里只要是非默认值，就以磁盘为准（它是插件自己的持久层）；
  //    磁盘还是默认值时才接受 DSH 表单的显式覆盖（首次配置/原生表单入口）。
  for (const k of Object.keys(defaults)) {
    if (diskWins.includes(k)) continue
    const diskIsNonDefault = saved && saved[k] !== undefined && !same(saved[k], defaults[k])
    if (!diskIsNonDefault && user && Object.prototype.hasOwnProperty.call(user, k) && live && live[k] !== undefined) {
      out[k] = live[k]
    }
  }
  return out
}

export { same }
