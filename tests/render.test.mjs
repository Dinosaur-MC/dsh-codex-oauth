/**
 * Render the sign-in card for real.
 *
 * `tests/client.test.mjs` covers the wiring — which slot, which key, which
 * descriptors — and stops before the first render. That leaves the largest
 * remaining risk uncovered: the card is rendered by the host's own React tree,
 * so a throw anywhere in these components surfaces as a blank settings dialog
 * for the user. The card's error boundary contains the blast radius, but a
 * contained crash is still a card that does not work.
 *
 * Two deliberate choices about fidelity:
 *
 * - **Real React and a real DOM.** Components are mounted with `react-dom` into
 *   jsdom, so hooks, effects and event handlers run the way they will in a
 *   browser, and the assertions are made against rendered text.
 * - **Stubbed primitives, not the host's.** The host's atoms cannot be imported
 *   outside the page's bundler — the published package statically pulls in
 *   shiki, katex and CSS Modules, all of which the harness inlines into its own
 *   bundle. What is under test here is this plugin's component, not the host's
 *   word for "button", so the stubs render plain elements and forward the props
 *   that carry meaning (`onClick`, `disabled`, `children`). The gate that guards
 *   against a host missing a primitive is covered separately in
 *   `client.test.mjs`.
 *
 * Nothing in the bundle is mocked: `client/client.js` is loaded through a
 * stand-in `window.__ModuleLoader__`, exactly as the page loads it.
 */
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = join(root, 'client/client.js')

/** The DOM the components render into, installed as globals for React. */
// No `pretendToBeVisual`: its requestAnimationFrame loop keeps the process
// alive forever, and the test run then hangs instead of failing.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
// Assigned with defineProperty: recent Node versions expose `navigator` as a
// getter-only global, and a bare assignment throws before any test runs.
for (const [name, value] of Object.entries({
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
}

// Imported AFTER the DOM exists, and that ordering is load-bearing: React
// decides at module-evaluation time whether it is in a browser, and a copy that
// loaded before `document` existed renders but never wires up its event system —
// `onChange` and `onSubmit` then silently never fire.
const React = await import('react')
const { Fragment, jsx, jsxs } = await import('react/jsx-runtime')
const { createRoot } = await import('react-dom/client')
const act = React.act ?? (await import('react-dom/test-utils')).act

/**
 * Stand-ins for the host's atoms: plain elements that pass through the props
 * the card's behaviour depends on.
 * @returns the module the bundle's `require` answers with.
 */
function makePrimitives(names) {
  // Void elements take no children; handing React one is a hard error, which is
  // exactly what a naive passthrough does to <input>.
  const VOID = new Set(['input', 'img', 'br', 'hr'])
  const passthrough = (tag) => function Primitive({ children, icon, ...rest }) {
    if (VOID.has(tag)) return React.createElement(tag, rest)
    return React.createElement(tag, rest, icon ?? null, children)
  }
  const glyph = (name) => function Icon(props) {
    return React.createElement('span', { 'data-icon': name, ...props })
  }
  const primitives = {
    Button: passthrough('button'),
    Input: passthrough('input'),
    StateDot: (props) => React.createElement('span', { 'data-state': props.state }),
    Switch: ({ checked, onChange, label, disabled, title, className, autoFocus, describedBy }) => React.createElement('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': String(checked),
      'aria-label': label,
      'aria-describedby': describedBy,
      title,
      className,
      disabled,
      autoFocus,
      onClick: () => { if (!disabled) onChange(!checked) },
    }),
  }
  // Every icon the card names is built from the list it publishes, and they must
  // be OWN properties: the bundle wraps this module with `__toESM`, which copies
  // own enumerable keys into a fresh namespace object, so a lazy Proxy — whose
  // `ownKeys` forwards to an empty target — would hand the card `undefined`.
  // Only the icons; Button/Input/StateDot are already the real stand-ins above.
  for (const name of names) if (!(name in primitives)) primitives[name] = glyph(name)
  return primitives
}

/**
 * Load the built bundle the way the page does.
 * @returns the plugin face it exported.
 */
async function loadFace() {
  let registration
  globalThis.window.__ModuleLoader__ = {
    load(value) {
      registration = value
    },
  }
  await import(`${pathToFileURL(BUNDLE).href}?render=${String(Date.now())}-${Math.random()}`)
  const host = (names) => (specifier) => {
    if (specifier === 'react') return React
    if (specifier === 'react/jsx-runtime') return { Fragment, jsx, jsxs }
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return makePrimitives(names)
    throw new Error(`unexpected require: ${specifier}`)
  }
  // A probe execution with an empty host, only to read the list the card
  // publishes; a factory call is a pure re-evaluation, so the real face is built
  // straight after. Restating the list here is what the first version did, and
  // adding one icon to the card broke this lane until it was synced.
  const names = registration.factory(host([])).REQUIRED_PRIMITIVES
  return registration.factory(host(names))
}

/**
 * Wire the plugin face up to a stand-in context and collect both registrations.
 *
 * `get` is how the card reaches the Remote namespace, and returning `undefined`
 * from it stands in for a mount that never resolved — the failure this suite has
 * to be able to see, because in the app it is otherwise invisible.
 *
 * @param api - what the card's Remote calls should answer, or undefined.
 * @returns the settings and composer slot entries.
 */
async function mountSlots(api, services = {}) {
  const face = await loadFace()
  const slots = []
  const ctx = {
    effect(callback) { callback() },
    inject(keys, callback) { if (keys[0] === 'remote:codexAuth') callback(ctx) },
    get(service) { return service === 'remote:codexAuth' ? api : services[service] },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject(_slot, register) { register() },
      register(options, component) { slots.push({ options, component }); return () => {} },
    },
    remote: { $mount: () => Promise.resolve(async () => {}) },
  }
  face.apply(ctx)
  return slots
}

async function mountCard(api) {
  const slots = await mountSlots(api)
  const cards = slots.filter(({ options }) => options.name === 'settings.section')
  assert.equal(cards.length, 1, 'the card was not registered into the settings.section slot')
  return cards[0].component({})
}

/** Every mounted root, so the run can unmount them and let the process exit. */
const mounted = []

// The card polls while an attempt is running; without an explicit unmount those
// timers outlive the test file and hold the event loop open.
after(async () => {
  for (const reactRoot of mounted) {
    await act(async () => {
      reactRoot.unmount()
    })
  }
  dom.window.close()
})

/**
 * Render a node into a fresh container and return its text.
 * @param node - the React element.
 * @returns the container and a `text()` reader.
 */
async function render(node) {
  const container = document.createElement('div')
  document.body.append(container)
  const reactRoot = createRoot(container)
  mounted.push(reactRoot)
  await act(async () => {
    reactRoot.render(node)
  })
  return {
    container,
    text: () => container.textContent ?? '',
    html: () => container.innerHTML,
    buttons: () => [...container.querySelectorAll('button')],
    async update(element) {
      await act(async () => { reactRoot.render(element) })
    },
    async click(button) {
      await act(async () => {
        button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
      })
    },
  }
}

/** A status the host could answer with, overridable per case. */
function status(overrides = {}) {
  return {
    ready: true,
    signedIn: false,
    accountId: null,
    planType: null,
    expiresAt: null,
    routeConfigured: true,
    flowAvailable: true,
    flowLabel: 'OpenAI Codex',
    attempt: { phase: 'idle', notice: null, prompt: null, error: null },
    guard: {
      enabled: false, fiveHourThreshold: 0, sevenDayThreshold: 0,
      paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {},
    },
    ...overrides,
  }
}

/** A reset-radar answer with no active prediction unless a test overrides it. */
function resetRadar(overrides = {}) {
  return {
    enabled: false, state: 'ready', fetchedAt: Date.now(), stale: false, lastReset: null, history: [], predictions: [],
    forecastSignature: '',
    stats: { total: 0, sampleSize: 0, avgIntervalDays: null, medianIntervalDays: null, lastResetAt: null, daysSinceLast: null },
    sources: [
      { id: 'tibo', name: 'TIBO', url: 'https://tibo.cc/', ok: true, stale: false, fetchedAt: Date.now(), eventCount: 0, latestAt: null, problem: null },
      { id: 'codex-resets', name: 'Codex Resets', url: 'https://codex-resets.com/', ok: true, stale: false, fetchedAt: Date.now(), eventCount: 0, latestAt: null, problem: null },
      { id: 'airesetalert', name: 'AI Reset Alert', url: 'https://airesetalert.com/en/', ok: true, stale: false, fetchedAt: Date.now(), eventCount: 0, latestAt: null, problem: null },
    ],
    ...overrides,
  }
}

