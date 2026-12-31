#!/usr/bin/env node
/**
 * Boot this plugin in a THROWAWAY profile before letting it near a real one.
 *
 * The failure this exists to prevent is not a broken card. A bundle listed in a
 * profile's `dsh.profile.bundles` is boot-required: if the loader cannot resolve
 * it, or the entry never activates, the whole application fails to start — and
 * the application's own recovery rewrites the user's patch layer, which is how
 * unrelated settings get lost. That has already happened once on this machine.
 *
 * So this script builds a profile that mirrors the one you are about to change
 * (its `cordis.patch.yml` is copied verbatim), adds this package to its bundles,
 * boots it, and asserts the four things a real boot would have to get right:
 *
 *   1. the host entry resolves and imports — i.e. the patch's `name:` spelling
 *      resolves against the installed package;
 *   2. the entry ACTIVATES (no "did not activate" in the boot audit);
 *   3. the client bundle reaches the page's module graph;
 *   4. `/api/codexAuth/status` answers `ready: true` and `flowAvailable: true`,
 *      which is the whole Remote path — descriptor, SRC host derivation,
 *      argument marshalling, and all three nested seam injects.
 *
 * It never touches the profile it mirrors, and it removes the staging profile on
 * the way out.
 *
 * Usage:
 *   node scripts/stage-verify.mjs --dsh <path to @deepseek-ai/dsh/lib/bin.js>
 *
 * A packaged Desktop keeps that payload inside `app.asar`, which Node cannot
 * import from. Extract it once:
 *
 *   npx @electron/asar extract \
 *     "/Applications/DeepSeek Harness.app/Contents/Resources/app.asar" /tmp/dsh-asar
 *
 * Options:
 *   --dsh <path>       dsh CLI entry point (or DSH_BIN). Required.
 *   --source <name>    profile whose patch layer is mirrored, or built-in `empty`
 *                      for a fresh isolated profile. Default: desktop.
 *   --name <name>      staging profile name. Default: codex-staging.
 *   --default-model <provider>/<model>
 *                      override the staging profile's default model, so the
 *                      browser lane can check a fresh session's default ring.
 *   --keep             leave the staging profile in place for inspection.
 *   --startup-only     check boot and read-only RPCs without starting OAuth.
 *   --browser          also drive the real settings page in Chromium.
 *   --screenshot <path> capture the signed-out settings card to this file
 *                      (overwrites an existing file, including tracked assets).
 *   --timeout <ms>     how long to wait for the boot banner. Default: 120000.
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { cmdInvocation } from './win-command.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Windows exposes npm/pnpm as .cmd shims; a bare name cannot be spawned
// directly by Node on that platform.
const WINDOWS = process.platform === 'win32'
const NPM = WINDOWS ? 'npm.cmd' : 'npm'
const PNPM = WINDOWS ? 'pnpm.cmd' : 'pnpm'

/** Parse the flags this script understands. */
function parseArgs(argv) {
  const options = { source: 'desktop', name: 'codex-staging', keep: false, timeout: 120_000 }
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    const value = argv[index + 1]
    if (flag === '--startup-only') { options.startupOnly = true } else if (flag === '--dsh') { options.dsh = value; index += 1 } else if (flag === '--source') { options.source = value; index += 1 } else if (flag === '--name') { options.name = value; index += 1 } else if (flag === '--timeout') { options.timeout = Number(value); index += 1 } else if (flag === '--browser') { options.browser = true } else if (flag === '--screenshot') { options.screenshot = value; index += 1 } else if (flag === '--default-model') { options.defaultModel = value; index += 1 } else if (flag === '--keep') { options.keep = true } else if (flag === '--help' || flag === '-h') { options.help = true } else throw new Error(`unknown argument ${JSON.stringify(flag)}`)
  }
  options.dsh ??= process.env.DSH_BIN
  return options
}

/** Print the usage block from this file's own header. */
async function usage() {
  const source = await readFile(fileURLToPath(import.meta.url), 'utf8')
  process.stdout.write(`${source.slice(source.indexOf('/**') + 3, source.indexOf('*/')).replace(/^ \* ?/gm, '').trim()}\n`)
}

/**
 * Ask the OS for a port nothing is listening on, then release it.
 * @returns the port number.
 */
async function freePort() {
  const server = createServer()
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  await new Promise((done) => server.close(done))
  return port
}

/**
 * Whether a loopback TCP port can be bound right now.
 * @param port - the port to probe.
 * @returns true when a server could listen on it.
 */
async function portIsFree(port) {
  const server = createServer()
  try {
    await new Promise((done, fail) => {
      server.once('error', fail)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', fail)
        done()
      })
    })
    return true
  } catch {
    return false
  } finally {
    if (server.listening) await new Promise((done) => server.close(done))
  }
}
/**
 * Run a command to completion, streaming its output.
 * @param command - the executable.
 * @param args - its arguments.
 * @param options - `cwd` for the child.
 * @returns the exit code.
 */
function run(command, args, options = {}) {
  return new Promise((done, fail) => {
    const plan = cmdInvocation(command, args, options)
    const child = spawn(plan.command, plan.args, { stdio: 'inherit', ...plan.options })
    child.on('error', fail)
    child.on('exit', (code) => done(code ?? 1))
  })
}

