/** tools/state-test.mjs —— 配置/状态文件严格读取测试（C-6） */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJsonChecked, readJson } from '../lib/state.mjs'
import { isOriginAllowed } from '../lib/http-guard.mjs'
import { diffConfigText } from '../lib/config-diff.mjs'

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

test('写接口 Origin 校验：只放行回环 / 无 Origin，跨站 Origin 拒绝', () => {
  assert.equal(isOriginAllowed(''), true)
  assert.equal(isOriginAllowed('http://127.0.0.1:51916'), true)
  assert.equal(isOriginAllowed('http://localhost:8080'), true)
  assert.equal(isOriginAllowed('http://[::1]:3000'), true)
  assert.equal(isOriginAllowed('https://evil.example'), false)
  assert.equal(isOriginAllowed('http://127.0.0.1.evil.example'), false)
  assert.equal(isOriginAllowed('null'), false)
  // index.js 里确实接上了这道闸（不只是有纯函数）
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(src, /req\.method === 'POST' && !isOriginAllowed\(/)
})

test('config diff：键序无关，真改动能找出，坏 JSON 不炸', () => {
  assert.deepEqual(diffConfigText('{"a":1,"b":2}', '{"b":2,"a":1}'), { ok: true, changed: [] })
  assert.deepEqual(diffConfigText('{"a":1,"b":2}', '{"a":1,"b":3}'), { ok: true, changed: ['b'] })
  assert.deepEqual(diffConfigText('not-json', '{}'), { ok: false, changed: [] })
  // cfgDiskAuthority 用完必须复位（防永久 disk-wins）
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(src, /const diskAuthority = cfgDiskAuthority/)
  assert.match(src, /cfgDiskAuthority = false\s*\/\/ ⭐ 用完就复位/)
})
