/** Child process: boot only the plugin under test, never a user's profile or grant. */
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const profileDir = process.argv[2]
const installAnchor = join(process.env.DSH_INSTALL_DIR, 'package.json')
const host = createRequire(installAnchor)
const { PluginPackages, createRuntimeResolution, loadProfileDirectory } = host('@deepseek-ai/dsh-app-boot')
const profile = loadProfileDirectory('dsh', profileDir, installAnchor)
assert.deepEqual(profile.skippedBundles, [])
assert.deepEqual(profile.layers.map((layer) => layer.packageName), ['dsh-codex-oauth'])
const resolution = await createRuntimeResolution({ installAnchor, home: dirname(dirname(profileDir)), profile })

// Some installation layouts expose these packages only through transitive dependencies.
function fromInstallation(name) {
  const entry = resolution.entries.find((item) => item.name === name && item.scope === 'installation')
  assert.ok(entry, `DSH does not supply ${name}`)
  return createRequire(entry.declarer).resolve(name)
}

const { Context } = host(fromInstallation('@deepseek-ai/cordis'))
const ctx = new Context()
try {
  await ctx.plugin(PluginPackages, { resolution })
  const entry = profile.layers[0].patches[0].insert[0].name
  const { default: Plugin } = await import(entry)
  const local = createRequire(realpathSync(fileURLToPath(entry)))
  for (const name of ['@deepseek-ai/dsh-authorization', '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-typert-protocol']) {
    assert.equal(local.resolve(name), fromInstallation(name), `unexpected local copy of ${name}`)
  }
  const { TypertRemoteService, remoteMethods } = host(fromInstallation('@deepseek-ai/dsh-typert-protocol'))
  assert.equal(Object.getPrototypeOf(Plugin), TypertRemoteService)
  ctx.provide('authorization', { describe: (key) => key === 'llm-pi-ai/openai-codex' ? { label: 'Codex' } : undefined, cancel() {} })
  ctx.provide('credentials', { readRecord: async () => undefined })
  ctx.provide('settings', { describe: () => [{ ns: 'llm-pi-ai', value: { providers: { 'openai-codex': {} } } }] })
  await ctx.plugin(Plugin)
  const service = ctx.get('codexAuth')
assert.deepEqual(
  remoteMethods(service).map((m) => m.method),
  ['status', 'signIn', 'answer', 'cancel', 'signOut', 'quota', 'cachedQuota', 'refreshQuota', 'setGuard', 'resumeGuard', 'cancelGuardWaiting', 'cancelGuardWaitingForSession', 'resetRadar', 'refreshResetRadar', 'setResetEnabled'],
)
  const status = await service.status()
  assert.equal(status.attempt.phase, 'idle')
  assert.equal(status.ready, true)
  assert.equal(status.flowAvailable, true)
  assert.equal(status.routeConfigured, true)
  assert.deepEqual(await service.quota(), { state: 'signedOut' })
} finally {
  await ctx.fiber.dispose()
}
