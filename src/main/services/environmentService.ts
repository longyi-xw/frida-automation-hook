import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import nodeProcess from 'node:process'
import { dialog } from 'electron'
import type {
  CleanupTarget,
  DependencyKey,
  EnvDependency,
  EnvDetectResult,
  InstallOptions,
  InstallTarget,
  PipMirror,
  ProxyHint
} from '@shared/types'
import type { CommandRunner } from './commandRunner'
import type { DeviceService } from './deviceService'
import type { HookEngine } from './hookEngine'
import type { LogBus } from './logBus'

const PIP_MIRRORS: PipMirror[] = [
  {
    id: 'tuna',
    name: '清华大学',
    url: 'https://pypi.tuna.tsinghua.edu.cn/simple',
    latencyMs: 18,
    recommended: true
  },
  {
    id: 'aliyun',
    name: '阿里云',
    url: 'https://mirrors.aliyun.com/pypi/simple',
    latencyMs: 24
  },
  {
    id: 'ustc',
    name: '中科大',
    url: 'https://pypi.mirrors.ustc.edu.cn/simple',
    latencyMs: 31
  },
  {
    id: 'official',
    name: '官方 PyPI',
    url: 'https://pypi.org/simple'
  }
]

export class EnvironmentService {
  constructor(
    private readonly runner: CommandRunner,
    private readonly devices: DeviceService,
    private readonly hookEngine: HookEngine,
    private readonly logs: LogBus
  ) {}

  async detect(): Promise<EnvDetectResult> {
    const [python, adb, fridaTools, fridaServer, proxyHint] = await Promise.all([
      this.detectPython(),
      this.detectAdb(),
      this.detectFridaTools(),
      this.detectFridaServer(),
      this.detectGithub()
    ])

    return {
      dependencies: [python, adb, fridaTools, fridaServer],
      pipMirrors: PIP_MIRRORS,
      proxyHint
    }
  }

  async install(target: InstallTarget, options: InstallOptions): Promise<EnvDetectResult> {
    this.logs.append('INFO', 'env', `install requested: ${target}`)

    if (target === 'frida-tools') {
      const python = await this.findPythonCommand()
      if (!python) {
        this.logs.append('ERROR', 'env', '未找到 Python，无法通过 pip 安装 frida-tools')
      } else {
        const mirror = options.mirrorUrl || PIP_MIRRORS[0].url
        await this.runner.capture(
          python,
          ['-m', 'pip', 'install', '--upgrade', 'frida-tools', '-i', mirror, '--trusted-host', new URL(mirror).host],
          {
            scope: 'pip',
            timeoutMs: 180000,
            successLog: 'frida-tools installed',
            errorLog: 'frida-tools 安装失败，请检查 Python/pip、镜像源或代理配置'
          }
        )
      }
    }

    if (target === 'frida-server') {
      await this.hookEngine.deployFridaServer(options)
    }

    if (target === 'python') {
      this.logs.append('WARN', 'env', 'Python 安装需用户确认系统安装器，本工具当前仅检测和使用已安装 Python')
    }

    if (target === 'adb') {
      if (nodeProcess.platform === 'win32') {
        await this.installAdbWindows()
      } else if (nodeProcess.platform === 'darwin') {
        this.logs.append(
          'WARN',
          'env',
          'macOS 建议使用 Homebrew 安装：brew install --cask android-platform-tools'
        )
      } else {
        this.logs.append(
          'WARN',
          'env',
          'Linux 请通过包管理器安装 android-tools-adb，或下载 Google platform-tools 后加入 PATH'
        )
      }
    }

    return this.detect()
  }