/**
 * Wait for the boot banner and return its URL.
 * @param child - the spawned dsh process.
 * @param timeoutMs - how long to wait.
 * @returns the `http://127.0.0.1:<port>/?token=…` URL.
 */
function waitForBanner(child, timeoutMs) {
  return new Promise((done, fail) => {
    let buffered = ''
    const timer = setTimeout(() => fail(new Error(`no boot banner within ${String(timeoutMs)}ms\n--- output ---\n${buffered}`)), timeoutMs)
    const stop = () => {
      clearTimeout(timer)
      child.stdout.off('data', onData)
      child.stderr.off('data', onData)
    }
    const onData = (chunk) => {
      buffered += String(chunk)
      const match = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=[A-Za-z0-9_-]+/.exec(buffered)
      if (match === null) return
      stop()
      done({ url: match[0], output: buffered })
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', (code) => {
      stop()
      fail(new Error(`dsh exited with ${String(code)} before booting\n--- output ---\n${buffered}`))
    })
  })
}

/**
 * Exchange the boot token for the auth cookie, then fetch the page.
 *
 * The banner URL carries a one-shot token; the request answers 303 with the
 * session cookie the rest of the conversation uses.
 * @param url - the banner URL.
 * @returns the page HTML and the cookie to carry.
 */
async function openSession(url) {
  const base = new URL(url)
  const first = await fetch(url, { redirect: 'manual' })
  const cookie = first.headers.getSetCookie?.()[0]?.split(';')[0] ?? first.headers.get('set-cookie')?.split(';')[0]
  const headers = cookie === undefined ? {} : { cookie }
  const page = await fetch(new URL('/', base), { headers })
  if (!page.ok) throw new Error(`the staging page answered HTTP ${String(page.status)}`)
  return { html: await page.text(), cookie }
}

/**
 * Call one Remote endpoint exactly as the browser carrier does.
 * @param url - the banner URL.
 * @param cookie - the session cookie from {@link openSession}.
 * @param endpoint - `<namespace>/<method>`.
 * @param args - the method's named arguments.
 * @returns the decoded result envelope.
 */
async function callRemote(url, cookie, endpoint, args = {}) {
  const base = new URL(url)
  const response = await fetch(new URL(`/api/${endpoint}`, base), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...cookie === undefined ? {} : { cookie },
    },
    body: JSON.stringify({
      type: 'client-request',
      rpcId: `stage-${String(Date.now())}`,
      method: endpoint,
      payload: { args },
    }),
  })
  if (!response.ok) throw new Error(`${endpoint} answered HTTP ${String(response.status)}`)
  const body = await response.json()
  return body.result
}

/**
 * Start a real sign-in, read the first question back, then withdraw it.
 *
 * Bounded and reversible by construction: `cancel()` is called on every path,
 * including the failure paths, and the probe gives up after a few seconds rather
 * than leaving an attempt running.
 *
 * @param url - the banner URL.
 * @param cookie - the session cookie.
 * @param check - the assertion recorder.
 */
async function signInProbe(url, cookie, check) {
  const started = await callRemote(url, cookie, 'codexAuth/signIn')
  if (started?.ok !== true) {
    check('codexAuth/signIn starts a real attempt', false, JSON.stringify(started?.error ?? null))
    return
  }
  let prompt = null
  let phase = started.value?.phase ?? null
  const deadline = Date.now() + 15_000
  try {
    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 400))
      const current = await callRemote(url, cookie, 'codexAuth/status')
      phase = current?.value?.attempt?.phase ?? phase
      prompt = current?.value?.attempt?.prompt ?? null
      if (prompt !== null || phase !== 'running') break
    }
    check('codexAuth/signIn starts a real attempt', phase === 'running', String(phase))
    check('the flow\'s first question is relayed as a select', prompt?.kind === 'select', JSON.stringify(prompt))
    const ids = Array.isArray(prompt?.options) ? prompt.options.map((option) => option.id) : []
    check('the login-method choices survive the relay', ids.includes('browser') && ids.includes('device_code'), JSON.stringify(ids))
  } finally {
    // Always withdrawn: a cancelled attempt commits nothing and leaves no
    // half-finished authorization behind.
    const cancelled = await callRemote(url, cookie, 'codexAuth/cancel')
    check('withdrawing the probe attempt settles it as cancelled', cancelled?.value?.phase === 'cancelled', JSON.stringify(cancelled?.value ?? cancelled?.error ?? null))
  }
}

/**
 * Load the page in a real browser and assert the card renders.
 *
 * Everything above this line talks to the host. This is the only check that
 * exercises the CLIENT half against a real platform: the module loader, the
 * platform seed table, the Reflection Registry, the slot ledger and the React
 * tree, in the browser they actually run in. It is the lane that would have
 * caught the contribution-mount failure that made the first version of this
 * plugin load, activate and claim its seat correctly while showing nothing.
 *
 * The staging home is isolated, so no real credential is in reach and the card
 * is always captured in its signed-out state — which is also the state a new
 * user sees, and the reason the committed screenshot carries no account.
 *
 * @param url - the banner URL.
 * @param check - the assertion recorder.
 * @param screenshotPath - where to write the card image, if anywhere.
 * @param stageHome - the isolated DSH_HOME the browser's host writes to.
 */
