/**
 * Build a safe Node spawn plan for Windows `.cmd`/`.bat` shims.
 *
 * Node cannot execute a `.cmd` file directly and `shell: true` joins arguments
 * with spaces without quoting, so a TEMP directory or checkout path containing
 * spaces is split into several arguments. On Windows this wraps the whole
 * command in `cmd.exe /d /s /c` and escapes every argument first. Elsewhere it
 * returns the command and arguments untouched.
 *
 * The escaping follows the approach used by cross-spawn (MIT): backslashes
 * before a quote/trailing backslash are doubled for CommandLineToArgvW, then
 * cmd.exe metacharacters are caret-escaped.
 *
 * @param {string} command executable or `.cmd` shim.
 * @param {string[]} args arguments to pass verbatim.
 * @param {Record<string, unknown>} [options] extra spawn options.
 * @returns {{command: string, args: string[], options: Record<string, unknown>}}
 */
const META_CHARS = /([()\][%!^"`<>&|;, *?])/g

function escapeCommand(command) {
  return String(command).replace(META_CHARS, '^$1')
}

function escapeArgument(argument) {
  let value = String(argument)
  value = value.replace(/(\\*)"/g, '$1$1\\"')
  value = value.replace(/(\\*)$/, '$1$1')
  return `"${value}"`.replace(META_CHARS, '^$1')
}

export function cmdInvocation(command, args, options = {}) {
  if (process.platform !== 'win32') return { command, args, options }
  const commandLine = [escapeCommand(command), ...args.map(escapeArgument)].join(' ')
  return {
    command: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${commandLine}"`],
    options: { ...options, windowsVerbatimArguments: true },
  }
}