  async cleanup(target: CleanupTarget, deviceId?: string): Promise<EnvDetectResult> {
    if (target === 'local-packages') {
      const python = await this.findPythonCommand()
      if (!python) {
        this.logs.append('ERROR', 'env', '未找到 Python，无法清理本地 frida-tools')
      } else {
        await this.runner.capture(python, ['-m', 'pip', 'uninstall', '-y', 'frida-tools'], {
          scope: 'pip',
          timeoutMs: 60000,
          successLog: 'local frida-tools removed'
        })
      }
    }

    if (target === 'device-temp') {
      const device = deviceId || (await this.devices.getFirstOnlineDevice())?.id
      if (!device) {
        this.logs.append('ERROR', 'adb', '没有在线设备，无法清理设备临时文件')
      } else {
        await this.runner.capture(
          'adb',
          ['-s', device, 'shell', "su -c 'rm -f /data/local/tmp/frida-server'"],
          {
            scope: 'adb',
            timeoutMs: 10000,
            successLog: 'removed /data/local/tmp/frida-server'
          }
        )
      }
    }

    return this.detect()
  }

  private async detectPython(): Promise<EnvDependency> {
    const command = await this.findPythonCommand()
    if (!command) {
      return this.dependency('python', 'Python 3', 'missing', undefined, '未安装')
    }
    const result = await this.runner.capture(command, ['--version'], {
      scope: 'env',
      timeoutMs: 5000,
      logOutput: false
    })
    const version = `${result.stdout}${result.stderr}`.replace(/^Python\s+/i, '').trim()
    return this.dependency('python', 'Python 3', result.ok ? 'ready' : 'missing', version || undefined)
  }

  private async detectAdb(): Promise<EnvDependency> {
    const result = await this.runner.capture('adb', ['version'], {
      scope: 'env',
      timeoutMs: 5000,
      logOutput: false
    })
    const version = result.stdout.match(/Version\s+([^\s]+)/i)?.[1]
    return this.dependency('adb', 'ADB', result.ok ? 'ready' : 'missing', version || undefined, result.ok ? undefined : '未安装')
  }

  private async detectFridaTools(): Promise<EnvDependency> {
    const result = await this.runner.capture('frida', ['--version'], {
      scope: 'env',
      timeoutMs: 5000,
      logOutput: false
    })
    return this.dependency(
      'frida-tools',
      'frida-tools',
      result.ok ? 'ready' : 'missing',
      result.stdout.trim() || undefined,
      result.ok ? undefined : '未安装'
    )
  }

  private async detectFridaServer(): Promise<EnvDependency> {
    const device = await this.devices.getFirstOnlineDevice()
    if (!device) {
      return this.dependency('frida-server', 'frida-server (设备端)', 'idle', undefined, '等待设备')
    }

    const probe = await this.devices.probeFridaServer(device.id)

    if (!probe.installed) {
      return this.dependency('frida-server', 'frida-server (设备端)', 'missing', undefined, '缺失')
    }

    const statusLabel = probe.running
      ? probe.pid
        ? `运行中 · pid ${probe.pid}`
        : '运行中'
      : '已部署 · 未运行'

    return this.dependency('frida-server', 'frida-server (设备端)', 'ready', statusLabel)
  }

  private async detectGithub(): Promise<ProxyHint> {
    const checkedAt = new Date().toISOString()
    return new Promise((resolve) => {
      const request = https.request(
        'https://api.github.com',
        {
          method: 'HEAD',
          timeout: 4500,
          headers: {
            'User-Agent': 'Frida-Hook-GUI'
          }
        },
        (response) => {
          response.resume()
          resolve({
            githubReachable: Boolean(response.statusCode && response.statusCode < 500),
            message: 'GitHub Releases 可访问',
            checkedAt
          })
        }
      )

      request.on('timeout', () => {
        request.destroy()
        resolve({
          githubReachable: false,
          message: 'GitHub Releases 连接超时，拉取 frida-server 可能需要代理',
          checkedAt
        })
      })

      request.on('error', () => {
        resolve({
          githubReachable: false,
          message: 'GitHub Releases 连接失败，建议开启全局代理或配置终端代理',
          checkedAt
        })
      })

      request.end()
    })
  }