async function browserProbe(url, check, screenshotPath, defaultModel, stageHome) {
  let chromium
  try {
    ({ chromium } = await import('playwright'))
  } catch {
    check('playwright is available for the browser lane', false, 'run `pnpm install` (playwright is a devDependency)')
    return
  }

  // The bundled build is not always present; a locally installed Chrome is, and
  // using it avoids a 150 MB download for one screenshot.
  const launch = async () => {
    try {
      return await chromium.launch({ channel: 'chrome' })
    } catch {
      return await chromium.launch()
    }
  }
  const browser = await launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const console_ = []
  page.on('console', (message) => console_.push(message.text()))
  page.on('pageerror', (error) => console_.push(`pageerror: ${error.message}`))
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' })
    // The shell boots the client plugin graph asynchronously.
    await page.waitForTimeout(9000)

    // A first-run onboarding dialog may cover the page. It can be multi-step,
    // and the account menu is unreachable until it is gone: advance the known
    // controls, or dismiss it with Escape, before looking for the menu.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (await page.locator('[role="dialog"]').count() === 0) break
      let advanced = false
      for (const name of ['Continue', 'Got it', 'OK', '知道了', '继续']) {
        const button = page.getByRole('dialog').getByRole('button', { name, exact: true })
        if (await button.count() > 0) {
          await button.first().click().catch(() => {})
          advanced = true
          await page.waitForTimeout(600)
          break
        }
      }
      if (!advanced) {
        await page.keyboard.press('Escape').catch(() => {})
        await page.waitForTimeout(500)
      }
    }

    // DSH 0.4 moved Settings into the account menu; older builds exposed a
    // direct sidebar trigger. Try the account menu first, then the legacy
    // trigger and shortcut, so the same lane works across both layouts.
    const openSettings = async () => {
      // Hydration can lag the fixed settle wait on a loaded CI machine. Retry
      // the menu gesture instead of treating one missed click as a UI failure.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await page.locator('[role="dialog"]').count() > 0) return
        const account = page.getByRole('button', { name: /账号菜单|Account menu/ })
        await account.first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
        if (await account.count() > 0) {
          await account.first().click({ force: true }).catch(() => {})
          await page.waitForTimeout(700)
        }
        let item = page.getByRole('menuitem').filter({ hasText: /设置|Settings/ })
        await item.first().waitFor({ state: 'visible', timeout: 2500 }).catch(() => {})
        if (await item.count() === 0) {
          const more = page.getByRole('button', { name: '更多', exact: true })
          if (await more.count() > 0) {
            await more.first().click({ force: true }).catch(() => {})
            await page.waitForTimeout(500)
            item = page.getByRole('menuitem').filter({ hasText: /设置|Settings/ })
            await item.first().waitFor({ state: 'visible', timeout: 2500 }).catch(() => {})
          }
        }
        if (await item.count() > 0) {
          await item.first().click({ force: true }).catch(() => {})
          await page.locator('[role="dialog"]').first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {})
          if (await page.locator('[role="dialog"]').count() > 0) return
        }
        await page.waitForTimeout(1000)
      }
    }
    if (await page.locator('[role="dialog"]').count() === 0) await openSettings()
    if (await page.locator('[role="dialog"]').count() === 0) {
      await page.keyboard.press('Alt+Meta+Comma').catch(() => {})
      await page.waitForTimeout(500)
      const trigger = page.getByRole('button', { name: /^(Settings|设置)$/ })
      if (await trigger.count() > 0) await trigger.first().click({ force: true }).catch(() => {})
      await page.waitForTimeout(1500)
    }

    const lines = console_.filter((line) => line.includes('[dsh-codex-oauth]'))
    check('the browser bundle ran', lines.some((line) => line.includes('client apply')), lines.join(' | ') || 'no [dsh-codex-oauth] output at all')
    check('its Remote namespace mounted', lines.some((line) => line.includes('mounted')), lines.join(' | '))
    check('its settings section registered', lines.some((line) => line.includes('section')), lines.join(' | '))

    // The nav label follows the UI language, so both spellings are accepted.
    // Current settings rows expose the label on a child span, so fall back to text.
    // Scope to the open settings dialog: the composer quota ring's accessible
    // name also mentions Codex sign-in and would otherwise match (and be covered).
    const settings = page.locator('[role="dialog"]')
    let tab = settings.getByRole('button', { name: /Codex sign-in|Codex 登录/, exact: true })
    if (await tab.count() === 0) tab = settings.getByText(/^(Codex sign-in|Codex 登录)$/)
    await tab.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
    check('the section appears in the settings nav', await tab.count() > 0, 'no Codex entry in the sidebar')
    if (await tab.count() > 0) {
      await tab.first().click()
      await page.waitForTimeout(2000)
    }

    const dialog = page.locator('[role="dialog"]').first()
    const text = await dialog.innerText().catch(() => '')
    // Signed out, because this home holds no credential.
    check('the card renders its signed-out state', /Not signed in|未登录/.test(text), text.replace(/\n/g, ' ').slice(0, 160))
    check('the card offers a sign-in control', await dialog.locator('button').count() > 0, 'no control in the card')
    check(
      'the settings card offers quota guard controls',
      /Auto-resume after quota reset|额度重置后自动接续/.test(text) && await dialog.locator('button[role="switch"]').count() > 0,
      'no quota guard section in the card',
    )

    // The reset radar is opt-in. A fresh staging home must show its switch off,
    // and turning it on must reach the host and render the source strip even
    // when the public sites are unreachable (the card then shows failures).
    const resetTitle = dialog.getByText(/^(Codex 重置动态|Codex reset radar)$/)
    await resetTitle.first().waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
    check('the reset forecast card renders', await resetTitle.count() > 0, 'no reset radar heading in the settings card')
    const resetSection = resetTitle.first().locator('xpath=ancestor::section[1]')
    const resetSwitch = resetSection.locator('button[role="switch"]').first()
    await resetSwitch.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
    check(
      'the reset radar switch is off by default',
      await resetSwitch.count() > 0 && await resetSwitch.getAttribute('aria-checked') === 'false',
      'the default reset radar switch is missing or on',
    )
    const screenshotTarget = screenshotPath === undefined ? undefined : resolve(root, screenshotPath)
    if (screenshotTarget !== undefined) {
      if (await dialog.count() === 0) throw new Error('--screenshot requested, but the settings dialog is not open')
      await mkdir(dirname(screenshotTarget), { recursive: true })
      await dialog.screenshot({ path: screenshotTarget })
      process.stdout.write(`stage-verify: card screenshot written to ${screenshotTarget}\n`)
    }
    const resetSettingsPath = join(stageHome, 'codex-oauth-reset.json')
    const savedResetEnabled = async () => {
      try {
        return JSON.parse(await readFile(resetSettingsPath, 'utf8')).enabled === true
      } catch {
        return null
      }
    }
    await resetSwitch.click({ timeout: 8000 }).catch(() => {})
    await resetSection.getByText('TIBO', { exact: true }).first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {})
    const resetText = await resetSection.innerText().catch(() => '')
    const resetSwitches = resetSection.locator('button[role="switch"]')
    check(
      'enabling the reset radar loads public sources and the new-forecast alert',
      await resetSwitch.getAttribute('aria-checked') === 'true'
        && /Codex Resets/.test(resetText) && /AI Reset Alert/.test(resetText)
        && await resetSwitches.count() >= 2,
      'sources or the new-forecast switch did not appear after enabling the reset radar',
    )
    check(
      'the reset radar switch persists its enabled state in DSH_HOME',
      await savedResetEnabled() === true,
      'codex-oauth-reset.json did not record enabled=true',
    )
    if (screenshotTarget !== undefined) {
      const resetTarget = screenshotTarget.replace(/\.png$/i, '-reset.png')
      // Element screenshots clip at the viewport height; grow the viewport so
      // the full enabled card (through sources and alert toggle) is captured.
      const viewport = page.viewportSize()
      if (viewport !== null) await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, 2400) })
      // The settings dialog scrolls inside a fixed-height container, which
      // clips element screenshots. Relax its scroll ancestors for this image.
      await resetSection.evaluate((element) => {
        const saved = []
        let node = element.parentElement
        while (node !== null && node !== document.documentElement) {
          const style = window.getComputedStyle(node)
          if (node.getAttribute('role') === 'dialog' || /(auto|scroll|hidden)/.test(style.overflowY) || style.maxHeight !== 'none') {
            saved.push({
              node,
              maxHeight: node.style.maxHeight,
              height: node.style.height,
              overflowY: node.style.overflowY,
            })
            node.style.maxHeight = 'none'
            node.style.height = 'auto'
            node.style.overflowY = 'visible'
          }
          node = node.parentElement
        }
        window.__stageVerifyResetStyles = saved
      }).catch(() => {})
      await resetSection.scrollIntoViewIfNeeded().catch(() => {})
      await page.waitForTimeout(300)
      let capturedReset = false
      await resetSection.screenshot({ path: resetTarget }).then(() => { capturedReset = true }).catch((error) => {
        process.stdout.write(`stage-verify: could not capture the reset card: ${String(error)}\n`)
      })
      if (capturedReset) process.stdout.write(`stage-verify: reset card screenshot written to ${resetTarget}\n`)
      if (viewport !== null) await page.setViewportSize(viewport)
      // Restore the dialog's scroll container so the off switch is reachable again.
      await page.evaluate(() => {
        const saved = window.__stageVerifyResetStyles ?? []
        for (const entry of saved) {
          entry.node.style.maxHeight = entry.maxHeight
          entry.node.style.height = entry.height
          entry.node.style.overflowY = entry.overflowY
        }
        window.__stageVerifyResetStyles = undefined
      }).catch(() => {})
      await resetSection.scrollIntoViewIfNeeded().catch(() => {})
      await page.waitForTimeout(150)
    }
    await resetSwitch.click({ timeout: 8000 }).catch((error) => {
      process.stdout.write(`stage-verify: could not toggle the reset radar off: ${String(error)}\n`)
    })
    await page.waitForFunction(
      (element) => element?.getAttribute('aria-checked') === 'false',
      await resetSwitch.elementHandle(),
      { timeout: 5000 },
    ).catch(() => {})
    const resetOffText = await resetSection.innerText().catch(() => '')
    check(
      'turning the reset radar off hides its sources and alert control',
      await resetSwitch.getAttribute('aria-checked') === 'false'
        && await resetSection.locator('button[role="switch"]').count() === 1
        && !/Codex Resets/.test(resetOffText),
      'the reset card did not collapse back to its off state',
    )
    check(
      'the reset radar switch persists its disabled state in DSH_HOME',
      await savedResetEnabled() === false,
      'codex-oauth-reset.json did not record enabled=false',
    )

    // The second client surface: the quota control beside the model picker.
    // It is intentionally conditional on the provider, so drive the real model
    // selector and assert that choosing an openai-codex model mounts it.
    await page.keyboard.press('Escape').catch(() => {})
    await page.waitForTimeout(700)
    if (defaultModel?.startsWith('openai-codex/')) {
      const initialQuota = page.getByRole('button', { name: /Codex.*(额度|quota)/i })
      initialQuota.first().waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
      check(
        'a fresh session with a Codex default shows the quota ring without a selection',
        await initialQuota.count() > 0,
        'no Codex quota control on a fresh session with a Codex catalog default',
      )
    }
    let selectedCodex = false
    if (defaultModel?.startsWith('openai-codex/')) {
      // The trigger already names the catalog default; the fresh-session check
      // above covered the ring mount, so no menu selection is needed here.
      selectedCodex = await page.locator('button[aria-haspopup="menu"]:has([data-provider-id="openai-codex"])').count() > 0
    } else {
      const modelButton = page.getByRole('button', { name: /请选择模型|选择模型|Select model/i }).first()
      await modelButton.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
      if (await modelButton.count() > 0) {
        await modelButton.click({ force: true }).catch(() => {})
        await page.waitForTimeout(800)
        // 0.4 renders each model option with a span carrying its provider id, so
        // target openai-codex explicitly rather than taking whatever is first.
        const codexModel = page.locator('[role="menuitemradio"]:has([data-provider-id="openai-codex"])').first()
        await codexModel.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {})
        if (await codexModel.count() > 0) {
          await codexModel.click({ force: true }).catch(() => {})
          await page.waitForTimeout(2500)
          selectedCodex = await page.locator('button[aria-haspopup="menu"]:has([data-provider-id="openai-codex"])').count() > 0
        }
      }
    }
    check(
      'the model picker selects an openai-codex model',
      selectedCodex,
      'no openai-codex model option could be selected',
    )
    const quota = page.getByRole('button', { name: /Codex.*(额度|quota)/i })
    check(
      'the quota toolbar mounts once a Codex model is selected',
      await quota.count() > 0,
      'no Codex quota control appeared beside the model picker',
    )
  } finally {
    await browser.close()
  }
}

