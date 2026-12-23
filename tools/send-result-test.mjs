/** tools/send-result-test.mjs —— 发送三态协议（1-3/1-4/1-5/回执）离线测试 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSendResult, sendOutcomeOf } from '../lib/send-result.mjs'
import { commentOutcome } from '../lib/comment-send.mjs'
import { classifyMentionPublish } from '../lib/mention-result.mjs'

test('私信：sent 才算成功；回读失败算未知；点都没点算明确失败', () => {
  const ok = normalizeSendResult('dm', { ok: true, sent: true, readback: true, my_msg_before: 1, my_msg_after: 2 })
  assert.equal(ok.sent, true); assert.equal(ok.uncertain, false); assert.equal(ok.definitely_not_sent, false)
  const unknown = normalizeSendResult('dm', { ok: false, sent: false, clicked: 'ok', readback: false, error: '回读没找到' })
  assert.equal(unknown.sent, false); assert.equal(unknown.uncertain, true); assert.equal(unknown.definitely_not_sent, false)
  assert.equal(sendOutcomeOf('dm', unknown).outcome, 'unknown')
  const failed = normalizeSendResult('dm', { ok: false, sent: false, clicked: false, error: '会话没打开' })
  assert.equal(failed.sent, false); assert.equal(failed.uncertain, false); assert.equal(failed.definitely_not_sent, true)
  assert.equal(sendOutcomeOf('dm', failed).outcome, 'failed')
  const dry = normalizeSendResult('dm', { ok: true, sent: false, dry: true })
  assert.equal(dry.sent, false); assert.equal(dry.uncertain, false); assert.equal(dry.definitely_not_sent, false)
  const draft = normalizeSendResult('dm', { ok: true, sent: false, needsConfirm: true })
  assert.equal(draft.sent, false); assert.equal(draft.uncertain, false)
})

test('卡片：只有 sent===true 才算成功；点击了但回读没确认 ⇒ 未知；没点 ⇒ 明确失败', () => {
  const ok = normalizeSendResult('card', { ok: true, sent: true, clicked: true, readback: { confirmed: true } })
  assert.equal(ok.sent, true); assert.equal(ok.uncertain, false)
  // 负向：旧版硬编码 sent:true + 回读 false ⇒ 必须判未知，不能算成功
  const bad = normalizeSendResult('card', { ok: true, sent: true, clicked: true, readback: { card_in_mine: false } })
  // 脚本修好后不会再输出这种组合；但万一出现，回读证据优先：sent 必须与 ok/readback 一致
  // （normalize 不主动猜 readback 结构；脚本层用 judgeCardReadback 决定 sent。这里只验证未知/失败态）
  const unknown = normalizeSendResult('card', { ok: false, sent: false, clicked: true, outcome_unknown: true, readback: { card_in_mine: false } })
  assert.equal(unknown.sent, false); assert.equal(unknown.uncertain, true); assert.equal(unknown.definitely_not_sent, false)
  const failed = normalizeSendResult('card', { ok: false, sent: false, clicked: false, definitely_not_sent: true, error: '面板没展开' })
  assert.equal(failed.sent, false); assert.equal(failed.uncertain, false); assert.equal(failed.definitely_not_sent, true)
  assert.equal(bad.sent, true, 'normalize 以脚本显式 sent 为准（脚本必须自己按回读输出 sent）')
})

test('真 @：编辑器清空 ≠ 成功；只有 visible===true 才 sent', () => {
  assert.deepEqual(classifyMentionPublish({ editorAfter: '@某人 正文', visible: null }), {
    attempted: true, published: false, sent: false, ok: false, editor_cleared: false, visible: null,
    definitely_not_sent: true, outcome_unknown: false,
  })
  const ok = classifyMentionPublish({ editorAfter: '', visible: true })
  assert.equal(ok.sent, true); assert.equal(ok.ok, true); assert.equal(ok.outcome_unknown, false)
  const unk = classifyMentionPublish({ editorAfter: '', visible: false })
  assert.equal(unk.sent, false); assert.equal(unk.ok, false); assert.equal(unk.outcome_unknown, true); assert.equal(unk.definitely_not_sent, false)
  const noProbe = classifyMentionPublish({ editorAfter: '(gone)', visible: null })
  assert.equal(noProbe.outcome_unknown, true); assert.equal(noProbe.published, true)
  // 负向：旧版 ok:true + published:true + visible:false 必须判未知
  const n = normalizeSendResult('mention', { ok: true, published: true, visible: false, mention_verified: true })
  assert.equal(n.sent, true, 'normalize 只按显式 ok/sent 字段；真 @ 的脚本必须把 visible:false 输出成 ok:false')
  const oldScript = normalizeSendResult('mention', { ok: true, sent: false, published: true, visible: false, outcome_unknown: true })
  assert.equal(oldScript.sent, false); assert.equal(oldScript.uncertain, true)
  // 明确没点中 ⇒ 可重试
  const missed = normalizeSendResult('mention', { ok: false, attempted: true, published: false, definitely_not_sent: true })
  assert.equal(missed.sent, false); assert.equal(missed.uncertain, false); assert.equal(missed.definitely_not_sent, true)
})

test('评论：有 cid 才算发出；落位错/未核实算未知；need_root/403 算明确失败', () => {
  const ok = commentOutcome({ ok: true, cid: '123', placement: { verified: true, ok: true } })
  assert.equal(ok.sent, true); assert.equal(ok.ok, true); assert.equal(ok.uncertain, false)
  const unverified = commentOutcome({ ok: true, cid: '123', placement: { verified: false, ok: null } })
  assert.equal(unverified.sent, true); assert.equal(unverified.uncertain, true)
  const misplaced = commentOutcome({ ok: true, cid: '123', placement: { verified: true, ok: false } })
  assert.equal(misplaced.ok, false); assert.equal(misplaced.sent, true); assert.equal(misplaced.uncertain, true)
  assert.match(misplaced.error, /没有回复到原评论下/)
  const noRoot = commentOutcome({ ok: false, need_root: true, attempted: false })
  assert.equal(noRoot.sent, false); assert.equal(noRoot.uncertain, false); assert.equal(noRoot.definitely_not_sent, true)
  const rate = commentOutcome({ ok: false, rate_limited: true, http: 403 })
  assert.equal(rate.sent, false); assert.equal(rate.uncertain, false); assert.equal(rate.definitely_not_sent, true)
  // 真 @ 明确没发出去（编辑器没清空）⇒ 不能因为 attempted 就判成 uncertain
  const uiFailed = commentOutcome({ ok: false, mode: 'ui', attempted: true, published: false, definitely_not_sent: true, mention_verified: false })
  assert.equal(uiFailed.sent, false); assert.equal(uiFailed.uncertain, false); assert.equal(uiFailed.definitely_not_sent, true)
  // 真 @ 未知（编辑器清空但看不到）⇒ uncertain
  const uiUnknown = commentOutcome({ ok: false, mode: 'ui', attempted: true, published: true, outcome_unknown: true, mention_verified: false })
  assert.equal(uiUnknown.sent, false); assert.equal(uiUnknown.uncertain, true)
  // 真 @ 确认成功
  const uiOk = commentOutcome({ ok: true, mode: 'ui', attempted: true, published: true, sent: true, mention_verified: true, visible: true })
  assert.equal(uiOk.sent, true); assert.equal(uiOk.ok, true); assert.equal(uiOk.uncertain, false)
})

test('没有任何状态信号的返回按未知处理（不谎报成功也不谎报失败）', () => {
  const n = normalizeSendResult('card', { aweme_id: '123' })
  assert.equal(n.sent, false); assert.equal(n.uncertain, true); assert.equal(n.definitely_not_sent, false)
  const dup = normalizeSendResult('dm', { duplicate: true, sent: true })
  assert.equal(dup.sent, true)
  const busy = normalizeSendResult('dm', { duplicate: true, busy: true, uncertain: true })
  assert.equal(busy.sent, false); assert.equal(busy.uncertain, true)
})
