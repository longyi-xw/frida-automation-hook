export const IPC_CHANNELS = {
  appVersion: 'app:version',
  envDetect: 'env:detect',
  envInstall: 'env:install',
  envCleanup: 'env:cleanup',
  devicesList: 'devices:list',
  devicesWatch: 'devices:watch',
  devicesUpdated: 'devices:updated',
  devicesConnectWifi: 'devices:connect-wifi',
  appsList: 'apps:list',
  hookImportScript: 'hook:import-script',
  hookStart: 'hook:start',
  hookStop: 'hook:stop',
  hookTaskUpdated: 'hook:task-updated',
  hookRecentList: 'hook:recent-list',
  hookRecentRemove: 'hook:recent-remove',
  hookRecentPick: 'hook:recent-pick',
  logsHistory: 'logs:history',
  logsEntry: 'logs:entry',
  logsExport: 'logs:export',
  logsClear: 'logs:clear'
} as const

export type LogLevel = 'INFO' | 'OK' | 'WARN' | 'ERROR' | 'DEBUG'

export interface LogEntry {
  id: string
  time: string
  level: LogLevel
  scope: string
  message: string
}

export type DependencyKey = 'python' | 'adb' | 'frida-tools' | 'frida-server'

export type DependencyState = 'ready' | 'missing' | 'checking' | 'blocked' | 'idle'

export interface EnvDependency {
  key: DependencyKey
  label: string
  version?: string
  state: DependencyState
  message?: string
}

export interface PipMirror {
  id: string
  name: string
  url: string
  latencyMs?: number
  recommended?: boolean
}

export interface ProxyHint {
  githubReachable: boolean
  message: string
  checkedAt: string
}

export interface EnvDetectResult {
  dependencies: EnvDependency[]
  pipMirrors: PipMirror[]
  proxyHint: ProxyHint
}

export type InstallTarget = DependencyKey

export interface InstallOptions {
  mirrorUrl?: string
  proxyUrl?: string
  deviceId?: string
  fridaVersion?: string
}

export type CleanupTarget = 'local-packages' | 'device-temp'

export type DeviceTransport = 'usb' | 'wifi' | 'emulator'
export type DeviceState = 'online' | 'offline' | 'unauthorized'

export interface DeviceInfo {
  id: string
  name: string
  model?: string
  androidVersion?: string
  abi?: string
  transport: DeviceTransport
  state: DeviceState
  rooted: boolean
  selected?: boolean
  address?: string
  message?: string
}

export interface AndroidAppInfo {
  id: string
  name: string
  packageName: string
  version?: string
  size?: string
  pid?: string
  system: boolean
}

export type HookMode = 'spawn' | 'attach'
export type HookTaskStatus = 'idle' | 'starting' | 'running' | 'stopped' | 'failed'

export interface HookScript {
  path: string
  name: string
  importedAt: string
}

export interface HookStartRequest {
  mode: HookMode
  deviceId: string
  packageName: string
  scriptPath: string
}

export interface HookTask {
  id: string
  mode: HookMode
  deviceId: string
  packageName: string
  scriptPath: string
  status: HookTaskStatus
  startedAt: string
  endedAt?: string
  pid?: number
  error?: string
}

export interface WifiConnectRequest {
  ip: string
  port: string
}

export type Unsubscribe = () => void

export interface HookApi {
  app: {
    version: () => Promise<string>
  }
  env: {
    detect: () => Promise<EnvDetectResult>
    install: (target: InstallTarget, options?: InstallOptions) => Promise<EnvDetectResult>
    cleanup: (target: CleanupTarget, deviceId?: string) => Promise<EnvDetectResult>
  }
  devices: {
    list: () => Promise<DeviceInfo[]>
    watch: (callback: (devices: DeviceInfo[]) => void) => Unsubscribe
    connectWifi: (request: WifiConnectRequest) => Promise<DeviceInfo[]>
  }
  apps: {
    list: (deviceId: string, includeSystemApps: boolean) => Promise<AndroidAppInfo[]>
  }
  hook: {
    importScript: () => Promise<HookScript | undefined>
    start: (request: HookStartRequest) => Promise<HookTask>
    stop: (taskId: string) => Promise<HookTask | undefined>
    onTask: (callback: (task: HookTask) => void) => Unsubscribe
    listRecent: () => Promise<HookScript[]>
    pickRecent: (scriptPath: string) => Promise<HookScript | undefined>
    removeRecent: (scriptPath: string) => Promise<HookScript[]>
  }
  logs: {
    history: () => Promise<LogEntry[]>
    onLog: (callback: (entry: LogEntry) => void) => Unsubscribe
    export: () => Promise<string | undefined>
    clear: () => Promise<void>
  }
}
