/**
 * lib/send-result.mjs —— 发送结果的**唯一**规范化协议（宿主 / MCP / 回执记账共用）
 * ============================================================================
 * 统一三态：sent（确认发出）/ uncertain（结果未知，不能重发）/ 明确失败（可重试）。
 * 每个发送脚本自己如实输出证据，这里不再各层各自解释一遍：
 *   - 卡片：sent 必须有回读证据（card-share.mjs 回读确认）
 *   - 真 @：sent 必须 visible===true（编辑器清空只算"点了"，不算成功）
 *   - 私信：sent 必须 im-send 的回读为 true
 *   - 评论：有 cid 才算发出；落位不对/未核实算 uncertain
 * 任何"没有信号"的对象一律按 uncertain 处理（保守，不谎报成功也不谎报失败）。
 */

const SIGNAL_KEYS = [
  'sent', 'ok', 'outcome_unknown', 'uncertain', 'definitely_not_sent', 'attempted',
  'clicked', 'published', 'readback', 'placement', 'cid', 'mention_verified',
  'http', 'status_code', 'need_root', 'rate_limited', 'unsupported', 'wait_sec', 'needsConfirm', 'dry',
]
const hasSignal = (r) => SIGNAL_KEYS.some((k) => Object.prototype.hasOwnProperty.call(r, k))

/**
 * @param {'dm'|'card'|'comment'|'mention'} kind
 * @param {object} raw 脚本/工具原始返回
 */
export function normalizeSendResult(kind, raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  // 草稿/预览/dry-run 既不是成功也不是失败，更不是"未知"
  if (r.needsConfirm === true || r.dry === true) {
    return { ...r, ok: r.ok !== false, sent: false, uncertain: false, definitely_not_sent: false, outcome_unknown: false }
  }
  if (r.duplicate === true || r.busy === true) {
    const sent = r.sent === true
    return { ...r, ok: sent ? r.ok !== false : false, sent,
      uncertain: !sent && r.uncertain === true, definitely_not_sent: false, outcome_unknown: !sent && r.uncertain === true }
  }
  if (!hasSignal(r)) {
    return { ...r, ok: false, sent: false, uncertain: true, definitely_not_sent: false, outcome_unknown: true }
  }

  if (kind === 'dm') {
    const sent = r.sent === true || (typeof r.sent === 'number' && r.sent > 0)
    if (sent) return { ...r, ok: true, sent: true, uncertain: false, definitely_not_sent: false, outcome_unknown: false }
    const uncertain = r.outcome_unknown === true || r.uncertain === true || (Boolean(r.clicked) && r.readback === false)
    const definitelyNotSent = !uncertain && (r.attempted === false || r.definitely_not_sent === true || r.clicked === false
      || (r.ok === false && r.sent === false))
    return { ...r, ok: false, sent: false, uncertain, definitely_not_sent: definitelyNotSent, outcome_unknown: uncertain }
  }

  if (kind === 'card') {
    const sent = r.sent === true && r.ok !== false
    if (sent) return { ...r, ok: true, sent: true, uncertain: false, definitely_not_sent: false, outcome_unknown: false }
    const uncertain = r.outcome_unknown === true || r.uncertain === true || (r.clicked === true && r.sent !== true)
    const definitelyNotSent = !uncertain && (r.attempted === false || r.definitely_not_sent === true || r.clicked === false
      || (r.ok === false && r.clicked !== true))
    return { ...r, ok: false, sent: false, uncertain, definitely_not_sent: definitelyNotSent, outcome_unknown: uncertain }
  }

  if (kind === 'mention') {
    const sent = r.ok === true && r.sent !== false && r.outcome_unknown !== true && r.uncertain !== true
    if (sent) return { ...r, ok: true, sent: true, uncertain: false, definitely_not_sent: false, outcome_unknown: false }
    const uncertain = r.outcome_unknown === true || r.uncertain === true || (r.published === true && r.definitely_not_sent !== true)
    const definitelyNotSent = !uncertain && (r.definitely_not_sent === true || r.published === false
      || (r.ok === false && r.attempted !== true && r.published !== true))
    return { ...r, ok: false, sent: false, uncertain, definitely_not_sent: definitelyNotSent, outcome_unknown: uncertain }
  }

  // comment（API 评论 / 回复）
  const accepted = r.ok === true && Boolean(r.cid || (r.mode === 'ui' && r.mention_verified))
  const misplaced = r.placement?.ok === false
  const knownFailure = r.attempted === false || r.definitely_not_sent === true || r.need_root === true || r.rate_limited === true
    || r.http === 403 || Number(r.status_code) > 0 || r.unsupported === true || r.needsConfirm === true
    || (r.wait_sec !== undefined && r.wait_sec !== null)
  const uncertain = Boolean(r.outcome_unknown || r.uncertain || misplaced
    || (accepted && r.placement?.verified === false)
    || (!accepted && !knownFailure && r.attempted !== false))
  const sent = accepted
  const definitelyNotSent = !sent && !uncertain && (knownFailure || r.ok === false)
  return { ...r, ok: accepted && !misplaced, sent, uncertain, definitely_not_sent: definitelyNotSent, outcome_unknown: uncertain }
}

/** 取三态结论，给回执/面板记账用 */
export function sendOutcomeOf(kind, raw) {
  const n = normalizeSendResult(kind, raw)
  return { result: n, outcome: n.uncertain ? 'unknown' : n.sent ? 'succeeded' : 'failed' }
}
