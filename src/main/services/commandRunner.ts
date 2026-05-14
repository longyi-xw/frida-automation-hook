import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LogLevel } from '@shared/types'
import type { LogBus } from './logBus'

export interface CommandResult {
  ok: boolean
  code: number | null
  stdout: string
  stderr: string
}

interface RunOptions {
  scope: string
  timeoutMs?: number
  logOutput?: boolean
  successLog?: string
  errorLog?: string
  env?: NodeJS.ProcessEnv
}

interface StreamOptions extends RunOptions {
  onExit?: (result: CommandResult) => void
}

const home = os.homedir()
const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
const extraPathParts = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  path.join(home, '.android-sdk-macosx/platform-tools'),
  path.join(home, 'Library/Python/3.9/bin'),
  path.join(home, '.local/bin'),
  // Windows: where installAdbWindows() places platform-tools
  path.join(localAppData, 'FridaHookGUI', 'platform-tools')
]

function buildEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? ''
  const mergedPath = [...extraPathParts, currentPath]
    .filter((part) => part && (part.includes(path.delimiter) || existsSync(part)))
    .join(path.delimiter)

  return {
    ...process.env,
    PATH: mergedPath,
    ...extra
  }
}

function splitLines(chunk: Buffer, previous: string): { lines: string[]; rest: string } {
  const content = `${previous}${chunk.toString('utf8')}`
  const parts = content.split(/\r?\n/)
  return {
    lines: parts.slice(0, -1),
    rest: parts.at(-1) ?? ''
  }
}

export class CommandRunner {
  constructor(private readonly logs: LogBus) {}

  capture(command: string, args: string[], options: RunOptions): Promise<CommandResult> {
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        env: buildEnv(options.env),
        windowsHide: true
      })

      const logOutput = options.logOutput ?? true
      let stdout = ''
      let stderr = ''
      let stdoutRest = ''
      let stderrRest = ''
      let finished = false

      const timeout = options.timeoutMs
        ? setTimeout(() => {
            if (!finished) {
              child.kill()
              this.logs.append('WARN', options.scope, `${command} timed out after ${options.timeoutMs}ms`)
            }
          }, options.timeoutMs)
        : undefined

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
        if (!logOutput) return
        const parsed = splitLines(chunk, stdoutRest)
        stdoutRest = parsed.rest
        parsed.lines.forEach((line) => this.pipeLine(options.scope, line, 'INFO'))
      })

      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (!logOutput) return
        const parsed = splitLines(chunk, stderrRest)
        stderrRest = parsed.rest
        parsed.lines.forEach((line) => this.pipeLine(options.scope, line, 'ERROR'))
      })

      child.on('error', (error) => {
        finished = true
        if (timeout) clearTimeout(timeout)
        const message = options.errorLog ?? `${command} failed: ${error.message}`
        this.logs.append('ERROR', options.scope, message)
        resolve({ ok: false, code: null, stdout, stderr: `${stderr}${error.message}` })
      })

      child.on('close', (code) => {
        finished = true
        if (timeout) clearTimeout(timeout)
        if (logOutput && stdoutRest.trim()) this.pipeLine(options.scope, stdoutRest, 'INFO')
        if (logOutput && stderrRest.trim()) this.pipeLine(options.scope, stderrRest, 'ERROR')

        const ok = code === 0
        if (ok && options.successLog) {
          this.logs.append('OK', options.scope, options.successLog)
        }
        if (!ok && options.errorLog) {
          this.logs.append('ERROR', options.scope, options.errorLog)
        }
        resolve({ ok, code, stdout, stderr })
      })
    })
  }

  stream(command: string, args: string[], options: StreamOptions): ChildProcessWithoutNullStreams {
    const child = spawn(command, args, {
      env: buildEnv(options.env),
      windowsHide: true
    })

    const logOutput = options.logOutput ?? true
    let stdout = ''
    let stderr = ''
    let stdoutRest = ''
    let stderrRest = ''

    this.logs.append('INFO', options.scope, `${command} ${args.join(' ')}`)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (!logOutput) return
      const parsed = splitLines(chunk, stdoutRest)
      stdoutRest = parsed.rest
      parsed.lines.forEach((line) => this.pipeLine(options.scope, line, 'INFO'))
    })

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (!logOutput) return
      const parsed = splitLines(chunk, stderrRest)
      stderrRest = parsed.rest
      parsed.lines.forEach((line) => this.pipeLine(options.scope, line, 'ERROR'))
    })

    child.on('error', (error) => {
      this.logs.append('ERROR', options.scope, `${command} failed: ${error.message}`)
      options.onExit?.({ ok: false, code: null, stdout, stderr: `${stderr}${error.message}` })
    })

    child.on('close', (code) => {
      if (logOutput && stdoutRest.trim()) this.pipeLine(options.scope, stdoutRest, 'INFO')
      if (logOutput && stderrRest.trim()) this.pipeLine(options.scope, stderrRest, 'ERROR')
      options.onExit?.({ ok: code === 0, code, stdout, stderr })
    })

    return child
  }

  private pipeLine(scope: string, line: string, fallback: LogLevel): void {
    const trimmed = line.trim()
    if (!trimmed) return
    if (/success|started|running|ok/i.test(trimmed)) {
      this.logs.append('OK', scope, trimmed)
      return
    }
    if (/warn|timeout|missing|unauthorized/i.test(trimmed)) {
      this.logs.append('WARN', scope, trimmed)
      return
    }
    this.logs.append(fallback, scope, trimmed)
  }
}