/**
 * Take the browser-login branch, which is the default and the more interesting
 * half: it starts pi-ai's loopback callback server and then asks a second,
 * differently-shaped question.
 *
 * Still no outbound traffic. `createAuthorizationFlow` builds the authorize URL
 * entirely from local PKCE material, and `startLocalOAuthServer` binds
 * `127.0.0.1:1455` — so what this exercises is the two things a user meets on
 * the default path and nothing that leaves the machine.
 *
 * Three things are asserted that the select probe cannot reach:
 *
 * 1. the `auth_url` notice is relayed with its URL and no code;
 * 2. the callback server really is listening — proven by its own "State
 *    mismatch" answer, which only pi-ai's server produces;
 * 3. the `manual_code` question arrives as a `text` prompt, the second of the
 *    two prompt shapes, and the one the card renders as an input;
 * 4. cancelling releases the port. A listener leaked per attempt would be a real
 *    bug and is invisible from the UI.
 *
 * @param url - the banner URL.
 * @param cookie - the session cookie.
 * @param check - the assertion recorder.
 */
async function browserLoginProbe(url, cookie, check) {
  if (!(await portIsFree(1455))) {
    check(
      'the loopback callback port 1455 is free before the browser probe',
      false,
      'port 1455 is already in use; close the Codex CLI or another stage-verify and retry',
    )
    return
  }
  check('the loopback callback port 1455 is free before the browser probe', true)
  const started = await callRemote(url, cookie, 'codexAuth/signIn')
  if (started?.ok !== true) {
    check('the browser branch starts', false, JSON.stringify(started?.error ?? null))
    return
  }
  let notice = null
  let prompt = null
  const deadline = Date.now() + 20_000
  try {
    // Wait for the first question, then answer it.
    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 300))
      const current = await callRemote(url, cookie, 'codexAuth/status')
      if (current?.value?.attempt?.prompt?.kind === 'select') break
    }
    const answered = await callRemote(url, cookie, 'codexAuth/answer', { value: 'browser' })
    check('answering the login-method question is accepted', answered?.ok === true, JSON.stringify(answered?.error ?? null))

    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 300))
      const current = await callRemote(url, cookie, 'codexAuth/status')
      const attempt = current?.value?.attempt ?? {}
      notice = attempt.notice ?? notice
      prompt = attempt.prompt ?? prompt
      if (prompt !== null || attempt.phase !== 'running') break
    }

    check(
      'the authorize URL is relayed as a notice with no code',
      typeof notice?.url === 'string' && notice.url.startsWith('https://auth.openai.com/oauth/authorize') && notice.code === null,
      JSON.stringify(notice),
    )
    check(
      'the follow-up question arrives as a text prompt',
      prompt?.kind === 'text' && /authorization code|redirect URL/i.test(prompt.message ?? ''),
      JSON.stringify(prompt),
    )

    // The server's own answer, which is what distinguishes it from a squatter.
    let callbackStatus = null
    let callbackBody = ''
    try {
      const response = await fetch('http://127.0.0.1:1455/auth/callback?state=not-our-state')
      callbackStatus = response.status
      callbackBody = await response.text()
    } catch (error) {
      callbackBody = String(error)
    }
    check(
      'the loopback callback server is listening',
      callbackStatus === 400 && callbackBody.includes('State mismatch'),
      `HTTP ${String(callbackStatus)} ${callbackBody.slice(0, 80)}`,
    )
  } finally {
    const cancelled = await callRemote(url, cookie, 'codexAuth/cancel')
    check('the browser-branch attempt is withdrawn', cancelled?.value?.phase === 'cancelled', JSON.stringify(cancelled?.value ?? cancelled?.error ?? null))
    await new Promise((done) => setTimeout(done, 700))
    let released = false
    try {
      await fetch('http://127.0.0.1:1455/auth/callback?state=not-our-state')
    } catch {
      released = true
    }
    check('cancelling releases the callback port', released, 'the loopback port is still answering')
  }
}