/** A Remote stand-in answering `status()` and the default reset radar. */
function apiReturning(value) {
  return {
    status: async () => ({ ok: true, value }),
    resetRadar: async () => ({ ok: true, value: resetRadar() }),
    refreshResetRadar: async () => ({ ok: true, value: resetRadar() }),
    setResetEnabled: async (payload) => {
      let enabled = false
      try { enabled = JSON.parse(payload).enabled === true } catch { enabled = false }
      return { ok: true, value: resetRadar({ enabled }) }
    },
    signIn: async () => ({ ok: true, value: status().attempt }),
    answer: async () => ({ ok: true, value: status().attempt }),
    cancel: async () => ({ ok: true, value: status().attempt }),
    signOut: async () => ({ ok: true, value: status() }),
    setGuard: async () => ({ ok: true, value: status() }),
    resumeGuard: async () => ({ ok: true, value: status() }),
    cancelGuardWaiting: async () => ({ ok: true, value: status() }),
    cancelGuardWaitingForSession: async () => ({ ok: true, value: status() }),
  }
}

async function quotaSlot(quota, services) {
  const slots = await mountSlots({ quota }, services)
  const entry = slots.find(({ options }) => options.name === 'conversation.input.right')
  assert.equal(entry.options.id, 'codex-quota')
  const Portal = ({ children }) => children
  return (provider) => entry.component({
    sessionId: 'one', useDocumentPortal: () => Portal,
    useProjection(key, select) {
      assert.equal(key, 'modelSelection')
      return select({ next: provider ? { provider } : null, lastUsed: { provider: 'openai-codex' } })
    },
  })
}

test('the guard banner is constrained to the composer card width', async () => {
  await loadFace()
  const tag = document.head.querySelector('style[data-plugin-css="dsh-codex-oauth/GuardBanner.module.css"]')
  assert.notEqual(tag, null)
  const css = tag.textContent
  assert.match(css, /--dsh-composer-card-max-width/)
  assert.match(css, /--dsh-composer-side-clearance/)
  assert.match(css, /margin:0 auto/)
})

test('reloading replaces stale settings styles without adding duplicate tags', async () => {
  await loadFace()
  const selector = 'style[data-plugin-css="dsh-codex-oauth/CodexSignIn.module.css"]'
  const tag = document.head.querySelector(selector)
  const current = tag.textContent
  assert.match(current, /_quotaHead/)
  tag.textContent = '.old {}'
  await loadFace()
  assert.equal(document.head.querySelectorAll(selector).length, 1)
  assert.equal(tag.textContent, current)
})

/** A stand-in for the official model picker's per-session directory store. */
function modelDirectory(initial) {
  let snapshot = { current: null, pending: null, status: 'ready', ...initial }
  const listeners = new Set()
  return {
    store: {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    set(patch) {
      snapshot = { ...snapshot, ...patch }
      for (const listener of [...listeners]) listener()
    },
  }
}

test('a fresh session uses the directory default and an optimistic switch shows the ring at once', async () => {
  let count = 0
  const directory = modelDirectory({ current: null, status: 'loading' })
  const slot = await quotaSlot(async () => {
    count += 1
    return { ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining: 64, durationSeconds: 18000, resetsAt: null },
    ] } }
  }, { modelDirectories: { directoryFor(id) { assert.equal(id, 'one'); return directory } } })
  // A brand-new blank session has modelSelection.next === null; the picker
  // gets its effective model from the catalog default in the directory.
  directory.set({ status: 'ready', current: { provider: 'openai-codex', model: 'gpt-5' } })
  const fresh = await render(slot(null))
  assert.match(fresh.text(), /64%/)
  assert.equal(count, 1)
  await fresh.update(null)
  // Another provider hides the ring and makes no quota request.
  directory.set({ current: { provider: 'openai', model: 'one' }, pending: null, status: 'ready' })
  const other = await render(slot(null))
  assert.equal(other.html(), '')
  assert.equal(count, 1)
  // The picker records the in-flight switch optimistically before the session
  // projection echoes it, so the ring must appear without waiting for that.
  await act(async () => {
    directory.set({ status: 'selecting', pending: { provider: 'openai-codex', model: 'gpt-5' } })
  })
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  assert.match(other.text(), /64%/)
  // Switching away is likewise immediate once the optimistic pick changes.
  await act(async () => {
    directory.set({ status: 'selecting', pending: { provider: 'openai', model: 'one' } })
  })
  assert.equal(other.html(), '')
  await other.update(null)
})

test('the projection remains the fallback while the model catalog is loading', async () => {
  const directory = modelDirectory({ current: null, pending: null, status: 'loading' })
  const slot = await quotaSlot(async () => ({ ok: true, value: {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining: 55, durationSeconds: 18000, resetsAt: null },
    ],
  } }), { modelDirectories: { directoryFor: () => directory } })
  const view = await render(slot('openai-codex'))
  assert.match(view.text(), /55%/)
  await view.update(slot('openai'))
  assert.equal(view.html(), '')
})

test('quota follows the next provider, shows both windows and refreshes on demand', async () => {
  let count = 0
  const slot = await quotaSlot(async () => ({ ok: true, value: {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining: ++count === 1 ? 91 : 0, durationSeconds: 18000, resetsAt: null },
      { kind: 'secondary', remaining: 73, durationSeconds: 604800, resetsAt: Date.now() + 120000 },
    ],
  } }))
  const view = await render(slot('openai'))
  await view.update(slot(null))
  assert.equal(view.text(), '')
  assert.equal(count, 0)
  await view.update(slot('openai-codex'))
  const trigger = view.buttons()[0]
  assert.equal(view.text(), '91%')
  assert.equal(trigger.title, 'quota · 5hour 91%')
  assert.equal(trigger.getAttribute('aria-label'), trigger.title)
  assert.equal(trigger.querySelector('circle[pathLength]').getAttribute('stroke-dasharray'), '91 100')
  await view.click(trigger)
  assert.match(view.text(), /5hourremaining 91%noReset/)
  assert.match(view.text(), /7dayremaining 73%resetsIn/)
  await view.click(view.buttons()[1])
  assert.equal(count, 2)
  assert.equal(view.buttons()[0].textContent, '0%')
  assert.equal(trigger.dataset.tone, 'neutral')
  await view.update(slot('openai-codex-other'))
  assert.equal(view.html(), '')
})

test('a 99% weekly quota styles the actual ring and number independently of button color, open or closed', async (t) => {
  const key = 'dsh-codex-oauth.quotaColors'
  window.localStorage.setItem(key, '1')
  t.after(() => window.localStorage.removeItem(key))
  const slot = await quotaSlot(async () => ({ ok: true, value: {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'secondary', remaining: 99, durationSeconds: 604800, resetsAt: null },
    ],
  } }))
  const view = await render(slot('openai-codex'))
  const trigger = view.buttons()[0]
  const sheet = document.querySelector('style[data-plugin-css="dsh-codex-oauth/CodexQuotaButton.module.css"]').sheet
  const hasRule = (node, property, value) => [...sheet.cssRules].some((rule) =>
    rule.selectorText && node.matches(rule.selectorText) && rule.style.getPropertyValue(property).trim() === value)
  for (const open of [false, true, false]) {
    if (trigger.getAttribute('aria-expanded') !== String(open)) await view.click(trigger)
    assert.equal(trigger.getAttribute('aria-expanded'), String(open))
    assert.ok(hasRule(trigger, '--quota-color', 'var(--dsw-alias-state-success-primary)'))
    const label = trigger.querySelector('span')
    assert.equal(label.textContent, '99%')
    assert.ok(hasRule(label, 'color', 'var(--quota-color)'))
    const circles = trigger.querySelectorAll('circle')
    assert.equal(circles.length, 2)
    for (const circle of circles) assert.ok(hasRule(circle, 'stroke', 'var(--quota-color)'))
    if (open) assert.equal(view.container.querySelector('[role=dialog] [data-tone]').dataset.tone, trigger.dataset.tone)
  }
  await view.update(null)
})

test('the ring prefers five hours by duration, otherwise keeps the lowest remaining window', async (t) => {
  window.localStorage.setItem('dsh-codex-oauth.quotaColors', '1')
  t.after(() => window.localStorage.removeItem('dsh-codex-oauth.quotaColors'))
  let durationSeconds = 18000
  const slot = await quotaSlot(async () => ({ ok: true, value: {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining: 7, durationSeconds: 604800, resetsAt: null },
      { kind: 'secondary', remaining: 91, durationSeconds, resetsAt: null },
    ],
  } }))
  const view = await render(slot('openai-codex'))
  const trigger = view.buttons()[0]
  assert.equal(trigger.textContent, '91%')
  assert.equal(trigger.dataset.tone, 'high')
  durationSeconds = null
  await view.click(trigger)
  await view.click(view.buttons()[1])
  assert.equal(trigger.textContent, '7%')
  assert.equal(trigger.title, 'quota · 7day 7%')
  assert.equal(trigger.dataset.tone, 'low')
  await view.update(null)
})

