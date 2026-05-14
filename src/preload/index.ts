import { contextBridge, ipcRenderer } from 'electron'
import type {
  AndroidAppInfo,
  CleanupTarget,
  DeviceInfo,
  EnvDetectResult,
  HookScript,
  HookApi,
  HookStartRequest,
  HookTask,
  InstallOptions,
  InstallTarget,
  LogEntry,
  Unsubscribe,
  WifiConnectRequest
} from '@shared/types'
import { IPC_CHANNELS } from '@shared/types'

const hookApi: HookApi = {
  app: {
    version: (): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.appVersion)
  },
  env: {
    detect: (): Promise<EnvDetectResult> => ipcRenderer.invoke(IPC_CHANNELS.envDetect),
    install: (target: InstallTarget, options: InstallOptions = {}): Promise<EnvDetectResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.envInstall, target, options),
    cleanup: (target: CleanupTarget, deviceId?: string): Promise<EnvDetectResult> =>
      ipcRenderer.invoke(IPC_CHANNELS.envCleanup, target, deviceId)
  },
  devices: {
    list: (): Promise<DeviceInfo[]> => ipcRenderer.invoke(IPC_CHANNELS.devicesList),
    watch: (callback: (devices: DeviceInfo[]) => void): Unsubscribe => {
      const listener = (_event: Electron.IpcRendererEvent, devices: DeviceInfo[]) => callback(devices)
      ipcRenderer.on(IPC_CHANNELS.devicesUpdated, listener)
      void ipcRenderer.invoke(IPC_CHANNELS.devicesWatch)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.devicesUpdated, listener)
    },
    connectWifi: (request: WifiConnectRequest): Promise<DeviceInfo[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.devicesConnectWifi, request)
  },
  apps: {
    list: (deviceId: string, includeSystemApps: boolean): Promise<AndroidAppInfo[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.appsList, deviceId, includeSystemApps)
  },
  hook: {
    importScript: (): Promise<HookScript | undefined> => ipcRenderer.invoke(IPC_CHANNELS.hookImportScript),
    start: (request: HookStartRequest): Promise<HookTask> => ipcRenderer.invoke(IPC_CHANNELS.hookStart, request),
    stop: (taskId: string): Promise<HookTask | undefined> => ipcRenderer.invoke(IPC_CHANNELS.hookStop, taskId),
    onTask: (callback: (task: HookTask) => void): Unsubscribe => {
      const listener = (_event: Electron.IpcRendererEvent, task: HookTask) => callback(task)
      ipcRenderer.on(IPC_CHANNELS.hookTaskUpdated, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.hookTaskUpdated, listener)
    },
    listRecent: (): Promise<HookScript[]> => ipcRenderer.invoke(IPC_CHANNELS.hookRecentList),
    pickRecent: (scriptPath: string): Promise<HookScript | undefined> =>
      ipcRenderer.invoke(IPC_CHANNELS.hookRecentPick, scriptPath),
    removeRecent: (scriptPath: string): Promise<HookScript[]> =>
      ipcRenderer.invoke(IPC_CHANNELS.hookRecentRemove, scriptPath)
  },
  logs: {
    history: (): Promise<LogEntry[]> => ipcRenderer.invoke(IPC_CHANNELS.logsHistory),
    onLog: (callback: (entry: LogEntry) => void): Unsubscribe => {
      const listener = (_event: Electron.IpcRendererEvent, entry: LogEntry) => callback(entry)
      ipcRenderer.on(IPC_CHANNELS.logsEntry, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.logsEntry, listener)
    },
    export: (): Promise<string | undefined> => ipcRenderer.invoke(IPC_CHANNELS.logsExport),
    clear: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.logsClear)
  }
}

contextBridge.exposeInMainWorld('hookApi', hookApi)