const options = parseArgs(process.argv.slice(2))
if (options.help === true) {
  await usage()
  process.exit(0)
}
if (typeof options.dsh !== 'string' || options.dsh.length === 0) {
  process.stderr.write('stage-verify: --dsh <path to @deepseek-ai/dsh/lib/bin.js> is required (see the header)\n')
  process.exit(2)
}

// Two homes, on purpose. The SOURCE home is read and never written — it is the
// profile whose composition is being mirrored. The STAGE home is a fresh
// temporary directory the booted process gets as its own `DSH_HOME`, so a smoke
// run cannot leave a session, a storage document or a credential behind in the
// home the user actually uses. Before this split the tool booted against the
// real home and cleaned up only the profile directory, which made its central
// promise — "it never touches your profile" — true and incomplete at once.
const sourceHome = options.sourceHome ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
const sourceDir = join(sourceHome, 'profiles', options.source)
const failures = []

/** Record one assertion. */
function check(label, ok, detail) {
  process.stdout.write(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok || detail === undefined ? '' : ` — ${detail}`}\n`)
  if (!ok) failures.push(label)
}

let sourcePatch
let sourceWorkspace
if (options.source === 'empty') {
  // Built-in empty profile: a fresh machine needs no pre-created files under
  // DSH_HOME. It only declares the workspace layout; the staging step adds
  // the package, profile manifest and Codex route below.
  process.stdout.write('stage-verify: using the built-in empty profile\n')
  sourcePatch = '# Built-in empty profile; stage-verify adds the Codex route.\n'
  sourceWorkspace = '# Minimal profile for an isolated plugin smoke.\npackages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n'
} else {
  process.stdout.write(`stage-verify: mirroring profile ${JSON.stringify(options.source)} from ${sourceHome}\n`)
  try {
    sourcePatch = await readFile(join(sourceDir, 'cordis.patch.yml'), 'utf8')
    sourceWorkspace = await readFile(join(sourceDir, 'pnpm-workspace.yaml'), 'utf8')
  } catch (error) {
    process.stderr.write(`stage-verify: cannot read source profile ${sourceDir}: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(2)
  }
}
// The bundle's own patch supplies the row, so a profile that lists the bundle
// needs no insert of its own. A profile that carries an explicit row WOULD get
// the insert twice, and the loader rejects that.
if (/^\s*-\s*id:\s*codex-oauth\s*$/m.test(sourcePatch)) {
  process.stderr.write(`stage-verify: ${JSON.stringify(options.source)} already inserts the codex-oauth row; mirror a profile that does not\n`)
  process.exit(2)
}

