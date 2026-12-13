/**
 * tools/config-live-test.mjs —— Issue #22/#23 的配置读取回归测试（不需要 DSH）
 * 规则见 lib/config-live.mjs。
 */
import { mergeLiveConfig } from '../lib/config-live.mjs'

let pass = 0
let fail = 0
const ok = (m) => { pass++; console.log(`  ✅ ${m}`) }
const bad = (m) => { fail++; console.log(`  ❌ ${m}`) }
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const DEFAULTS = {
  perDay: 5,
  dmPeers: [],
  atPeers: [],
  keywords: [],
  notifyMode: 'toast',
  chatWatch: false,
}
const base = () => JSON.parse(JSON.stringify(DEFAULTS))

/* ① #22：DSH 的 live 还是旧列表，但磁盘已经删过 —— 磁盘必须赢 */
{
  const saved = base(); saved.dmPeers = [{ nick: 'A', sec_uid: 'a' }, { nick: 'C', sec_uid: 'c' }]
  const live = base(); live.dmPeers = [{ nick: 'A', sec_uid: 'a' }, { nick: 'B', sec_uid: 'b' }, { nick: 'C', sec_uid: 'c' }]
  const out = mergeLiveConfig({ saved, live, user: {}, defaults: DEFAULTS })
  if (eq(out.dmPeers, saved.dmPeers)) ok('#22 未显式覆盖时，旧 live 列表不会把删除项带回来')
  else bad(`旧 live 赢回来了：${JSON.stringify(out.dmPeers)}`)
}

/* ② 磁盘还是默认值、用户在 DSH 原生表单显式改了数组 —— live 必须赢 */
{
  const saved = base()
  const live = base(); live.dmPeers = [{ nick: 'A', sec_uid: 'a' }, { nick: 'D', sec_uid: 'd' }]
  const out = mergeLiveConfig({ saved, live, user: { dmPeers: live.dmPeers }, defaults: DEFAULTS })
  if (eq(out.dmPeers, live.dmPeers)) ok('磁盘是默认值时，DSH 表单显式覆盖生效')
  else bad(`显式覆盖没生效：${JSON.stringify(out.dmPeers)}`)
}

/* ③ #23：config.json 被外部修改 —— 整份磁盘优先，忽略旧 user */
{
  const saved = base(); saved.perDay = 9; saved.dmPeers = [{ nick: 'A', sec_uid: 'a' }]
  const live = base(); live.perDay = 5; live.dmPeers = [{ nick: 'A', sec_uid: 'a' }, { nick: 'B', sec_uid: 'b' }]
  const out = mergeLiveConfig({ saved, live, user: { perDay: 5, dmPeers: live.dmPeers }, defaults: DEFAULTS, diskChanged: true })
  if (out.perDay === 9 && eq(out.dmPeers, saved.dmPeers)) ok('#23 config.json 外部修改后整份磁盘生效')
  else bad(`外部修改没生效：${JSON.stringify({ perDay: out.perDay, dmPeers: out.dmPeers })}`)
}

/* ④ 标量：用户显式改 perDay，live 生效 */
{
  const saved = base(); saved.perDay = 5
  const live = base(); live.perDay = 12
  const out = mergeLiveConfig({ saved, live, user: { perDay: 12 }, defaults: DEFAULTS })
  if (out.perDay === 12) ok('用户显式改 perDay 时 live 生效')
  else bad(`perDay 没生效：${out.perDay}`)
}

/* ⑤ 没有显式覆盖时，磁盘非默认值不被默认 live 顶掉 */
{
  const saved = base(); saved.perDay = 8; saved.notifyMode = 'webhook'
  const live = base()
  const out = mergeLiveConfig({ saved, live, user: {}, defaults: DEFAULTS })
  if (out.perDay === 8 && out.notifyMode === 'webhook') ok('未显式覆盖时保留 config.json 的非默认值')
  else bad(`磁盘值被默认值顶掉：${JSON.stringify({ perDay: out.perDay, notifyMode: out.notifyMode })}`)
}

/* ⑥ config.json 非默认值优先于 DSH 表单的旧空数组 */
{
  const saved = base(); saved.keywords = ['猫', '美食']
  const live = base(); live.keywords = []
  const out = mergeLiveConfig({ saved, live, user: { keywords: [] }, defaults: DEFAULTS })
  if (eq(out.keywords, saved.keywords)) ok('磁盘非默认数组优先于 DSH 表单的旧空数组（config.json 是持久层）')
  else bad(`磁盘数组被旧表单顶掉：${JSON.stringify(out.keywords)}`)
}

/* ⑦ 默认值整体不漂移 */
{
  const saved = base(); const live = base()
  const out = mergeLiveConfig({ saved, live, user: {}, defaults: DEFAULTS })
  if (eq(out, base())) ok('两端都是默认值时结果稳定')
  else bad('默认值合并发散')
}

/* ⑧ 开关字段磁盘优先（历史事故：旧表单 chatWatch:false 刷停盯梢） */
{
  const saved = base(); saved.chatWatch = true
  const live = base(); live.chatWatch = false
  const out = mergeLiveConfig({ saved, live, user: { chatWatch: false }, defaults: DEFAULTS, diskWins: ['chatWatch'] })
  if (out.chatWatch === true) ok('开关字段（chatWatch）以磁盘为准，不被旧表单刷停')
  else bad(`开关被旧表单刷停：${JSON.stringify(out.chatWatch)}`)
}

/* ⑨ #23：外部把非默认值改回默认值，磁盘也必须赢（不能又被旧 user 拉回去） */
{
  const saved = base(); saved.perDay = 5 // default
  const live = base(); live.perDay = 13
  const out = mergeLiveConfig({ saved, live, user: { perDay: 13 }, defaults: DEFAULTS, diskChanged: true })
  if (out.perDay === 5) ok('外部改回默认值（13→5）时磁盘优先，旧表单拉不回去')
  else bad(`改回默认值被旧表单覆盖：${out.perDay}`)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
