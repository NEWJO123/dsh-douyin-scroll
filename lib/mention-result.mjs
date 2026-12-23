/** lib/mention-result.mjs —— 真 @ 发布结果的纯判定（comment-mention-ui.mjs 与测试共用） */

/**
 * 真 @ 走 UI 点选，拿不到服务端 cid；唯一能拿到的本地证据是：
 *   ① 发布后编辑器是否清空（清空 = 点击生效，内容离开了输入框）
 *   ② 评论列表回读是否可见（visible: true/false/null）
 *
 * 判据（1-3）：
 *   编辑器没清空            ⇒ 明确没发出去（definitely_not_sent，可重试）
 *   编辑器清空 + visible:true ⇒ 确认成功（sent）
 *   编辑器清空 + 看不到/没结论 ⇒ outcome_unknown（**不算成功**，不重发，待核实）
 */
export function classifyMentionPublish({ editorAfter = '', visible = null } = {}) {
  const text = String(editorAfter ?? '').trim()
  const editorCleared = text === '' || text === '(gone)'
  if (!editorCleared) {
    return {
      attempted: true, published: false, sent: false, ok: false,
      editor_cleared: false, visible: null,
      definitely_not_sent: true, outcome_unknown: false,
    }
  }
  if (visible === true) {
    return {
      attempted: true, published: true, sent: true, ok: true,
      editor_cleared: true, visible: true,
      definitely_not_sent: false, outcome_unknown: false,
    }
  }
  return {
    attempted: true, published: true, sent: false, ok: false,
    editor_cleared: true, visible: visible === false ? false : null,
    definitely_not_sent: false, outcome_unknown: true,
  }
}
