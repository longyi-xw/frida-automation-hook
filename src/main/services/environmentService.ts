import https from 'node:https'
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
      this.logs.append('WARN', 'env', 'ADB 建议通过 Android platform-tools 安装后加入 PATH')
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
}