test('countdown ticks locally, refreshes once at reset and stops on route change', async (t) => {
  const now = Date.now()
  let count = 0
  const slot = await quotaSlot(async () => {
    count++
    return { ok: true, value: { state: 'ready', checkedAt: now, windows: [
      { kind: 'primary', durationSeconds: 18000, remaining: 50, resetsAt: now + 2000 },
    ] } }
  })
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now })
  const view = await render(slot('openai-codex'))
  await view.click(view.buttons()[0])
  assert.match(view.text(), /00:00:02/)
  await act(async () => { t.mock.timers.tick(1000) })
  assert.match(view.text(), /00:00:01/)
  assert.equal(count, 1)
  await act(async () => { t.mock.timers.tick(1600) })
  assert.equal(count, 2)
  await act(async () => { t.mock.timers.tick(10000) })
  assert.equal(count, 2)
  await act(async () => { t.mock.timers.tick(290000) })
  assert.equal(count, 3)
  await view.update(slot('deepseek'))
  await act(async () => { t.mock.timers.tick(600000) })
  assert.equal(count, 3)
})

test('settings and the ring share quota, including a fresh connection test and its timer', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const pending = Promise.withResolvers()
  let calls = 0
  const result = (remaining) => ({ ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
    { kind: 'primary', remaining, durationSeconds: 18000, resetsAt: now + 600000 },
    { kind: 'secondary', remaining: 73, durationSeconds: 604800, resetsAt: null },
  ] } })
  const slots = await mountSlots({
    ...apiReturning(status({ signedIn: true })),
    quota: async () => ++calls === 2 ? pending.promise : result(91),
  })
  const card = await render(slots.find((s) => s.options.name === 'settings.section').component({}))
  assert.match(card.text(), /quotaConnected.*refreshed/)
  assert.match(card.text(), /5hourremaining 91%resetsIn 00:10:00/)
  assert.match(card.text(), /7dayremaining 73%noReset/)
  const toolbar = await render(slots.find((s) => s.options.id === 'codex-quota').component({
    sessionId: 'one', useDocumentPortal: () => Fragment, useProjection: () => true,
  }))
  assert.equal(calls, 1)
  assert.equal(toolbar.text(), '91%')
  const button = card.buttons().find((b) => b.textContent === 'testConnection')
  await card.click(button)
  assert.equal(button.disabled, true)
  assert.equal(card.container.querySelector('[role=status]').textContent, 'testing')
  assert.match(card.text(), /testHint/)
  assert.doesNotMatch(card.text(), /quotaConnected/)
  await card.click(button)
  assert.equal(calls, 2)
  await act(async () => pending.resolve(result(84)))
  assert.equal(button.disabled, false)
  assert.match(card.text(), /quotaConnected.*remaining 84%/)
  assert.equal(toolbar.text(), '84%')
  await act(async () => t.mock.timers.tick(300000))
  assert.equal(calls, 3)
  await card.update(null)
  await toolbar.update(null)
  await act(async () => t.mock.timers.tick(600000))
  assert.equal(calls, 3)
})

test('usage colors sync across views, respect boundaries and survive a refresh in flight', async (t) => {
  const key = 'dsh-codex-oauth.quotaColors'
  t.after(() => window.localStorage.removeItem(key))
  const pending = Promise.withResolvers()
  const result = (primary, secondary) => ({ ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
    { kind: 'primary', remaining: primary, durationSeconds: 18000, resetsAt: null },
    { kind: 'secondary', remaining: secondary, durationSeconds: 604800, resetsAt: null },
  ] } })
  let calls = 0
  const api = {
    ...apiReturning(status({ signedIn: true })),
    quota: async () => ++calls === 2 ? pending.promise : result(51, 21),
  }
  const slots = await mountSlots(api)
  const card = await render(slots.find((s) => s.options.name === 'settings.section').component({}))
  const Portal = ({ children }) => children
  const toolbar = await render(slots.find((s) => s.options.id === 'codex-quota').component({
    sessionId: 'one', useDocumentPortal: () => Portal, useProjection: () => true,
  }))
  const trigger = toolbar.buttons()[0]
  await toolbar.click(trigger)
  const toggle = card.container.querySelector('button[role=switch][aria-label="quotaColors"]')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(document.getElementById(toggle.getAttribute('aria-describedby')).textContent, 'quotaColorsHint')
  const check = (primary, secondary) => {
    assert.equal(trigger.dataset.tone, primary)
    for (const view of [card, toolbar]) {
      const rows = view.container.querySelectorAll('div[data-tone]')
      assert.deepEqual([...rows].map((row) => row.dataset.tone), [primary, secondary])
    }
  }
  check('neutral', 'neutral')
  await card.click(toggle)
  check('high', 'medium')
  assert.equal(calls, 1)
  await toolbar.click(toolbar.buttons()[1])
  await card.click(toggle)
  check('neutral', 'neutral')
  await act(async () => pending.resolve(result(50, 20)))
  assert.equal(trigger.textContent, '50%')
  check('neutral', 'neutral')
  await card.click(toggle)
  check('medium', 'low')
  assert.equal(calls, 2)
  await card.update(null)
  await toolbar.update(null)
  const reloaded = await render(await mountCard(api))
  assert.equal(reloaded.container.querySelector('button[role=switch][aria-label="quotaColors"]').getAttribute('aria-checked'), 'true')
  await reloaded.update(null)
})

test('blocked local storage defaults to neutral and allows a page-only color switch', async (t) => {
  const blocked = () => { throw new Error('storage unavailable') }
  t.mock.method(window.Storage.prototype, 'getItem', blocked)
  t.mock.method(window.Storage.prototype, 'setItem', blocked)
  const card = await render(await mountCard({
    ...apiReturning(status({ signedIn: true })),
    quota: async () => ({ ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'secondary', remaining: 0, durationSeconds: 604800, resetsAt: null },
    ] } }),
  }))
  const row = card.container.querySelector('[data-tone]')
  assert.equal(row.dataset.tone, 'neutral')
  await card.click(card.container.querySelector('button[role=switch][aria-label="quotaColors"]'))
  assert.equal(row.dataset.tone, 'low')
  assert.match(card.text(), /colorUnsaved/)
  await card.update(null)
})

test('connection failures keep the account usable, hide raw errors and allow retry', async () => {
  const results = [
    { ok: false, error: { message: 'private transport error' } },
    { ok: true, value: { state: 'expired' } },
    { ok: true, value: { state: 'limited' } },
    { ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'secondary', remaining: 0, durationSeconds: 604800, resetsAt: null },
    ] } },
  ]
  const card = await render(await mountCard({
    ...apiReturning(status({ signedIn: true, routeConfigured: false })),
    quota: async () => results.shift(),
  }))
  const button = card.buttons().find((b) => b.textContent === 'testConnection')
  for (const message of ['quotaUnavailable', 'quotaExpired', 'quotaLimited']) {
    assert.equal(card.container.querySelector('[role=status]').textContent, message)
    assert.doesNotMatch(card.text(), /private|quotaConnected/)
    assert.match(card.text(), /signedIn.*routeMissingTitle.*signOut/)
    await card.click(button)
  }
  assert.match(card.text(), /quotaConnected.*7dayremaining 0%/)
  await card.update(null)
})

test('signing out from settings clears visible quota and discards a pending test', async (t) => {
  t.mock.method(window, 'confirm', () => true)
  let signedIn = true
  let calls = 0
  const pending = Promise.withResolvers()
  const slots = await mountSlots({
    ...apiReturning(status({ signedIn })),
    status: async () => ({ ok: true, value: status({ signedIn }) }),
    async signIn() {
      signedIn = true
      return { ok: true, value: { ...status().attempt, phase: 'authorized' } }
    },
    async signOut() {
      signedIn = false
      return { ok: true, value: status() }
    },
    async quota() {
      if (++calls === 2) return pending.promise
      return { ok: true, value: signedIn ? {
        state: 'ready', checkedAt: Date.now(), windows: [{ kind: 'primary', remaining: calls === 1 ? 42 : 51, durationSeconds: null, resetsAt: null }],
      } : { state: 'signedOut' } }
    },
  })
  const toolbar = await render(slots.find((s) => s.options.id === 'codex-quota').component({
    sessionId: 'one', useDocumentPortal: () => Fragment, useProjection: () => true,
  }))
  const card = await render(slots.find((s) => s.options.name === 'settings.section').component({}))
  assert.equal(toolbar.text(), '42%')
  await card.click(card.buttons().find((b) => b.textContent === 'testConnection'))
  assert.equal(calls, 2)
  await card.click(card.buttons().find((button) => button.textContent.includes('signOut')))
  await act(async () => pending.resolve({ ok: true, value: { state: 'ready', checkedAt: Date.now(), windows: [
    { kind: 'primary', remaining: 98, durationSeconds: 18000, resetsAt: null },
  ] } }))
  assert.doesNotMatch(card.text(), /testConnection|testing|quota|%/)
  assert.equal(calls, 2, 'sign-out should not start another quota check')
  assert.equal(toolbar.text(), '—')
  assert.match(toolbar.buttons()[0].title, /quotaSignedOut/)
  await card.click(card.buttons().find((button) => button.textContent === 'signIn'))
  assert.equal(calls, 3, 'sign-in should issue one fresh check for both views')
  assert.equal(toolbar.text(), '51%')
  assert.match(card.text(), /quotaConnected.*remaining 51%/)
  await card.update(null)
  await toolbar.update(null)
})

