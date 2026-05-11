import { IPC_CHANNELS, type AndroidAppInfo, type DeviceInfo, type WifiConnectRequest } from '@shared/types'
import type { BrowserWindow } from 'electron'
import type { CommandRunner } from './commandRunner'
import type { LogBus } from './logBus'

type DeviceWatcher = (devices: DeviceInfo[]) => void
type DeviceOnlineHandler = (device: DeviceInfo) => void

const ROOT_CACHE_TTL_MS = 30_000

export class DeviceService {
  private watchTimer?: NodeJS.Timeout
  private lastDevices = new Map<string, DeviceInfo>()
  private onlineHandlers = new Set<DeviceOnlineHandler>()
  private rootCache = new Map<string, { rooted: boolean; checkedAt: number }>()

  constructor(
    private readonly runner: CommandRunner,
    private readonly logs: LogBus
  ) {}

  async list(log = true): Promise<DeviceInfo[]> {
    const result = await this.runner.capture('adb', ['devices', '-l'], {
      scope: 'adb',
      timeoutMs: 6000,
      logOutput: log,
      errorLog: 'ADB 不可用，请先在环境页安装或配置 Android platform-tools'
    })

    if (!result.ok) return []

    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('List of devices'))

    const devices: DeviceInfo[] = []

    for (const [index, line] of lines.entries()) {
      const [serial, stateRaw] = line.split(/\s+/)
      const state = this.normalizeState(stateRaw)
      const transport = this.detectTransport(serial)
      const base: DeviceInfo = {
        id: serial,
        name: serial,
        transport,
        state,
        rooted: false,
        selected: index === 0 && state === 'online',
        address: transport === 'wifi' ? serial : undefined,
        message: state === 'unauthorized' ? '等待设备授权' : undefined
      }

      if (state !== 'online') {
        devices.push(base)
        continue
      }

      const [model, version, abi] = await Promise.all([
        this.adb(serial, ['shell', 'getprop', 'ro.product.model']),
        this.adb(serial, ['shell', 'getprop', 'ro.build.version.release']),
        this.adb(serial, ['shell', 'getprop', 'ro.product.cpu.abi'])
      ])

      const rooted = await this.detectRoot(serial)

      devices.push({
        ...base,
        name: model.stdout.trim() || serial,
        model: model.stdout.trim(),
        androidVersion: version.stdout.trim(),
        abi: abi.stdout.trim(),
        rooted
      })
    }

