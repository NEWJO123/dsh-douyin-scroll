/**
 * lib/peers.mjs —— 收件人身份的**唯一**解析模块（DSH / MCP / 面板 / 工具共用）
 * ============================================================================
 * 以前每个入口各写一套「昵称 / 稳定 id 谁兜谁」：
 *   - index.js 写了正确规则（只给一个时另一个不补默认）
 *   - mcp-server.mjs 自己写 `args.to || cfg.dmTo` / `args.to_id || cfg.dmToId` ⇒ 张冠李戴
 *   - 面板按 sec_uid / 昵称混判、后端不去重 ⇒ 同一个人能被加两遍、发两遍
 *   - dmPeers 删空后旧 dmTo/dmToId 还能"复活"成收件人
 * 现在全部收口到这里：**显式参数优先；只给一个不补另一个；两个都没给才用配置默认**。
 */

/** 只保留身份字段并 trim */
export const cleanPeer = (peer) => ({
  nick: String(peer?.nick ?? '').trim(),
  sec_uid: String(peer?.sec_uid ?? '').trim(),
})

/** 身份键：有稳定 id 用 id，否则用昵称；空条目返回 '' */
export const peerIdentity = (peer) => {
  const p = cleanPeer(peer)
  if (p.sec_uid) return `id:${p.sec_uid}`
  return p.nick ? `nick:${p.nick}` : ''
}

/** 严格同一个人：两边都有 id 比 id；否则必须是"都没 id 且昵称相同" */
export const samePeer = (a, b) => {
  const x = cleanPeer(a)
  const y = cleanPeer(b)
  if (x.sec_uid && y.sec_uid) return x.sec_uid === y.sec_uid
  if (x.sec_uid || y.sec_uid) return false
  return Boolean(x.nick) && x.nick === y.nick
}

/**
 * 删除/选中时用的匹配：
 *   - 目标带 id：同 id 必删；历史上"只填过昵称、没 id"的同名条目也一并清掉（升级前的重复）
 *   - 目标不带 id：只匹配同样没 id 的同名条目（不误删同名但 id 不同的人）
 */
export const matchesPeer = (peer, target) => {
  const p = cleanPeer(peer)
  const t = cleanPeer(target)
  if (t.sec_uid) return p.sec_uid === t.sec_uid || (!p.sec_uid && Boolean(p.nick) && p.nick === t.nick)
  return !p.sec_uid && Boolean(p.nick) && p.nick === t.nick
}

/**
 * 规范化 + 去重（幂等）：
 *   - 丢掉空条目
 *   - 同 sec_uid 只留一条（缺昵称时用后面的补上）
 *   - 历史"只填昵称"的条目遇到带 id 的同名条目 ⇒ 原地升级（不新增一行）
 *   - 同名但 id 不同 ⇒ 两个都保留（是两个不同的人）
 *   - 只有昵称的条目重复出现 ⇒ 只留一条
 */
export function normalizePeers(list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const p = cleanPeer(raw)
    if (!p.nick && !p.sec_uid) continue
    if (p.sec_uid) {
      const byId = out.find((x) => x.sec_uid === p.sec_uid)
      if (byId) {
        if (!byId.nick && p.nick) byId.nick = p.nick
        continue
      }
      // 只有昵称的历史条目 ⇒ 升级成带 id 的同一条
      const byNick = out.find((x) => !x.sec_uid && x.nick && x.nick === p.nick)
      if (byNick) { byNick.sec_uid = p.sec_uid; continue }
      out.push(p)
      continue
    }
    // 只有昵称：同昵称（无论是否已有 id）都不再新增
    if (out.some((x) => x.nick === p.nick)) continue
    out.push(p)
  }
  return out
}

/** 按身份删除所有匹配项（清理历史重复），返回 { next, removed } */
export function removePeers(list, target) {
  const before = normalizePeers(list)
  let next = before.filter((p) => !matchesPeer(p, target))
  // 目标只有昵称、但列表里同昵称的条目已经带 id（少见：调用方没带 id）⇒ 仍按昵称清掉，别让人删不动
  const t = cleanPeer(target)
  if (next.length === before.length && !t.sec_uid && t.nick) {
    next = before.filter((p) => p.nick !== t.nick)
  }
  return { next, removed: before.length - next.length }
}

/** 配置里的主收件人：dmPeers 第一个 → 旧 dmTo/dmToId（仅兼容未迁移的旧配置） */
export function primaryPeer(cfg = {}) {
  const peers = normalizePeers(cfg?.dmPeers)
  if (peers.length) return peers[0]
  const legacy = cleanPeer({ nick: cfg?.dmTo, sec_uid: cfg?.dmToId })
  return legacy.nick || legacy.sec_uid ? legacy : null
}

/**
 * ⭐ 统一的目标解析（DSH 工具与 MCP 共用）：
 *   1. 显式传了 to 或 to_id ⇒ 只用显式参数，**绝不**用配置里的另一个字段补默认
 *   2. 两个都没传 ⇒ 用配置主收件人（dmPeers 第一个 / 旧 dmTo+dmToId）
 *   3. 配置也没有 ⇒ { to:'', toId:'' }（调用方报"不知道发给谁"）
 */
export function resolveTarget(args = {}, cfg = {}) {
  const to = String(args?.to ?? '').trim()
  const toId = String(args?.to_id ?? '').trim()
  if (to || toId) return { to, toId }
  const prim = primaryPeer(cfg)
  return prim ? { to: prim.nick, toId: prim.sec_uid } : { to: '', toId: '' }
}

/**
 * 一次性迁移 / 自愈旧配置（只看**原始** config.json，不看合并后的活值）：
 *   - 原始没有 dmPeers 键、但有 dmTo/dmToId ⇒ 迁成列表第一人，同时清空旧字段
 *   - 原始已有 dmPeers 键 ⇒ 以它为准；旧 dmTo/dmToId 一律清掉（用户删空后不会复活）
 *   - 返回 { peers, patch|null, action }；patch 是要写回 config.json 的字段
 */
export function migrateLegacyPeers(raw = {}) {
  const hasPeersKey = Object.prototype.hasOwnProperty.call(raw || {}, 'dmPeers') && Array.isArray(raw.dmPeers)
  const legacy = cleanPeer({ nick: raw?.dmTo, sec_uid: raw?.dmToId })
  const hasLegacy = Boolean(legacy.nick || legacy.sec_uid)
  if (!hasPeersKey && hasLegacy) {
    const peers = [legacy]
    return { peers, patch: { dmPeers: peers, dmTo: '', dmToId: '' }, action: 'migrated' }
  }
  if (hasPeersKey) {
    const peers = normalizePeers(raw.dmPeers)
    const patch = {}
    if (JSON.stringify(peers) !== JSON.stringify(raw.dmPeers)) patch.dmPeers = peers
    if (hasLegacy) { patch.dmTo = ''; patch.dmToId = '' }
    if (Object.keys(patch).length) {
      return { peers, patch, action: hasLegacy ? 'cleared-legacy' : 'normalized' }
    }
    return { peers, patch: null, action: 'none' }
  }
  return { peers: [], patch: null, action: 'none' }
}
