import { app, dialog, ipcMain } from 'electron'
import { IPC_CHANNELS, type CleanupTarget, type HookStartRequest, type InstallTarget, type WifiConnectRequest } from '@shared/types'
import type { BrowserWindow } from 'electron'
import type { DeviceService } from './services/deviceService'
import type { EnvironmentService } from './services/environmentService'
import type { HookEngine } from './services/hookEngine'
import type { LogBus } from './services/logBus'

interface Services {
  window: BrowserWindow
  env: EnvironmentService
  devices: DeviceService
  hook: HookEngine
  logs: LogBus
}

export function registerIpc({ window, env, devices, hook, logs }: Services): void {
  Object.values(IPC_CHANNELS).forEach((channel) => {
    if (channel.includes(':') && !channel.endsWith(':updated') && !channel.endsWith(':entry') && !channel.endsWith(':task-updated')) {
      ipcMain.removeHandler(channel)
    }
  })

  ipcMain.handle(IPC_CHANNELS.appVersion, () => app.getVersion())
  ipcMain.handle(IPC_CHANNELS.envDetect, () => env.detect())
  ipcMain.handle(IPC_CHANNELS.envInstall, (_event, target: InstallTarget, options = {}) =>
    env.install(target, options)
  )
  ipcMain.handle(IPC_CHANNELS.envCleanup, (_event, target: CleanupTarget, deviceId?: string) =>
    env.cleanup(target, deviceId)
  )

  ipcMain.handle(IPC_CHANNELS.devicesList, () => devices.list())
  ipcMain.handle(IPC_CHANNELS.devicesWatch, () => {
    devices.watch(window)
    return true
  })
  ipcMain.handle(IPC_CHANNELS.devicesConnectWifi, (_event, request: WifiConnectRequest) =>
    devices.connectWifi(request)
  )
  ipcMain.handle(IPC_CHANNELS.appsList, (_event, deviceId: string, includeSystemApps: boolean) =>
    devices.listApps(deviceId, includeSystemApps)
  )

  ipcMain.handle(IPC_CHANNELS.hookImportScript, () => hook.importScript())
  ipcMain.handle(IPC_CHANNELS.hookStart, (_event, request: HookStartRequest) => hook.start(request))
  ipcMain.handle(IPC_CHANNELS.hookStop, (_event, taskId: string) => hook.stop(taskId))
  ipcMain.handle(IPC_CHANNELS.hookRecentList, () => hook.listRecentScripts())
  ipcMain.handle(IPC_CHANNELS.hookRecentPick, (_event, scriptPath: string) => hook.pickRecentScript(scriptPath))
  ipcMain.handle(IPC_CHANNELS.hookRecentRemove, (_event, scriptPath: string) => hook.removeRecentScript(scriptPath))

  ipcMain.handle(IPC_CHANNELS.logsHistory, () => logs.history())
  ipcMain.handle(IPC_CHANNELS.logsClear, () => {
    logs.clear()
  })
  ipcMain.handle(IPC_CHANNELS.logsExport, async () => {
    const result = await dialog.showSaveDialog(window, {
      title: '导出控制台日志',
      defaultPath: `frida-hook-${new Date().toISOString().replace(/[:.]/g, '-')}.log`,
      filters: [
        {
          name: 'Log files',
          extensions: ['log', 'txt']
        }
      ]
    })

    if (result.canceled || !result.filePath) return undefined

    const { writeFile } = await import('node:fs/promises')
    const content = logs
      .history()
      .map((entry) => `${entry.time} ${entry.level.padEnd(5)} [${entry.scope}] ${entry.message}`)
      .join('\n')
    await writeFile(result.filePath, content, 'utf8')
    logs.append('OK', 'console', `logs exported to ${result.filePath}`)
    return result.filePath
  })
}
