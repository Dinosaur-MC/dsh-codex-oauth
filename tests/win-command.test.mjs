/** Windows `.cmd` invocation must preserve arguments even in spaced/meta paths. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cmdInvocation } from '../scripts/win-command.mjs'

test('Windows .cmd shim keeps spaced and metacharacter arguments intact', { skip: process.platform !== 'win32' }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'win-command-'))
  try {
    const dir = join(temp, 'argument test & (1)')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'capture.mjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n')
    await writeFile(join(dir, 'capture args.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0capture.mjs" %*\r\n`)
    const args = [
      'plain', 'two words', 'a&b', '(x)', 'semi;colon', 'comma,value',
      join(dir, 'file with spaces & (1).txt'), 'C:\\Program Files\\Example',
    ]
    const plan = cmdInvocation(join(dir, 'capture args.cmd'), args, { cwd: dir, encoding: 'utf8' })
    const result = spawnSync(plan.command, plan.args, { encoding: 'utf8', ...plan.options })
    assert.equal(result.error, undefined)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), args)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
