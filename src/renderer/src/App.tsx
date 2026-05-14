import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronRight,
  Download,
  Filter,
  Grid2X2,
  HardDrive,
  Loader2,
  MonitorSmartphone,
  Play,
  Power,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Smartphone,
  Square,
  Terminal,
  Trash2,
  Upload,
  Usb,
  Wifi,
  X,
  Zap
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AndroidAppInfo,
  CleanupTarget,
  DependencyKey,
  DeviceInfo,
  EnvDetectResult,
  HookMode,
  HookScript,
  HookTask,
  InstallTarget,
  LogEntry,
  PipMirror
} from '@shared/types'

type PageKey = 'dashboard' | 'environment' | 'devices' | 'hook'

const pageMeta: Record<PageKey, { title: string; subtitle: string }> = {
  dashboard: { title: '仪表盘', subtitle: '概览与快速开始' },
  environment: { title: '环境', subtitle: '检测、安装与镜像源' },
  devices: { title: '设备', subtitle: 'ADB / Wi-Fi 设备列表' },
  hook: { title: 'Hook', subtitle: '脚本注入与执行' }
}

const emptyEnv: EnvDetectResult = {
  dependencies: [],
  pipMirrors: [],
  proxyHint: {
    githubReachable: true,
    message: '尚未检测',
    checkedAt: new Date().toISOString()
  }
}

interface PendingHook {
  app: AndroidAppInfo
  mode: HookMode
}

type ThemeMode = 'system' | 'light' | 'dark'
type AccentKey = 'orange' | 'blue' | 'green' | 'purple' | 'rose'
type FontScale = 'small' | 'medium' | 'large'

interface UiSettings {
  themeMode: ThemeMode
  accent: AccentKey
  fontScale: FontScale
}

const SETTINGS_STORAGE_KEY = 'frida-hook-gui:settings'

const DEFAULT_SETTINGS: UiSettings = {
  themeMode: 'system',
  accent: 'orange',
  fontScale: 'medium'
}

const ACCENT_PRESETS: Record<AccentKey, { label: string; accent: string; accentStrong: string }> = {
  orange: { label: '暖橙', accent: '#f2a152', accentStrong: '#ffad5c' },
  blue: { label: '海蓝', accent: '#5aa9ff', accentStrong: '#7cbcff' },
  green: { label: '青绿', accent: '#56c592', accentStrong: '#6fdcaa' },
  purple: { label: '紫罗兰', accent: '#a47bff', accentStrong: '#b791ff' },
  rose: { label: '玫瑰', accent: '#f06b8c', accentStrong: '#ff7f9e' }
}

const FONT_SCALES: Record<FontScale, { label: string; value: number }> = {
  small: { label: '紧凑', value: 13 },
  medium: { label: '标准', value: 14 },
  large: { label: '宽松', value: 15 }
}

const LOG_LEVELS: ReadonlyArray<'ALL' | LogEntry['level']> = ['ALL', 'INFO', 'OK', 'WARN', 'ERROR', 'DEBUG']

