/**
 * tools/peers-test.mjs —— 收件人身份解析/去重/迁移的离线测试（不联网、不写真实家目录）
 * 对应修复：1-1（MCP to/to_id 各自兜底）、1-5（dmPeers 重复）、3-1（删空后旧 dmTo 复活）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cleanPeer, peerIdentity, samePeer, matchesPeer, normalizePeers, removePeers,
  primaryPeer, resolveTarget, migrateLegacyPeers,
} from '../lib/peers.mjs'

const A = { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat' }
const B = { nick: '阿狗', sec_uid: 'MS4wLjABAAAA_dog' }
const A_NO_ID = { nick: '阿猫', sec_uid: '' }

test('resolveTarget：显式参数优先，只给一个时另一个绝不补配置默认', () => {
  const cfg = { dmPeers: [A, B], dmTo: '旧昵称', dmToId: 'MS4wLjABAAAA_old' }
  // 两个都没给 ⇒ 用配置主收件人
  assert.deepEqual(resolveTarget({}, cfg), { to: A.nick, toId: A.sec_uid })
  // 只给昵称 ⇒ 不偷偷兜 to_id
  assert.deepEqual(resolveTarget({ to: '阿狗' }, cfg), { to: '阿狗', toId: '' })
  // 只给 id ⇒ 不偷偷兜昵称
  assert.deepEqual(resolveTarget({ to_id: B.sec_uid }, cfg), { to: '', toId: B.sec_uid })
  // 两个都给 ⇒ 原样
  assert.deepEqual(resolveTarget({ to: '阿狗', to_id: B.sec_uid }, cfg), { to: '阿狗', toId: B.sec_uid })
  // 空白串当没传
  assert.deepEqual(resolveTarget({ to: '  ', to_id: '' }, cfg), { to: A.nick, toId: A.sec_uid })
})

test('resolveTarget：未迁移旧配置用 dmTo+dmToId；两者都没有返回空', () => {
  assert.deepEqual(resolveTarget({}, { dmTo: '旧人', dmToId: 'MS4wLjABAAAA_old' }), { to: '旧人', toId: 'MS4wLjABAAAA_old' })
  assert.deepEqual(resolveTarget({}, {}), { to: '', toId: '' })
  // 旧配置 + 只传昵称：也不能把旧 id 拼上去
  assert.deepEqual(resolveTarget({ to: '别人' }, { dmTo: '旧人', dmToId: 'MS4wLjABAAAA_old' }), { to: '别人', toId: '' })
})

test('primaryPeer：dmPeers 优先，空列表才回落旧字段（仅兼容未迁移配置）', () => {
  assert.deepEqual(primaryPeer({ dmPeers: [A, B], dmTo: '旧', dmToId: 'old' }), A)
  assert.deepEqual(primaryPeer({ dmPeers: [], dmTo: '旧', dmToId: 'old' }), { nick: '旧', sec_uid: 'old' })
  assert.equal(primaryPeer({ dmPeers: [] }), null)
  // 只有昵称的条目也算有效主收件人
  assert.deepEqual(primaryPeer({ dmPeers: [{ nick: '只有名字' }] }), { nick: '只有名字', sec_uid: '' })
})

test('samePeer / matchesPeer：同 id 才算同人；同名不同 id 是两个人', () => {
  const sameNickOtherId = { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat2' }
  assert.equal(samePeer(A, { ...A }), true)
  assert.equal(samePeer(A, sameNickOtherId), false)
  assert.equal(samePeer(A_NO_ID, A_NO_ID), true)
  assert.equal(samePeer(A_NO_ID, A), false)
  assert.equal(samePeer(A, A_NO_ID), false)
  assert.equal(peerIdentity(A), `id:${A.sec_uid}`)
  assert.equal(peerIdentity(A_NO_ID), 'nick:阿猫')
  assert.equal(peerIdentity({}), '')
  // 删除匹配：目标带 id ⇒ 同 id + 历史无 id 同名条目都删
  assert.equal(matchesPeer(A_NO_ID, A), true)
  assert.equal(matchesPeer(sameNickOtherId, A), false)
  // 目标不带 id ⇒ 只删无 id 同名条目，不误删有 id 的同名的人
  assert.equal(matchesPeer(A_NO_ID, A_NO_ID), true)
  assert.equal(matchesPeer(A, A_NO_ID), false)
})

test('normalizePeers：幂等、空条目丢弃、昵称条目遇 id 原地升级、同名不同 id 保留', () => {
  const input = [
    {}, { nick: '  ' }, { nick: ' 阿猫 ', sec_uid: ' MS4wLjABAAAA_cat ' },
    { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat' },
    { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat2' },
    { nick: '阿狗' }, { nick: '阿狗' }, { nick: '阿狗', sec_uid: B.sec_uid },
  ]
  const once = normalizePeers(input)
  assert.deepEqual(once, [A, { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat2' }, B])
  assert.deepEqual(normalizePeers(once), once, 'normalizePeers 必须幂等')
  // 历史：只有昵称的条目在后面遇到带 id 的同名条目 ⇒ 原地升级，保持顺序
  const upgraded = normalizePeers([A_NO_ID, B, { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat' }])
  assert.deepEqual(upgraded, [A, B])
  // 已经是带 id 的条目，后面又来一个只有昵称的同名 ⇒ 不新增
  assert.deepEqual(normalizePeers([A, A_NO_ID]), [A])
})

test('removePeers：一次删掉所有同身份重复项（含历史昵称条目）', () => {
  // 先规范化（历史重复项合并成一条）⇒ 删掉唯一身份项
  const list = [A_NO_ID, B, A, { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat2' }, A]
  const r = removePeers(list, A)
  assert.deepEqual(r.next, [B, { nick: '阿猫', sec_uid: 'MS4wLjABAAAA_cat2' }])
  assert.equal(r.removed, 1)
  // 目标只有昵称：规范化后同名的 id 条目是同一人（已合并）⇒ 仍能按昵称删掉
  const r2 = removePeers([A_NO_ID, A], A_NO_ID)
  assert.deepEqual(r2.next, [])
  // 列表里只有带 id 的同名条目、目标却没带 id（调用方缺 id）⇒ 仍能按昵称删掉
  const r3 = removePeers([A, B], A_NO_ID)
  assert.deepEqual(r3.next, [B])
  // 不在列表里 ⇒ 不变
  const r4 = removePeers([B], A)
  assert.deepEqual(r4.next, [B])
  assert.equal(r4.removed, 0)
})

test('migrateLegacyPeers：只对原始旧配置迁移一次；已有 dmPeers 键时清旧字段（删空不复活）', () => {
  // ① 老配置：没有 dmPeers 键 + 有 dmTo/dmToId ⇒ 迁成第一人并清旧字段
  const m1 = migrateLegacyPeers({ dmTo: '旧人', dmToId: 'MS4wLjABAAAA_old', perDay: 5 })
  assert.equal(m1.action, 'migrated')
  assert.deepEqual(m1.peers, [{ nick: '旧人', sec_uid: 'MS4wLjABAAAA_old' }])
  assert.deepEqual(m1.patch, { dmPeers: m1.peers, dmTo: '', dmToId: '' })

  // ② 迁移后再跑一次（已有 dmPeers 键、旧字段已清）⇒ 完全 no-op
  const m2 = migrateLegacyPeers({ dmPeers: m1.peers, dmTo: '', dmToId: '' })
  assert.equal(m2.action, 'none')
  assert.equal(m2.patch, null)

  // ③ 用户删空：dmPeers: [] + 残留旧字段 ⇒ 视为已清空，清旧字段，绝不复活
  const m3 = migrateLegacyPeers({ dmPeers: [], dmTo: '旧人', dmToId: 'MS4wLjABAAAA_old' })
  assert.equal(m3.action, 'cleared-legacy')
  assert.deepEqual(m3.peers, [])
  assert.deepEqual(m3.patch, { dmTo: '', dmToId: '' })

  // ④ 已有列表 + 旧字段残留（0.5.5 迁移过的老盘）⇒ 清旧字段，列表保留
  const m4 = migrateLegacyPeers({ dmPeers: [A], dmTo: '旧人', dmToId: 'old' })
  assert.equal(m4.action, 'cleared-legacy')
  assert.deepEqual(m4.peers, [A])
  assert.deepEqual(m4.patch, { dmTo: '', dmToId: '' })

  // ⑤ 有重复的 dmPeers ⇒ 顺手规范化
  const m5 = migrateLegacyPeers({ dmPeers: [A, A, A_NO_ID] })
  assert.equal(m5.action, 'normalized')
  assert.deepEqual(m5.peers, [A])

  // ⑥ 全新空配置 ⇒ 不动
  assert.equal(migrateLegacyPeers({}).action, 'none')
  assert.equal(migrateLegacyPeers(null).action, 'none')
})
