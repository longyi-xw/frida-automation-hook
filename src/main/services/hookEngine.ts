import { app, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'
import nodeProcess from 'node:process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type {
  HookScript,
  HookStartRequest,
  HookTask,
  HookTaskStatus,
  InstallOptions
} from '@shared/types'
import { IPC_CHANNELS } from '@shared/types'
import type { BrowserWindow } from 'electron'
import type { CommandRunner } from './commandRunner'
import type { DeviceService } from './deviceService'
import type { LogBus } from './logBus'

const MAX_RECENT_SCRIPTS = 8

export class HookEngine {
  private tasks = new Map<string, HookTask>()
  private processes = new Map<string, ChildProcessWithoutNullStreams>()
  private windows = new Set<BrowserWindow>()
  private autoStartedDevices = new Set<string>()
  private userStopped = new Set<string>()
  private recentCache?: HookScript[]

  constructor(
    private readonly runner: CommandRunner,
    private readonly devices: DeviceService,
    private readonly logs: LogBus
  ) {}

  attach(window: BrowserWindow): void {
    this.windows.add(window)
    window.on('closed', () => this.windows.delete(window))
  }

  registerAutoStart(): void {
    this.devices.onDeviceOnline((device) => {
      void this.handleDeviceOnline(device.id)
    })
  }

  async importScript(): Promise<HookScript | undefined> {
    const result = await dialog.showOpenDialog({
      title: '选择 Hook 脚本',
      properties: ['openFile'],
      filters: [
        {
          name: 'Hook scripts',
          extensions: ['js']
        }
      ]
    })

    if (result.canceled || !result.filePaths[0]) return undefined

    const filePath = result.filePaths[0]
    const script: HookScript = {
      path: filePath,
      name: path.basename(filePath),
      importedAt: new Date().toISOString()
    }
    this.logs.append('OK', 'hook', `imported ${script.name}`)
    this.rememberScript(script)
    return script
  }

  listRecentScripts(): HookScript[] {
    if (!this.recentCache) {
      this.recentCache = this.readRecentFile()
    }
    return this.recentCache.filter((script) => existsSync(script.path))
  }

  removeRecentScript(scriptPath: string): HookScript[] {
    const filtered = this.listRecentScripts().filter((script) => script.path !== scriptPath)
    this.recentCache = filtered
    this.writeRecentFile(filtered)
    return filtered
  }

  pickRecentScript(scriptPath: string): HookScript | undefined {
    const script = this.listRecentScripts().find((entry) => entry.path === scriptPath)
    if (!script) return undefined
    this.rememberScript(script)
    return script
  }

  private rememberScript(script: HookScript): void {
    const list = this.listRecentScripts().filter((entry) => entry.path !== script.path)
    list.unshift({ ...script, importedAt: new Date().toISOString() })
    const trimmed = list.slice(0, MAX_RECENT_SCRIPTS)
    this.recentCache = trimmed
    this.writeRecentFile(trimmed)
  }

  private recentFilePath(): string {
    return path.join(app.getPath('userData'), 'recent-scripts.json')
  }

  private readRecentFile(): HookScript[] {
    try {
      const raw = readFileSync(this.recentFilePath(), 'utf8')
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.filter((entry) => entry && typeof entry.path === 'string')
    } catch {
      /* file missing or invalid — treat as empty */
    }
    return []
  }

  private writeRecentFile(scripts: HookScript[]): void {
    try {
      writeFileSync(this.recentFilePath(), JSON.stringify(scripts, null, 2), 'utf8')
    } catch (error) {
      this.logs.append('WARN', 'hook', `保存最近脚本失败：${(error as Error).message}`)
    }
  }

  private async handleDeviceOnline(deviceId: string): Promise<void> {
    if (this.autoStartedDevices.has(deviceId)) return
    this.autoStartedDevices.add(deviceId)
    setTimeout(() => this.autoStartedDevices.delete(deviceId), 60_000)
    await this.ensureFridaServerRunning(deviceId)
  }

  async ensureFridaServerRunning(deviceId: string): Promise<boolean> {
    const probe = await this.devices.probeFridaServer(deviceId)
    if (!probe.installed) return false
    if (probe.running) {
      this.logs.append(
        'OK',
        'frida',
        `frida-server already running on ${deviceId}${probe.pid ? ` (pid ${probe.pid})` : ''}`
      )
      return true
    }

    this.logs.append('INFO', 'frida', `auto-start frida-server on ${deviceId}`)
    const start = await this.runner.capture(
      'adb',
      [
        '-s',
        deviceId,
        'shell',
        "su -c 'chmod 755 /data/local/tmp/frida-server; nohup /data/local/tmp/frida-server >/dev/null 2>&1 &'"
      ],
      {
        scope: 'frida',
        timeoutMs: 10000,
        successLog: `frida-server started on ${deviceId}`,
        errorLog: '自动启动 frida-server 失败，请检查设备 Root 权限'
      }
    )
    return start.ok
  }