test('quota failures can be retried and late results cannot reappear on another provider', async () => {
  const pending = Promise.withResolvers()
  let count = 0
  const slot = await quotaSlot(async () => ++count === 1 ? { ok: false, error: { message: 'private' } } : pending.promise)
  const view = await render(slot('openai-codex'))
  await view.click(view.buttons()[0])
  assert.match(view.text(), /quotaUnavailable/)
  assert.doesNotMatch(view.text(), /private/)
  await view.click(view.buttons()[1])
  assert.equal(view.buttons()[1].getAttribute('aria-disabled'), 'true')
  await view.click(view.buttons()[1])
  assert.equal(count, 2)
  await view.update(slot('openai'))
  await act(async () => { pending.resolve({ ok: true, value: { state: 'expired' } }) })
  assert.equal(view.html(), '')
})

test('the card renders a sign-in button when signed out', async () => {
  let calls = 0
  const view = await render(await mountCard({ ...apiReturning(status()), quota: async () => { calls++ } }))
  assert.equal(calls, 0)
  assert.doesNotMatch(view.text(), /testConnection|quota/)
  const text = view.text()
  // The stand-in locale returns the message key, so these assertions name which
  // message is on screen and are independent of the wording.
  assert.match(text, /title/)
  assert.match(text, /signedOut/)
  assert.match(text, /signIn/)
  assert.match(text, /signInHint/)
  assert.equal(view.buttons().length >= 1, true)
  // The route warning is for a missing route only.
  assert.doesNotMatch(text, /routeMissing/)
})

test('the card renders a device code with a copy button while signing in', async () => {
  const view = await render(await mountCard(apiReturning(status({
    attempt: {
      phase: 'running',
      notice: { message: 'Enter this code', url: 'https://example.test/device', code: 'ABCD-EFGH' },
      prompt: null,
      error: null,
    },
  }))))
  const text = view.text()
  assert.match(text, /ABCD-EFGH/)
  // The address must be readable, not merely clickable: this is the headless
  // path, where the reader may not have a browser on this machine.
  assert.match(text, /https:\/\/example\.test\/device/)
  assert.equal(view.container.querySelector('a')?.getAttribute('href'), 'https://example.test/device')
  assert.match(text, /copyCode/)
  assert.match(text, /cancel/)
})

test('the browser-login notice opens the page, offers the link, and tells the truth', async () => {
  // pi-ai never opens a browser but its message says one should open. The card
  // opens it and must not repeat that line.
  const opened = []
  const originalOpen = dom.window.open
  dom.window.open = (url) => {
    opened.push(url)
    return null
  }
  const api = apiReturning(status())
  api.status = async () => ({
    ok: true,
    value: status({
      attempt: {
        phase: 'running',
        notice: { message: 'A browser window should open. Complete login to finish.', url: 'https://auth.example.test/authorize?x=1', code: null },
        prompt: null,
        error: null,
      },
    }),
  })
  try {
    const view = await render(await mountCard(api))
    const text = view.text()
    assert.match(text, /browserOpening/)
    // The upstream line is replaced by one that is true in this embedding.
    assert.doesNotMatch(text, /A browser window should open/)
    assert.match(text, /copyLink/)
    const link = view.container.querySelector('a')
    assert.equal(link?.getAttribute('href'), 'https://auth.example.test/authorize?x=1')
    assert.deepEqual(opened, ['https://auth.example.test/authorize?x=1'])
  } finally {
    dom.window.open = originalOpen
  }
})

test('a finished sign-in never reopens its browser URL on a fresh settings visit', async () => {
  // The card remounts with a fresh `opened` ref every time the settings page is
  // opened. A terminal attempt carrying its last notice used to pop the stale
  // browser URL again on every visit; only a live signed-out attempt may open.
  const opened = []
  const originalOpen = dom.window.open
  dom.window.open = (url) => {
    opened.push(url)
    return null
  }
  const notice = {
    message: 'A browser window should open. Complete login to finish.',
    url: 'https://auth.example.test/authorize?retry=1',
    code: null,
  }
  const states = [
    { signedIn: true, attempt: { phase: 'authorized', notice, prompt: null, error: null } },
    { signedIn: false, attempt: { phase: 'cancelled', notice, prompt: null, error: null } },
    { signedIn: false, attempt: { phase: 'failed', notice, prompt: null, error: 'Login failed' } },
    { signedIn: true, attempt: { phase: 'running', notice, prompt: null, error: null } },
  ]
  try {
    for (const value of states) {
      await render(await mountCard(apiReturning(status(value))))
    }
    assert.deepEqual(opened, [])
  } finally {
    dom.window.open = originalOpen
  }
})

test('the follow loop keeps polling after one transient status failure', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'], now: Date.now() })
  const flush = async () => {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)) })
  }
  let calls = 0
  const api = apiReturning(status())
  api.status = async () => {
    calls += 1
    if (calls === 1) {
      return { ok: true, value: status({ attempt: {
        phase: 'running', notice: null, error: null,
        prompt: { kind: 'text', message: 'Paste the code', placeholder: null, options: null },
      } }) }
    }
    if (calls === 2) return { ok: false, error: { message: 'temporary hiccup' } }
    return { ok: true, value: status({ signedIn: true, attempt: {
      phase: 'authorized', notice: null, prompt: null, error: null,
    } }) }
  }
  const view = await render(await mountCard(api))
  assert.equal(calls, 1)
  await act(async () => { t.mock.timers.tick(1200) })
  await flush()
  assert.equal(calls, 2)
  // The failed read must schedule the next tick rather than ending the loop.
  await act(async () => { t.mock.timers.tick(1200) })
  await flush()
  assert.equal(calls, 3)
  assert.match(view.text(), /signedIn/)
  assert.match(view.text(), /done/)
})

test('a cancel that cannot interrupt an upstream commit keeps following the attempt', async () => {
  const running = {
    phase: 'running', notice: null, error: null,
    prompt: { kind: 'text', message: 'Paste the code', placeholder: null, options: null },
  }
  const api = apiReturning(status())
  api.status = async () => ({ ok: true, value: status({ attempt: running }) })
  let cancels = 0
  api.cancel = async () => {
    cancels += 1
    return { ok: true, value: running }
  }
  const view = await render(await mountCard(api))
  const cancelButton = view.buttons().find((button) => button.textContent === 'cancel')
  assert.notEqual(cancelButton, undefined)
  await view.click(cancelButton)
  assert.equal(cancels, 1)
  // The host reports the attempt still running; the card must not claim cancellation.
  assert.doesNotMatch(view.text(), /cancelled/)
  assert.match(view.text(), /Paste the code/)
})

test('a copy button puts the thing on the clipboard', async () => {
  const written = []
  Object.defineProperty(dom.window.navigator, 'clipboard', {
    value: { writeText: async (value) => { written.push(value) } },
    configurable: true,
  })
  const api = apiReturning(status())
  api.status = async () => ({
    ok: true,
    value: status({
      attempt: {
        phase: 'running',
        notice: { message: 'Enter this code', url: 'https://example.test/device', code: 'ABCD-EFGH' },
        prompt: null,
        error: null,
      },
    }),
  })
  const view = await render(await mountCard(api))
  const copyButton = view.buttons().find((button) => (button.textContent ?? '').includes('copyCode'))
  assert.notEqual(copyButton, undefined)
  await view.click(copyButton)
  assert.deepEqual(written, ['ABCD-EFGH'])
})

test('quota guard controls save the toggle and independent 5h/7d thresholds automatically', async () => {
  const payloads = []
  const api = apiReturning(status())
  api.setGuard = async (payload) => {
    const next = JSON.parse(payload)
    payloads.push(next)
    return { ok: true, value: status({ guard: {
      ...next,
      paused: true, reasons: ['fiveHour', 'sevenDay'], pausedAt: Date.now(), resumeAt: Date.now() + 3_600_000, waiting: 1, waitingBySession: {},
    } }) }
  }
  const view = await render(await mountCard(api))
  assert.match(view.text(), /guardTitle/)
  assert.match(view.text(), /guardHint/)
  assert.match(view.text(), /guardIdle/)
  assert.equal(view.container.querySelector('input[type="checkbox"]'), null)
  const toggle = view.container.querySelector('button[role="switch"][aria-label="guardEnable"]')
  const fiveHour = view.container.querySelector('input[aria-label="guardFiveHour"]')
  const sevenDay = view.container.querySelector('input[aria-label="guardSevenDay"]')
  assert.notEqual(toggle, null)
  assert.notEqual(fiveHour, null)
  assert.notEqual(sevenDay, null)
  assert.equal(document.getElementById(toggle.getAttribute('aria-describedby')).textContent, 'guardHint')
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  }
  await act(async () => { toggle.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })) })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(payloads, [{ enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0 }])
  assert.match(view.text(), /guardSaved/)
  assert.match(view.text(), /guardPaused/)
  assert.match(view.text(), /guardReasonFiveHour/)
  assert.match(view.text(), /guardReasonSevenDay/)
  assert.match(view.text(), /guardResumeAt/)
  // Invalid input never saves and disables the switch until both values are valid.
  await act(async () => { setValue(fiveHour, '101') })
  assert.match(view.text(), /guardInvalid/)
  assert.equal(toggle.disabled, true)
  await act(async () => { setValue(fiveHour, '12') })
  await act(async () => { setValue(sevenDay, '7') })
  assert.doesNotMatch(view.text(), /guardInvalid/)
  assert.equal(toggle.disabled, false)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)) })
  assert.equal(payloads.length, 2)
  assert.deepEqual(payloads[1], { enabled: true, fiveHourThreshold: 12, sevenDayThreshold: 7 })
  assert.equal(view.buttons().find((button) => button.textContent === 'guardSave'), undefined)
})

