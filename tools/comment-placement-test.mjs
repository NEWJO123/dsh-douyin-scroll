/** tools/comment-placement-test.mjs —— 评论落位/可见性判定测试（C-1：顶层可见性回读分支不再死） */
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyCommentPlacement } from '../lib/comment-placement.mjs'

test('顶层评论（没有 root）：可见性回读必须生效（C-1 死分支回归）', () => {
  const visible = classifyCommentPlacement({ usedRoot: '', cid: '123', res: { visible: true } })
  assert.equal(visible.verified, true)
  assert.equal(visible.ok, true)
  assert.equal(visible.level, 1)
  assert.match(visible.note, /确认可见/)
  const hidden = classifyCommentPlacement({ usedRoot: '', cid: '123', res: { visible: false } })
  assert.equal(hidden.verified, false)
  assert.equal(hidden.ok, null)
  assert.match(hidden.warn, /审核\/过滤|热度/)
  const noResult = classifyCommentPlacement({ usedRoot: '', cid: '123', res: {} })
  assert.equal(noResult.verified, false)
  assert.equal(noResult.ok, null)
  assert.match(noResult.note, /没得出结论/)
  // 旧代码在 `if (usedRoot && cid)` 里写 `else if (!usedRoot && cid)` ⇒ 永远进不来；
  // 现在 usedRoot 为空也能拿到 visible 结论（上面三条已证明）。
})

test('回复楼中楼（有 root）：level=2 成功；level=1 或 found_at_top 判错位；读不到算未核实', () => {
  const ok = classifyCommentPlacement({ usedRoot: 'root1', cid: 'c1', res: { verified: true, verified_level: 2, verified_reply_id: 'root1', verified_reply_to: 'c1' } })
  assert.equal(ok.verified, true); assert.equal(ok.ok, true); assert.equal(ok.level, 2)
  assert.equal(ok.reply_id, 'root1'); assert.equal(ok.reply_to_reply_id, 'c1')
  const wrongLevel = classifyCommentPlacement({ usedRoot: 'root1', cid: 'c1', res: { verified: true, verified_level: 1 } })
  assert.equal(wrongLevel.ok, false); assert.equal(wrongLevel.verified, true); assert.match(wrongLevel.warn, /level=1/)
  const top = classifyCommentPlacement({ usedRoot: 'root1', cid: 'c1', res: { found_at_top: true } })
  assert.equal(top.ok, false); assert.equal(top.found_at_top, true); assert.match(top.warn, /顶层评论列表/)
  const unread = classifyCommentPlacement({ usedRoot: 'root1', cid: 'c1', res: {} })
  assert.equal(unread.verified, false); assert.equal(unread.ok, null); assert.match(unread.note, /不等于没进楼/)
})

test('没有 cid ⇒ null（没发出去，不做落位判断）', () => {
  assert.equal(classifyCommentPlacement({ usedRoot: 'r', cid: '', res: { visible: true } }), null)
  assert.equal(classifyCommentPlacement({}), null)
})