    return devices
  }

  async connectWifi(request: WifiConnectRequest): Promise<DeviceInfo[]> {
    const port = request.port || '5555'
    const endpoint = `${request.ip}:${port}`

    const current = await this.list(false)
    const usbDevice = current.find((device) => device.transport === 'usb' && device.state === 'online')
    if (usbDevice) {
      await this.runner.capture('adb', ['-s', usbDevice.id, 'tcpip', port], {
        scope: 'adb',
        timeoutMs: 8000,
        successLog: `tcpip ${port} on ${usbDevice.id}`,
        errorLog: `adb tcpip ${port} 失败，请确认 USB 设备已授权`
      })
    } else {
      this.logs.append(
        'INFO',
        'adb',
        `未发现 USB 设备，将直接尝试连接 ${endpoint}（请确认目标设备已执行 adb tcpip ${port}）`
      )
    }

    await this.runner.capture('adb', ['connect', endpoint], {
      scope: 'adb',
      timeoutMs: 10000,
      successLog: `connected to ${endpoint}`,
      errorLog: `无法连接 ${endpoint}`
    })
    return this.list()
  }

  async listApps(deviceId: string, includeSystemApps: boolean): Promise<AndroidAppInfo[]> {
    const fridaApps = await this.listAppsViaFrida(deviceId)
    if (fridaApps) {
      const finalApps = includeSystemApps
        ? fridaApps
        : await this.filterToThirdParty(deviceId, fridaApps)
      this.logs.append('OK', 'frida', `loaded ${finalApps.length} apps via frida-ps from ${deviceId}`)
      return finalApps.slice(0, 200)
    }

    this.logs.append(
      'WARN',
      'frida',
      'frida-ps 不可用（未安装 frida-tools 或 frida-server 未运行），回退到 pm list packages'
    )
    return this.listAppsViaPm(deviceId, includeSystemApps)
  }

  private async listAppsViaFrida(deviceId: string): Promise<AndroidAppInfo[] | undefined> {
    const result = await this.runner.capture('frida-ps', ['-D', deviceId, '-ai'], {
      scope: 'frida',
      timeoutMs: 15000,
      logOutput: false
    })

    if (!result.ok || !/Identifier/i.test(result.stdout)) {
      return undefined
    }

    const lines = result.stdout.split(/\r?\n/)
    const apps: AndroidAppInfo[] = []
    let headerSeen = false

    for (const rawLine of lines) {
      const line = rawLine.trimEnd()
      if (!line.trim()) continue

      if (/^\s*PID\s+Name\s+Identifier/i.test(line)) {
        headerSeen = true
        continue
      }
      if (/^[\s-]+$/.test(line)) continue
      if (!headerSeen) continue

      // Columns are separated by 2+ spaces; names with single spaces remain intact.
      const tokens = line.split(/\s{2,}/).map((token) => token.trim()).filter(Boolean)
      if (tokens.length < 3) continue

      const pid = tokens[0]
      const identifier = tokens[tokens.length - 1]
      const name = tokens.slice(1, -1).join(' ').trim()

      if (!identifier.includes('.')) continue

      apps.push({
        id: identifier,
        name: name || identifier,
        packageName: identifier,
        pid: pid !== '-' && /^\d+$/.test(pid) ? pid : undefined,
        system: false
      })
    }

    return apps
  }

  private async listAppsViaPm(deviceId: string, includeSystemApps: boolean): Promise<AndroidAppInfo[]> {
    const args = ['-s', deviceId, 'shell', 'pm', 'list', 'packages']
    if (!includeSystemApps) args.push('-3')

    const result = await this.runner.capture('adb', args, {
      scope: 'adb',
      timeoutMs: 15000,
      logOutput: false,
      errorLog: '读取设备应用列表失败'
    })

    if (!result.ok) return []

    const packageNames = result.stdout
      .split(/\r?\n/)
      .map((line) => line.replace(/^package:/, '').trim())
      .filter(Boolean)
      .slice(0, 120)

    const apps: AndroidAppInfo[] = []
    for (const packageName of packageNames) {
      const pid = await this.adb(deviceId, ['shell', 'pidof', packageName], 2000)
      apps.push({
        id: packageName,
        name: packageName,
        packageName,
        pid: pid.stdout.trim() || undefined,
        system: includeSystemApps ? await this.isSystemPackage(deviceId, packageName) : false
      })
    }

    this.logs.append('OK', 'adb', `loaded ${apps.length} packages from ${deviceId}`)
    return apps
  }

  private async filterToThirdParty(
    deviceId: string,
    apps: AndroidAppInfo[]
  ): Promise<AndroidAppInfo[]> {
    const result = await this.runner.capture(
      'adb',
      ['-s', deviceId, 'shell', 'pm', 'list', 'packages', '-3'],
      { scope: 'adb', timeoutMs: 8000, logOutput: false }
    )
    if (!result.ok) return apps

    const thirdParty = new Set(
      result.stdout
        .split(/\r?\n/)
        .map((line) => line.replace(/^package:/, '').trim())
        .filter(Boolean)
    )
    return apps.filter((app) => thirdParty.has(app.packageName))
  }

  watch(window: BrowserWindow): void {
    if (this.watchTimer) return
    const emit = async (): Promise<void> => {
      const devices = await this.list(false)
      this.diffAndNotifyOnline(devices)
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.devicesUpdated, devices)
      }
    }
    void emit()
    this.watchTimer = setInterval(() => void emit(), 5000)
  }

  onDeviceOnline(handler: DeviceOnlineHandler): () => void {
    this.onlineHandlers.add(handler)
    return () => this.onlineHandlers.delete(handler)
  }

  async getFirstOnlineDevice(): Promise<DeviceInfo | undefined> {
    const devices = await this.list(false)
    return devices.find((device) => device.state === 'online')
  }

  async getDeviceAbi(deviceId: string): Promise<string> {
    const result = await this.adb(deviceId, ['shell', 'getprop', 'ro.product.cpu.abi'])
    return result.stdout.trim()
  }

  async probeFridaServer(deviceId: string): Promise<{
    installed: boolean
    running: boolean
    pid?: string
    via?: 'pidof' | 'proc' | 'frida-ps'
  }> {
    const existence = await this.adb(deviceId, ['shell', 'ls', '/data/local/tmp/frida-server'], 4000)
    const installed = existence.ok && !/No such/i.test(existence.stdout + existence.stderr)
    if (!installed) return { installed: false, running: false }

    // 1) pidof — fast path when /proc/<pid>/comm matches "frida-server".
    const pidof = await this.adb(deviceId, ['shell', 'pidof', 'frida-server'], 4000)
    const pidofPid = pidof.ok ? pidof.stdout.trim().split(/\s+/)[0] : ''
    if (pidofPid && /^\d+$/.test(pidofPid)) {
      return { installed: true, running: true, pid: pidofPid, via: 'pidof' }
    }

    // 2) /proc/*/cmdline scan — robust to 15-char comm truncation
    //    (Android stores the launch binary path in cmdline.)
    const procScan = await this.adb(
      deviceId,
      ['shell', 'sh', '-c', 'grep -l frida-server /proc/*/cmdline 2>/dev/null'],
      5000
    )
    if (procScan.ok && procScan.stdout.trim()) {
      const match = procScan.stdout.match(/\/proc\/(\d+)\/cmdline/)
      if (match) return { installed: true, running: true, pid: match[1], via: 'proc' }
    }

    // 3) frida-ps reachability — authoritative regardless of process name.
    const fridaPs = await this.runner.capture('frida-ps', ['-D', deviceId], {
      scope: 'frida',
      timeoutMs: 8000,
      logOutput: false
    })
    if (fridaPs.ok && fridaPs.stdout.trim().length > 0) {
      return { installed: true, running: true, via: 'frida-ps' }
    }

    return { installed: true, running: false }
  }

  private adb(deviceId: string, args: string[], timeoutMs = 5000) {
    return this.runner.capture('adb', ['-s', deviceId, ...args], {
      scope: 'adb',
      timeoutMs,
      logOutput: false
    })
  }

  private async detectRoot(deviceId: string): Promise<boolean> {
    const cached = this.rootCache.get(deviceId)
    if (cached && Date.now() - cached.checkedAt < ROOT_CACHE_TTL_MS) {
      return cached.rooted
    }

    const matchRoot = (text: string): boolean => /\buid=0\(/.test(text)

    // 1) Most reliable / fastest: `adb -s <serial> shell id` — succeeds when
    //    adbd already runs as root (rooted emulators, userdebug builds, post `adb root`).
    const directId = await this.adb(deviceId, ['shell', 'id'], 3500)
    if (directId.ok && matchRoot(directId.stdout)) {
      this.cacheRoot(deviceId, true)
      this.logs.append('OK', 'adb', `${deviceId} rooted (shell id → uid=0)`)
      return true
    }

    // 2) Escalation via su (Magisk / SuperSU).
    const suDashC = await this.adb(deviceId, ['shell', 'su', '-c', 'id'], 3500)
    if (suDashC.ok && matchRoot(suDashC.stdout)) {
      this.cacheRoot(deviceId, true)
      this.logs.append('OK', 'adb', `${deviceId} rooted (su -c id)`)
      return true
    }

    const suZero = await this.adb(deviceId, ['shell', 'su', '0', 'id'], 3500)
    if (suZero.ok && matchRoot(suZero.stdout)) {
      this.cacheRoot(deviceId, true)
      this.logs.append('OK', 'adb', `${deviceId} rooted (su 0 id)`)
      return true
    }

    // 3) Presence of an `su` binary in any common location.
    const suBinary = await this.adb(
      deviceId,
      [
        'shell',
        'sh',
        '-c',
        'ls /system/bin/su /system/xbin/su /sbin/su /vendor/bin/su /odm/bin/su /magisk/.core/bin/su 2>/dev/null'
      ],
      3000
    )
    if (suBinary.ok && /\/su(\s|$)/.test(suBinary.stdout)) {
      this.cacheRoot(deviceId, true)
      this.logs.append('OK', 'adb', `${deviceId} rooted (su binary found)`)
      return true
    }

    this.cacheRoot(deviceId, false)
    this.logs.append(
      'DEBUG',
      'adb',
      `${deviceId} not rooted — id="${directId.stdout.trim().slice(0, 80)}" su="${suDashC.stdout.trim().slice(0, 80)}"`
    )
    return false
  }

  private cacheRoot(deviceId: string, rooted: boolean): void {
    this.rootCache.set(deviceId, { rooted, checkedAt: Date.now() })
  }

  private diffAndNotifyOnline(devices: DeviceInfo[]): void {
    const next = new Map<string, DeviceInfo>()
    for (const device of devices) next.set(device.id, device)

    for (const [id, device] of next) {
      const previous = this.lastDevices.get(id)
      if (device.state !== 'online') {
        if (previous && previous.state === 'online') {
          this.rootCache.delete(id)
        }
        continue
      }
      if (!previous || previous.state !== 'online') {
        this.rootCache.delete(id)
        for (const handler of this.onlineHandlers) {
          try {
            handler(device)
          } catch (error) {
            this.logs.append('ERROR', 'adb', `online handler error: ${(error as Error).message}`)
          }
        }
      }
    }

    this.lastDevices = next
  }

  private normalizeState(state: string | undefined): DeviceInfo['state'] {
    if (state === 'device') return 'online'
    if (state === 'unauthorized') return 'unauthorized'
    return 'offline'
  }

  private detectTransport(serial: string): DeviceInfo['transport'] {
    if (serial.startsWith('emulator-')) return 'emulator'
    if (serial.includes(':')) return 'wifi'
    return 'usb'
  }

  private async isSystemPackage(deviceId: string, packageName: string): Promise<boolean> {
    const result = await this.adb(deviceId, ['shell', 'pm', 'path', packageName], 2000)
    return /\/system\//.test(result.stdout)
  }
}
