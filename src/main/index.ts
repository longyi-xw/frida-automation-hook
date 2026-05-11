import { app, BrowserWindow, shell } from 'electron'
import { electronApp, optimizer } from '@electron-toolkit/utils'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerIpc } from './ipc'
import { CommandRunner } from './services/commandRunner'
import { DeviceService } from './services/deviceService'
import { EnvironmentService } from './services/environmentService'
import { HookEngine } from './services/hookEngine'
import { LogBus } from './services/logBus'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const preloadPath = path.join(__dirname, '../preload/index.mjs')
const rendererPath = path.join(__dirname, '../renderer/index.html')

const logs = new LogBus()
const runner = new CommandRunner(logs)
const devices = new DeviceService(runner, logs)
const hook = new HookEngine(runner, devices, logs)
const env = new EnvironmentService(runner, devices, hook, logs)

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1180,
    minHeight: 760,
    show: false,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0b0f12',
    webPreferences: {
      preload: preloadPath,
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true
    }
  })

  logs.attach(mainWindow)
  hook.attach(mainWindow)
  hook.registerAutoStart()
  registerIpc({
    window: mainWindow,
    env,
    devices,
    hook,
    logs
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    logs.append('INFO', 'app', 'Frida Hook GUI ready')
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(rendererPath)
  }
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.fridahook.gui')
  app.on('browser-window-created', (_, window) => optimizer.watchWindowShortcuts(window))
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