  async start(request: HookStartRequest): Promise<HookTask> {
    if (!existsSync(request.scriptPath)) {
      const task = this.createTask(request, 'failed', '脚本文件不存在')
      this.emitTask(task)
      return task
    }

    const task = this.createTask(request, 'starting')
    this.tasks.set(task.id, task)
    this.emitTask(task)

    // Modern frida-tools (>=14) auto-resumes the spawned process after the
    // script loads, so the legacy --no-pause flag was removed. Passing it now
    // makes the CLI exit with "unrecognized arguments".
    const args =
      request.mode === 'spawn'
        ? ['-D', request.deviceId, '-f', request.packageName, '-l', request.scriptPath]
        : ['-D', request.deviceId, '-n', request.packageName, '-l', request.scriptPath]

    const process = this.runner.stream('frida', args, {
      scope: 'frida',
      onExit: (result) => {
        const current = this.tasks.get(task.id)
        if (!current) return
        const wasUserStopped = this.userStopped.delete(task.id)
        const status: HookTaskStatus = wasUserStopped || result.ok ? 'stopped' : 'failed'
        const updated: HookTask = {
          ...current,
          status,
          endedAt: new Date().toISOString(),
          error:
            wasUserStopped || result.ok
              ? undefined
              : result.stderr || `frida exited with code ${result.code}`
        }
        this.tasks.set(task.id, updated)
        this.processes.delete(task.id)
        this.emitTask(updated)
      }
    })

    this.processes.set(task.id, process)
    const runningTask: HookTask = {
      ...task,
      status: 'running',
      pid: process.pid
    }
    this.tasks.set(task.id, runningTask)
    this.logs.append('OK', 'hook', `${request.mode} ${request.packageName} on ${request.deviceId}`)
    this.emitTask(runningTask)
    return runningTask
  }