test('the conversation banner reports a quota pause and offers cancel/resume actions', async () => {
  let current = status({ guard: {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0,
    paused: true, reasons: ['fiveHour'], pausedAt: Date.now(), resumeAt: Date.now() + 3_600_000, waiting: 1, waitingBySession: { s1: 1 },
  } })
  const calls = []
  const api = apiReturning(current)
  api.status = async () => ({ ok: true, value: current })
  api.cancelGuardWaitingForSession = async (sessionId) => {
    calls.push(`cancel:${sessionId}`)
    current = status({ guard: { ...current.guard, waiting: 0, waitingBySession: {} } })
    return { ok: true, value: current }
  }
  api.resumeGuard = async () => {
    calls.push('resume')
    current = status({ guard: { ...current.guard, paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {} } })
    return { ok: true, value: current }
  }
  const slots = await mountSlots(api)
  const entry = slots.find(({ options }) => options.name === 'conversation.input.dock')
  assert.notEqual(entry, undefined)
  assert.equal(entry.options.id, 'codex-oauth-resume')
  const view = await render(entry.component({
    sessionId: 's1', session: { running: true },
    useProjection: (_key, select) => select({ next: { provider: 'openai-codex' } }),
  }))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.match(view.text(), /guardTitle/)
  assert.match(view.text(), /dockPaused/)
  assert.match(view.text(), /guardReasonFiveHour/)
  assert.match(view.text(), /dockWaiting 1/)
  assert.match(view.text(), /guardResumeAt/)
  const cancel = view.buttons().find((button) => button.textContent === 'dockCancelWaiting')
  const resume = view.buttons().find((button) => button.textContent === 'dockResumeNow')
  assert.notEqual(cancel, undefined)
  assert.notEqual(resume, undefined)
  assert.equal(cancel.disabled, false)
  await view.click(cancel)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(calls, ['cancel:s1'])
  assert.equal(view.buttons().find((button) => button.textContent === 'dockCancelWaiting').disabled, true)
  assert.doesNotMatch(view.text(), /dockWaiting 1/)
  await view.click(view.buttons().find((button) => button.textContent === 'dockResumeNow'))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(calls, ['cancel:s1', 'resume'])
  assert.equal(view.text(), '')
})

test('the guard banner only appears for the running Codex session or one with held requests', async () => {
  const makeGuard = (waitingBySession = {}) => status({ guard: {
    enabled: true, fiveHourThreshold: 5, sevenDayThreshold: 0,
    paused: true, reasons: ['fiveHour'], pausedAt: Date.now(), resumeAt: Date.now() + 3_600_000,
    waiting: Object.values(waitingBySession).reduce((sum, count) => sum + count, 0),
    waitingBySession,
  } })
  let current = makeGuard()
  const api = apiReturning(current)
  api.status = async () => ({ ok: true, value: current })
  const slots = await mountSlots(api)
  const entry = slots.find(({ options }) => options.name === 'conversation.input.dock')
  const codex = (_key, select) => select({ next: { provider: 'openai-codex' } })
  const other = (_key, select) => select({ next: { provider: 'deepseek-official' } })
  const mountBanner = async (props) => {
    const view = await render(entry.component(props))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    return view
  }

  // Paused, but this session is idle on Codex: no banner.
  let view = await mountBanner({ sessionId: 's1', session: { running: false }, useProjection: codex })
  assert.equal(view.text(), '')
  await view.update(null)

  // Running on another provider: no banner even while the global gate is paused.
  view = await mountBanner({ sessionId: 's1', session: { running: true }, useProjection: other })
  assert.equal(view.text(), '')
  await view.update(null)

  // Running on openai-codex while paused: banner appears.
  view = await mountBanner({ sessionId: 's1', session: { running: true }, useProjection: codex })
  assert.match(view.text(), /guardTitle/)
  await view.update(null)

  // Another session has held requests, this one is idle: no banner.
  current = makeGuard({ s2: 1 })
  view = await mountBanner({ sessionId: 's1', session: { running: false }, useProjection: codex })
  assert.equal(view.text(), '')
  await view.update(null)

  // This session has held requests (even if idle or its selection changed): shown with its own count.
  current = makeGuard({ s1: 2 })
  view = await mountBanner({ sessionId: 's1', session: { running: false }, useProjection: other })
  assert.match(view.text(), /guardTitle/)
  assert.match(view.text(), /dockWaiting 2/)
  const cancel = view.buttons().find((button) => button.textContent === 'dockCancelWaiting')
  assert.equal(cancel.disabled, false)
  await view.update(null)
})

test('a select prompt renders as choices rather than a text field', async () => {
  // This is the shape pi-ai asks first: browser login or device code. Rendering
  // it as a text field was the previous implementation's defect.
  const view = await render(await mountCard(apiReturning(status({
    attempt: {
      phase: 'running',
      notice: null,
      prompt: {
        kind: 'select',
        message: 'Select OpenAI Codex login method:',
        placeholder: null,
        options: [
          { id: 'browser', label: 'Browser login (default)', description: null },
          { id: 'device_code', label: 'Device code login (headless)', description: null },
        ],
      },
      error: null,
    },
  }))))
  const text = view.text()
  assert.match(text, /Select OpenAI Codex login method/)
  assert.match(text, /Browser login/)
  assert.match(text, /Device code login/)
  // Two choices, cancel, and the auto-resume save control; the switch is a button too.
  assert.equal(view.container.querySelectorAll('form').length, 0)
  assert.equal(view.container.querySelectorAll('input[type="text"], input[type="password"]').length, 0)
  // The guard switch plus the reset-radar feature switch (off by default);
  // three login/cancel buttons and no reset-radar refresh button while off.
  assert.equal(view.container.querySelectorAll('button[role="switch"]').length, 2)
  assert.equal(view.container.querySelectorAll('button:not([role="switch"])').length, 3)
})

test('choosing a login method answers the flow with that option id', async () => {
  // The flow's first question on every sign-in, and the one the previous
  // implementation answered with a free-text field instead of a choice.
  const answers = []
  const api = apiReturning(status())
  api.status = async () => ({
    ok: true,
    value: status({
      attempt: {
        phase: 'running',
        notice: null,
        prompt: {
          kind: 'select',
          message: 'Select OpenAI Codex login method:',
          placeholder: null,
          options: [
            { id: 'browser', label: 'Browser login (default)', description: null },
            { id: 'device_code', label: 'Device code login (headless)', description: null },
          ],
        },
        error: null,
      },
    }),
  })
  api.answer = async (value) => {
    answers.push(value)
    return { ok: true, value: status().attempt }
  }
  const view = await render(await mountCard(api))
  const deviceCode = view.buttons().find((button) => (button.textContent ?? '').includes('Device code login'))
  assert.notEqual(deviceCode, undefined, 'the device-code choice was not rendered as a button')
  await view.click(deviceCode)
  assert.deepEqual(answers, ['device_code'])
})

test('a text prompt renders an input and submits the typed answer', async () => {
  const answers = []
  const api = apiReturning(status())
  api.answer = async (value) => {
    answers.push(value)
    return { ok: true, value: status().attempt }
  }
  api.status = async () => ({
    ok: true,
    value: status({
      attempt: {
        phase: 'running',
        notice: null,
        prompt: { kind: 'text', message: 'Paste the code', placeholder: 'http://localhost:1455/…', options: null },
        error: null,
      },
    }),
  })
  const view = await render(await mountCard(api))
  assert.match(view.text(), /Paste the code/)
  assert.equal(view.container.querySelector('input')?.getAttribute('placeholder'), 'http://localhost:1455/…')

  const input = view.container.querySelector('input')
  assert.notEqual(input, null)
  // React tracks a controlled input's value; writing through the prototype
  // setter is what makes it see the change rather than swallow it.
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(input, 'the-code')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  assert.equal(input.value, 'the-code', 'the controlled input did not take the typed value')

  // The form is submitted rather than the button clicked: jsdom implements no
  // default action for a submit button, so a click would never raise `submit`.
  const form = view.container.querySelector('form')
  assert.notEqual(form, null, 'the text prompt has no form')
  await act(async () => {
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))
  })
  assert.deepEqual(answers, ['the-code'])
})

test('an unrecognised plan tier is formatted rather than printed raw', async () => {
  // The claim is an internal identifier — `self_serve_business_prolite` is a
  // real one, and printing it verbatim makes a working card look broken.
  const view = await render(await mountCard(apiReturning(status({
    signedIn: true,
    accountId: 'acct-012…cdef',
    planType: 'self_serve_business_prolite',
    expiresAt: Date.UTC(2026, 9, 10, 9, 4, 32),
  }))))
  const text = view.text()
  assert.match(text, /Self Serve Business Prolite/)
  assert.doesNotMatch(text, /self_serve_business_prolite/)
})

