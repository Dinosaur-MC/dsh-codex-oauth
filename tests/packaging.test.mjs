/** Test the actual distribution and the distinct resolution rules for linked checkouts. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cmdInvocation } from '../scripts/win-command.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const name = 'dsh-codex-oauth'
const skip = !process.env.DSH_INSTALL_DIR && 'Set DSH_INSTALL_DIR to the host CLI package to run cold-start checks'
// On Windows npm/pnpm are .cmd shims; win-command.mjs quotes every argument
// through cmd.exe instead of relying on shell:true's unquoted space join.
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

function runShim(command, args, options = {}) {
  const plan = cmdInvocation(command, args, options)
  const result = spawnSync(plan.command, plan.args, { encoding: 'utf8', ...plan.options })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${String(result.status)}\n${result.stderr ?? ''}`)
  }
  return result.stdout
}

function missingShim() {
  for (const command of [NPM, PNPM]) {
    const plan = cmdInvocation(command, ['--version'])
    const probe = spawnSync(plan.command, plan.args, { encoding: 'utf8', ...plan.options })
    if (probe.error !== undefined || probe.status !== 0) return command
  }
  return undefined
}

test('the manifest targets DSH 0.4.0-rc.1 and keeps host services as optional peers', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.engines?.dsh, '^0.4.0-rc.1')
  assert.equal(manifest.devDependencies?.['@deepseek-ai/cordis'], '4.3.0')
  for (const id of [
    '@deepseek-ai/dsh-authorization',
    '@deepseek-ai/dsh-credentials',
    '@deepseek-ai/dsh-typert-protocol',
  ]) {
    assert.equal(manifest.peerDependencies?.[id], '^0.4.0-rc.1', id)
    assert.equal(manifest.peerDependenciesMeta?.[id]?.optional, true, id)
  }
  for (const [id, version] of Object.entries(manifest.devDependencies ?? {})) {
    if (id.startsWith('@deepseek-ai/dsh-')) assert.equal(version, '0.4.0-rc.1', id)
  }
})

async function writeProfile(dir, spec) {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({
    private: true,
    dependencies: { [name]: spec },
    dsh: { profile: { bundles: [name] } },
  }))
}

function coldStart(profile) {
  execFileSync(process.env.DSH_NODE_EXECUTABLE || process.execPath,
    ['--expose-internals', join(root, 'tests/boot-profile.mjs'), profile], {
      cwd: profile, timeout: 30_000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dirname(dirname(profile)) },
    })
}

const missingTool = missingShim()
const packagingSkip = missingTool === undefined ? false : `${missingTool} is not available on PATH`

test('packed plugin installs without host packages or build scripts in either layout', { skip: packagingSkip }, async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'codex-packaging-'))
  try {
    const packed = JSON.parse(runShim(NPM, ['pack', '--ignore-scripts', '--json', '--pack-destination', temp], { cwd: root }))
    const archive = join(temp, packed[0].filename)
    for (const layout of ['hoisted', 'isolated']) {
      // Check auto-installing peers too: removing only runtime dependencies
      // would still reproduce the bug if the package advertised required peers.
      for (const peers of [false, true]) {
        const profile = join(temp, 'profiles', `${layout}-${peers}`)
        await writeProfile(profile, `file:${archive}`)
        await writeFile(join(profile, 'pnpm-workspace.yaml'), `packages:\n  - .\nnodeLinker: ${layout}\nautoInstallPeers: ${peers}\n`)
        runShim(PNPM, ['install', '--offline', '--ignore-scripts'], { cwd: profile })
        const modules = join(profile, 'node_modules')
        const installed = join(modules, 'dsh-codex-oauth')
        const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
        for (const field of ['dependencies', 'optionalDependencies']) {
          assert.deepEqual(Object.keys(manifest[field] ?? {}), [], `${layout}/${peers}: ${field}`)
        }
        const hostModules = ['@deepseek-ai/dsh-authorization', '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-typert-protocol']
        assert.deepEqual(Object.keys(manifest.peerDependencies ?? {}).sort(), hostModules)
        for (const id of hostModules) assert.equal(manifest.peerDependenciesMeta?.[id]?.optional, true, id)
        for (const hook of ['prepare', 'preinstall', 'install', 'postinstall', 'prepack']) {
          assert.equal(manifest.scripts?.[hook], undefined, hook)
        }
        // Both entry points must be distributed even when builds are denied.
        assert.match(await readFile(join(installed, 'lib/index.js'), 'utf8'), /CodexAuthService/)
        assert.match(await readFile(join(installed, 'client/client.js'), 'utf8'), /window\.__ModuleLoader__\.load/)
        const scope = await readdir(join(modules, '@deepseek-ai')).catch(error => {
          if (error.code === 'ENOENT') return []
          throw error
        })
        assert.deepEqual(scope, [], `${layout}/${peers}: profile must not shadow host services`)
        // Optional peer metadata names the modules, but a resolved package has a version suffix.
        assert.doesNotMatch(await readFile(join(profile, 'pnpm-lock.yaml'), 'utf8'), /@deepseek-ai\/[\w-]+@/)
        await t.test(`cold start: packed ${layout}, autoInstallPeers=${peers}`, { skip }, () => coldStart(profile))
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

for (const withDev of [false, true]) {
  test(`cold start: linked checkout, dev dependencies=${withDev}`, { skip }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'codex-link-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const profile = join(home, 'profiles', 'smoke')
    const source = join(home, 'checkout')
    await mkdir(source)
    for (const file of ['package.json', 'cordis.patch.yml', 'lib', 'client']) {
      await cp(join(root, file), join(source, file), { recursive: true })
    }
    if (withDev) await symlink(join(root, 'node_modules'), join(source, 'node_modules'), 'junction')
    await writeProfile(profile, `link:${source}`)
    await mkdir(join(profile, 'node_modules'))
    await symlink(source, join(profile, 'node_modules', name), 'junction')
    coldStart(profile)
  })
}
