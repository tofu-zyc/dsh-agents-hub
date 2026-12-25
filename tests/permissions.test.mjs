import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PermissionStore, resolveRuntimePermission } from '../permissions.js'

test('resolveRuntimePermission maps DSH presets and honors explicit per-Agent overrides', () => {
  // 1. Default follow-dsh maps smoothly
  const codexFollow = resolveRuntimePermission('codex', { preset: 'workspace-write', planActive: false })
  assert.equal(codexFollow.sandbox, 'workspace-write')
  assert.equal(codexFollow.approvalPolicy, 'on-request')
  assert.equal(codexFollow.autoApproveAll, false)

  // 2. Explicit Codex workspace-auto override
  const codexAuto = resolveRuntimePermission('codex', { preset: 'workspace-write' }, {}, { mode: 'workspace-auto' })
  assert.equal(codexAuto.sandbox, 'workspace-write')
  assert.equal(codexAuto.approvalPolicy, 'never')
  assert.equal(codexAuto.autoApproveAll, true)

  // 3. Explicit Codex custom sandbox x approvalPolicy matrix
  const codexCustom = resolveRuntimePermission(
    'codex',
    { preset: 'workspace-write' },
    {},
    { mode: 'custom', sandbox: 'danger-full-access', approvalPolicy: 'untrusted' },
  )
  assert.equal(codexCustom.sandbox, 'danger-full-access')
  assert.equal(codexCustom.approvalPolicy, 'untrusted')
  assert.equal(codexCustom.autoApproveAll, false)

  // 4. Kimi / Agy / Pi overrides
  const kimiAuto = resolveRuntimePermission('kimi', { preset: 'workspace-write' }, {}, { mode: 'auto' })
  assert.equal(kimiAuto.mode, 'auto')
  assert.equal(kimiAuto.autoApproveAll, true)

  const agyBypass = resolveRuntimePermission('agy', { preset: 'read-only', planActive: true }, {}, { mode: 'bypass' })
  assert.equal(agyBypass.mode, 'bypass')
  assert.equal(agyBypass.autoApproveAll, true)

  const piReadOnly = resolveRuntimePermission('pi', { preset: 'workspace-write' }, {}, { mode: 'read-only' })
  assert.deepEqual(piReadOnly.extraArgs, ['--tools', 'read,grep,find,ls'])

  // 5. DSH Plan mode forces read-only safety for non-bypass modes
  const codexPlan = resolveRuntimePermission('codex', { preset: 'danger-full-access', planActive: true }, {}, { mode: 'workspace-auto' })
  assert.equal(codexPlan.sandbox, 'read-only')
})

test('PermissionStore persists global defaults and prioritizes session overrides', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-perm-test-'))
  const file = join(dir, 'permissions.json')
  try {
    const store = new PermissionStore(file)
    assert.deepEqual(store.getEffective('s1', 'codex'), { mode: 'follow-dsh' })

    // Set global default for codex
    store.set({ runtime: 'codex', mode: 'workspace-auto', scope: 'default' })
    assert.deepEqual(store.getEffective('s1', 'codex'), { mode: 'workspace-auto' })

    // Override only session s1 to read-only; s2 still sees global default
    store.set({ runtime: 'codex', mode: 'read-only', scope: 'session', sessionId: 's1' })
    assert.deepEqual(store.getEffective('s1', 'codex'), { mode: 'read-only' })
    assert.deepEqual(store.getEffective('s2', 'codex'), { mode: 'workspace-auto' })

    // Reload from disk verifies global default persistence
    const reloaded = new PermissionStore(file)
    assert.deepEqual(reloaded.getEffective('s2', 'codex'), { mode: 'workspace-auto' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