function loadSettings(): UiSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) return DEFAULT_SETTINGS
    const parsed = JSON.parse(raw) as Partial<UiSettings>
    return {
      themeMode: parsed.themeMode ?? DEFAULT_SETTINGS.themeMode,
      accent: parsed.accent ?? DEFAULT_SETTINGS.accent,
      fontScale: parsed.fontScale ?? DEFAULT_SETTINGS.fontScale
    }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function App(): JSX.Element {
  const [page, setPage] = useState<PageKey>('dashboard')
  const [env, setEnv] = useState<EnvDetectResult>(emptyEnv)
  const [devices, setDevices] = useState<DeviceInfo[]>([])
  const [selectedMirror, setSelectedMirror] = useState<string>('https://pypi.tuna.tsinghua.edu.cn/simple')
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>()
  const [apps, setApps] = useState<AndroidAppInfo[]>([])
  const [includeSystemApps, setIncludeSystemApps] = useState(false)
  const [appSearch, setAppSearch] = useState('')
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [tasks, setTasks] = useState<HookTask[]>([])
  const [activeTask, setActiveTask] = useState<HookTask>()
  const [script, setScript] = useState<HookScript>()
  const [recentScripts, setRecentScripts] = useState<HookScript[]>([])
  const [pendingHook, setPendingHook] = useState<PendingHook>()
  const [wifiIp, setWifiIp] = useState('192.168.')
  const [wifiPort, setWifiPort] = useState('5555')
  const [busyAction, setBusyAction] = useState<string>()
  const [settings, setSettings] = useState<UiSettings>(loadSettings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fridaConfirm, setFridaConfirm] = useState(false)
  const [consoleHeight, setConsoleHeight] = useState(260)
  const [consoleCollapsed, setConsoleCollapsed] = useState(false)
  const [appVersion, setAppVersion] = useState<string>()

  useEffect(() => {
    void window.hookApi.app.version().then(setAppVersion)
  }, [])

  useEffect(() => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  }, [settings])

  useEffect(() => {
    const root = document.documentElement
    const accent = ACCENT_PRESETS[settings.accent]
    root.style.setProperty('--accent', accent.accent)
    root.style.setProperty('--accent-strong', accent.accentStrong)
    root.style.setProperty('--orange', accent.accent)
    root.style.setProperty('--orange-strong', accent.accentStrong)
    root.style.setProperty('--font-base', `${FONT_SCALES[settings.fontScale].value}px`)
  }, [settings.accent, settings.fontScale])

  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const apply = (): void => {
      const resolved =
        settings.themeMode === 'system' ? (media.matches ? 'light' : 'dark') : settings.themeMode
      root.dataset.theme = resolved
      root.style.colorScheme = resolved
    }
    apply()
    if (settings.themeMode === 'system') {
      const listener = (): void => apply()
      media.addEventListener('change', listener)
      return () => media.removeEventListener('change', listener)
    }
    return undefined
  }, [settings.themeMode])

  const selectedDevice = useMemo(
    () => devices.find((device) => device.id === selectedDeviceId) ?? devices.find((device) => device.selected),
    [devices, selectedDeviceId]
  )

  const onlineDevices = useMemo(() => devices.filter((device) => device.state === 'online'), [devices])
  const readyDependencies = useMemo(
    () => env.dependencies.filter((dependency) => dependency.state === 'ready').length,
    [env.dependencies]
  )

  const refreshEnv = useCallback(async () => {
    const result = await window.hookApi.env.detect()
    setEnv(result)
    const recommended = result.pipMirrors.find((mirror) => mirror.recommended)
    if (recommended) setSelectedMirror((current) => current || recommended.url)
  }, [])

  const refreshDevices = useCallback(async () => {
    const result = await window.hookApi.devices.list()
    setDevices(result)
    const selected = result.find((device) => device.selected) ?? result.find((device) => device.state === 'online')
    if (selected) setSelectedDeviceId((current) => current ?? selected.id)
  }, [])

  const refreshApps = useCallback(async () => {
    if (!selectedDevice?.id || selectedDevice.state !== 'online') {
      setApps([])
      return
    }
    const result = await window.hookApi.apps.list(selectedDevice.id, includeSystemApps)
    setApps(result)
  }, [includeSystemApps, selectedDevice?.id, selectedDevice?.state])

  const refreshRecent = useCallback(async () => {
    const list = await window.hookApi.hook.listRecent()
    setRecentScripts(list)
  }, [])

  useEffect(() => {
    void refreshEnv()
    void refreshDevices()
    void refreshRecent()

    const unwatchDevices = window.hookApi.devices.watch((nextDevices) => {
      setDevices(nextDevices)
      const selected = nextDevices.find((device) => device.selected) ?? nextDevices.find((device) => device.state === 'online')
      if (selected) setSelectedDeviceId((current) => current ?? selected.id)
    })
    const unwatchLogs = window.hookApi.logs.onLog((entry) => setLogs((current) => [...current, entry].slice(-2000)))
    const unwatchTask = window.hookApi.hook.onTask((task) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === task.id)
        if (idx >= 0) {
          const next = [...prev]
          next[idx] = task
          return next
        }
        return [...prev, task]
      })
      setActiveTask((prev) => (prev?.id === task.id ? task : prev))
    })

    void window.hookApi.logs.history().then(setLogs)

    return () => {
      unwatchDevices()
      unwatchLogs()
      unwatchTask()
    }
  }, [refreshDevices, refreshEnv, refreshRecent])

  useEffect(() => {
    void refreshApps()
  }, [refreshApps])

  async function runBusy<T>(key: string, action: () => Promise<T>): Promise<T | undefined> {
    setBusyAction(key)
    try {
      return await action()
    } finally {
      setBusyAction(undefined)
    }
  }

  async function installDependency(target: InstallTarget): Promise<void> {
    if (target === 'frida-server') {
      setFridaConfirm(true)
      return
    }
    const result = await runBusy(`install:${target}`, () =>
      window.hookApi.env.install(target, {
        mirrorUrl: selectedMirror,
        deviceId: selectedDevice?.id
      })
    )
    if (result) setEnv(result)
  }

  async function confirmFridaInstall(): Promise<void> {
    setFridaConfirm(false)
    const result = await runBusy('install:frida-server', () =>
      window.hookApi.env.install('frida-server', {
        mirrorUrl: selectedMirror,
        deviceId: selectedDevice?.id
      })
    )
    if (result) setEnv(result)
  }

  async function cleanup(target: CleanupTarget): Promise<void> {
    const result = await runBusy(`cleanup:${target}`, () => window.hookApi.env.cleanup(target, selectedDevice?.id))
    if (result) setEnv(result)
  }

  async function connectWifi(): Promise<void> {
    const result = await runBusy('wifi', () => window.hookApi.devices.connectWifi({ ip: wifiIp, port: wifiPort }))
    if (result) setDevices(result)
  }

  async function importScript(): Promise<HookScript | undefined> {
    const imported = await window.hookApi.hook.importScript()
    if (imported) {
      setScript(imported)
      await refreshRecent()
    }
    return imported
  }

  async function pickRecentScript(scriptPath: string): Promise<void> {
    const picked = await window.hookApi.hook.pickRecent(scriptPath)
    if (picked) {
      setScript(picked)
      await refreshRecent()
    }
  }

  async function removeRecentScript(scriptPath: string): Promise<void> {
    const next = await window.hookApi.hook.removeRecent(scriptPath)
    setRecentScripts(next)
    if (script?.path === scriptPath) setScript(undefined)
  }

  async function startHook(mode: HookMode, app: AndroidAppInfo, selectedScript?: HookScript): Promise<void> {
    const hookScript = selectedScript ?? script
    if (!selectedDevice || !hookScript) {
      setPendingHook({ app, mode })
      return
    }

    const task = await runBusy(`hook:${app.packageName}:${mode}`, () =>
      window.hookApi.hook.start({
        mode,
        deviceId: selectedDevice.id,
        packageName: app.packageName,
        scriptPath: hookScript.path
      })
    )
    if (task) {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === task.id)
        if (idx >= 0) {
          const next = [...prev]
          next[idx] = task
          return next
        }
        return [...prev, task]
      })
      setActiveTask(task)
      setPage('hook')
    }
  }

  async function stopHook(taskId: string): Promise<void> {
    const result = await runBusy(`stop:${taskId}`, () => window.hookApi.hook.stop(taskId))
    if (result) {
      setTasks((prev) => prev.map((t) => (t.id === result.id ? result : t)))
      setActiveTask((prev) => (prev?.id === result.id ? result : prev))
    }
  }

  const runningTasksByPackage = useMemo(() => {
    const map = new Map<string, HookTask>()
    if (!selectedDevice?.id) return map
    for (const task of tasks) {
      if (task.deviceId !== selectedDevice.id) continue
      if (task.status === 'running' || task.status === 'starting') {
        map.set(task.packageName, task)
      }
    }
    return map
  }, [tasks, selectedDevice?.id])

  const filteredApps = useMemo(() => {
    const query = appSearch.trim().toLowerCase()
    if (!query) return apps
    return apps.filter(
      (app) => app.name.toLowerCase().includes(query) || app.packageName.toLowerCase().includes(query)
    )
  }, [appSearch, apps])

  return (
    <div className="app-shell">
      <TopBar selectedDevice={selectedDevice} appVersion={appVersion} />
      <div className="workspace">
        <Sidebar
          page={page}
          setPage={setPage}
          envIssues={env.dependencies.filter((dependency) => dependency.state === 'missing').length}
          deviceCount={onlineDevices.length}
          recentScripts={recentScripts}
          activeScriptPath={script?.path}
          onPickScript={pickRecentScript}
          onRemoveScript={removeRecentScript}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        <main
          className="main-region"
          style={{
            ['--console-height' as string]: consoleCollapsed ? '44px' : `${consoleHeight}px`
          }}
        >
          <header className="page-header">
            <div>
              <strong>{pageMeta[page].title}</strong>
              <span>{pageMeta[page].subtitle}</span>
            </div>
            {page === 'hook' && activeTask?.status === 'running' ? (
              <button className="ghost-button" onClick={() => void window.hookApi.hook.stop(activeTask.id)}>
                <Square size={14} />
                停止
              </button>
            ) : null}
          </header>

          <section className="content-scroll">
            {page === 'dashboard' ? (
              <DashboardPage
                envReady={readyDependencies}
                envTotal={env.dependencies.length || 4}
                devices={devices}
                activeTask={activeTask}
                setPage={setPage}
              />
            ) : null}
            {page === 'environment' ? (
              <EnvironmentPage
                env={env}
                selectedMirror={selectedMirror}
                setSelectedMirror={setSelectedMirror}
                installDependency={installDependency}
                cleanup={cleanup}
                refreshEnv={refreshEnv}
                busyAction={busyAction}
              />
            ) : null}
            {page === 'devices' ? (
              <DevicesPage
                devices={devices}
                selectedDeviceId={selectedDevice?.id}
                setSelectedDeviceId={setSelectedDeviceId}
                refreshDevices={refreshDevices}
                wifiIp={wifiIp}
                setWifiIp={setWifiIp}
                wifiPort={wifiPort}
                setWifiPort={setWifiPort}
                connectWifi={connectWifi}
                includeSystemApps={includeSystemApps}
                setIncludeSystemApps={setIncludeSystemApps}
                apps={filteredApps}
                appSearch={appSearch}
                setAppSearch={setAppSearch}
                refreshApps={refreshApps}
                startHook={startHook}
                stopHook={stopHook}
                runningTasks={runningTasksByPackage}
                busyAction={busyAction}
              />
            ) : null}
            {page === 'hook' ? (
              <HookPage
                activeTask={activeTask}
                script={script}
                selectedDevice={selectedDevice}
                importScript={importScript}
                stopTask={(taskId) => window.hookApi.hook.stop(taskId)}
              />
            ) : null}
          </section>
          <LogConsole
            logs={logs}
            setLogs={setLogs}
            collapsed={consoleCollapsed}
            setCollapsed={setConsoleCollapsed}
            height={consoleHeight}
            setHeight={setConsoleHeight}
          />
        </main>
      </div>

      {pendingHook ? (
        <ScriptDialog
          pendingHook={pendingHook}
          script={script}
          recentScripts={recentScripts}
          onPickRecent={async (path) => {
            const picked = await window.hookApi.hook.pickRecent(path)
            if (picked) {
              setScript(picked)
              await refreshRecent()
              const currentPending = pendingHook
              setPendingHook(undefined)
              await startHook(currentPending.mode, currentPending.app, picked)
            }
          }}
          onCancel={() => setPendingHook(undefined)}
          onImport={async () => {
            const imported = await importScript()
            if (imported) {
              const currentPending = pendingHook
              setPendingHook(undefined)
              await startHook(currentPending.mode, currentPending.app, imported)
            }
          }}
          onUseCurrent={async () => {
            const currentPending = pendingHook
            setPendingHook(undefined)
            await startHook(currentPending.mode, currentPending.app)
          }}
        />
      ) : null}

      {fridaConfirm ? (
        <ConfirmDialog
          title="部署 frida-server"
          body={
            <>
              <p>
                工具将下载与设备 ABI 匹配的 frida-server，并推送到设备的
                <code> /data/local/tmp/frida-server</code>，然后赋予执行权限后静默启动。
              </p>
              {selectedDevice ? (
                <p>目标设备：<strong>{selectedDevice.name}</strong>（{selectedDevice.abi ?? '未知 ABI'}）</p>
              ) : (
                <p className="warn-line">未选择目标设备，将使用首个在线设备。</p>
              )}
              <p className="muted-text">部署后将记住该设备：再次连接时会自动启动。</p>
            </>
          }
          confirmLabel="确认部署"
          onCancel={() => setFridaConfirm(false)}
          onConfirm={() => void confirmFridaInstall()}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsDialog
          settings={settings}
          onChange={setSettings}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}
    </div>
  )
}

