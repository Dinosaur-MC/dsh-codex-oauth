import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RESET_SETTINGS_FILE, RESET_SETTINGS_DEFAULTS, loadResetSettings, parseResetSettings, saveResetSettings,
} from '../lib/reset-settings.js'

test('reset radar settings validate and default to off', async () => {
  assert.deepEqual(RESET_SETTINGS_DEFAULTS, { enabled: false })
  assert.deepEqual(parseResetSettings({ enabled: true }), { enabled: true })
  assert.deepEqual(parseResetSettings({ enabled: false }), { enabled: false })
  assert.equal(parseResetSettings({ enabled: 'yes' }), null)
  assert.equal(parseResetSettings(null), null)
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-settings-'))
  try {
    assert.deepEqual(loadResetSettings(home), { enabled: false })
    await writeFile(join(home, RESET_SETTINGS_FILE), '{ broken', 'utf8')
    assert.deepEqual(loadResetSettings(home), { enabled: false })
    await writeFile(join(home, RESET_SETTINGS_FILE), JSON.stringify({ enabled: 'yes' }), 'utf8')
    assert.deepEqual(loadResetSettings(home), { enabled: false })
    saveResetSettings({ enabled: true }, home)
    assert.deepEqual(loadResetSettings(home), { enabled: true })
    assert.equal(await readFile(join(home, RESET_SETTINGS_FILE), 'utf8'), '{\n  "enabled": true\n}\n')
    saveResetSettings({ enabled: false }, home)
    assert.deepEqual(loadResetSettings(home), { enabled: false })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('saveResetSettings surfaces write failures and leaves no temp file', async () => {
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-reset-write-'))
  try {
    // A directory at the destination makes the atomic rename fail.
    await mkdir(join(home, RESET_SETTINGS_FILE))
    assert.throws(() => saveResetSettings({ enabled: true }, home))
    const entries = await readdir(home)
    assert.deepEqual(entries, [RESET_SETTINGS_FILE])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
