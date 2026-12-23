/** tools/state-test.mjs —— 配置/状态文件严格读取测试（C-6） */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJsonChecked, readJson } from '../lib/state.mjs'

test('readJsonChecked：缺失 / 损坏 / BOM / 正常 四种状态分得清', () => {
  const dir = mkdtempSync(join(tmpdir(), 'douyin-state-'))
  try {
    const missing = readJsonChecked(join(dir, 'nope.json'), { a: 1 })
    assert.equal(missing.ok, true); assert.equal(missing.exists, false); assert.equal(missing.corrupt, false)
    assert.deepEqual(missing.value, { a: 1 })

    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{"a": 1, "b": ')
    const r = readJsonChecked(bad, { fallback: true })
    assert.equal(r.ok, false); assert.equal(r.corrupt, true); assert.equal(r.exists, true)
    assert.match(r.error, /JSON|Unexpected|end/i)
    assert.deepEqual(r.value, { fallback: true })
    // 旧 readJson 仍返回 fallback（兼容），但调用方能通过 checked 分辨出来
    assert.deepEqual(readJson(bad, { fallback: true }), { fallback: true })

    const bom = join(dir, 'bom.json')
    writeFileSync(bom, '\uFEFF{"perDay": 5}')
    const rb = readJsonChecked(bom)
    assert.equal(rb.ok, true); assert.equal(rb.corrupt, false); assert.deepEqual(rb.value, { perDay: 5 })

    const ok = join(dir, 'ok.json')
    writeFileSync(ok, '{"x": 1}')
    assert.deepEqual(readJsonChecked(ok).value, { x: 1 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