function TopBar({
  selectedDevice,
  appVersion
}: {
  selectedDevice?: DeviceInfo
  appVersion?: string
}): JSX.Element {
  return (
    <div className="topbar">
      <div className="topbar-leading" aria-hidden="true" />
      <div className="app-title">Frida Hook GUI{appVersion ? ` · v${appVersion}` : ''}</div>
      <button className="device-pill">
        <span className={`status-dot ${selectedDevice?.state === 'online' ? 'green' : ''}`} />
        {selectedDevice?.name ?? '未连接设备'}
        <ChevronDown size={14} />
      </button>
    </div>
  )
}

function Sidebar({
  page,
  setPage,
  envIssues,
  deviceCount,
  recentScripts,
  activeScriptPath,
  onPickScript,
  onRemoveScript,
  onOpenSettings
}: {
  page: PageKey
  setPage: (page: PageKey) => void
  envIssues: number
  deviceCount: number
  recentScripts: HookScript[]
  activeScriptPath?: string
  onPickScript: (path: string) => Promise<void>
  onRemoveScript: (path: string) => Promise<void>
  onOpenSettings: () => void
}): JSX.Element {
  const items = [
    { key: 'dashboard' as const, label: '仪表盘', icon: Grid2X2 },
    { key: 'environment' as const, label: '环境', icon: Box, badge: envIssues || undefined },
    { key: 'devices' as const, label: '设备', icon: Smartphone, badge: deviceCount || undefined },
    { key: 'hook' as const, label: 'Hook', icon: Zap }
  ]

  return (
    <aside className="sidebar">
      <div className="sidebar-section-title">工具</div>
      <nav className="nav-list">
        {items.map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.key}
              className={`nav-item ${page === item.key ? 'active' : ''}`}
              onClick={() => setPage(item.key)}
            >
              <Icon size={18} />
              <span>{item.label}</span>
              {item.badge ? <em>{item.badge}</em> : null}
            </button>
          )
        })}
      </nav>
      <div className="sidebar-section-title recent">最近</div>
      <div className="recent-list">
        {recentScripts.length === 0 ? (
          <span className="recent-empty">暂无脚本，点击 Hook 页导入</span>
        ) : (
          recentScripts.map((entry) => (
            <div
              key={entry.path}
              className={`recent-item ${activeScriptPath === entry.path ? 'active' : ''}`}
            >
              <button
                className="recent-item-main"
                title={entry.path}
                onClick={() => {
                  void onPickScript(entry.path)
                  setPage('hook')
                }}
              >
                <Zap size={14} />
                <span>{entry.name}</span>
              </button>
              <button
                className="recent-item-remove"
                title="移除"
                onClick={(event) => {
                  event.stopPropagation()
                  void onRemoveScript(entry.path)
                }}
              >
                <X size={12} />
              </button>
            </div>
          ))
        )}
      </div>
      <div className="sidebar-footer">
        <span>frida 16.5.6</span>
        <button className="icon-button sidebar-settings" title="设置" onClick={onOpenSettings}>
          <Settings size={16} />
        </button>
      </div>
    </aside>
  )
}