  private async findPythonCommand(): Promise<string | undefined> {
    for (const command of ['python3', 'python']) {
      const result = await this.runner.capture(command, ['--version'], {
        scope: 'env',
        timeoutMs: 4000,
        logOutput: false
      })
      if (result.ok) return command
    }
    return undefined
  }

  private dependency(
    key: DependencyKey,
    label: string,
    state: EnvDependency['state'],
    version?: string,
    message?: string
  ): EnvDependency {
    return {
      key,
      label,
      state,
      version,
      message
    }
  }

  private windowsAdbInstallDir(): string {
    const localAppData =
      nodeProcess.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(localAppData, 'FridaHookGUI', 'platform-tools')
  }

  private async installAdbWindows(): Promise<void> {
    const installDir = this.windowsAdbInstallDir()

    const choice = await dialog.showMessageBox({
      type: 'question',
      title: '安装 Android Platform Tools',
      message: '即将下载并安装 Android Platform Tools',
      detail: [
        '下载来源：dl.google.com/android/repository/platform-tools-latest-windows.zip',
        `安装位置：${installDir}`,
        '安装完成后会向用户级 PATH 追加该路径（无需管理员权限）。',
        '继续安装？'
      ].join('\n'),
      buttons: ['取消', '继续安装'],
      defaultId: 1,
      cancelId: 0,
      noLink: true
    })

    if (choice.response !== 1) {
      this.logs.append('INFO', 'env', '已取消 Android Platform Tools 安装')
      return
    }

    this.logs.append('INFO', 'env', `开始下载 Android Platform Tools 至 ${installDir}`)

    const escapedDir = installDir.replace(/'/g, "''")
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$installRoot = '${escapedDir}'`,
      '$parent = Split-Path -Parent $installRoot',
      "$zipPath = Join-Path $env:TEMP 'frida-hook-platform-tools.zip'",
      "$extractRoot = Join-Path $env:TEMP ('frida-hook-pt-' + [Guid]::NewGuid().ToString())",
      '[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12',
      "Write-Host 'downloading platform-tools-latest-windows.zip'",
      "Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zipPath -UseBasicParsing",
      "Write-Host 'extracting archive'",
      'if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent | Out-Null }',
      'if (Test-Path $extractRoot) { Remove-Item -Recurse -Force $extractRoot }',
      'Expand-Archive -Path $zipPath -DestinationPath $extractRoot -Force',
      'if (Test-Path $installRoot) { Remove-Item -Recurse -Force $installRoot }',
      "Move-Item -Path (Join-Path $extractRoot 'platform-tools') -Destination $installRoot",
      'Remove-Item -Recurse -Force $extractRoot -ErrorAction SilentlyContinue',
      'Remove-Item $zipPath -Force -ErrorAction SilentlyContinue',
      "$user = [Environment]::GetEnvironmentVariable('Path', 'User')",
      '$has = $false',
      "if ($user) { $has = ($user -split ';' | Where-Object { $_ -ieq $installRoot }).Count -gt 0 }",
      'if (-not $has) {',
      '  $newPath = if ($user) { "$user;$installRoot" } else { $installRoot }',
      "  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')",
      "  Write-Host 'updated user PATH'",
      '}',
      'Write-Host "adb installed at $installRoot"'
    ].join('\n')

    // Pass via -EncodedCommand (UTF-16LE base64) to avoid quoting issues.
    const encoded = Buffer.from(script, 'utf16le').toString('base64')

    const result = await this.runner.capture(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        scope: 'env',
        timeoutMs: 240000,
        successLog:
          'Android Platform Tools 安装完成；本工具已立即生效，新开终端会话同样可用',
        errorLog:
          'Android Platform Tools 下载或安装失败，请检查网络代理与 PowerShell 执行策略'
      }
    )

    if (!result.ok) return

    if (nodeProcess.env.PATH && !nodeProcess.env.PATH.includes(installDir)) {
      nodeProcess.env.PATH = `${nodeProcess.env.PATH}${path.delimiter}${installDir}`
    }
  }
}