  async stop(taskId: string): Promise<HookTask | undefined> {
    const task = this.tasks.get(taskId)
    if (!task) return undefined

    const proc = this.processes.get(taskId)
    if (proc && proc.exitCode === null && !proc.killed) {
      this.userStopped.add(taskId)
      this.logs.append('INFO', 'hook', `stopping task ${taskId} gracefully`)

      // 1) Close stdin first so frida's prompt_toolkit / REPL reader thread
      //    sees EOF and releases the BufferedReader lock. Without this, a
      //    later SIGTERM races with the daemon thread and triggers
      //    "Fatal Python error: _enter_buffered_busy" on shutdown.
      try {
        proc.stdin?.end()
      } catch {
        /* stdin already closed */
      }

      const isWindows = nodeProcess.platform === 'win32'

      // 2) SIGINT after a short delay — Python catches it as KeyboardInterrupt
      //    and frida-tools shuts down cleanly (detaches the script, exits 0).
      const sigintTimer = setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) {
          try {
            proc.kill(isWindows ? undefined : 'SIGINT')
          } catch {
            /* process already gone */
          }
        }
      }, 150)

      // 3) Escalate to SIGTERM if frida didn't honor SIGINT within 2.5s.
      const sigtermTimer = setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) {
          this.logs.append('WARN', 'hook', `task ${taskId} ignored SIGINT, sending SIGTERM`)
          try {
            proc.kill('SIGTERM')
          } catch {
            /* noop */
          }
        }
      }, 2500)

      // 4) Last-resort SIGKILL after another 3s.
      const sigkillTimer = setTimeout(() => {
        if (proc.exitCode === null && !proc.killed) {
          this.logs.append('ERROR', 'hook', `task ${taskId} stuck, forcing SIGKILL`)
          try {
            proc.kill('SIGKILL')
          } catch {
            /* noop */
          }
        }
      }, 5500)

      proc.once('exit', () => {
        clearTimeout(sigintTimer)
        clearTimeout(sigtermTimer)
        clearTimeout(sigkillTimer)
      })
    }

    // Optimistic UI update; the canonical end-state will be re-emitted by
    // onExit once frida actually exits.
    const stopping: HookTask = {
      ...task,
      status: 'stopped',
      endedAt: new Date().toISOString()
    }
    this.tasks.set(taskId, stopping)
    this.logs.append('OK', 'hook', `stop signal sent to task ${taskId}`)
    this.emitTask(stopping)
    return stopping
  }

  async deployFridaServer(options: InstallOptions = {}): Promise<void> {
    const device = options.deviceId
      ? (await this.devices.list(false)).find((item) => item.id === options.deviceId)
      : await this.devices.getFirstOnlineDevice()

    if (!device) {
      this.logs.append('ERROR', 'frida', '没有在线设备，无法部署 frida-server')
      return
    }

    if (!device.rooted) {
      this.logs.append('WARN', 'frida', `设备 ${device.name} 未检测到 Root 权限，frida-server 启动可能失败`)
    }

    const abi = device.abi || (await this.devices.getDeviceAbi(device.id))
    const arch = this.mapAbiToFridaArch(abi)
    if (!arch) {
      this.logs.append('ERROR', 'frida', `暂不支持设备 ABI: ${abi || 'unknown'}`)
      return
    }

    const version = options.fridaVersion || (await this.detectFridaVersion()) || '16.5.6'
    const serverPath = await this.ensureServerBinary(version, arch, options)
    if (!serverPath) return

    await this.runner.capture('adb', ['-s', device.id, 'push', serverPath, '/data/local/tmp/frida-server'], {
      scope: 'frida',
      timeoutMs: 30000,
      successLog: `frida-server ${version} pushed to /data/local/tmp`,
      errorLog: 'frida-server 推送失败，请确认设备已连接且 /data/local/tmp 可写'
    })

    await this.runner.capture(
      'adb',
      [
        '-s',
        device.id,
        'shell',
        "su -c 'chmod 755 /data/local/tmp/frida-server; pkill frida-server >/dev/null 2>&1 || true; nohup /data/local/tmp/frida-server >/dev/null 2>&1 &'"
      ],
      {
        scope: 'frida',
        timeoutMs: 10000,
        successLog: `frida-server ${arch} running on device`,
        errorLog: '启动 frida-server 失败，请确认设备具备 Root 权限'
      }
    )
  }

  private createTask(request: HookStartRequest, status: HookTaskStatus, error?: string): HookTask {
    return {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      mode: request.mode,
      deviceId: request.deviceId,
      packageName: request.packageName,
      scriptPath: request.scriptPath,
      status,
      startedAt: new Date().toISOString(),
      error
    }
  }

  private emitTask(task: HookTask): void {
    for (const window of this.windows) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.hookTaskUpdated, task)
      }
    }
  }

  private mapAbiToFridaArch(abi: string): string | undefined {
    if (abi.includes('arm64')) return 'arm64'
    if (abi.includes('armeabi') || abi === 'arm') return 'arm'
    if (abi.includes('x86_64')) return 'x86_64'
    if (abi.includes('x86')) return 'x86'
    return undefined
  }

  private async detectFridaVersion(): Promise<string | undefined> {
    const result = await this.runner.capture('frida', ['--version'], {
      scope: 'frida',
      timeoutMs: 5000,
      logOutput: false
    })
    return result.ok ? result.stdout.trim() : undefined
  }

  private async ensureServerBinary(
    version: string,
    arch: string,
    options: InstallOptions
  ): Promise<string | undefined> {
    const cacheDir = path.join(app.getPath('userData'), 'frida-server')
    mkdirSync(cacheDir, { recursive: true })
    const baseName = `frida-server-${version}-android-${arch}`
    const binaryPath = path.join(cacheDir, baseName)
    const compressedPath = `${binaryPath}.xz`

    if (existsSync(binaryPath)) {
      this.logs.append('INFO', 'frida', `using cached ${baseName}`)
      return binaryPath
    }

    if (!options.proxyUrl) {
      const reachable = await this.probeGithub()
      if (!reachable) {
        this.logs.append(
          'ERROR',
          'frida',
          'GitHub Releases 连通性测试失败，建议开启全局代理或配置终端代理（梯子）后重试'
        )
        return undefined
      }
    }

    const url = `https://github.com/frida/frida/releases/download/${version}/${baseName}.xz`
    this.logs.append('INFO', 'frida', `downloading ${url}`)

    const env = options.proxyUrl
      ? {
          HTTP_PROXY: options.proxyUrl,
          HTTPS_PROXY: options.proxyUrl,
          http_proxy: options.proxyUrl,
          https_proxy: options.proxyUrl
        }
      : undefined

    const downloaded = await this.runner.capture('curl', ['-L', '--fail', '--connect-timeout', '12', '-o', compressedPath, url], {
      scope: 'frida',
      timeoutMs: 120000,
      env,
      successLog: `downloaded ${baseName}.xz`,
      errorLog: 'GitHub Releases 下载失败，请开启全局代理或配置终端代理后重试'
    })
    if (!downloaded.ok) return undefined

    const unpacked = await this.runner.capture('xz', ['-dkf', compressedPath], {
      scope: 'frida',
      timeoutMs: 30000,
      successLog: `unpacked ${baseName}`,
      errorLog: '解压 frida-server 失败，请确认系统存在 xz 命令'
    })

    return unpacked.ok ? binaryPath : undefined
  }

  private probeGithub(): Promise<boolean> {
    return new Promise((resolve) => {
      const request = httpsRequest(
        'https://api.github.com',
        { method: 'HEAD', timeout: 4500, headers: { 'User-Agent': 'Frida-Hook-GUI' } },
        (response) => {
          response.resume()
          resolve(Boolean(response.statusCode && response.statusCode < 500))
        }
      )
      request.on('timeout', () => {
        request.destroy()
        resolve(false)
      })
      request.on('error', () => resolve(false))
      request.end()
    })
  }
}
