/**
 * Cross-platform executable discovery, Windows .cmd shim unwrapping,
 * NDJSON streaming, and process-tree cleanup.
 *
 * @module dsh-plugin-cli-agents/exec
 */
import { spawn, spawnSync } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'

const IS_WIN = process.platform === 'win32'

function isRunnableFile(filePath) {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    if (!IS_WIN) {
      accessSync(filePath, fsConstants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

/**
 * Return standard Unix user/Homebrew/runtime bin directories as fallback when
 * GUI-launched DSH on macOS/Linux inherits a minimal PATH.
 */
function extraUnixSearchDirs(env) {
  if (IS_WIN) return []
  const home = homedir()
  const dirs = [
    ...[env.NVM_BIN, env.PNPM_HOME].filter(dir => dir && isAbsolute(dir)),
    dirname(process.execPath),
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.kimi-code', 'bin'),
    join(home, '.minimax-code', 'bin'),
    join(home, '.pi', 'agent', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.nvm', 'current', 'bin'),
    join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    join(home, '.local', 'share', 'mise', 'shims'),
    join(home, '.pnpm'),
    join(home, '.cargo', 'bin'),
    ...(env.HOMEBREW_PREFIX && isAbsolute(env.HOMEBREW_PREFIX) ? [join(env.HOMEBREW_PREFIX, 'bin')] : []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  if (process.platform === 'darwin') {
    dirs.push(join(home, 'Library', 'pnpm'), join(home, 'Library', 'pnpm', 'bin'),
      join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'))
  } else {
    dirs.push(join(home, '.local', 'share', 'pnpm'))
  }
  return dirs
}

function commandSearchDirs(env) {
  const path = env.PATH ?? env.Path ?? (IS_WIN ? '' : '/usr/bin:/bin')
  return [...new Set([...path.split(delimiter), ...extraUnixSearchDirs(env)].filter(Boolean))]
}

// An absolute path to npm or a CLI is insufficient for a #!/usr/bin/env node
// launcher. Give only child processes the same fallback PATH as discovery.
export function spawnCli(command, args, options = {}) {
  if (IS_WIN) return spawn(command, args, options)
  const env = options.env ?? process.env
  const PATH = commandSearchDirs(env).join(delimiter)
  return spawn(command, args, { ...options, env: { ...env, PATH } })
}

/**
 * Inspect a Windows npm/node `.cmd` shim (like `codex.cmd` or `pi.cmd`) and
 * unwrap it to `{ command: nodeExe, prefixArgs: [scriptPath] }` so we can spawn
 * with `shell: false` (avoiding cmd.exe quoting/escaping and 8191-char limits).
 *
 * @param {string} cmdPath
 * @returns {{ command: string, prefixArgs: string[], shell: boolean } | null}
 */
export function unwrapWindowsCmdShim(cmdPath) {
  let text
  try {
    text = readFileSync(cmdPath, 'utf8')
  } catch {
    return null
  }
  const baseDir = dirname(cmdPath)

  // npm can also expose a native executable directly (e.g. OpenCode).
  const binary = /^\s*"%dp0%\\(node_modules\\[^"\r\n]+[.]exe)"\s+%\*\s*$/im.exec(text)
  if (binary) {
    const exe = resolve(baseDir, binary[1])
    if (isRunnableFile(exe)) return { command: exe, prefixArgs: [], shell: false }
  }

  // Pattern 1: npm shim — "%_prog%"  "%dp0%\node_modules\...\bin.js" %*
  const npmMatch = /"%_prog%"\s+"%dp0%\\([^"]+)"\s+%\*/i.exec(text)
  if (npmMatch) {
    const scriptPath = resolve(baseDir, npmMatch[1])
    if (existsSync(scriptPath)) {
      const siblingNode = join(baseDir, 'node.exe')
      const nodeExe = existsSync(siblingNode) ? siblingNode : process.execPath
      return { command: nodeExe, prefixArgs: [scriptPath], shell: false }
    }
  }

  // Pattern 2: pi-style shim — "%node%" "%~dp0pi-launcher.js" %*
  const dp0Match = /"%node%"\s+"%~dp0([^"]+)"\s+%\*/i.exec(text)
  if (dp0Match) {
    const scriptPath = resolve(baseDir, dp0Match[1])
    if (existsSync(scriptPath)) {
      return { command: process.execPath, prefixArgs: [scriptPath], shell: false }
    }
  }

  // Pattern 3: generic node "%~dp0\something.js" %*
  const genericNodeMatch = /(?:node|node\.exe)"?\s+"%~dp0\\?([^"]+\.(?:m?js|cjs))"\s+%\*/i.exec(text)
  if (genericNodeMatch) {
    const scriptPath = resolve(baseDir, genericNodeMatch[1])
    if (existsSync(scriptPath)) {
      return { command: process.execPath, prefixArgs: [scriptPath], shell: false }
    }
  }

  return null
}

/**
 * Locate a command on PATH (preferring `.exe`, then `.cmd`/`.bat` on Windows;
 * explicitly ignoring `.ps1` shims which fail under restricted execution policies).
 *
 * @param {string} command
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function findExecutable(command, env = process.env) {
  if (!command || typeof command !== 'string') return null
  const trimmed = command.trim()
  if (!trimmed) return null

  const winExts = ['.exe', '.cmd', '.bat', '.com']

  if (isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    if (isRunnableFile(trimmed) && (!IS_WIN || extname(trimmed).toLowerCase() !== '.ps1')) {
      return trimmed
    }
    if (IS_WIN && !extname(trimmed)) {
      for (const ext of winExts) {
        const candidate = `${trimmed}${ext}`
        if (isRunnableFile(candidate)) return candidate
      }
    }
    return null
  }

  const dirs = commandSearchDirs(env)
  const hasExt = extname(trimmed).length > 0

  for (const dir of dirs) {
    if (IS_WIN) {
      if (hasExt) {
        if (extname(trimmed).toLowerCase() === '.ps1') continue
        const candidate = join(dir, trimmed)
        if (isRunnableFile(candidate)) return candidate
      } else {
        for (const ext of winExts) {
          const candidate = join(dir, `${trimmed}${ext}`)
          if (isRunnableFile(candidate)) return candidate
        }
      }
    } else {
      const candidate = join(dir, trimmed)
      if (isRunnableFile(candidate)) return candidate
    }
  }

  return null
}

/**
 * Resolve how to spawn a CLI executable cleanly without PowerShell or shell quoting issues.
 *
 * @param {string} command
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ executable: string, command: string, prefixArgs: string[], shell: boolean } | null}
 */
export function resolveSpawnTarget(command, env = process.env) {
  const found = findExecutable(command, env)
  if (!found) return null

  if (IS_WIN) {
    const ext = extname(found).toLowerCase()
    if (ext === '.cmd' || ext === '.bat') {
      const unwrapped = unwrapWindowsCmdShim(found)
      if (unwrapped) {
        return { executable: found, ...unwrapped }
      }
      return { executable: found, command: found, prefixArgs: [], shell: true }
    }
  }

  return { executable: found, command: found, prefixArgs: [], shell: false }
}

/**
 * Terminate a child process and its descendants cleanly.
 *
 * @param {import('node:child_process').ChildProcess} child
 */
export function killProcessTree(child) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.killed) return
  try {
    if (IS_WIN) {
      const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      })
      if (res.error || res.status !== 0) {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
      setTimeout(() => {
        if (child.exitCode === null) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            try { child.kill('SIGKILL') } catch { /* already exited */ }
          }
        }
      }, 2000).unref()
    }
  } catch {
    try { child.kill('SIGKILL') } catch { /* ignore */ }
  }
}