test('the card renders the signed-in facts and a sign-out control', async () => {
  const view = await render(await mountCard(apiReturning(status({
    signedIn: true,
    accountId: 'acct-012…cdef',
    planType: 'plus',
    expiresAt: Date.UTC(2026, 0, 2, 3, 4, 5),
  }))))
  const text = view.text()
  assert.match(text, /acct-012…cdef/)
  assert.match(text, /planPlus/)
  assert.match(text, /signedIn/)
  assert.doesNotMatch(text, /unknown/)
})

test('an unmounted seam and a missing route each say what to do', async () => {
  const noSeam = await render(await mountCard(apiReturning(status({ ready: false }))))
  assert.match(noSeam.text(), /seamsMissing/)

  const noFlow = await render(await mountCard(apiReturning(status({ flowAvailable: false }))))
  assert.match(noFlow.text(), /flowMissing/)

  const noRoute = await render(await mountCard(apiReturning(status({ routeConfigured: false }))))
  assert.match(noRoute.text(), /routeMissingTitle/)
  // The route notice must not disable sign-in: the login itself still works.
  assert.match(noRoute.text(), /signIn/)
})

test('a failed attempt shows the flow’s own message', async () => {
  const view = await render(await mountCard(apiReturning(status({
    attempt: { phase: 'failed', notice: null, prompt: null, error: 'Device flow timed out' },
  }))))
  assert.match(view.text(), /Device flow timed out/)
})

test('a card whose host interface never appears says so instead of staying blank', async () => {
  // Mount that never resolved. The card must reach a visible failure rather than
  // sitting on "connecting" — silence is what made the first version of this
  // plugin indistinguishable from "not installed".
  const view = await render(await mountCard(undefined))
  assert.match(view.text(), /connecting/)
  const deadline = Date.now() + 6000
  while (Date.now() < deadline && !/namespaceMissing/.test(view.text())) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
  }
  assert.match(view.text(), /namespaceMissing/)
  // And no sign-in control, because there is nothing behind it. The reset
  // radar card stays visible with its own retry button, but the sign-in card
  // offers no action.
  assert.equal(view.buttons().filter((button) => button.textContent === 'signIn').length, 0)
  const resetSection = view.container.querySelector('section[aria-label="resetTitle"]')
  assert.notEqual(resetSection, null)
  assert.notEqual([...resetSection.querySelectorAll('button')].find((button) => button.textContent === 'retry'), undefined)
})

test('a card whose host call throws renders the failure instead of blanking', async () => {
  const api = apiReturning(status())
  api.status = async () => ({ ok: false, error: { message: 'transport down' } })
  const view = await render(await mountCard(api))
  assert.match(view.text(), /transport down/)
})

test('the section claims one cell and the card is its whole content', async () => {
  const face = await loadFace()
  const slots = []
  const ctx = {
    effect(callback) { callback() },
    inject(services, callback) {
      if (services[0] === 'remote:codexAuth') callback({ ...ctx, remote: { codexAuth: apiReturning(status()), $mount: ctx.remote.$mount } })
    },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      inject(_slot, register) { register() },
      register(options, component) { slots.push({ options, component }); return () => {} },
    },
    remote: { $mount: () => Promise.resolve(async () => {}) },
  }
  face.apply(ctx)
  const component = slots[0].component
  // No provider filter any more: the section is this plugin's own page, not a
  // cell shared with every pi-ai route.
  const element = component({})
  assert.notEqual(element, undefined)
  // Real React does not array-wrap a single child.
  const child = Array.isArray(element.props.children) ? element.props.children[0] : element.props.children
  assert.equal(child.type.name, 'CodexSignIn')
})

test('automatic reads use quota while an explicit refresh calls refreshQuota', async () => {
  let automatic = 0
  let forced = 0
  const result = (remaining) => ({ ok: true, value: {
    state: 'ready', checkedAt: Date.now(), windows: [
      { kind: 'primary', remaining, durationSeconds: 18000, resetsAt: null },
    ],
  } })
  const api = {
    ...apiReturning(status({ signedIn: true })),
    quota: async () => { automatic += 1; return result(91) },
    refreshQuota: async () => { forced += 1; return result(84) },
  }
  const card = await render(await mountCard(api))
  assert.equal(automatic, 1)
  assert.equal(forced, 0)
  assert.match(card.text(), /remaining 91%/)
  const button = card.buttons().find((b) => b.textContent === 'testConnection')
  await card.click(button)
  assert.equal(automatic, 1)
  assert.equal(forced, 1)
  assert.match(card.text(), /quotaConnected.*remaining 84%/)
  await card.update(null)
})

test('a cached host snapshot renders immediately without a quota refresh', async () => {
  let automatic = 0
  let cached = 0
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => {
      cached += 1
      return { ok: true, value: {
        state: 'ready', checkedAt: Date.now(), windows: [
          { kind: 'primary', remaining: 77, durationSeconds: 18000, resetsAt: null },
        ],
      } }
    },
    quota: async () => {
      automatic += 1
      return { ok: true, value: { state: 'unavailable' } }
    },
  }
  const card = await render(await mountCard(api))
  assert.equal(cached, 1)
  assert.equal(automatic, 0)
  assert.match(card.text(), /remaining 77%/)
  assert.match(card.text(), /quotaConnected/)
  assert.doesNotMatch(card.text(), /testing/)
  assert.equal(card.container.querySelectorAll('button[role="switch"]').length, 3)
  await card.update(null)
})

test('without a cached snapshot the card waits for the first quota read', async () => {
  const pending = Promise.withResolvers()
  let automatic = 0
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => ({ ok: true, value: null }),
    quota: async () => { automatic += 1; return pending.promise },
  }
  const card = await render(await mountCard(api))
  assert.equal(automatic, 1)
  assert.match(card.text(), /testing/)
  await act(async () => {
    pending.resolve({ ok: true, value: {
      state: 'ready', checkedAt: Date.now(), windows: [
        { kind: 'primary', remaining: 66, durationSeconds: 18000, resetsAt: null },
      ],
    } })
  })
  assert.match(card.text(), /remaining 66%/)
  assert.doesNotMatch(card.text(), /testing/)
  await card.update(null)
})

test('a stale cached snapshot refreshes quietly in the background', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const pending = Promise.withResolvers()
  let automatic = 0
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => ({ ok: true, value: {
      state: 'ready', checkedAt: now - 6 * 60_000, windows: [
        { kind: 'primary', remaining: 55, durationSeconds: 18000, resetsAt: null },
      ],
    } }),
    quota: async () => { automatic += 1; return pending.promise },
  }
  const card = await render(await mountCard(api))
  assert.match(card.text(), /remaining 55%/)
  assert.equal(automatic, 0)
  await act(async () => { t.mock.timers.tick(600) })
  assert.equal(automatic, 1)
  assert.match(card.text(), /remaining 55%/)
  assert.doesNotMatch(card.text(), /testing/)
  await act(async () => {
    pending.resolve({ ok: true, value: {
      state: 'ready', checkedAt: Date.now(), windows: [
        { kind: 'primary', remaining: 88, durationSeconds: 18000, resetsAt: null },
      ],
    } })
  })
  assert.match(card.text(), /remaining 88%/)
  await card.update(null)
})

test('the quota card has its own manual refresh and keeps cached values while it runs', async () => {
  const pending = Promise.withResolvers()
  let forced = 0
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => ({ ok: true, value: {
      state: 'ready', checkedAt: Date.now(), windows: [
        { kind: 'primary', remaining: 77, durationSeconds: 18000, resetsAt: null },
      ],
    } }),
    quota: async () => { throw new Error('a cached quota must not trigger an automatic refresh') },
    refreshQuota: async () => { forced += 1; return pending.promise },
  }
  const card = await render(await mountCard(api))
  const refresh = card.buttons().find((button) => button.textContent === 'refresh')
  assert.notEqual(refresh, undefined)
  await card.click(refresh)
  assert.equal(forced, 1)
  assert.match(card.text(), /remaining 77%/)
  assert.equal(refresh.disabled, true)
  await act(async () => {
    pending.resolve({ ok: true, value: {
      state: 'ready', checkedAt: Date.now(), windows: [
        { kind: 'primary', remaining: 88, durationSeconds: 18000, resetsAt: null },
      ],
    } })
  })
  assert.match(card.text(), /remaining 88%/)
  await card.update(null)
})

test('returning to the window syncs with the shared host source', async (t) => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  let automatic = 0
  const result = (remaining) => ({ ok: true, value: {
    state: 'ready', checkedAt: clock, windows: [
      { kind: 'primary', remaining, durationSeconds: 18000, resetsAt: null },
    ],
  } })
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => result(41),
    quota: async () => { automatic += 1; return result(62) },
  }
  const card = await render(await mountCard(api))
  assert.match(card.text(), /remaining 41%/)
  assert.equal(automatic, 0)
  clock += 5 * 60_000 + 1
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')) })
  assert.equal(automatic, 1)
  assert.match(card.text(), /remaining 62%/)
  await card.update(null)
})

