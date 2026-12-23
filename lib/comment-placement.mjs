/** lib/comment-placement.mjs —— 评论落位/可见性回读的纯判定（comment-api.mjs 与测试共用） */

/**
 * @param {{usedRoot?: string, cid?: string, res?: object}} input
 * @returns {null | {verified:boolean, level?:number, ok:boolean|null, warn?:string, note?:string, found_at_top?:boolean, reply_id?:string, reply_to_reply_id?:string}}
 */
export function classifyCommentPlacement({ usedRoot = '', cid = '', res = {} } = {}) {
  if (!cid) return null
  if (usedRoot) {
    if (res.verified) {
      const lv = Number(res.verified_level)
      return {
        verified: true, level: lv,
        reply_id: res.verified_reply_id || undefined,
        reply_to_reply_id: res.verified_reply_to || undefined,
        ok: lv === 2,
        warn: lv === 2 ? undefined
          : `⚠️ 已核实：它是 **level=${lv}** 的独立顶层评论，不是楼中楼回复 —— 楼根填错了`,
      }
    }
    if (res.found_at_top) {
      return {
        verified: true, level: 1, ok: false, found_at_top: true,
        warn: '⚠️ 已核实：这条跑到了**顶层评论列表**里 —— 楼根填错，它没进楼。'
          + '虽然发出去了，但位置在评论区第一层，不是回在对方楼下。',
      }
    }
    return {
      verified: false, ok: null,
      note: '重读那栋楼没读到它（评论列表按热度排，0 赞的够不着）—— '
        + '**不等于没进楼**，也不等于进错了。想确认就过几分钟用 comment-read-dom.mjs 再读一次。',
    }
  }
  // ⭐ 顶层普通评论：以前这个分支写在 `if (usedRoot && cid)` 里，永远进不来（死分支）⇒
  //    顶层评论的可见性回读从未生效。现在独立在这里。
  if (res.visible === true) {
    return { verified: true, level: 1, ok: true, note: '已回读评论列表确认可见' }
  }
  if (res.visible === false) {
    return {
      verified: false, ok: null,
      warn: '发布接口 200 且有 cid，但重读 3 次评论列表都没读到 —— 两种可能：'
        + '评论列表按热度排（0 赞的够不着），或内容被平台审核/过滤。'
        + '不等于发送失败，也不能确认对方可见 —— 请人工核对或稍后回读。',
    }
  }
  return { verified: false, ok: null, note: '回读没得出结论（列表读取失败）—— 不等于失败' }
}
