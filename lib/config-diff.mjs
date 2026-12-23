/** lib/config-diff.mjs —— 配置快照差异比较（纯函数；键序无关，坏 JSON 不炸） */

const val = (v) => JSON.stringify(v === undefined ? null : v)

export function diffConfigText(beforeText, afterText) {
  let a, b
  try { a = JSON.parse(String(beforeText ?? '')) || {} } catch { return { ok: false, changed: [] } }
  try { b = JSON.parse(String(afterText ?? '')) || {} } catch { return { ok: false, changed: [] } }
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return { ok: false, changed: [] }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return { ok: true, changed: keys.filter((k) => val(a[k]) !== val(b[k])) }
}