test('status polls feed a newer host snapshot into the shared quota store', async () => {
  const current = status({ signedIn: true })
  current.quota = { state: 'ready', checkedAt: Date.now(), windows: [
    { kind: 'primary', remaining: 77, durationSeconds: 18000, resetsAt: null },
  ] }
  let automatic = 0
  const api = {
    ...apiReturning(current),
    cachedQuota: async () => ({ ok: true, value: {
      state: 'ready', checkedAt: Date.now() - 1000, windows: [
        { kind: 'primary', remaining: 41, durationSeconds: 18000, resetsAt: null },
      ],
    } }),
    quota: async () => {
      automatic += 1
      return { ok: true, value: { state: 'unavailable' } }
    },
  }
  const card = await render(await mountCard(api))
  assert.equal(automatic, 0)
  assert.match(card.text(), /remaining 77%/)
  await card.update(null)
})

test('a stale status reply cannot roll a ready quota back to a non-ready state', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const pendingStatus = Promise.withResolvers()
  const guard = {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
    paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {},
  }
  const base = status({ signedIn: true, guard })
  const ready = { state: 'ready', checkedAt: Date.now(), windows: [
    { kind: 'primary', remaining: 77, durationSeconds: 18000, resetsAt: null },
  ] }
  let statusCalls = 0
  const api = {
    ...apiReturning(base),
    status: async () => {
      statusCalls += 1
      if (statusCalls === 2) return pendingStatus.promise
      return { ok: true, value: { ...base, quota: ready } }
    },
    cachedQuota: async () => ({ ok: true, value: ready }),
    quota: async () => ({ ok: true, value: ready }),
    refreshQuota: async () => ({ ok: true, value: ready }),
  }
  const card = await render(await mountCard(api))
  assert.match(card.text(), /remaining 77%/)
  await act(async () => { t.mock.timers.tick(5000) })
  assert.equal(statusCalls, 2)
  // A refresh completes while the stale status poll is still in flight.
  await act(async () => { t.mock.timers.tick(100) })
  await card.click(card.buttons().find((button) => button.textContent === 'refresh'))
  await act(async () => {
    pendingStatus.resolve({ ok: true, value: { ...base, quota: { state: 'limited' } } })
  })
  assert.match(card.text(), /remaining 77%/)
  assert.doesNotMatch(card.text(), /quotaLimited/)
  await card.update(null)
})

test('a stale guard poll cannot revert a newer saved guard setting', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const pendingStatus = Promise.withResolvers()
  const enabledGuard = {
    enabled: true, fiveHourThreshold: 0, sevenDayThreshold: 0,
    paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {},
  }
  const current = status({ guard: enabledGuard })
  let statusCalls = 0
  const api = apiReturning(current)
  api.status = async () => {
    statusCalls += 1
    if (statusCalls === 2) return pendingStatus.promise
    return { ok: true, value: { ...current } }
  }
  api.setGuard = async (payload) => {
    const next = JSON.parse(payload)
    return { ok: true, value: status({ guard: {
      ...next, paused: false, reasons: [], pausedAt: null, resumeAt: null, waiting: 0, waitingBySession: {},
    } }) }
  }
  const card = await render(await mountCard(api))
  const toggle = () => card.container.querySelector('button[role=switch][aria-label="guardEnable"]')
  assert.equal(toggle().getAttribute('aria-checked'), 'true')
  await act(async () => { t.mock.timers.tick(5000) })
  assert.equal(statusCalls, 2)
  await card.click(toggle())
  await act(async () => { await Promise.resolve() })
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  await act(async () => {
    pendingStatus.resolve({ ok: true, value: { ...current } })
  })
  assert.equal(toggle().getAttribute('aria-checked'), 'false')
  await card.update(null)
})

test('a failed guard save reverts the switch and shows the error', async () => {
  const api = apiReturning(status())
  api.setGuard = async () => ({ ok: false, error: { message: 'save failed' } })
  const view = await render(await mountCard(api))
  const toggle = view.container.querySelector('button[role=switch][aria-label="guardEnable"]')
  await view.click(toggle)
  assert.match(view.text(), /save failed/)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  await view.update(null)
})

test('an explicit refresh during a background refresh is queued', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now })
  const pending = Promise.withResolvers()
  let automatic = 0
  let forced = 0
  const ready = (remaining, checkedAt) => ({ state: 'ready', checkedAt, windows: [
    { kind: 'primary', remaining, durationSeconds: 18000, resetsAt: null },
  ] })
  const api = {
    ...apiReturning(status({ signedIn: true })),
    cachedQuota: async () => ({ ok: true, value: ready(55, now - 6 * 60_000) }),
    quota: async () => { automatic += 1; return pending.promise },
    refreshQuota: async () => { forced += 1; return { ok: true, value: ready(88, Date.now()) } },
  }
  const card = await render(await mountCard(api))
  assert.match(card.text(), /remaining 55%/)
  await act(async () => { t.mock.timers.tick(600) })
  assert.equal(automatic, 1)
  await card.click(card.buttons().find((button) => button.textContent === 'refresh'))
  assert.equal(forced, 0)
  await act(async () => {
    pending.resolve({ ok: true, value: ready(61, Date.now()) })
  })
  await act(async () => { await Promise.resolve() })
  await act(async () => { await Promise.resolve() })
  assert.equal(forced, 1)
  assert.match(card.text(), /remaining 88%/)
  await card.update(null)
})

test('an invalid guard threshold resets when the field loses focus', async () => {
  const view = await render(await mountCard(apiReturning(status())))
  const fiveHour = view.container.querySelector('input[aria-label="guardFiveHour"]')
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  }
  await act(async () => { setValue(fiveHour, '101') })
  assert.match(view.text(), /guardInvalid/)
  await act(async () => {
    fiveHour.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
  })
  assert.equal(fiveHour.value, '0')
  assert.doesNotMatch(view.text(), /guardInvalid/)
  await view.update(null)
})

/** A populated reset-radar reply for card and toast tests. */
function populatedResetRadar(signature = 'sig-new') {
  const now = Date.now()
  const history = Array.from({ length: 10 }, (_, index) => ({
    id: `event-${String(index)}`,
    kind: index === 2 ? 'banked' : 'regular',
    announcedAt: now - index * 86_400_000,
    text: `Reset record ${String(index)}`,
    translation: index === 0 ? '最新一次重置' : null,
    sourceUrl: `https://x.com/thsottiaux/status/${String(index)}`,
    author: 'thsottiaux',
  }))
  const scheduled = {
    id: 's1', source: 'tibo', kind: 'scheduled', announcedAt: now - 3_600_000,
    scheduledFor: now + 12 * 3_600_000, windowStart: null, windowEnd: now + 12 * 3_600_000,
    endExclusive: false, expiresAt: null, confidence: 'low', probability: null,
    text: 'We will reset again tomorrow', translation: '我们明天会再次重置',
    sourceUrl: 'https://x.com/thsottiaux/status/s1', reason: null,
  }
  const expected = {
    id: 's1', source: 'airesetalert', kind: 'expected', announcedAt: now - 3_500_000,
    scheduledFor: now + 12 * 3_600_000, windowStart: null, windowEnd: null,
    endExclusive: false, expiresAt: null, confidence: null, probability: null,
    text: 'We will reset again tomorrow', translation: null,
    sourceUrl: 'https://x.com/thsottiaux/status/s1', reason: null,
  }
  return resetRadar({
    enabled: true,
    fetchedAt: now,
    lastReset: history[0],
    history,
    predictions: [scheduled, expected],
    forecastSignature: signature,
    stats: { total: 82, sampleSize: 9, avgIntervalDays: 4.6, medianIntervalDays: 2.1, lastResetAt: history[0].announcedAt, daysSinceLast: 0 },
    sources: [
      { id: 'tibo', name: 'TIBO', url: 'https://tibo.cc/', ok: true, stale: false, fetchedAt: now, eventCount: 10, latestAt: history[0].announcedAt, problem: null },
      { id: 'codex-resets', name: 'Codex Resets', url: 'https://codex-resets.com/', ok: true, stale: true, fetchedAt: now, eventCount: 10, latestAt: history[0].announcedAt, problem: null },
      { id: 'airesetalert', name: 'AI Reset Alert', url: 'https://airesetalert.com/en/', ok: false, stale: false, fetchedAt: null, eventCount: null, latestAt: null, problem: 'HTTP 503' },
    ],
  })
}

