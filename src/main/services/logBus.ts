import type { BrowserWindow } from 'electron'
import { IPC_CHANNELS, type LogEntry, type LogLevel } from '@shared/types'

const MAX_LOGS = 2000

export class LogBus {
  private entries: LogEntry[] = []
  private windows = new Set<BrowserWindow>()

  attach(window: BrowserWindow): void {
    this.windows.add(window)
    window.on('closed', () => this.windows.delete(window))
  }

  history(): LogEntry[] {
    return [...this.entries]
  }

  clear(): void {
    this.entries = []
  }

  append(level: LogLevel, scope: string, message: string): LogEntry {
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      time: new Date().toLocaleTimeString('zh-CN', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3
      }),
      level,
      scope,
      message
    }

    this.entries.push(entry)
    if (this.entries.length > MAX_LOGS) {
      this.entries = this.entries.slice(this.entries.length - MAX_LOGS)
    }

    for (const window of this.windows) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.logsEntry, entry)
      }
    }

    return entry
  }
}