/**
 * Run a short discovery command (e.g. `agy models`, `pi --list-models`) and return stdout.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs?: number, env?: NodeJS.ProcessEnv, cwd?: string }} [options]
 * @returns {Promise<string | null>}
 */
export function runQuickCommand(command, args, options = {}) {
  const { timeoutMs = 5000, env = process.env, cwd } = options
  const target = resolveSpawnTarget(command, env)
  if (!target) return Promise.resolve(null)

  return new Promise((resolvePromise) => {
    let stdout = ''
    let settled = false
    const child = spawnCli(target.command, [...target.prefixArgs, ...args], {
      cwd,
      env,
      shell: target.shell,
      detached: !IS_WIN,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })

    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise(value)
    }

    const timer = setTimeout(() => {
      killProcessTree(child)
      finish(null)
    }, timeoutMs)
    timer.unref()

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 512 * 1024) stdout += chunk
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      finish(code === 0 ? stdout : null)
    })
  })
}

/**
 * Spawn a CLI process and stream newline-delimited JSON objects from stdout.
 * Non-JSON lines are delivered to `onNonJsonLine` rather than throwing.
 *
 * @param {{
 *   command: string,
 *   args: string[],
 *   cwd: string,
 *   env?: NodeJS.ProcessEnv,
 *   stdinText?: string,
 *   signal?: AbortSignal,
 *   onJson: (obj: any) => void,
 *   onNonJsonLine?: (line: string) => void,
 *   onStderr?: (chunk: string) => void,
 * }} options
 * @returns {Promise<{ exitCode: number | null, signal: NodeJS.Signals | null, stderr: string }>}
 */
export function runJsonLinesProcess(options) {
  const {
    command,
    args,
    cwd,
    env = process.env,
    stdinText,
    signal,
    onJson,
    onNonJsonLine,
    onStderr,
  } = options

  const target = resolveSpawnTarget(command, env)
  if (!target) {
    return Promise.reject(new Error(`Executable "${command}" not found in PATH`))
  }

  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }

    const child = spawnCli(target.command, [...target.prefixArgs, ...args], {
      cwd,
      env,
      shell: target.shell,
      detached: !IS_WIN,
      stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let stdoutBuffer = ''
    let stderrText = ''
    let settled = false

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }

    const onAbort = () => {
      killProcessTree(child)
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const processLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, '')
      if (!line.trim()) return
      try {
        const parsed = JSON.parse(line)
        if (parsed && typeof parsed === 'object') {
          onJson(parsed)
          return
        }
      } catch {
        // Fall through to non-JSON handler
      }
      onNonJsonLine?.(line)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdoutBuffer += chunk
      let newlineIdx
      while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx)
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1)
        processLine(line)
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 32 * 1024) stderrText += chunk
      onStderr?.(chunk)
    })

    if (stdinText !== undefined && child.stdin) {
      child.stdin.on('error', () => { /* ignore EPIPE if child exits early */ })
      child.stdin.end(stdinText, 'utf8')
    }

    child.on('error', (error) => {
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(error)
    })

    child.on('close', (exitCode, exitSignal) => {
      if (stdoutBuffer.trim()) {
        processLine(stdoutBuffer)
        stdoutBuffer = ''
      }
      if (settled) return
      settled = true
      cleanup()
      if (signal?.aborted) {
        rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        return
      }
      resolvePromise({ exitCode, signal: exitSignal, stderr: stderrText })
    })
  })
}