let defaultSelection
if (options.defaultModel !== undefined) {
  const match = /^([a-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(options.defaultModel)
  if (match === null) {
    process.stderr.write('stage-verify: --default-model must be <provider>/<model>\n')
    process.exit(2)
  }
  defaultSelection = { provider: match[1], model: match[2] }
}
// Create staging only after the source profile has been validated, so a bad
// argument cannot leak a temporary home.
const stageHome = await mkdtemp(join(tmpdir(), 'dsh-stage-verify-'))
const stageDir = join(stageHome, 'profiles', options.name)
process.stdout.write(`stage-verify: staging in ${stageHome}\n`)
let stageError
let child
try {
  await mkdir(stageDir, { recursive: true })
  // Install the shipped archive: link: would reuse development node_modules and
  // hide both accidental host dependencies and missing host module resolution.
  const packed = await run(NPM, ['pack', '--ignore-scripts', '--pack-destination', stageHome], { cwd: root })
  if (packed !== 0) throw new Error('staging package creation failed')
  const packageManifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const archive = join(stageHome, `${packageManifest.name}-${packageManifest.version}.tgz`)
  await writeFile(join(stageDir, 'pnpm-workspace.yaml'), sourceWorkspace)
  await writeFile(join(stageDir, 'cordis.yml'), '# staging profile; the tree is composed as patches\n[]\n')
  await writeFile(join(stageDir, 'package.json'), `${JSON.stringify({
    name: `dsh-profile-${options.name}`,
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-codex-oauth'] } },
    dependencies: { 'dsh-codex-oauth': `file:${archive}` },
  }, null, 2)}\n`)
  // The route the card needs is part of the mirror too: without it the probe
  // reports `routeConfigured: false` and the sign-in would not make Codex usable.
  const routePatch = sourcePatch.trimEnd().includes('id: llm-pi-ai')
    ? sourcePatch
    : `${sourcePatch.trimEnd()}\n- id: llm-pi-ai\n  name: "@deepseek-ai/dsh-llm-pi-ai"\n  config:\n    providers:\n      openai-codex: {}\n`
  const patch = defaultSelection === undefined
    ? routePatch
    : `${routePatch.trimEnd()}\n- id: agent-default-model\n  config:\n    provider: ${defaultSelection.provider}\n    model: ${defaultSelection.model}\n`
  await writeFile(join(stageDir, 'cordis.patch.yml'), patch)

  process.stdout.write('stage-verify: installing the staging profile\n')
  const installed = await run(PNPM, ['install', '--ignore-scripts'], { cwd: stageDir })
  if (installed !== 0) throw new Error('stage-verify: pnpm install failed')

  const port = await freePort()
  process.stdout.write(`stage-verify: booting ${JSON.stringify(options.name)} on port ${String(port)}\n`)
  child = spawn(process.execPath, [options.dsh, '--profile', options.name, '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DSH_HOME: stageHome },
  })

  let url
  try {
    const banner = await waitForBanner(child, options.timeout)
    url = banner.url
    check('the profile boots with this bundle in it', true)
    // The audit line is what the launcher prints for an entry that never
    // activated; its absence is the assertion.
    const audit = /did not activate|: failed\b|disabling profile plugin|pending \(waiting for service:/.exec(banner.output)
    check('no entry failed to activate', audit === null, audit?.[0])

    const session = await openSession(url)
    const row = /\{"id":"dsh-codex-oauth"[^}]*\}/.exec(session.html)?.[0]
    check('the client bundle is in the page module graph', row !== undefined, 'no graph row for dsh-codex-oauth')

    const account = await callRemote(url, session.cookie, 'account/getState')
    check('built-in account service remains available', account?.ok === true, JSON.stringify(account?.error ?? null))

    const status = await callRemote(url, session.cookie, 'codexAuth/status')
    check('codexAuth/status answers', status?.ok === true, JSON.stringify(status?.error ?? null))
    const value = status?.value ?? {}
    check('the one host call reports ready', value.ready === true, JSON.stringify(value))
    check('the llm-pi-ai flow is registered for openai-codex', value.flowAvailable === true, JSON.stringify(value))
    check('the profile declares the codex route', value.routeConfigured === true, JSON.stringify(value))
    const guard = value.guard ?? {}
    check(
      'the quota guard is reported',
      guard.enabled === false && guard.paused === false && guard.fiveHourThreshold === 0 && guard.sevenDayThreshold === 0 && guard.waiting === 0,
      JSON.stringify(guard),
    )

    // The forced-refresh endpoint must exist on the host before the client can
    // use it; signed out it answers from the shared source without any network.
    const forcedQuota = await callRemote(url, session.cookie, 'codexAuth/refreshQuota')
    check(
      'codexAuth/refreshQuota answers from the shared quota source',
      forcedQuota?.ok === true && forcedQuota.value?.state === 'signedOut',
      JSON.stringify(forcedQuota?.error ?? forcedQuota?.value ?? null),
    )
    const cachedQuota = await callRemote(url, session.cookie, 'codexAuth/cachedQuota')
    check(
      'codexAuth/cachedQuota answers from the shared snapshot',
      cachedQuota?.ok === true && (cachedQuota.value === null || typeof cachedQuota.value?.state === 'string'),
      JSON.stringify(cachedQuota?.error ?? cachedQuota?.value ?? null),
    )

    // The one method with an argument: this is what proves the wire field the
    // client declares matches the host method's own parameter name.
    const answered = await callRemote(url, session.cookie, 'codexAuth/answer', { value: 'browser' })
    check(
      'codexAuth/answer reaches the host method with its argument',
      answered?.ok === false && /没有等待回答的问题/.test(answered?.error?.message ?? ''),
      JSON.stringify(answered?.error ?? answered?.value ?? null),
    )

    // Quota guard: config round-trip through the real Remote method, invalid
    // thresholds rejected, and persistence in the staging DSH_HOME.
    const guardSet = await callRemote(url, session.cookie, 'codexAuth/setGuard', {
      payload: JSON.stringify({ enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0 }),
    })
    check(
      'codexAuth/setGuard applies the guard settings',
      guardSet?.ok === true && guardSet.value?.guard?.enabled === true
        && guardSet.value?.guard?.fiveHourThreshold === 5 && guardSet.value?.guard?.sevenDayThreshold === 0,
      JSON.stringify(guardSet?.error ?? guardSet?.value?.guard ?? null),
    )
    const guardResumed = await callRemote(url, session.cookie, 'codexAuth/resumeGuard')
    check(
      'codexAuth/resumeGuard answers with guard state',
      guardResumed?.ok === true && guardResumed.value?.guard?.waiting === 0 && guardResumed.value?.guard?.enabled === true,
      JSON.stringify(guardResumed?.error ?? guardResumed?.value?.guard ?? null),
    )
    const guardCancelled = await callRemote(url, session.cookie, 'codexAuth/cancelGuardWaiting')
    check(
      'codexAuth/cancelGuardWaiting answers with guard state',
      guardCancelled?.ok === true && guardCancelled.value?.guard?.waiting === 0,
      JSON.stringify(guardCancelled?.error ?? guardCancelled?.value?.guard ?? null),
    )
    const guardInvalid = await callRemote(url, session.cookie, 'codexAuth/setGuard', {
      payload: JSON.stringify({ enabled: true, fiveHourThreshold: 101, sevenDayThreshold: 0 }),
    })
    check(
      'codexAuth/setGuard rejects invalid thresholds',
      guardInvalid?.ok === false,
      JSON.stringify(guardInvalid?.error ?? guardInvalid?.value ?? null),
    )
    const guardReset = await callRemote(url, session.cookie, 'codexAuth/setGuard', {
      payload: JSON.stringify({ enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0 }),
    })
    let guardFile = null
    try { guardFile = JSON.parse(await readFile(join(stageHome, 'codex-oauth-guard.json'), 'utf8')) } catch { guardFile = null }
    check(
      'codexAuth/setGuard persists and can disable the guard',
      guardReset?.ok === true && guardReset.value?.guard?.enabled === false && guardFile?.enabled === false,
      JSON.stringify({ guard: guardReset?.value?.guard ?? guardReset?.error ?? null, file: guardFile }),
    )

    // The route as the MODELS page sees it. The card no longer lives in a
    // provider row, but the row still has to exist and be addressable, because it
    // is what makes the route configurable — and a route the page cannot show is
    // a route the user cannot fix.
    const directory = await callRemote(url, session.cookie, 'llm/listConfigurableProviders')
    const codexRow = Array.isArray(directory?.value)
      ? directory.value.find((entry) => entry?.provider === 'openai-codex')
      : undefined
    check('the Models page lists the openai-codex row', codexRow !== undefined, JSON.stringify(directory?.value ?? directory?.error ?? null))
    check(
      'the row is addressable in the profile config',
      Array.isArray(codexRow?.settingsPath)
        && codexRow.settingsPath.join('.') === 'providers.openai-codex'
        && codexRow.settingsNs === 'llm-pi-ai',
      `settingsNs=${JSON.stringify(codexRow?.settingsNs)} path=${JSON.stringify(codexRow?.settingsPath)}`,
    )

    // The prompt relay, against the REAL flow.
    //
    // pi-ai's `openaiCodexOAuth.login()` asks which login method to use before it
    // does anything else, so starting a sign-in and withdrawing it at that first
    // question makes no network call and commits no credential — while exercising
    // the one interaction a user cannot avoid and the one the previous
    // implementation got wrong (it rendered this choice as a free-text field).
    if (options.startupOnly !== true) {
      await signInProbe(url, session.cookie, check)
      await browserLoginProbe(url, session.cookie, check)
    }

    if (options.browser === true || options.screenshot !== undefined) {
      await browserProbe(url, check, options.screenshot, options.defaultModel, stageHome)
    }
  } finally {
    child.kill('SIGTERM')
    await new Promise((done) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); done() }, 5000)
      child.on('exit', () => { clearTimeout(timer); done() })
    })
  }
} catch (error) {
  stageError = error
} finally {
  // A failed run keeps its home: the state that produced the failure is the
  // evidence, and deleting it would delete the only copy.
  if (options.keep === true || failures.length > 0 || stageError !== undefined) {
    process.stdout.write(`stage-verify: kept ${stageHome}\n`)
  } else {
    await rm(stageHome, { recursive: true, force: true })
  }
}

if (stageError !== undefined) {
  process.stderr.write(`stage-verify: ${stageError.stack ?? String(stageError)}\n`)
  process.exit(1)
}

if (failures.length > 0) {
  process.stderr.write(`\nstage-verify: ${String(failures.length)} check(s) failed: ${failures.join(', ')}\n`)
  process.exit(1)
}
process.stdout.write('\nstage-verify: this build installs and activates cleanly\n')