function DashboardPage({
  envReady,
  envTotal,
  devices,
  activeTask,
  setPage
}: {
  envReady: number
  envTotal: number
  devices: DeviceInfo[]
  activeTask?: HookTask
  setPage: (page: PageKey) => void
}): JSX.Element {
  const online = devices.filter((device) => device.state === 'online')
  const current = online[0]

  return (
    <div className="dashboard">
      <div className="metric-grid">
        <MetricCard
          label="环境"
          value={`${envReady} / ${envTotal}`}
          helper={envReady === envTotal ? '依赖已就绪' : '存在缺失依赖'}
          tone={envReady === envTotal ? 'green' : 'yellow'}
        />
        <MetricCard
          label="设备"
          value={`${online.length} / ${devices.length || 0} 在线`}
          helper={current ? `当前 · ${current.name}` : '等待连接设备'}
          tone="green"
        />
        <MetricCard
          label="HOOK 引擎"
          value={activeTask?.status === 'running' ? '运行中' : '闲置'}
          helper={activeTask?.status === 'running' ? activeTask.packageName : 'frida-server 16.5.6'}
          tone={activeTask?.status === 'running' ? 'green' : 'muted'}
        />
      </div>

      <section className="panel quick-start">
        <PanelTitle title="快速开始" subtitle="完成下列步骤进入工作流" />
        <StepRow number="1" title="检查环境依赖" subtitle="Python · ADB · Frida" action="前往 环境" onClick={() => setPage('environment')} />
        <StepRow
          number="✓"
          done={online.length > 0}
          title="连接目标设备"
          subtitle={online.length > 0 ? `${online.length} 台设备已就绪` : 'USB 或 Wi-Fi 连接'}
          action="前往 设备"
          onClick={() => setPage('devices')}
        />
        <StepRow number="3" title="加载脚本并 Hook" subtitle="选择目标进程，注入脚本" action="前往 Hook" onClick={() => setPage('hook')} />
      </section>
    </div>
  )
}

function MetricCard({
  label,
  value,
  helper,
  tone
}: {
  label: string
  value: string
  helper: string
  tone: 'green' | 'yellow' | 'muted'
}): JSX.Element {
  return (
    <section className="panel metric-card">
      <div className="muted-label">{label}</div>
      <div className="metric-value">
        <span className={`status-dot ${tone}`} />
        {value}
      </div>
      <p>{helper}</p>
    </section>
  )
}

function StepRow({
  number,
  title,
  subtitle,
  action,
  done,
  onClick
}: {
  number: string
  title: string
  subtitle: string
  action: string
  done?: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <div className="step-row">
      <div className={`step-index ${done ? 'done' : ''}`}>{number}</div>
      <div className="step-copy">
        <strong>{title}</strong>
        <span>{subtitle}</span>
      </div>
      <button className="ghost-button" onClick={onClick}>
        <ChevronRight size={14} />
        {action}
      </button>
    </div>
  )
}