test('reset forecast card shows forecasts, history, sources and expands the history', async () => {
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetNotify')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: populatedResetRadar() }),
  }
  const view = await render(await mountCard(api))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  const text = view.text()
  assert.match(text, /resetTitle/)
  assert.match(text, /resetPredictionTitle/)
  assert.match(text, /resetReferenceDeadline/)
  assert.match(text, /我们明天会再次重置/)
  assert.match(text, /resetKindScheduled/)
  assert.match(text, /resetOtherForecasts/)
  assert.match(text, /resetKindExpected/)
  assert.match(text, /resetHistoryTitle/)
  assert.match(text, /82 resetHistoryTotal/)
  assert.match(text, /4.6/)
  assert.match(text, /TIBO/)
  assert.match(text, /AI Reset Alert/)
  assert.match(text, /HTTP 503/)
  assert.match(text, /resetKindRegular/)
  assert.match(text, /resetKindBanked/)
  // Source-state semantics: stale is warning, failure is error.
  assert.equal(view.container.querySelectorAll('[data-state="warning"]').length, 1)
  assert.equal(view.container.querySelectorAll('[data-state="error"]').length, 1)
  // History is a compact table: no per-record detail text in the card.
  assert.doesNotMatch(text, /最新一次重置/)
  assert.doesNotMatch(text, /Reset record/)
  const rows = () => view.container.querySelectorAll('tbody tr').length
  assert.equal(rows(), 8)
  const firstCells = view.container.querySelector('tbody tr').querySelectorAll('td')
  assert.equal(firstCells.length, 3)
  // Date only: YYYY-MM-DD, no clock time in the history table.
  assert.match(firstCells[0].textContent.trim(), /^\d{4}-\d{2}-\d{2}$/)
  assert.doesNotMatch(firstCells[0].textContent, /:/)
  assert.equal(firstCells[1].textContent.trim(), 'resetKindRegular')
  assert.equal(firstCells[2].querySelector('a').getAttribute('href'), 'https://x.com/thsottiaux/status/0')
  const more = view.buttons().find((button) => button.textContent === 'resetShowMore')
  assert.equal(more.getAttribute('aria-expanded'), 'false')
  await view.click(more)
  assert.equal(rows(), 10)
  assert.equal(view.buttons().find((button) => button.textContent === 'resetShowLess').getAttribute('aria-expanded'), 'true')
  await view.click(view.buttons().find((button) => button.textContent === 'resetShowLess'))
  assert.equal(rows(), 8)

  const toggle = view.container.querySelector('button[role=switch][aria-label="resetToggleTitle"]')
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  await view.click(toggle)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(dom.window.localStorage.getItem('dsh-codex-oauth.resetNotify'), '0')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetNotify')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  await view.update(null)
})

test('an explicit reset refresh calls the forced host method', async () => {
  let automatic = 0
  let forced = 0
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => { automatic += 1; return { ok: true, value: resetRadar({ enabled: true }) } },
    refreshResetRadar: async () => { forced += 1; return { ok: true, value: populatedResetRadar() } },
  }
  const view = await render(await mountCard(api))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(automatic, 1)
  await view.click(view.buttons().find((button) => button.textContent === 'resetRefresh'))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(forced, 1)
  assert.match(view.text(), /我们明天会再次重置/)
  await view.update(null)
})

test('a cache-first reset snapshot re-reads soon after a background refresh', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'], now: Date.now() })
  const flush = async () => {
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)) })
  }
  let reads = 0
  const base = populatedResetRadar()
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => {
      reads += 1
      if (reads === 1) return { ok: true, value: { ...base, refreshing: true } }
      return { ok: true, value: base }
    },
  }
  const view = await render(await mountCard(api))
  await flush()
  assert.equal(reads, 1)
  await act(async () => { t.mock.timers.tick(1500) })
  await flush()
  assert.equal(reads, 2)
  // After the background snapshot lands, the regular 30-second poll resumes.
  await act(async () => { t.mock.timers.tick(29_000) })
  await flush()
  assert.equal(reads, 2)
  await act(async () => { t.mock.timers.tick(1_000) })
  await flush()
  assert.equal(reads, 3)
  await view.update(null)
})

test('the reset radar is off by default and its switch persists through the host', async () => {
  const calls = []
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: resetRadar() }),
    setResetEnabled: async (payload) => {
      calls.push(payload)
      const enabled = JSON.parse(payload).enabled === true
      return { ok: true, value: enabled ? populatedResetRadar('sig-enabled') : resetRadar() }
    },
  }
  const view = await render(await mountCard(api))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.match(view.text(), /resetDisabledHint/)
  assert.doesNotMatch(view.text(), /resetHistoryTitle/)
  assert.doesNotMatch(view.text(), /resetToggleTitle/)
  const switchFor = () => view.container.querySelector('button[role=switch][aria-label="resetEnable"]')
  assert.equal(switchFor().getAttribute('aria-checked'), 'false')
  await view.click(switchFor())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(calls, ['{"enabled":true}'])
  assert.equal(switchFor().getAttribute('aria-checked'), 'true')
  assert.match(view.text(), /resetHistoryTitle/)
  assert.match(view.text(), /resetToggleTitle/)
  // Compact table rows still carry no history detail text.
  assert.doesNotMatch(view.text(), /最新一次重置/)
  assert.doesNotMatch(view.text(), /Reset record/)
  await view.click(switchFor())
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.deepEqual(calls, ['{"enabled":true}', '{"enabled":false}'])
  assert.equal(switchFor().getAttribute('aria-checked'), 'false')
  assert.doesNotMatch(view.text(), /resetHistoryTitle/)
  await view.update(null)
})

test('a failed initial reset read shows an error with a retry control and recovers', async () => {
  let reads = 0
  const respond = async () => {
    reads += 1
    if (reads === 1) throw new Error('boom')
    return { ok: true, value: resetRadar() }
  }
  const api = {
    ...apiReturning(status()),
    resetRadar: respond,
    refreshResetRadar: respond,
  }
  const view = await render(await mountCard(api))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.match(view.text(), /resetUnavailable/)
  assert.match(view.text(), /boom/)
  const resetSection = view.container.querySelector('section[aria-label="resetTitle"]')
  const retry = [...resetSection.querySelectorAll('button')].find((button) => button.textContent === 'retry')
  assert.notEqual(retry, undefined)
  await view.click(retry)
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.equal(reads, 2)
  assert.doesNotMatch(view.text(), /resetUnavailable/)
  assert.match(view.text(), /resetDisabledHint/)
  await view.update(null)
})

test('disabling forecast alerts clears a currently visible notice', async () => {
  dom.window.localStorage.setItem('dsh-codex-oauth.resetNotify', '1')
  dom.window.localStorage.setItem('dsh-codex-oauth.resetForecastSeen', 'sig-old')
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: populatedResetRadar('sig-new') }),
  }
  // Both slot entries come from one apply(), so they share the same reset store.
  const slots = await mountSlots(api)
  const overlayEntry = slots.find(({ options }) => options.name === 'shell.overlay')
  const cardEntry = slots.find(({ options }) => options.name === 'settings.section')
  const toastView = await render(overlayEntry.component({}))
  const cardView = await render(cardEntry.component({}))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  assert.match(toastView.text(), /resetToastPrefix/)
  const toggle = cardView.container.querySelector('button[role=switch][aria-label="resetToggleTitle"]')
  assert.notEqual(toggle, null)
  await cardView.click(toggle)
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(toastView.text(), '')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetNotify')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  await toastView.update(null)
  await cardView.update(null)
})

async function overlayToast(api) {
  const slots = await mountSlots(api)
  const entry = slots.find(({ options }) => options.name === 'shell.overlay')
  assert.equal(entry.options.id, 'codex-oauth-reset-toast')
  const view = await render(entry.component({}))
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  return view
}

test('the overlay toast announces a changed forecast signature after a baseline exists', async () => {
  dom.window.localStorage.setItem('dsh-codex-oauth.resetNotify', '1')
  dom.window.localStorage.setItem('dsh-codex-oauth.resetForecastSeen', 'sig-old')
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: populatedResetRadar('sig-new') }),
  }
  const view = await overlayToast(api)
  assert.match(view.text(), /resetToastPrefix/)
  assert.match(view.text(), /resetReferenceDeadline/)
  assert.equal(dom.window.localStorage.getItem('dsh-codex-oauth.resetForecastSeen'), 'sig-new')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetNotify')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  await view.update(null)
})

test('the first radar read only sets a baseline and a disabled alert stays silent', async () => {
  dom.window.localStorage.setItem('dsh-codex-oauth.resetNotify', '1')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  const api = {
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: populatedResetRadar('sig-first') }),
  }
  let view = await overlayToast(api)
  assert.equal(view.text(), '')
  assert.equal(dom.window.localStorage.getItem('dsh-codex-oauth.resetForecastSeen'), 'sig-first')
  await view.update(null)

  dom.window.localStorage.setItem('dsh-codex-oauth.resetNotify', '0')
  dom.window.localStorage.setItem('dsh-codex-oauth.resetForecastSeen', 'sig-old')
  view = await overlayToast({
    ...apiReturning(status()),
    resetRadar: async () => ({ ok: true, value: populatedResetRadar('sig-next') }),
  })
  assert.equal(view.text(), '')
  assert.equal(dom.window.localStorage.getItem('dsh-codex-oauth.resetForecastSeen'), 'sig-next')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetNotify')
  dom.window.localStorage.removeItem('dsh-codex-oauth.resetForecastSeen')
  await view.update(null)
})
