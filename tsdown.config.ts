/**
 * Browser bundle for dsh-codex-oauth, built the way the harness builds its own
 * client packages: a closure-factory artifact that calls
 * `window.__ModuleLoader__.load({ id, factory })` and resolves its externals
 * through the injected `require` (the page's module table).
 *
 * The two things this file exists to get right:
 *
 * 1. ONLY platform seed words stay external. The page's seed table on this
 *    0.4.0-rc.1 runtime includes react, react/jsx-runtime, react-dom,
 *    react-dom/client, @deepseek-ai/cordis, @deepseek-ai/dsh-client-store,
 *    @deepseek-ai/dsh-client-ui-slots, @deepseek-ai/dsh-client-ui-slots/client,
 *    @deepseek-ai/dsh-client-ui-primitives/client,
 *    @deepseek-ai/dsh-client-ui-dockkit and @tanstack/react-virtual. A
 *    `require()` the table cannot answer is an unconditional runtime throw,
 *    so anything else is inlined by `deps.alwaysBundle` rather than left as
 *    an import. `CLIENT_EXTERNALS` lists only the seed words this bundle uses;
 *    `scripts/preflight.mjs` checks every emitted `require()` against the full
 *    seed table.
 *
 * 2. CSS Modules compile in the bundle. Importing `x.module.css` yields the
 *    hashed class map, and the stylesheet text installs one
 *    `<style data-plugin>` tag at factory execution — which the loader removes
 *    again when the plugin unloads.
 *
 * `scripts/preflight.mjs` asserts the emitted client/client.js carries the
 * exact `window.__ModuleLoader__.load({ id: "dsh-codex-oauth"` banner.
 */
import { readFile } from 'node:fs/promises'
import { basename, dirname, relative, resolve as resolvePath, sep as pathSep } from 'node:path'
import { defineConfig } from 'tsdown'
import { transform } from 'lightningcss'

const id = 'dsh-codex-oauth'

/** Subset of the page's platform seed table that this bundle requires. */
const CLIENT_EXTERNALS = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@deepseek-ai/dsh-client-ui-primitives/client',
]

/**
 * Virtual-id wrapper keeping module CSS away from tsdown's own css pipeline.
 * The suffix matters: tsdown's guard matches ids ending in `.css`, so the
 * virtual id must not.
 */
const CSS_VIRTUAL_PREFIX = '\0codex-css:'
const CSS_VIRTUAL_SUFFIX = '.mjs'

export default defineConfig({
  entry: { client: 'src/client/index.ts' },
  // package.json exports "./client" points at client/client.js, so the bundle
  // lands there directly.
  outDir: 'client',
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  // Host types ship from lib/types (tsc); dts here would wrap the
  // banner/footer into a .d.cts and break parsing.
  dts: false,
  // No sourcemap: the bundle is committed (an install may block build scripts)
  // and a single-line map makes every front-end change a whole-file conflict.
  sourcemap: false,
  clean: false,
  deps: {
    neverBundle: CLIENT_EXTERNALS,
    alwaysBundle: (source: string) => (CLIENT_EXTERNALS.includes(source) ? undefined : true),
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  plugins: [{
    name: 'codex-css-modules-inline',
    resolveId(source: string, importer: string | undefined) {
      if (!source.endsWith('.module.css')) return null
      const abs = importer !== undefined ? resolvePath(dirname(importer), source) : source
      // The virtual id is REPO-RELATIVE, not absolute, and that is load-bearing
      // twice over. Rolldown writes the id into a `//#region` comment in the
      // emitted bundle, so an absolute path would ship the builder's home
      // directory to every user and make the committed artifact differ per
      // machine. It is resolved back against the build's working directory in
      // `load` below.
      return CSS_VIRTUAL_PREFIX + relative(process.cwd(), abs).split(pathSep).join('/') + CSS_VIRTUAL_SUFFIX
    },
    async load(this: { addWatchFile(file: string): void }, virtualId: string) {
      if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
      const fileId = resolvePath(process.cwd(), virtualId.slice(CSS_VIRTUAL_PREFIX.length, -CSS_VIRTUAL_SUFFIX.length))
      // The virtual id otherwise hides the physical stylesheet from the watch graph.
      this.addWatchFile(fileId)
      const source = await readFile(fileId)
      // The filename feeds lightningcss's `[hash]`. Repo-relative with posix
      // separators keeps the class prefix identical on every machine, so a
      // rebuilt bundle is byte-identical and the committed artifact stays
      // reviewable.
      const { code, exports: cssExports } = transform({
        filename: relative(process.cwd(), fileId).split('\\').join('/'),
        code: source,
        cssModules: { pattern: '[hash]_[local]' },
        minify: true,
        // Without explicit targets lightningcss collapses the hand-written
        // `backdrop-filter` + `-webkit-backdrop-filter` pair to the -webkit-
        // form only; targets keep both.
        targets: { chrome: 90 << 16, firefox: 100 << 16, safari: 13 << 16, edge: 90 << 16 },
      })
      const classMap: Record<string, string> = {}
      for (const [local, exp] of Object.entries(cssExports ?? {})) classMap[local] = exp.name
      // A previous build's tag can survive a reload. Update it without duplicating it.
      return [
        `const css = ${JSON.stringify(code.toString())};`,
        `const tagId = ${JSON.stringify(`${id}/${basename(fileId)}`)};`,
        'if (typeof document !== \'undefined\') {',
        '  const existing = document.querySelector(\'style[data-plugin-css=\' + JSON.stringify(tagId) + \']\');',
        '  const tag = existing ?? document.createElement(\'style\');',
        '  if (tag.textContent !== css) tag.textContent = css;',
        '  if (!existing) {',
        `    tag.dataset.plugin = ${JSON.stringify(id)};`,
        '    tag.dataset.pluginCss = tagId;',
        '    document.head.appendChild(tag);',
        '  }',
        '}',
        // Lightning CSS does not guarantee export iteration order across processes.
        `export default ${JSON.stringify(classMap, Object.keys(classMap).sort())};`,
      ].join('\n')
    },
  }],
  outputOptions: {
    entryFileNames: 'client.js',
    banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(id)}, factory: (require) => {`,
    footer: 'return module.exports; } });',
    intro: 'var module = { exports: {} }; var exports = module.exports;',
  },
})