function EnvironmentPage({
  env,
  selectedMirror,
  setSelectedMirror,
  installDependency,
  cleanup,
  refreshEnv,
  busyAction
}: {
  env: EnvDetectResult
  selectedMirror: string
  setSelectedMirror: (url: string) => void
  installDependency: (target: InstallTarget) => Promise<void>
  cleanup: (target: CleanupTarget) => Promise<void>
  refreshEnv: () => Promise<void>
  busyAction?: string
}): JSX.Element {
  return (
    <div className="environment-page">
      {!env.proxyHint.githubReachable ? (
        <div className="warning-banner">
          <AlertTriangle size={20} />
          <strong>代理 / 梯子检测：GitHub Releases 连接超时</strong>
          <span>{env.proxyHint.message}</span>
          <button className="primary-button" onClick={() => void refreshEnv()}>
            我已开启代理 · 重试
          </button>
        </div>
      ) : null}

      <section className="panel dependency-panel">
        <PanelTitle title="依赖检测" subtitle="宿主机本地组件">
          <button className="ghost-button" onClick={() => void refreshEnv()}>
            <RefreshCw size={14} />
            重新检测
          </button>
        </PanelTitle>
        <div className="dependency-list">
          {env.dependencies.map((dependency) => (
            <div className="dependency-row" key={dependency.key}>
              <span className="dependency-icon">
                {dependency.key === 'python' ? <Terminal size={16} /> : null}
                {dependency.key === 'adb' ? <MonitorSmartphone size={16} /> : null}
                {dependency.key === 'frida-tools' ? <Box size={16} /> : null}
                {dependency.key === 'frida-server' ? <Shield size={16} /> : null}
              </span>
              <strong>{dependency.label}</strong>
              <code>{dependency.version ?? dependency.message ?? '未知'}</code>
              <span className={`state ${dependency.state}`}>
                <span className={`status-dot ${dependency.state === 'ready' ? 'green' : dependency.state === 'idle' ? 'muted' : 'red'}`} />
                {stateText(dependency.state)}
              </span>
              {dependency.state === 'missing' ? (
                <button
                  className="primary-button compact"
                  disabled={busyAction === `install:${dependency.key}`}
                  onClick={() => void installDependency(dependency.key)}
                >
                  {busyAction === `install:${dependency.key}` ? <Loader2 className="spin" size={14} /> : <Download size={14} />}
                  安装
                </button>
              ) : (
                <button
                  className="ghost-button compact"
                  disabled={!canCleanupDependency(dependency.key)}
                  onClick={() => void cleanup(dependency.key === 'frida-tools' ? 'local-packages' : 'device-temp')}
                >
                  <Trash2 size={14} />
                  {canCleanupDependency(dependency.key) ? '卸载' : '系统组件'}
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      <div className="two-column">
        <section className="panel">
          <PanelTitle title="pip 镜像源" subtitle="国内加速" />
          <div className="mirror-list">
            {env.pipMirrors.map((mirror) => (
              <MirrorOption
                key={mirror.id}
                mirror={mirror}
                checked={selectedMirror === mirror.url}
                onChange={() => setSelectedMirror(mirror.url)}
              />
            ))}
          </div>
        </section>
        <section className="panel cleanup-panel">
          <PanelTitle title="环境卸载" subtitle="清理" />
          <p>移除工具安装的依赖与设备端临时文件，不影响系统已有 Python / ADB。</p>
          <div className="button-row">
            <button className="ghost-button" onClick={() => void cleanup('local-packages')}>
              <Trash2 size={14} />
              清理本地包
            </button>
            <button className="ghost-button" onClick={() => void cleanup('device-temp')}>
              <Trash2 size={14} />
              清理设备临时文件
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}

function DevicesPage({
  devices,
  selectedDeviceId,
  setSelectedDeviceId,
  refreshDevices,
  wifiIp,
  setWifiIp,
  wifiPort,
  setWifiPort,
  connectWifi,
  includeSystemApps,
  setIncludeSystemApps,
  apps,
  appSearch,
  setAppSearch,
  refreshApps,
  startHook,
  stopHook,
  runningTasks,
  busyAction
}: {
  devices: DeviceInfo[]
  selectedDeviceId?: string
  setSelectedDeviceId: (id: string) => void
  refreshDevices: () => Promise<void>
  wifiIp: string
  setWifiIp: (value: string) => void
  wifiPort: string
  setWifiPort: (value: string) => void
  connectWifi: () => Promise<void>
  includeSystemApps: boolean
  setIncludeSystemApps: (value: boolean) => void
  apps: AndroidAppInfo[]
  appSearch: string
  setAppSearch: (value: string) => void
  refreshApps: () => Promise<void>
  startHook: (mode: HookMode, app: AndroidAppInfo) => Promise<void>
  stopHook: (taskId: string) => Promise<void>
  runningTasks: Map<string, HookTask>
  busyAction?: string
}): JSX.Element {
  const selectedDevice = devices.find((device) => device.id === selectedDeviceId)

  return (
    <div className="devices-page">
      <section className="panel device-list-panel">
        <PanelTitle title="设备" subtitle="选中后展开已安装应用">
          <button className="ghost-button" onClick={() => void refreshDevices()}>
            <RefreshCw size={14} />
            刷新
          </button>
        </PanelTitle>
        <div className="device-list">
          {devices.length === 0 ? (
            <EmptyState icon={<Smartphone size={30} />} title="尚未发现设备" subtitle="请连接 USB 设备或使用 Wi-Fi ADB 连接" />
          ) : null}
          {devices.map((device) => (
            <button
              className={`device-row ${selectedDeviceId === device.id ? 'active' : ''}`}
              key={device.id}
              onClick={() => setSelectedDeviceId(device.id)}
            >
              <span className={`status-dot ${device.state === 'online' ? 'green' : device.state === 'offline' ? 'muted' : 'red'}`} />
              <span className="device-name">
                <strong>{device.name}</strong>
                <small>{device.address ?? device.id}</small>
              </span>
              <span className="tag">{device.transport === 'wifi' ? <Wifi size={12} /> : <Usb size={12} />} {device.transport.toUpperCase()}</span>
              <span className="tag">{device.abi ?? 'unknown'}</span>
              <span className="tag">Android{device.androidVersion ?? '-'}</span>
              <span className={`tag ${device.rooted ? 'success' : ''}`}>
                <span className={`status-dot ${device.rooted ? 'green' : 'muted'}`} />
                {device.rooted ? 'Root' : '未 Root'}
              </span>
              <span className={`state ${device.state === 'online' ? 'ready' : 'idle'}`}>
                {selectedDeviceId === device.id ? '已选中' : device.state === 'online' ? '可用' : '离线'}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="panel wifi-panel">
        <PanelTitle title="Wi-Fi 连接" />
        <label>
          设备 IP
          <input value={wifiIp} onChange={(event) => setWifiIp(event.target.value)} />
        </label>
        <label>
          端口
          <input value={wifiPort} onChange={(event) => setWifiPort(event.target.value)} />
        </label>
        <button className="primary-button" disabled={busyAction === 'wifi'} onClick={() => void connectWifi()}>
          <Zap size={14} />
          连接
        </button>
        <span className="muted-text">adb tcpip 5555 后填写设备 IP</span>
      </section>

      <section className="panel apps-panel">
        <PanelTitle title="已安装应用" subtitle={selectedDevice ? selectedDevice.name : '请选择设备'}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={!includeSystemApps}
              onChange={(event) => setIncludeSystemApps(!event.target.checked)}
            />
            排除系统应用
          </label>
          <div className="search-field">
            <Search size={16} />
            <input value={appSearch} onChange={(event) => setAppSearch(event.target.value)} placeholder="搜索 app 名 / 包名" />
          </div>
          <button className="ghost-button" onClick={() => void refreshApps()}>
            <RefreshCw size={14} />
            刷新
          </button>
        </PanelTitle>
        <div className="app-table">
          <div className="app-table-head">
            <span>应用</span>
            <span>包名</span>
            <span>版本</span>
            <span>大小</span>
            <span>进程</span>
            <span>操作</span>
          </div>
          {apps.length === 0 ? (
            <EmptyState icon={<HardDrive size={30} />} title="暂无应用列表" subtitle="连接设备后会自动读取应用" />
          ) : null}
          {apps.map((app) => {
            const task = runningTasks.get(app.packageName)
            return (
              <div className={`app-row ${task ? 'hooked' : ''}`} key={app.id}>
                <span className="app-name">
                  <span className="app-icon">{app.name.slice(0, 1)}</span>
                  <strong>{app.name}</strong>
                </span>
                <code>{app.packageName}</code>
                <span>{app.version ?? '-'}</span>
                <span>{app.size ?? '-'}</span>
                <span>{app.pid ? <em className="pid">{app.pid}</em> : '-'}</span>
                <span className="app-actions">
                  {task ? (
                    <>
                      <span className={`app-status ${task.mode}`}>
                        <span className={`status-dot ${task.status === 'running' ? 'green' : 'yellow'}`} />
                        {task.mode === 'spawn' ? 'SPAWN' : 'ATTACH'}
                        <em>{task.status === 'starting' ? '启动中' : '运行中'}</em>
                      </span>
                      <button
                        className="ghost-button compact danger stop-button"
                        disabled={busyAction === `stop:${task.id}`}
                        onClick={() => void stopHook(task.id)}
                      >
                        <Power size={13} />
                        <span>退出</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        className="ghost-button compact"
                        disabled={busyAction === `hook:${app.packageName}:spawn`}
                        onClick={() => void startHook('spawn', app)}
                      >
                        <Play size={13} />
                        Spawn
                      </button>
                      <button
                        className="primary-button compact"
                        disabled={busyAction === `hook:${app.packageName}:attach`}
                        onClick={() => void startHook('attach', app)}
                      >
                        <Zap size={13} />
                        Attach
                      </button>
                    </>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}

function HookPage({
  activeTask,
  script,
  selectedDevice,
  importScript,
  stopTask
}: {
  activeTask?: HookTask
  script?: HookScript
  selectedDevice?: DeviceInfo
  importScript: () => Promise<HookScript | undefined>
  stopTask: (taskId: string) => Promise<HookTask | undefined>
}): JSX.Element {
  if (!activeTask) {
    return (
      <section className="panel hook-empty">
        <EmptyState
          icon={<Zap size={36} />}
          title="尚未启动 Hook 任务"
          subtitle="请在「设备」中选择应用并 Spawn / Attach，会自动跳转到此页。"
        />
        <button className="primary-button" onClick={() => void importScript()}>
          <Upload size={14} />
          导入 hook.js
        </button>
      </section>
    )
  }

  return (
    <section className="panel hook-task">
      <PanelTitle title="Hook 任务" subtitle={activeTask.status}>
        {activeTask.status === 'running' ? (
          <button className="ghost-button" onClick={() => void stopTask(activeTask.id)}>
            <Square size={14} />
            停止
          </button>
        ) : null}
      </PanelTitle>
      <div className="task-grid">
        <div>
          <span>目标应用</span>
          <strong>{activeTask.packageName}</strong>
        </div>
        <div>
          <span>设备</span>
          <strong>{selectedDevice?.name ?? activeTask.deviceId}</strong>
        </div>
        <div>
          <span>模式</span>
          <strong>{activeTask.mode.toUpperCase()}</strong>
        </div>
        <div>
          <span>脚本</span>
          <strong>{script?.name ?? activeTask.scriptPath.split(/[\\/]/).at(-1)}</strong>
        </div>
      </div>
      {activeTask.error ? <div className="error-box">{activeTask.error}</div> : null}
    </section>
  )
}

function LogConsole({
  logs,
  setLogs,
  collapsed,
  setCollapsed,
  height,
  setHeight
}: {
  logs: LogEntry[]
  setLogs: (logs: LogEntry[]) => void
  collapsed: boolean
  setCollapsed: (next: boolean) => void
  height: number
  setHeight: (next: number) => void
}): JSX.Element {
  const [keyword, setKeyword] = useState('')
  const [level, setLevel] = useState<'ALL' | LogEntry['level']>('ALL')
  const [levelMenuOpen, setLevelMenuOpen] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  const levelMenuRef = useRef<HTMLDivElement>(null)

  const visibleLogs = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    return logs.filter((entry) => {
      const levelMatched = level === 'ALL' || entry.level === level
      const queryMatched = !query || `${entry.scope} ${entry.message}`.toLowerCase().includes(query)
      return levelMatched && queryMatched
    })
  }, [keyword, level, logs])

  useEffect(() => {
    if (collapsed) return
    const body = bodyRef.current
    if (body) body.scrollTop = body.scrollHeight
  }, [visibleLogs.length, collapsed])

  useEffect(() => {
    if (!levelMenuOpen) return
    const close = (event: MouseEvent): void => {
      if (levelMenuRef.current && !levelMenuRef.current.contains(event.target as Node)) {
        setLevelMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [levelMenuOpen])

  const handleResize = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (collapsed) return
    event.preventDefault()
    const startY = event.clientY
    const startHeight = height
    const minHeight = 120
    // reserve: 52 topbar + 52 page header + 160 content + 24 safety
    const maxHeight = Math.max(160, window.innerHeight - 52 - 52 - 160)

    const onMove = (moveEvent: MouseEvent): void => {
      const delta = startY - moveEvent.clientY
      const next = Math.min(maxHeight, Math.max(minHeight, startHeight + delta))
      setHeight(next)
    }
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  return (
    <section className={`console-panel ${collapsed ? 'collapsed' : ''}`}>
      <div
        className="console-resize"
        role="separator"
        aria-orientation="horizontal"
        onMouseDown={handleResize}
        title="拖动调整高度"
      />
      <div className="console-toolbar">
        <button
          className="console-title"
          title={collapsed ? '展开控制台' : '收起控制台'}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <strong>控制台</strong>
          <span className="status-dot green" />
          <span>
            {visibleLogs.length} / {logs.length} 条
          </span>
        </button>
        <div className="console-actions">
          <div className="search-field console-search">
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              placeholder="过滤关键字..."
              disabled={collapsed}
            />
          </div>
          <div className="level-filter" ref={levelMenuRef}>
            <button
              className={`text-button ${level !== 'ALL' ? 'active' : ''}`}
              onClick={() => setLevelMenuOpen((open) => !open)}
              disabled={collapsed}
            >
              <Filter size={14} />
              <span>{level === 'ALL' ? '级别' : level}</span>
              <ChevronDown size={12} />
            </button>
            {levelMenuOpen ? (
              <div className="level-menu" role="menu">
                {LOG_LEVELS.map((option) => (
                  <button
                    key={option}
                    className={`level-menu-item ${level === option ? 'active' : ''}`}
                    onClick={() => {
                      setLevel(option)
                      setLevelMenuOpen(false)
                    }}
                  >
                    {option === 'ALL' ? <span className="status-dot muted" /> : (
                      <span className={`status-dot ${levelTone(option)}`} />
                    )}
                    {option === 'ALL' ? '全部' : option}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            className="text-button"
            onClick={() => void window.hookApi.logs.export()}
            disabled={collapsed}
          >
            <Download size={14} />
            导出
          </button>
          <button
            className="text-button"
            disabled={collapsed}
            onClick={() => {
              setLogs([])
              void window.hookApi.logs.clear()
            }}
          >
            <Trash2 size={14} />
            清空
          </button>
        </div>
      </div>
      {collapsed ? null : (
        <div className="console-body" ref={bodyRef}>
          {visibleLogs.map((entry) => (
            <div className="log-line" key={entry.id}>
              <span className="log-time">{entry.time}</span>
              <span className={`log-level ${entry.level.toLowerCase()}`}>{entry.level}</span>
              <span className="log-message">
                [{entry.scope}] {entry.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function levelTone(level: LogEntry['level']): string {
  switch (level) {
    case 'OK':
      return 'green'
    case 'WARN':
      return 'yellow'
    case 'ERROR':
      return 'red'
    case 'INFO':
    case 'DEBUG':
    default:
      return 'muted'
  }
}

function ScriptDialog({
  pendingHook,
  script,
  recentScripts,
  onCancel,
  onImport,
  onUseCurrent,
  onPickRecent
}: {
  pendingHook: PendingHook
  script?: HookScript
  recentScripts: HookScript[]
  onCancel: () => void
  onImport: () => Promise<void>
  onUseCurrent: () => Promise<void>
  onPickRecent: (path: string) => Promise<void>
}): JSX.Element {
  return (
    <div className="dialog-layer">
      <div className="script-dialog">
        <header>
          <div>
            <Zap size={18} />
            <div>
              <strong>选择 Hook 脚本</strong>
              <span>
                {pendingHook.mode.toUpperCase()} · {pendingHook.app.name} ({pendingHook.app.packageName})
              </span>
            </div>
          </div>
          <button className="icon-button" onClick={onCancel}>
            <X size={18} />
          </button>
        </header>
        <div className="dialog-body">
          <Upload size={34} />
          {script ? (
            <>
              <strong>{script.name}</strong>
              <span>{script.path}</span>
              <button className="primary-button" onClick={() => void onUseCurrent()}>
                <Zap size={14} />
                使用当前脚本
              </button>
            </>
          ) : (
            <>
              <strong>尚未导入任何脚本</strong>
              <span>请先导入一个 hook.js 文件以继续执行</span>
              <button className="primary-button" onClick={() => void onImport()}>
                <Upload size={14} />
                导入 hook.js
              </button>
            </>
          )}
          {recentScripts.length > 0 ? (
            <div className="dialog-recent">
              <div className="dialog-recent-title">最近使用</div>
              <div className="dialog-recent-list">
                {recentScripts.map((entry) => (
                  <button
                    key={entry.path}
                    className="dialog-recent-item"
                    title={entry.path}
                    onClick={() => void onPickRecent(entry.path)}
                  >
                    <Zap size={14} />
                    <span>{entry.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <footer>
          <button className="ghost-button" onClick={() => void onImport()}>
            <Upload size={14} />
            导入 .js
          </button>
          <button className="text-button" onClick={onCancel}>
            取消
          </button>
        </footer>
      </div>
    </div>
  )
}

function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel
}: {
  title: string
  body: React.ReactNode
  confirmLabel: string
  cancelLabel?: string
  onConfirm: () => void
  onCancel: () => void
}): JSX.Element {
  return (
    <div className="dialog-layer">
      <div className="confirm-dialog">
        <header>
          <strong>{title}</strong>
          <button className="icon-button" onClick={onCancel}>
            <X size={16} />
          </button>
        </header>
        <div className="confirm-body">{body}</div>
        <footer>
          <button className="ghost-button" onClick={onCancel}>
            {cancelLabel ?? '取消'}
          </button>
          <button className="primary-button" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  )
}

function SettingsDialog({
  settings,
  onChange,
  onClose
}: {
  settings: UiSettings
  onChange: (next: UiSettings) => void
  onClose: () => void
}): JSX.Element {
  const update = (patch: Partial<UiSettings>): void => onChange({ ...settings, ...patch })

  return (
    <div className="dialog-layer">
      <div className="settings-dialog">
        <header>
          <div>
            <Settings size={16} />
            <strong>偏好设置</strong>
          </div>
          <button className="icon-button" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="settings-body">
          <section className="settings-section">
            <div className="settings-section-title">主题模式</div>
            <div className="settings-segment">
              {(['system', 'light', 'dark'] as const).map((mode) => (
                <button
                  key={mode}
                  className={`settings-segment-item ${settings.themeMode === mode ? 'active' : ''}`}
                  onClick={() => update({ themeMode: mode })}
                >
                  {mode === 'system' ? '跟随系统' : mode === 'light' ? '浅色' : '深色'}
                </button>
              ))}
            </div>
            <span className="settings-hint">默认跟随系统设置变化。</span>
          </section>

          <section className="settings-section">
            <div className="settings-section-title">主题配色</div>
            <div className="settings-swatches">
              {(Object.keys(ACCENT_PRESETS) as AccentKey[]).map((key) => {
                const preset = ACCENT_PRESETS[key]
                return (
                  <button
                    key={key}
                    className={`settings-swatch ${settings.accent === key ? 'active' : ''}`}
                    style={{ background: preset.accent }}
                    title={preset.label}
                    onClick={() => update({ accent: key })}
                  >
                    {settings.accent === key ? <span className="settings-swatch-mark" /> : null}
                  </button>
                )
              })}
            </div>
            <span className="settings-hint">控制按钮、强调色与活动指示。</span>
          </section>

          <section className="settings-section">
            <div className="settings-section-title">字体大小</div>
            <div className="settings-segment">
              {(Object.keys(FONT_SCALES) as FontScale[]).map((scale) => (
                <button
                  key={scale}
                  className={`settings-segment-item ${settings.fontScale === scale ? 'active' : ''}`}
                  onClick={() => update({ fontScale: scale })}
                >
                  {FONT_SCALES[scale].label} · {FONT_SCALES[scale].value}px
                </button>
              ))}
            </div>
          </section>
        </div>
        <footer>
          <button className="text-button" onClick={() => onChange(DEFAULT_SETTINGS)}>
            恢复默认
          </button>
          <button className="primary-button" onClick={onClose}>
            完成
          </button>
        </footer>
      </div>
    </div>
  )
}

function MirrorOption({
  mirror,
  checked,
  onChange
}: {
  mirror: PipMirror
  checked: boolean
  onChange: () => void
}): JSX.Element {
  return (
    <label className="mirror-option">
      <input type="radio" checked={checked} onChange={onChange} />
      <strong>{mirror.name}</strong>
      <code>{new URL(mirror.url).host}</code>
      {mirror.latencyMs ? <em>{mirror.latencyMs}ms</em> : null}
    </label>
  )
}

function PanelTitle({
  title,
  subtitle,
  children
}: {
  title: string
  subtitle?: string
  children?: React.ReactNode
}): JSX.Element {
  return (
    <div className="panel-title">
      <div>
        <strong>{title}</strong>
        {subtitle ? <span>{subtitle}</span> : null}
      </div>
      {children ? <div className="panel-tools">{children}</div> : null}
    </div>
  )
}

function EmptyState({
  icon,
  title,
  subtitle
}: {
  icon: React.ReactNode
  title: string
  subtitle: string
}): JSX.Element {
  return (
    <div className="empty-state">
      {icon}
      <strong>{title}</strong>
      <span>{subtitle}</span>
    </div>
  )
}

function stateText(state: DependencyKey | string): string {
  if (state === 'ready') return '已就绪'
  if (state === 'missing') return '缺失'
  if (state === 'blocked') return '受限'
  if (state === 'idle') return '等待'
  return '检测中'
}

function canCleanupDependency(key: DependencyKey): boolean {
  return key === 'frida-tools' || key === 'frida-server'
}
