/** lib/card-target.mjs —— 分享面板选行与卡片回读的纯判定（card-share.mjs 与测试共用） */

export const maskSecUid = (id) => {
  const s = String(id || '')
  if (!s) return ''
  return s.length > 8 ? `…${s.slice(-6)}` : '***'
}

/** 去重：同 sec_uid（或同坐标）只留一条 */
export function normalizeCardCandidates(list) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const sec = String(raw.sec_uid || '').trim()
    const nick = String(raw.nick || '').trim()
    const btn = raw.btn || {}
    const key = sec || `${btn.x},${btn.y}`
    if (!key || key === 'undefined,undefined' || seen.has(key)) continue
    seen.add(key)
    out.push({ nick, sec_uid: sec, btn })
  }
  return out
}

/**
 * 选行：给了 to_id 就**只认 sec_uid**（同名多行也能唯一定位，不依赖昵称）；
 * 没给 to_id 才走昵称，且同名多候选必须拒绝（猜错就是把视频发给陌生人）。
 */
export function pickCardTarget(candidates, { toId = '', who = '' } = {}) {
  const cands = normalizeCardCandidates(candidates)
  const wantId = String(toId || '').trim()
  const wantNick = String(who || '').trim()
  if (wantId) {
    const hits = cands.filter((c) => c.sec_uid === wantId)
    if (hits.length === 1) return { ok: true, target: hits[0], matched_by: 'sec_uid' }
    if (hits.length > 1) {
      return { ok: false, error: '分享面板里有多个相同 sec_uid 的行，不敢猜', candidates: hits.map((c) => maskSecUid(c.sec_uid)) }
    }
    return {
      ok: false,
      error: `分享面板里没有 sec_uid=${maskSecUid(wantId)} 这个人（面板只列最近分享过的人）`,
      available: cands.map((c) => ({ nick: c.nick, sec_uid: maskSecUid(c.sec_uid) })).slice(0, 6),
      hint: '确认对方在最近分享列表里；也可以先给 TA 发一条私信/卡片让 TA 出现在列表里',
    }
  }
  if (!wantNick) return { ok: false, error: '没给 to / to_id，不知道发给谁' }
  const hits = cands.filter((c) => c.nick === wantNick)
  if (!hits.length) {
    return { ok: false, error: '找不到该好友那一行', available: cands.map((c) => c.nick).filter(Boolean).slice(0, 6) }
  }
  if (hits.length > 1) {
    return {
      ok: false,
      error: '分享面板里有多个同名的人，不敢猜（猜错就是把视频发给陌生人）',
      nick: wantNick,
      candidates: hits.map((c) => ({ sec_uid: maskSecUid(c.sec_uid) })),
      hint: '请改用 --to-id <sec_uid> 指定',
    }
  }
  return { ok: true, target: hits[0], matched_by: 'nickname' }
}

const mineCards = (list) => (Array.isArray(list) ? list : [])
  .filter((m) => m && m.from === 'me' && Number(m.awe) === 800)

/**
 * 卡片回读判定（证据来自 im-send.mjs --read 的 messages 数组）：
 *   - 只认 from==='me' && awe===800 && item===aweme_id 的消息
 *   - 发送前有快照 ⇒ 必须**数量增加**（同一视频重发也算新增）
 *   - 发送前快照拿不到 ⇒ 只有"最新一条 me 消息就是这张卡"才敢确认
 *   - 任何拿不到证据的情况都 confirmed:false（由调用方标 outcome_unknown，不谎报 sent）
 */
export function judgeCardReadback({ before = null, after = null, aid = '' } = {}) {
  const id = String(aid || '')
  const afterMsgs = Array.isArray(after) ? after : []
  const match = (m) => id && String(m.item || '') === id
  const afterMatches = mineCards(afterMsgs).filter(match)
  const beforeKnown = Array.isArray(before)
  const beforeMatches = beforeKnown ? mineCards(before).filter(match) : null
  const newest = afterMsgs.length ? afterMsgs[afterMsgs.length - 1] : null
  const newestMatch = Boolean(newest && newest.from === 'me' && Number(newest.awe) === 800 && match(newest))
  let confirmed = false
  let newCard = null
  if (afterMatches.length) {
    if (beforeKnown) {
      newCard = afterMatches.length > beforeMatches.length
      confirmed = newCard
    } else {
      confirmed = newestMatch
    }
  }
  return {
    card_in_mine: afterMatches.length > 0,
    matched_id: afterMatches.length > 0,
    new_card: newCard,
    newest_match: newestMatch,
    before_count: beforeKnown ? beforeMatches.length : null,
    after_count: afterMatches.length,
    confirmed,
  }
}
