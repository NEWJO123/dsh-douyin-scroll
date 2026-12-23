/** tools/card-target-test.mjs —— 分享面板选行（1-2）与卡片回读（1-4）离线测试 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeCardCandidates, pickCardTarget, judgeCardReadback, maskSecUid } from '../lib/card-target.mjs'

const btn = (x) => ({ x, y: 100, w: 30, h: 20 })
const ID_A = 'MS4wLjABAAAA_aaaaaaaa'
const ID_B = 'MS4wLjABAAAA_bbbbbbbb'

test('只给 to_id（不给昵称）也能在面板里唯一定位（1-2 根因）', () => {
  const cands = [
    { nick: '同名好友', sec_uid: ID_A, btn: btn(10) },
    { nick: '同名好友', sec_uid: ID_B, btn: btn(60) },
  ]
  const r = pickCardTarget(cands, { toId: ID_B, who: '' })
  assert.equal(r.ok, true)
  assert.equal(r.matched_by, 'sec_uid')
  assert.equal(r.target.sec_uid, ID_B)
  assert.equal(r.target.btn.x, 60)
  // 同时给昵称和 id：id 优先，同名多行不会误报"多个同名"
  const r2 = pickCardTarget(cands, { toId: ID_A, who: '同名好友' })
  assert.equal(r2.ok, true); assert.equal(r2.target.sec_uid, ID_A)
})

test('to_id 不在面板里：明确失败 + 提示最近分享列表 + 脱敏可用列表', () => {
  const cands = [{ nick: '好友', sec_uid: ID_A, btn: btn(10) }]
  const r = pickCardTarget(cands, { toId: ID_B, who: '' })
  assert.equal(r.ok, false)
  assert.match(r.error, /分享面板里没有 sec_uid=.*bbbbbb 这个人/)
  assert.match(r.hint, /最近分享/)
  assert.equal(r.available.length, 1)
  assert.ok(!JSON.stringify(r.available).includes(ID_A), '错误里不暴露完整 sec_uid')
  assert.equal(maskSecUid(ID_A), '…aaaaaa')
  assert.equal(maskSecUid('short'), '***')
})

test('不给 to_id 时按昵称：唯一才发，同名多候选必须拒绝', () => {
  const one = [{ nick: '小明', sec_uid: ID_A, btn: btn(10) }]
  assert.equal(pickCardTarget(one, { who: '小明' }).ok, true)
  const two = [
    { nick: '小明', sec_uid: ID_A, btn: btn(10) },
    { nick: '小明', sec_uid: ID_B, btn: btn(60) },
  ]
  const r = pickCardTarget(two, { who: '小明' })
  assert.equal(r.ok, false)
  assert.match(r.error, /多个同名/)
  assert.equal(r.candidates.length, 2)
  assert.ok(!JSON.stringify(r.candidates).includes(ID_A))
  assert.equal(pickCardTarget(one, { who: '小红' }).ok, false)
  assert.equal(pickCardTarget(one, {}).ok, false)
})

test('normalizeCardCandidates：同 sec_uid 去重、空条目丢弃、幂等', () => {
  const cands = normalizeCardCandidates([
    { nick: 'A', sec_uid: ID_A, btn: btn(10) },
    { nick: 'A', sec_uid: ID_A, btn: btn(10) },
    { nick: 'B', sec_uid: '', btn: btn(50) },
    { nick: 'B', sec_uid: '', btn: btn(50) },
    null,
  ])
  assert.equal(cands.length, 2)
  assert.deepEqual(normalizeCardCandidates(cands), cands)
})

test('judgeCardReadback：发送前有快照 ⇒ 必须数量增加才确认', () => {
  const msg = (from, awe, item) => ({ from, awe, item })
  const before = [msg('them', 0, ''), msg('me', 800, ID_A)]
  const after = [msg('them', 0, ''), msg('me', 800, ID_A), msg('me', 800, ID_B)]
  const r = judgeCardReadback({ before, after, aid: ID_B })
  assert.equal(r.confirmed, true); assert.equal(r.card_in_mine, true); assert.equal(r.matched_id, true)
  assert.equal(r.new_card, true); assert.equal(r.before_count, 0); assert.equal(r.after_count, 1)
  // 同一视频重发：旧卡本来就在 ⇒ 必须多一张才算新发
  const r2 = judgeCardReadback({ before, after: [msg('me', 800, ID_A), msg('me', 800, ID_A)], aid: ID_A })
  assert.equal(r2.new_card, true); assert.equal(r2.confirmed, true)
  // 回读只看到旧卡、没有新增 ⇒ 不能确认
  const r3 = judgeCardReadback({ before, after: before, aid: ID_A })
  assert.equal(r3.card_in_mine, true); assert.equal(r3.new_card, false); assert.equal(r3.confirmed, false)
  // 回读里根本没这张卡 ⇒ 不确认
  const r4 = judgeCardReadback({ before, after: [msg('me', 800, ID_A)], aid: ID_B })
  assert.equal(r4.card_in_mine, false); assert.equal(r4.confirmed, false)
})

test('judgeCardReadback：发送前快照拿不到 ⇒ 只有最新一条 me 消息就是这张卡才确认', () => {
  const msg = (from, awe, item) => ({ from, awe, item })
  const newest = [msg('me', 800, ID_A), msg('me', 800, ID_B)]
  const r = judgeCardReadback({ before: null, after: newest, aid: ID_B })
  assert.equal(r.newest_match, true); assert.equal(r.confirmed, true); assert.equal(r.new_card, null)
  // 最新一条是对方的话（说明卡片可能没发出去）⇒ 不确认
  const r2 = judgeCardReadback({ before: null, after: [msg('me', 800, ID_B), msg('them', 0, '')], aid: ID_B })
  assert.equal(r2.newest_match, false); assert.equal(r2.confirmed, false)
  // 非卡片消息不算
  const r3 = judgeCardReadback({ before: [], after: [msg('me', 0, ID_B)], aid: ID_B })
  assert.equal(r3.card_in_mine, false); assert.equal(r3.confirmed, false)
})
