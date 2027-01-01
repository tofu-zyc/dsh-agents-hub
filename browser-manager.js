/**
 * Long-lived AI Browser manager. Owns the Chromium process and profile lock,
 * connects Playwright and raw CDP to the same headless instance, and exposes
 * persistent tabs, precise operations, downloads, leases and human takeover.
 *
 * @module dsh-agents-hub/browser-manager
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  constants as fsConstants,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  CdpConnection,
  DEFAULT_IDLE_TIMEOUT_MIN,
  DEFAULT_VIEWPORT_HEIGHT,
  DEFAULT_VIEWPORT_WIDTH,
  MAX_ANIM_EVENTS,
  MAX_CONSOLE_LOGS,
  MAX_NETWORK_FAILURES,
  MAX_TABS,
  SCREENCAST_IDLE_STOP_MS,
  buildChromiumLaunchArgs,
  checkLinuxCjkFonts,
  defaultBrowserConfigPath,
  defaultBrowserProfileDir,
  detectBrowserExecutable,
  isContainerEnvironment,
  loadBrowserConfig,
  normalizeBrowserConfig,
  parseKeyCombo,
  resolveBrowserProxy,
  sanitizeUserAgent,
  saveBrowserConfig,
  validateNavigationUrl,
} from './browser-core.js'
import {
  SENSITIVE_AUTOCOMPLETE_RE,
  SENSITIVE_KEY_RE,
  isSensitiveFieldMeta,
  redactSensitiveText,
  safeElementLabel,
  sanitizeError,
  sanitizeProxyForDisplay,
  sanitizeUrl,
} from './browser-privacy.js'
import {
  defaultBrowserStatePath,
  loadBrowserState,
  saveBrowserState,
} from './browser-state.js'
import { classifyBrowserApproval } from './browser-policy.js'
import {
  buildLocatorCandidates,
  collectFrameInPage,
  entryMatchesFingerprint,
  findBestFrame,
  formatSnapshot,
} from './browser-snapshot.js'

const BROWSER_STATE_LABELS = Object.freeze({
  stopped: '已停止',
  starting: '启动中',
  running: '运行中',
  resident: '常驻运行',
  recovering: '正在恢复',
  stopping: '正在停止',
  error: '异常',
  human: '等待人工接管',
})

const ERROR_HINTS = Object.freeze({
  ELEMENT_NOT_FOUND: '请先调用 browser_snapshot，并使用最新快照中的 ref。',
  ELEMENT_STALE: '目标已变化或旧引用已失效，请重新调用 browser_snapshot 后重试。',
  ELEMENT_OBSCURED: '目标被遮挡。可关闭遮罩、滚动页面或重新获取快照后再操作；不要强制点击。',
  ELEMENT_DISABLED: '目标当前被禁用，请等待它可用后再操作。',
  ELEMENT_NOT_VISIBLE: '目标当前不可见，请重新获取快照确认页面状态。',
  ELEMENT_AMBIGUOUS: '存在多个同名候选，无法确认唯一目标，请重新获取快照。',
  ELEMENT_NOT_EDITABLE: '目标不可编辑，请选择文本输入框、文本域或 contenteditable 元素。',
  ELEMENT_NOT_CHECKABLE: '目标不是复选框、单选框或开关。',
  FRAME_DETACHED: '目标 iframe 已卸载，请重新获取快照。',
  PAGE_CLOSED: '标签页已关闭，请使用 browser_tabs 重新选择或创建标签页。',
  NAVIGATION_TIMEOUT: '页面导航超时，请检查网络或稍后调用 browser_wait 确认页面状态。',
  INPUT_VERIFICATION_FAILED: '页面没有保持输入结果，请确认受控表单行为后重试。',
  HUMAN_CONTROL_ACTIVE: '当前由用户接管，AI 操作已暂停；请等待用户点击继续或取消。',
  BROWSER_DISCONNECTED: '浏览器连接已断开，正在恢复或需要重新启动。',
  BROWSER_LAUNCH_FAILED: '浏览器启动失败，请检查可执行路径、代理与 Profile 占用情况。',
  BROWSER_PROFILE_LOCKED: '浏览器 Profile 正被另一个进程使用，请先关闭占用它的浏览器。',
  PERMISSION_DENIED: '当前浏览器权限模式不允许此操作。',
  PATH_NOT_ALLOWED: '文件路径不在允许访问的工作区内。',
  FILE_NOT_FOUND: '指定的本地文件不存在或不可读。',
  DOWNLOAD_NOT_FOUND: '未找到对应的下载任务。',
  DOWNLOAD_FAILED: '下载失败，请检查网络或重新触发下载。',
  DOWNLOAD_TIMEOUT: '等待下载完成超时；下载可能仍在后台继续，可稍后再次查询。',
  DIALOG_NOT_FOUND: '当前没有待处理的网页原生对话框。',
  ACTION_OUTCOME_UNKNOWN: '操作结果不明确。请先检查页面状态，不要自动重复具有副作用的操作。',
  TIMEOUT: '操作超时，请确认页面当前状态后重试。',
  INVALID_ARGUMENT: '参数无效，请检查工具调用参数。',
})

export class BrowserError extends Error {
  constructor(code, message, { retryable = false, suggestedAction = '', details = null } = {}) {
    super(message)
    this.name = 'BrowserError'
    this.code = code
    this.retryable = retryable
    this.suggestedAction = suggestedAction || ERROR_HINTS[code] || ''
    this.details = details
  }
}

function browserError(code, message, options = {}) {
  return new BrowserError(code, message, options)
}

let playwrightChromiumPromise = null

/**
 * Load Playwright only when the AI browser is actually started. A transient
 * module-load failure in the browser engine must not prevent the Hub plugin
 * itself from activating.
 */
function loadPlaywrightChromium() {
  if (!playwrightChromiumPromise) {
    playwrightChromiumPromise = import('playwright-core').then((module) => {
      const chromium = module.chromium ?? module.default?.chromium
      if (!chromium?.connectOverCDP) {
        throw browserError('BROWSER_LAUNCH_FAILED', 'Playwright Core 未导出 Chromium 接口，请重新安装插件依赖后重试。')
      }
      return chromium
    }).catch((error) => {
      // Do not cache a failed import: the next start attempt may succeed after
      // DSH or pnpm has finished updating the plugin's dependencies.
      playwrightChromiumPromise = null
      if (error instanceof BrowserError) throw error
      const detail = sanitizeError(error, 300)
      throw browserError('BROWSER_LAUNCH_FAILED', `加载 Playwright Core 失败：${detail || String(error)}`, { retryable: true })
    })
  }
  return playwrightChromiumPromise
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function isProcessAlive(pid) {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  try {
    process.kill(value, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

function killProcessTreeSync(proc, signal = 'SIGKILL') {
  if (!proc?.pid) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
        stdio: 'ignore',
      })
    } catch { /* best effort */ }
    return
  }
  try {
    process.kill(-proc.pid, signal)
  } catch {
    try { proc.kill(signal) } catch { /* best effort */ }
  }
}

function waitForProcessExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (exited) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      proc.removeListener('exit', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(false), Math.max(1, timeoutMs))
    timer.unref?.()
    proc.once('exit', onExit)
  })
}

function pathInside(parentDir, childPath) {
  const rel = relative(parentDir, childPath)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function sanitizeDownloadFilename(raw) {
  let name = String(raw || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[\r\n]/g, ' ').trim()
  name = name.replace(/[. ]+$/g, '')
  if (!name || name === '.' || name === '..') name = 'download.bin'
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`
  if (name.length > 180) {
    const ext = extname(name).slice(0, 20)
    name = name.slice(0, 180 - ext.length) + ext
  }
  return name
}

function uniqueFilePath(dir, filename) {
  const ext = extname(filename)
  const stem = filename.slice(0, filename.length - ext.length) || 'download'
  let candidate = join(dir, filename)
  for (let index = 1; index < 10_000; index += 1) {
    if (!existsSync(candidate)) return candidate
    candidate = join(dir, `${stem} (${index})${ext}`)
  }
  throw browserError('FILE_CONFLICT', '无法找到可用的下载文件名。')
}

function normalizeSiteInput(raw) {
  const input = String(raw ?? '').trim()
  if (!input) throw browserError('INVALID_ARGUMENT', '请提供要清除数据的网站地址或域名。')
  let candidate = input
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) candidate = `https://${candidate}`
  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    throw browserError('INVALID_ARGUMENT', '网站地址格式无效。')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw browserError('INVALID_ARGUMENT', '仅支持清除 HTTP / HTTPS 网站的数据。')
  }
  return { origin: parsed.origin, host: parsed.hostname.toLowerCase() }
}

/**
 * AiBrowserManager creates one Chromium instance at a time, connects both
 * Playwright and the raw CDP transport to it, and serialises lifecycle changes.
 */
export class AiBrowserManager {
  constructor({
    configPath = defaultBrowserConfigPath(),
    profileDir = defaultBrowserProfileDir(),
    statePath = defaultBrowserStatePath(configPath),
    getBlockedOrigins = () => [],
    logger = null,
    viewportWidth = DEFAULT_VIEWPORT_WIDTH,
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
    restartBaseDelayMs = 1000,
    restartMaxAttempts = 5,
    stableResetMs = 60_000,
    gracefulShutdownMs = 8000,
    gracefulTerminateMs = 3000,
    actionTimeoutMs = 10_000,
    navigationTimeoutMs = 25_000,
    defaultWorkspaceDir = process.cwd(),
  } = {}) {
    this.configPath = configPath
    this.profileDir = profileDir
    this.statePath = statePath
    this.getBlockedOrigins = getBlockedOrigins
    this.logger = logger
    this.viewportWidth = viewportWidth
    this.viewportHeight = viewportHeight
    this.restartBaseDelayMs = Math.max(20, Number(restartBaseDelayMs) || 1000)
    this.restartMaxAttempts = Math.max(1, Math.min(20, Number(restartMaxAttempts) || 5))
    this.stableResetMs = Math.max(100, Number(stableResetMs) || 60000)
    this.gracefulShutdownMs = Math.max(200, Number(gracefulShutdownMs) || 8000)
    this.gracefulTerminateMs = Math.max(200, Number(gracefulTerminateMs) || 3000)
    this.actionTimeoutMs = Math.max(500, Number(actionTimeoutMs) || 10000)
    this.navigationTimeoutMs = Math.max(1000, Number(navigationTimeoutMs) || 25000)
    this.defaultWorkspaceDir = defaultWorkspaceDir

    this.config = loadBrowserConfig(configPath)
    this.proc = null
    this.tempUserDataDir = null
    this.userDataDir = null
    this.cdp = null
    this.playwright = null
    this.playwrightContext = null
    this.browserWsUrl = null
    this.launchPromise = null
    this.stopPromise = null
    this.lifecycleQueue = Promise.resolve()
    this.launchEpoch = 0
    this.desiredState = 'stopped'
    this.state = 'stopped'
    this.stateLabel = BROWSER_STATE_LABELS.stopped
    this.startedAt = null
    this.stoppedAt = null
    this.lastExit = null
    this.lastError = null
    this.restartAttempts = 0
    this.restartTimer = null
    this.restartAt = null
    this.restoreResult = null
    this.idleTimer = null
    this.nextIdleAt = null
    this.stableTimer = null
    this.lastActivityAt = Date.now()
    this._stopping = false
    this._disposed = false
    this._handlingUnexpectedDisconnect = false
    this._profileLockPath = null
    this._profileLockToken = null
    this._pageTimers = new Set()
    this._unsubscribers = []
    this._globalStaleRefs = new Set()

    this.tabs = new Map()
    this.tabQueue = Promise.resolve()
    this.environmentInfo = null
    this.activeTabId = null
    this.tabOrder = []
    this.refCounter = 0
    this._tabRefCounters = new Map()
    this.snapshotSeq = 0

    this.latestFrame = null
    this.frameSeq = 0
    this.eventSeq = 0
    this.events = []
    this.stateSeq = 1
    this.openSeq = 0
    this.lastAutoOpen = null
    this.pollWaiters = new Set()

    this.screencastSessionId = null
    this.screencastStopTimer = null
    this.fallbackShotTimer = null
    this.lastFrameReceivedAt = 0
    this.lastViewerPollAt = 0

    this.humanWait = null
    this._humanPending = false
    this.activeAiOps = 0
    this._opsDrainWaiters = new Set()
    this.leases = new Map()
    this.downloads = new Map()
    this.downloadGuidMap = new Map()
    this.downloadSeq = 0
    this.recentDownloads = []

    this._onProcessExit = () => {
      try { clearTimeout(this.idleTimer) } catch { /* ignore */ }
      try { clearTimeout(this.restartTimer) } catch { /* ignore */ }
      if (this.proc) killProcessTreeSync(this.proc, 'SIGKILL')
    }
    process.once('exit', this._onProcessExit)
  }

  // ── State, timers & lifecycle primitives ─────────────────────────────────

  _setState(next, { error = undefined } = {}) {
    this.state = next
    if (error !== undefined) this.lastError = error ? sanitizeError(error, 600) : null
    this.stateLabel = next === 'running' && this.config.idleTimeoutMinutes === 0
      ? BROWSER_STATE_LABELS.resident
      : (BROWSER_STATE_LABELS[next] || next)
    this._bumpState()
  }

  _bumpState() {
    this.stateSeq += 1
    this._wakeWaiters()
  }

  _emitAnim(type, payload = {}) {
    this.eventSeq += 1
    const safePayload = { ...payload }
    if (safePayload.label) safePayload.label = redactSensitiveText(safePayload.label, 80)
    const ev = {
      seq: this.eventSeq,
      type,
      at: Date.now(),
      tabId: this.activeTabId,
      ...safePayload,
    }
    this.events.push(ev)
    if (this.events.length > MAX_ANIM_EVENTS) {
      this.events.splice(0, this.events.length - MAX_ANIM_EVENTS)
    }
    this._wakeWaiters()
    return ev
  }

  _triggerAutoOpen(sessionId, reason, url) {
    if (!this.config.autoOpenSidebar) return
    this.openSeq += 1
    this.lastAutoOpen = {
      seq: this.openSeq,
      sessionId: sessionId ? String(sessionId) : '',
      reason: redactSensitiveText(reason || '', 200),
      url: sanitizeUrl(url),
      at: Date.now(),
    }
    this._bumpState()
  }

  _wakeWaiters() {
    if (this.pollWaiters.size === 0) return
    const waiters = [...this.pollWaiters]
    this.pollWaiters.clear()
    for (const wake of waiters) {
      try { wake() } catch { /* ignore */ }
    }
  }

  _clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.nextIdleAt = null
  }

  _clearStableTimer() {
    if (this.stableTimer) {
      clearTimeout(this.stableTimer)
      this.stableTimer = null
    }
  }

  _clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.restartAt = null
  }

  _activeLeases() {
    const now = Date.now()
    for (const [id, lease] of this.leases) {
      if (lease.expiresAt <= now) this.leases.delete(id)
    }
    return [...this.leases.values()]
  }

  _hasActiveDownload() {
    return [...this.downloads.values()].some(item => ['inProgress', 'pending', 'finalizing'].includes(item.state))
  }

  _touch() {
    this.lastActivityAt = Date.now()
    this._scheduleIdleCheck()
  }

  _scheduleIdleCheck(delayOverrideMs = null) {
    this._clearIdleTimer()
    if (this._disposed || this.state !== 'running' || !this.proc) return
    const timeoutMin = Number(this.config.idleTimeoutMinutes)
    if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) return
    const timeoutMs = timeoutMin * 60_000
    let deadline = this.lastActivityAt + timeoutMs
    if (!this.humanWait && !this._humanPending && this.activeAiOps === 0) {
      const leases = this._activeLeases()
      if (leases.length > 0) {
        const earliestExpiry = Math.min(...leases.map(lease => lease.expiresAt))
        deadline = Math.max(deadline, earliestExpiry)
      }
    }
    const next = delayOverrideMs !== null ? Date.now() + Math.max(50, delayOverrideMs) : deadline
    this.nextIdleAt = next
    const delay = Math.min(2_147_000_000, Math.max(50, next - Date.now()))
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this._disposed) return
      void this._checkIdle()
    }, delay)
    this.idleTimer.unref?.()
  }

  async _checkIdle() {
    if (this._disposed || this.state !== 'running' || !this.proc) return
    const timeoutMin = Number(this.config.idleTimeoutMinutes)
    if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) return
    this._activeLeases()
    if (this.humanWait || this._humanPending || this.activeAiOps > 0) {
      this.nextIdleAt = null
      return
    }
    const leases = [...this.leases.values()]
    if (leases.length > 0) {
      const nextExpiry = Math.min(...leases.map(lease => lease.expiresAt))
      this._scheduleIdleCheck(Math.max(50, nextExpiry - Date.now()))
      return
    }
    if (this._hasActiveDownload()) {
      this.nextIdleAt = null
      return
    }
    if (this._hasActiveViewer()) {
      this._scheduleIdleCheck(2500)
      return
    }
    const idleMs = Date.now() - this.lastActivityAt
    if (idleMs < timeoutMin * 60_000) {
      this._scheduleIdleCheck(Math.max(50, timeoutMin * 60_000 - idleMs))
      return
    }
    this.logger?.info?.(`ai-browser: idle ${timeoutMin}m, recycling background Chromium`)
    await this.stop({ intentional: true, reason: 'idle-timeout' }).catch(() => {})
  }

  _releaseLeaseOnExpiry(leaseId) {
    this.leases.delete(leaseId)
    this._scheduleIdleCheck()
    this._bumpState()
  }

  _opsDrained() {
    if (this.activeAiOps > 0) return
    for (const resolve of this._opsDrainWaiters) {
      try { resolve() } catch { /* ignore */ }
    }
    this._opsDrainWaiters.clear()
  }

  _waitForActiveAiOps() {
    if (this.activeAiOps === 0) return Promise.resolve()
    return new Promise(resolve => this._opsDrainWaiters.add(resolve))
  }

  async _withAiOperation(fn, { allowWhileHuman = false } = {}) {
    if (!allowWhileHuman && (this.humanWait || this._humanPending)) {
      throw browserError('HUMAN_CONTROL_ACTIVE', '浏览器正在等待或正在结束人工接管，AI 操作已暂停。')
    }
    this.activeAiOps += 1
    this._touch()
    try {
      return await fn()
    } finally {
      this.activeAiOps = Math.max(0, this.activeAiOps - 1)
      this._touch()
      this._opsDrained()
    }
  }

  _enqueueLifecycle(fn) {
    const run = this.lifecycleQueue.then(fn, fn)
    this.lifecycleQueue = run.then(() => {}, () => {})
    return run
  }

  _getBlockedOriginsList() {
    try {
      const list = this.getBlockedOrigins?.()
      return Array.isArray(list) ? list.filter(Boolean) : []
    } catch {
      return []
    }
  }

  _publicUrl(url) {
    return sanitizeUrl(url)
  }

  _publicTabs(ownerId) {
    return this.tabOrder
      .map(id => this.tabs.get(id))
      .filter(tab => tab && (!ownerId || tab.ownerId === ownerId))
      .map(t => ({
        id: t.id,
        url: this._publicUrl(t.url || 'about:blank'),
        title: redactSensitiveText(t.title || (t.url && t.url !== 'about:blank' ? this._publicUrl(t.url) : '新标签页'), 160),
        loading: Boolean(t.loading),
        canGoBack: Boolean(t.canGoBack),
        canGoForward: Boolean(t.canGoForward),
        pinned: t.pinned === true,
        dialogOpen: Boolean(t.dialog),
      }))
  }

  _publicConfig() {
    return {
      ...this.config,
      proxyServer: sanitizeProxyForDisplay(this.config.proxyServer),
    }
  }

  status() {
    if (!this.environmentInfo || Date.now() >= this.environmentInfo.expiresAt) {
      this.environmentInfo = {
        detected: detectBrowserExecutable(this.config.customExecutable),
        cjk: checkLinuxCjkFonts(),
        isContainer: isContainerEnvironment(),
        expiresAt: Date.now() + 60_000,
      }
    }
    const { detected, cjk, isContainer } = this.environmentInfo
    const running = Boolean(this.proc && this.cdp && !this.cdp.closed && this.playwright && ['running', 'recovering'].includes(this.state))
    const leases = this._activeLeases()
    const proxy = resolveBrowserProxy(this.config)
    const proxyDisplay = { ...proxy, server: sanitizeProxyForDisplay(proxy.server) }
    const effectiveState = this.humanWait ? 'human' : this.state
    return {
      running,
      state: effectiveState,
      stateLabel: this.humanWait
        ? BROWSER_STATE_LABELS.human
        : (this.state === 'running' && Number(this.config.idleTimeoutMinutes) === 0
            ? BROWSER_STATE_LABELS.resident
            : (BROWSER_STATE_LABELS[this.state] || this.state)),
      resident: running && Number(this.config.idleTimeoutMinutes) === 0,
      restoring: this.state === 'recovering',
      startedAt: this.startedAt,
      uptimeMs: running && this.startedAt ? Math.max(0, Date.now() - this.startedAt) : 0,
      stoppedAt: this.stoppedAt,
      installed: Boolean(detected),
      executable: detected?.executable || '',
      browserName: detected?.name || '',
      executableSource: detected?.source || '',
      platform: process.platform,
      isContainer,
      cjkFonts: cjk,
      profileDir: this.config.persistProfile ? this.profileDir : '(临时 Profile)',
      dataDir: this.userDataDir || (this.config.persistProfile ? this.profileDir : ''),
      persistentProfile: Boolean(this.config.persistProfile),
      temporaryProfile: !this.config.persistProfile,
      profilePersisted: Boolean(this.config.persistProfile),
      downloadDir: this.config.downloadDir,
      permissionMode: this.config.permissionMode,
      proxy: proxyDisplay,
      config: this._publicConfig(),
      viewport: { width: this.viewportWidth, height: this.viewportHeight },
      tabs: running ? this._publicTabs() : [],
      activeTabId: running ? this.activeTabId : null,
      humanWait: this.humanWait
        ? {
            id: this.humanWait.id,
            reason: this.humanWait.reason,
            url: this._publicUrl(this.humanWait.url),
            startedAt: this.humanWait.startedAt,
            phase: this.humanWait.phase || 'waiting',
          }
        : null,
      autoOpen: this.lastAutoOpen,
      idleTimeoutMinutes: this.config.idleTimeoutMinutes,
      nextIdleAt: this.nextIdleAt,
      idleProtected: Boolean(this.humanWait || this._humanPending || this.activeAiOps > 0 || leases.length > 0 || this._hasActiveDownload()),
      activeOperations: this.activeAiOps,
      taskLeaseCount: leases.length,
      downloadingCount: [...this.downloads.values()].filter(item => ['inProgress', 'pending', 'finalizing'].includes(item.state)).length,
      leases: leases.map(lease => ({
        id: lease.id,
        label: lease.label,
        expiresAt: lease.expiresAt,
        createdAt: lease.createdAt,
      })),
      restartAttempts: this.restartAttempts,
      restartAt: this.restartAt,
      restoreResult: this.restoreResult,
      lastExit: this.lastExit,
      lastError: this.lastError,
      pendingDialog: this.activeTabId ? (this.tabs.get(this.activeTabId)?.dialog
        ? { type: this.tabs.get(this.activeTabId).dialog.type, message: this.tabs.get(this.activeTabId).dialog.message }
        : null) : null,
      stateSeq: this.stateSeq,
      frameSeq: this.frameSeq,
      eventSeq: this.eventSeq,
    }
  }

  approvalReason(toolName, args = {}, sessionId = '') {
    let refEntry = null
    try {
      const tab = [...this.tabs.values()].find(item => (!sessionId || item.ownerId === sessionId) && item.selected)
        ?? [...this.tabs.values()].filter(item => !sessionId || item.ownerId === sessionId).at(-1)
      if (tab && typeof args.ref === 'string') {
        refEntry = tab.refMap.get(String(args.ref).trim().replace(/^@/, '')) || null
      }
      if (!refEntry && tab && typeof args.fromRef === 'string') {
        refEntry = tab.refMap.get(String(args.fromRef).trim().replace(/^@/, '')) || null
      }
    } catch { /* no live tab */ }
    return classifyBrowserApproval({ toolName, args, config: this.config, refEntry })
  }

  _profileLockFile() {
    return join(dirname(this.profileDir), `.${basename(this.profileDir)}.dsh-browser.lock`)
  }

  _acquireProfileLock() {
    if (!this.config.persistProfile) return
    const lockPath = this._profileLockFile()
    if (this._profileLockToken) {
      try {
        const existing = JSON.parse(readFileSync(lockPath, 'utf8'))
        if (existing.token === this._profileLockToken) return
      } catch {
        // The lock disappeared or was corrupted; recreate it below.
      }
      this._profileLockToken = null
    }
    mkdirSync(dirname(lockPath), { recursive: true })
    const token = randomUUID()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const fd = openSync(lockPath, 'wx')
        try {
          writeFileSync(fd, JSON.stringify({
            version: 1,
            managerPid: process.pid,
            browserPid: null,
            token,
            profileDir: this.profileDir,
            createdAt: Date.now(),
          }, null, 2), 'utf8')
          fsyncSync(fd)
        } finally {
          closeSync(fd)
        }
        this._profileLockPath = lockPath
        this._profileLockToken = token
        return
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err
        let existing = null
        try { existing = JSON.parse(readFileSync(lockPath, 'utf8')) } catch { existing = null }
        if (existing && (isProcessAlive(existing.managerPid) || isProcessAlive(existing.browserPid))) {
          throw browserError(
            'BROWSER_PROFILE_LOCKED',
            '该浏览器 Profile 正被另一个 DSH 或 Chromium 进程使用，已阻止并发启动以保护登录数据。',
            { details: { profileDir: this.profileDir } },
          )
        }
        try { unlinkSync(lockPath) } catch (unlinkErr) {
          if (unlinkErr?.code !== 'ENOENT') throw unlinkErr
        }
      }
    }
    throw browserError('BROWSER_PROFILE_LOCKED', '无法取得浏览器 Profile 独占锁。')
  }

  _updateProfileLockBrowserPid(pid) {
    if (!this._profileLockToken || !this._profileLockPath) return
    try {
      const current = JSON.parse(readFileSync(this._profileLockPath, 'utf8'))
      if (current.token !== this._profileLockToken) return
      writeFileSync(this._profileLockPath, JSON.stringify({
        ...current,
        browserPid: pid || null,
        updatedAt: Date.now(),
      }, null, 2), 'utf8')
    } catch { /* best effort */ }
  }

  _releaseProfileLock() {
    const lockPath = this._profileLockPath
    const token = this._profileLockToken
    this._profileLockPath = null
    this._profileLockToken = null
    if (!lockPath || !token) return
    try {
      const current = JSON.parse(readFileSync(lockPath, 'utf8'))
      if (current.token === token) unlinkSync(lockPath)
    } catch { /* already gone or replaced */ }
  }

  _launchWasCancelled(epoch) {
    return this._disposed || epoch !== this.launchEpoch || this.desiredState === 'stopped' || this._stopping
  }

  _bindProcessLifecycle(proc, epoch) {
    this._stderrTail = ''
    proc.stderr?.on('data', (chunk) => {
      this._stderrTail = `${this._stderrTail}${String(chunk)}`.slice(-8192)
    })
    proc.once('error', (err) => {
      if (this.proc === proc) {
        this.logger?.warn?.(`ai-browser: spawn error ${sanitizeError(err)}`)
      }
    })
    proc.once('exit', (code, signal) => {
      this._handleProcessExit(proc, code, signal, epoch)
    })
  }

  async _waitForWsUrl(proc, timeoutMs, epoch) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      const match = String(this._stderrTail || '').match(/DevTools listening on (ws:\/\/[^\s]+)/i)
      if (match) return match[1]
      if (this._launchWasCancelled(epoch)) {
        throw browserError('LAUNCH_CANCELLED', '浏览器启动已取消。')
      }
      if (proc.exitCode !== null || proc.signalCode) {
        throw browserError('BROWSER_LAUNCH_FAILED', `浏览器在启动阶段退出（code=${proc.exitCode}, signal=${proc.signalCode}）。${redactSensitiveText(this._stderrTail.slice(-240), 240)}`)
      }
      await sleep(50)
    }
    throw browserError('BROWSER_LAUNCH_FAILED', `启动 Chromium 超时（未获取到 CDP 监听地址）。${redactSensitiveText(this._stderrTail.slice(-240), 240)}`)
  }

  _recordGlobalStaleRefs(tab) {
    if (!tab?.refMap) return
    for (const ref of tab.refMap.keys()) {
      this._globalStaleRefs.add(ref)
      if (this._globalStaleRefs.size > 2000) {
        const first = this._globalStaleRefs.values().next().value
        if (first) this._globalStaleRefs.delete(first)
      }
    }
  }

  _invalidateRefs(tab, reason = 'navigation') {
    if (!tab) return
    for (const ref of tab.refMap.keys()) {
      tab.staleRefs.add(ref)
      this._globalStaleRefs.add(ref)
    }
    while (tab.staleRefs.size > 500) {
      const first = tab.staleRefs.values().next().value
      if (first) tab.staleRefs.delete(first)
    }
    tab.refMap.clear()
    tab.snapshotGen += 1
    if (reason === 'navigation') tab.documentVersion += 1
  }

  _findTabBySession(sessionId) {
    if (!sessionId) return null
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId) return tab
    }
    return null
  }

  _findTabByPage(page) {
    for (const tab of this.tabs.values()) {
      if (tab.page === page) return tab
    }
    return null
  }

  _removePageListeners(tab) {
    if (!tab?.page) return
    try { tab.page.removeListener('dialog', tab.onDialog) } catch { /* ignore */ }
    try { tab.page.removeListener('close', tab.onPageClose) } catch { /* ignore */ }
  }

  _dropTab(tab, reason = 'closed') {
    if (!tab) return
    this._removePageListeners(tab)
    if (tab.dialog) tab.dialog = null
    this.tabs.delete(tab.id)
    this.tabOrder = this.tabOrder.filter(id => id !== tab.id)
    this._recordGlobalStaleRefs(tab)
    if (this.activeTabId === tab.id) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] || null
      if (this.activeTabId && this._hasActiveViewer()) void this._ensureScreencast()
    }
    if (this.humanWait?.tabId === tab.id && reason !== 'shutdown') {
      void this._finishHuman('closed', { refresh: false })
    }
  }

  _handleProcessExit(proc, code, signal, epoch) {
    if (this.proc !== proc) return
    const disconnectRecovery = this._handlingUnexpectedDisconnect && !this._disposed && this.desiredState === 'running'
    const unexpected = disconnectRecovery || (!this._stopping && !this._disposed && this.desiredState === 'running' && epoch === this.launchEpoch)
    this.lastExit = { code, signal, at: Date.now(), unexpected, reason: unexpected ? 'unexpected-exit' : (this._stopping ? 'stopped' : 'launch-failed') }
    this.proc = null
    this.browserWsUrl = null
    this._clearIdleTimer()
    this._clearStableTimer()
    this._stopScreencastInternal()
    this.latestFrame = null
    try { this.cdp?.close() } catch { /* ignore */ }
    this.cdp = null
    try { this.playwright?.removeAllListeners?.('disconnected') } catch { /* ignore */ }
    try { this.playwrightContext?.removeAllListeners?.('page') } catch { /* ignore */ }
    this.playwright = null
    this.playwrightContext = null
    for (const tab of this.tabs.values()) {
      this._removePageListeners(tab)
      this._recordGlobalStaleRefs(tab)
    }
    this.tabs.clear()
    this.tabOrder = []
    this.activeTabId = null
    this._markDownloadsInterrupted('browser-disconnected')
    if (this.humanWait) {
      this._finishHuman(unexpected ? 'disconnected' : 'stopped', { refresh: false }).catch(() => {})
    }
    if (unexpected) {
      this.lastError = `浏览器进程异常退出（code=${code}, signal=${signal}）。`
      if (disconnectRecovery) {
        this._bumpState()
      } else if (this.config.autoRestartOnCrash) {
        this._scheduleAutoRestart('process-exit')
      } else {
        this._releaseProfileLock()
        this._setState('error', { error: this.lastError })
      }
    } else if (!this._stopping) {
      this._releaseProfileLock()
      this._setState(this.desiredState === 'stopped' ? 'stopped' : 'error', { error: this.desiredState === 'stopped' ? null : this.lastError })
    } else {
      this._bumpState()
    }
  }

  _markDownloadsInterrupted(reason) {
    for (const item of this.downloads.values()) {
      if (['inProgress', 'pending', 'finalizing'].includes(item.state)) {
        item.state = 'failed'
        item.error = reason
        item.finishedAt = Date.now()
        this._notifyDownloadWaiters(item)
        this._rememberDownload(item)
      }
    }
  }

  _downloadSummary(item) {
    if (!item) return null
    return {
      id: item.id,
      url: sanitizeUrl(item.url || ''),
      filename: item.filename || item.suggestedFilename || 'download.bin',
      state: item.state,
      receivedBytes: Number(item.receivedBytes) || 0,
      totalBytes: Number(item.totalBytes) || 0,
      percent: item.percent === null || item.percent === undefined ? null : item.percent,
      startedAt: item.startedAt || 0,
      finishedAt: item.finishedAt || null,
      ...(item.error ? { error: redactSensitiveText(item.error, 200) } : {}),
      ...(item.savedPath ? { savedPath: item.savedPath } : {}),
    }
  }

  _notifyDownloadWaiters(item) {
    const waiters = item.waiters ? [...item.waiters] : []
    if (item.waiters) item.waiters.length = 0
    for (const waiter of waiters) {
      try { waiter() } catch { /* ignore */ }
    }
  }

  _rememberDownload(item) {
    const summary = this._downloadSummary(item)
    this.recentDownloads = this.recentDownloads.filter(entry => entry.id !== item.id)
    this.recentDownloads.unshift(summary)
    this.recentDownloads = this.recentDownloads.slice(0, 40)
    for (const [id, value] of this.downloads) {
      if (!['inProgress', 'pending', 'finalizing'].includes(value.state) && this.downloads.size > 60) {
        this.downloads.delete(id)
        if (value.guid) this.downloadGuidMap.delete(value.guid)
      }
    }
  }

  _scheduleAutoRestart(reason) {
    if (this._disposed || this.desiredState !== 'running' || !this.config.autoRestartOnCrash || this.restartTimer || this.launchPromise) return
    if (this.restartAttempts >= this.restartMaxAttempts) {
      this._releaseProfileLock()
      this._setState('error', { error: `浏览器连续异常退出，已达到自动恢复上限（${this.restartMaxAttempts} 次）。请检查配置后手动启动。` })
      return
    }
    this.restartAttempts += 1
    const delay = Math.min(30_000, this.restartBaseDelayMs * (2 ** (this.restartAttempts - 1)))
    this.restartAt = Date.now() + delay
    this._setState('recovering', {
      error: `浏览器异常（${reason}），将在 ${Math.max(1, Math.ceil(delay / 1000))} 秒后进行第 ${this.restartAttempts}/${this.restartMaxAttempts} 次自动恢复。`,
    })
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      this.restartAt = null
      if (this._disposed || this.desiredState !== 'running' || !this.config.autoRestartOnCrash) return
      this._runAutoRestartLaunch()
    }, delay)
    this.restartTimer.unref?.()
  }

  _runAutoRestartLaunch() {
    if (this.launchPromise) return
    const launch = this._enqueueLifecycle(() => this._launchInternal({ recovery: true }))
    this.launchPromise = launch
    void launch.catch(() => {
      if (this.desiredState === 'running' && !this._disposed && this.config.autoRestartOnCrash) {
        this._scheduleAutoRestart('launch-failed')
      }
    }).finally(() => {
      if (this.launchPromise === launch) this.launchPromise = null
    })
  }

  async _handleUnexpectedDisconnect(source) {
    if (this._disposed || this._stopping || this.desiredState !== 'running' || this._handlingUnexpectedDisconnect) return
    this._handlingUnexpectedDisconnect = true
    this._stopping = true
    this._clearRestartTimer()
    this._clearIdleTimer()
    this._clearStableTimer()
    const proc = this.proc
    this.lastError = `浏览器调试连接异常断开（${source}）。`
    this.logger?.warn?.(`ai-browser: unexpected disconnect (${source}); recovering`)
    try {
      if (this.playwright) {
        await Promise.race([
          Promise.resolve(this.playwright.close()).catch(() => {}),
          sleep(1500),
        ])
      }
      try { this.cdp?.close() } catch { /* ignore */ }
      if (proc && proc.exitCode === null) {
        try { proc.kill('SIGTERM') } catch { /* ignore */ }
        if (!await waitForProcessExit(proc, 1500)) {
          killProcessTreeSync(proc, 'SIGKILL')
          await waitForProcessExit(proc, 2000)
        }
      }
    } finally {
      await this._cleanupRuntimeResources({ keepLock: true })
      this._stopping = false
      this._handlingUnexpectedDisconnect = false
      if (this._disposed || this.desiredState === 'stopped') {
        this._setState('stopped', { error: null })
      } else if (this.config.autoRestartOnCrash) {
        this._scheduleAutoRestart(source)
      } else {
        this._releaseProfileLock()
        this._setState('error', { error: this.lastError })
      }
    }
  }

  async _cleanupRuntimeResources({ keepLock = false } = {}) {
    this._clearIdleTimer()
    this._clearStableTimer()
    this._stopScreencastInternal()
    if (this.screencastStopTimer) {
      clearTimeout(this.screencastStopTimer)
      this.screencastStopTimer = null
    }
    for (const timer of this._pageTimers) clearTimeout(timer)
    this._pageTimers.clear()
    for (const off of this._unsubscribers.splice(0)) {
      try { off() } catch { /* ignore */ }
    }
    const pw = this.playwright
    const context = this.playwrightContext
    if (context) {
      try { context.removeListener('page', this._onExternalPageHandler) } catch { /* ignore */ }
    }
    if (pw) {
      try { pw.removeListener('disconnected', this._onPlaywrightDisconnect) } catch { /* ignore */ }
      try { await Promise.race([Promise.resolve(pw.close()).catch(() => {}), sleep(800)]) } catch { /* ignore */ }
    }
    this.playwright = null
    this.playwrightContext = null
    const cdp = this.cdp
    this.cdp = null
    try { cdp?.close() } catch { /* ignore */ }
    const proc = this.proc
    this.proc = null
    if (proc && proc.exitCode === null) {
      killProcessTreeSync(proc, 'SIGKILL')
      await waitForProcessExit(proc, 1500)
    }
    for (const tab of this.tabs.values()) {
      this._removePageListeners(tab)
      this._recordGlobalStaleRefs(tab)
    }
    this.tabs.clear()
    this.tabOrder = []
    this.activeTabId = null
    this.latestFrame = null
    this.screencastSessionId = null
    this.lastFrameReceivedAt = 0
    this._markDownloadsInterrupted('browser-stopped')
    if (this.humanWait) await this._finishHuman('stopped', { refresh: false }).catch(() => {})
    this._humanPending = false
    this._opsDrained()
    if (!keepLock) this._releaseProfileLock()
    if (this.tempUserDataDir) {
      const temp = this.tempUserDataDir
      this.tempUserDataDir = null
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          if (existsSync(temp)) rmSync(temp, { recursive: true, force: true, maxRetries: 2, retryDelay: 150 })
          if (!existsSync(temp)) break
        } catch { /* Chromium may hold files briefly on Windows */ }
        await sleep(180)
      }
    }
    this.userDataDir = this.config.persistProfile ? this.profileDir : null
  }

  async _launchInternal({ recovery = false } = {}) {
    if (this._disposed) throw browserError('BROWSER_DISCONNECTED', 'AI 浏览器管理器已释放。')
    if (this.proc && this.cdp && this.playwright && !this.cdp.closed && this.state === 'running') {
      return this.tabs.get(this.activeTabId)
    }
    const epoch = ++this.launchEpoch
    this._clearRestartTimer()
    this._stopping = false
    this._setState(recovery ? 'recovering' : 'starting', { error: null })
    let detected = null
    try {
      detected = detectBrowserExecutable(this.config.customExecutable)
      if (!detected) {
        const hint = process.platform === 'linux'
          ? '未检测到 Chrome / Chromium / Edge。请在服务器执行 `sudo apt install -y chromium`（或 `chromium-browser`），或在「插件 → dsh-agents-hub → 设置」中手动指定可执行文件路径。'
          : '未检测到本地 Chrome / Edge / Chromium。请安装后重试，或在「插件 → dsh-agents-hub → 设置」中指定可执行文件路径。'
        throw browserError('BROWSER_LAUNCH_FAILED', hint)
      }
      const chromium = await loadPlaywrightChromium()
      let userDataDir
      if (this.config.persistProfile) {
        mkdirSync(this.profileDir, { recursive: true })
        this._acquireProfileLock()
        userDataDir = this.profileDir
      } else {
        userDataDir = join(tmpdir(), `dsh-ai-browser-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`)
        mkdirSync(userDataDir, { recursive: true })
        this.tempUserDataDir = userDataDir
      }
      this.userDataDir = userDataDir
      if (this._launchWasCancelled(epoch)) throw browserError('LAUNCH_CANCELLED', '浏览器启动已取消。')

      const resolvedProxy = resolveBrowserProxy(this.config)
      const args = buildChromiumLaunchArgs({
        userDataDir,
        viewportWidth: this.viewportWidth,
        viewportHeight: this.viewportHeight,
        proxy: resolvedProxy,
        isContainer: isContainerEnvironment(),
      })
      const proc = spawn(detected.executable, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
      this.proc = proc
      this._bindProcessLifecycle(proc, epoch)
      this._updateProfileLockBrowserPid(proc.pid)

      const wsUrl = await this._waitForWsUrl(proc, 20_000, epoch)
      if (this._launchWasCancelled(epoch)) throw browserError('LAUNCH_CANCELLED', '浏览器启动已取消。')
      const cdp = new CdpConnection(wsUrl)
      await cdp.connect()
      this.cdp = cdp
      this.browserWsUrl = wsUrl
      this._bindGlobalEvents(cdp)
      this._unsubscribers.push(cdp.on('__close', () => {
        if (this.cdp === cdp && !this._stopping && !this._disposed && this.desiredState === 'running' && this.state === 'running') {
          void this._handleUnexpectedDisconnect('cdp-websocket')
        }
      }))

      const browser = await chromium.connectOverCDP(wsUrl, { timeout: 20_000 })
      if (this._launchWasCancelled(epoch)) {
        await browser.close().catch(() => {})
        throw browserError('LAUNCH_CANCELLED', '浏览器启动已取消。')
      }
      this.playwright = browser
      const context = browser.contexts()[0]
      if (!context) throw browserError('BROWSER_LAUNCH_FAILED', 'Chromium 未提供可用的默认浏览器上下文。')
      this.playwrightContext = context
      this._onPlaywrightDisconnect = () => {
        if (this.playwright === browser && !this._stopping && !this._disposed && this.desiredState === 'running' && this.state === 'running') {
          void this._handleUnexpectedDisconnect('playwright')
        }
      }
      browser.on('disconnected', this._onPlaywrightDisconnect)
      this._onExternalPageHandler = (page) => {
        const timer = setTimeout(() => {
          this._pageTimers.delete(timer)
          if (this._disposed || this._stopping || !this.playwrightContext) return
          if (!this._findTabByPage(page) && !page.isClosed()) void this._attachExternalPage(page)
        }, 120)
        timer.unref?.()
        this._pageTimers.add(timer)
      }
      context.on('page', this._onExternalPageHandler)

      mkdirSync(this.config.downloadDir, { recursive: true })
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        downloadPath: this.config.downloadDir,
        eventsEnabled: true,
      }).catch(() => {})

      let initialPage = context.pages()[0]
      if (!initialPage) initialPage = await context.newPage()
      let initialTab = await this._attachPlaywrightPage(initialPage, { ownerId: '' })

      this.restoreResult = null
      if (this.config.persistProfile && this.config.restoreTabs) {
        const saved = loadBrowserState(this.statePath)
        if (saved.tabs.length > 0) {
          this._setState('recovering', { error: null })
          initialTab = await this._restorePersistedTabs(saved, initialTab)
        }
      }
      if (this._launchWasCancelled(epoch)) throw browserError('LAUNCH_CANCELLED', '浏览器启动已取消。')

      this._stopping = false
      this.startedAt = Date.now()
      this.stoppedAt = null
      this.lastError = null
      this._setState('running', { error: null })
      this._touch()
      this._scheduleIdleCheck()
      this._clearStableTimer()
      this.stableTimer = setTimeout(() => {
        if (this.proc === proc && this.state === 'running') {
          this.restartAttempts = 0
          this.restartAt = null
          this._bumpState()
        }
        this.stableTimer = null
      }, this.stableResetMs)
      this.stableTimer.unref?.()
      this._emitAnim('idle', { label: '浏览器已就绪' })
      if (this.state === 'running' && Number(this.config.idleTimeoutMinutes) === 0) {
        this.stateLabel = BROWSER_STATE_LABELS.resident
      }
      this._bumpState()
      return initialTab ?? this.tabs.get(this.activeTabId)
    } catch (err) {
      if (err?.code === 'LAUNCH_CANCELLED') {
        await this._cleanupRuntimeResources({ keepLock: false })
        if (!this._disposed && this.desiredState === 'stopped') this._setState('stopped', { error: null })
        throw err
      }
      await this._cleanupRuntimeResources({ keepLock: false })
      const wrapped = err instanceof BrowserError
        ? err
        : browserError('BROWSER_LAUNCH_FAILED', sanitizeError(err, 600))
      this._setState('error', { error: wrapped.message })
      throw wrapped
    }
  }

  async ensureRunning() {
    if (this._disposed) throw browserError('BROWSER_DISCONNECTED', 'AI 浏览器管理器已释放。')
    this.desiredState = 'running'
    this._touch()
    if (this.proc && this.cdp && !this.cdp.closed && this.playwright && this.activeTabId && this.tabs.has(this.activeTabId)) {
      return this.tabs.get(this.activeTabId)
    }
    this._clearRestartTimer()
    if (this.launchPromise) {
      await this.launchPromise.catch(() => {})
      const current = this.tabs.get(this.activeTabId)
      if (current) return current
    }
    if (this.launchPromise) {
      await this.launchPromise.catch(() => {})
      const current = this.tabs.get(this.activeTabId)
      if (current) return current
    }
    const launch = this._enqueueLifecycle(() => this._launchInternal({ recovery: this.state === 'recovering' && this.restartAttempts > 0 }))
    this.launchPromise = launch
    try {
      await launch
    } finally {
      if (this.launchPromise === launch) this.launchPromise = null
    }
    const tab = this.tabs.get(this.activeTabId)
    if (!tab) throw browserError('BROWSER_DISCONNECTED', '浏览器启动后未找到可用标签页，请重试。')
    this._touch()
    return tab
  }

  async startFromBoot() {
    if (this._disposed) return this.status()
    this.desiredState = 'running'
    this.restartAttempts = 0
    await this.ensureRunning()
    return this.status()
  }

  async stop({ intentional = true, reason = 'user', keepDesired = false } = {}) {
    if (this._disposed && reason !== 'dispose') return
    if (intentional) {
      if (!keepDesired) this.desiredState = 'stopped'
      this.launchEpoch += 1
      this._clearRestartTimer()
      if (!keepDesired) this.restartAttempts = 0
      this._clearIdleTimer()
      this._clearStableTimer()
    }
    if (this.stopPromise) return this.stopPromise
    const pendingLaunch = this.launchPromise
    const run = this._enqueueLifecycle(async () => {
      if (pendingLaunch) await pendingLaunch.catch(() => {})
      await this._stopInternal({ intentional, reason, keepDesired })
    })
    const wrapped = run.finally(() => {
      if (this.stopPromise === wrapped) this.stopPromise = null
    })
    this.stopPromise = wrapped
    return wrapped
  }

  async _stopInternal({ intentional = true, reason = 'user', keepDesired = false } = {}) {
    if (this._disposed && reason !== 'dispose') return
    this._stopping = true
    this._clearIdleTimer()
    this._clearStableTimer()
    this._clearRestartTimer()
    this._stopScreencastInternal()
    if (this.screencastStopTimer) {
      clearTimeout(this.screencastStopTimer)
      this.screencastStopTimer = null
    }
    if (!keepDesired) this.desiredState = 'stopped'
    const wasActive = Boolean(this.proc || this.cdp || this.playwright)
    if (wasActive) this._setState('stopping', { error: null })

    if (this.config.persistProfile && this.tabs.size > 0) {
      try {
        saveBrowserState(this.statePath, this.tabOrder, this.tabs, this.activeTabId)
      } catch (err) {
        this.logger?.warn?.(`ai-browser: save tabs failed ${sanitizeError(err)}`)
      }
    }
    if (this.humanWait) await this._finishHuman(intentional ? 'stopped' : 'cancelled', { refresh: false }).catch(() => {})
    this._humanPending = false

    const proc = this.proc
    const cdp = this.cdp
    const pw = this.playwright
    if (cdp && !cdp.closed) {
      try { await cdp.send('Browser.close', {}, undefined, 2000) } catch { /* normal shutdown closes the socket */ }
    }
    let exited = proc ? await waitForProcessExit(proc, this.gracefulShutdownMs) : true
    if (!exited && pw) {
      try {
        await Promise.race([Promise.resolve(pw.close()).catch(() => {}), sleep(1500)])
      } catch { /* ignore */ }
      exited = proc ? await waitForProcessExit(proc, 1200) : true
    }
    if (!exited && proc) {
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
      exited = await waitForProcessExit(proc, this.gracefulTerminateMs)
    }
    if (!exited && proc) {
      killProcessTreeSync(proc, 'SIGKILL')
      exited = await waitForProcessExit(proc, 2000)
    }
    if (proc && proc.exitCode === null) {
      this.logger?.warn?.('ai-browser: browser process did not exit after forced termination')
    }
    this._stopping = false
    await this._cleanupRuntimeResources({ keepLock: keepDesired })
    this.stoppedAt = Date.now()
    this.startedAt = null
    if (intentional && !keepDesired) this.lastError = null
    this._setState(this.desiredState === 'stopped' ? 'stopped' : 'recovering', { error: intentional && !keepDesired ? null : undefined })
    this._bumpState()
  }

  async restart() {
    if (this._disposed) throw browserError('BROWSER_DISCONNECTED', 'AI 浏览器管理器已释放。')
    this.desiredState = 'running'
    this._clearRestartTimer()
    await this.stop({ intentional: true, reason: 'manual-restart', keepDesired: true })
    return await this.ensureRunning()
  }

  async updateConfig(patch = {}) {
    const prev = this.config
    const incoming = { ...(patch && typeof patch === 'object' ? patch : {}) }
    if (typeof incoming.proxyServer === 'string' && incoming.proxyServer.includes('***@')) {
      delete incoming.proxyServer
    }
    if (incoming.idleTimeoutMinutes === 'custom' || incoming.idleTimeoutMinutes === '') {
      delete incoming.idleTimeoutMinutes
    }
    const next = normalizeBrowserConfig({ ...prev, ...incoming })
    const proxyChanged = next.proxyMode !== prev.proxyMode || next.proxyServer !== prev.proxyServer
    const restartNeeded = next.customExecutable !== prev.customExecutable
      || next.persistProfile !== prev.persistProfile
      || proxyChanged
    if (restartNeeded) {
      const pending = this.launchPromise
      if (pending) await pending.catch(() => {})
      if (this.proc || this.cdp || this.playwright) {
        await this.stop({ intentional: true, reason: 'config-change' })
      }
      this.environmentInfo = null
    }
    this.config = saveBrowserConfig(next, this.configPath)
    if (next.downloadDir !== prev.downloadDir && this.cdp && !this.cdp.closed) {
      try { mkdirSync(next.downloadDir, { recursive: true }) } catch { /* reported by download operations */ }
      await this.cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        downloadPath: next.downloadDir,
        eventsEnabled: true,
      }).catch(() => {})
    }
    if (this.config.idleTimeoutMinutes === 0) {
      this._clearIdleTimer()
    } else if (this.state === 'running') {
      this._scheduleIdleCheck()
    }
    if (this.state === 'running' && this.config.idleTimeoutMinutes === 0) {
      this.stateLabel = BROWSER_STATE_LABELS.resident
    }
    this._bumpState()
    return { ...this.status(), restartNeeded }
  }

  _bindGlobalEvents(cdp) {
    cdp.on('Page.screencastFrame', (params, sessionId) => {
      if (sessionId && params?.sessionId !== undefined) {
        void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(() => {})
      }
      if (!params?.data || sessionId !== this.screencastSessionId) return
      const tab = this.tabs.get(this.activeTabId)
      if (tab?.sessionId !== sessionId) return
      this.frameSeq += 1
      this.lastFrameReceivedAt = Date.now()
      this.latestFrame = {
        seq: this.frameSeq,
        tabId: tab?.id || this.activeTabId,
        data: params.data,
        mimeType: 'image/jpeg',
        width: Number(params.metadata?.deviceWidth) || this.viewportWidth,
        height: Number(params.metadata?.deviceHeight) || this.viewportHeight,
        timestamp: Date.now(),
      }
      this._wakeWaiters()
    })

    cdp.on('Page.frameNavigated', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      if (!params?.frame?.parentId) {
        tab.url = params.frame?.url || tab.url
        tab.loading = false
        if (tab._skipFrameNavUrl && tab.url === tab._skipFrameNavUrl && Date.now() < (tab._skipFrameNavUntil || 0)) {
          tab._skipFrameNavUrl = ''
          this._bumpState()
          return
        }
      }
      this._invalidateRefs(tab, 'navigation')
      this._bumpState()
    })

    cdp.on('Page.navigatedWithinDocument', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab || !params?.url) return
      tab.url = params.url
      this._bumpState()
    })

    cdp.on('Page.loadEventFired', (_params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      tab.loading = false
      void this._refreshTabMeta(tab)
    })

    cdp.on('Page.frameStartedLoading', (_params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      tab.loading = true
      this._bumpState()
    })

    cdp.on('Runtime.consoleAPICalled', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const text = (params.args || []).map(a => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ')
      tab.consoleLogs.push({ level: params.type || 'log', text: redactSensitiveText(text, 600), at: Date.now() })
      while (tab.consoleLogs.length > MAX_CONSOLE_LOGS) tab.consoleLogs.shift()
    })

    cdp.on('Runtime.exceptionThrown', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const d = params.exceptionDetails || {}
      const text = d.exception?.description || d.text || 'Uncaught exception'
      tab.consoleLogs.push({ level: 'error', text: redactSensitiveText(text, 600), at: Date.now() })
      while (tab.consoleLogs.length > MAX_CONSOLE_LOGS) tab.consoleLogs.shift()
    })

    cdp.on('Network.requestWillBeSent', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab || !params?.requestId) return
      tab.requestUrls.set(params.requestId, sanitizeUrl(params.request?.url || ''))
      while (tab.requestUrls.size > 240) {
        const first = tab.requestUrls.keys().next().value
        if (first) tab.requestUrls.delete(first)
      }
    })

    cdp.on('Network.responseReceived', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const status = Number(params.response?.status || 0)
      if (status >= 400) {
        const url = sanitizeUrl(params.response?.url || '')
        tab.networkFailures.push({
          url: url.slice(0, 300),
          status,
          type: params.type || 'other',
          at: Date.now(),
        })
        while (tab.networkFailures.length > MAX_NETWORK_FAILURES) tab.networkFailures.shift()
      }
    })

    cdp.on('Network.loadingFailed', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab || params.canceled) return
      const url = sanitizeUrl(tab.requestUrls.get(params.requestId) || '')
      tab.requestUrls.delete(params.requestId)
      tab.networkFailures.push({
        url: url.slice(0, 300),
        status: 0,
        error: redactSensitiveText(params.errorText || 'load failed', 160),
        type: params.type || 'other',
        at: Date.now(),
      })
      while (tab.networkFailures.length > MAX_NETWORK_FAILURES) tab.networkFailures.shift()
    })

    cdp.on('Target.detachedFromTarget', (params) => {
      const tab = this._findTabBySession(params.sessionId)
      if (!tab) return
      if (this._stopping || this._disposed) return
      this._dropTab(tab, 'target-detached')
      if (tab.id === this.activeTabId) {
        this._bumpState()
      } else if (this._hasActiveViewer()) {
        void this._ensureScreencast()
      }
      this._bumpState()
    })

    cdp.on('Browser.downloadWillBegin', (params) => {
      void this._handleDownloadWillBegin(params)
    })

    cdp.on('Browser.downloadProgress', (params) => {
      this._handleDownloadProgress(params)
    })
  }

  async _attachPlaywrightPage(page, {
    ownerId = '',
    id = '',
    pinned = false,
    selected = false,
    makeActive = true,
  } = {}) {
    if (!this.cdp || this.cdp.closed) throw browserError('BROWSER_DISCONNECTED', '浏览器 CDP 连接不可用。')
    if (this._findTabByPage(page)) return this._findTabByPage(page)
    let probe = null
    try {
      probe = await this.playwrightContext.newCDPSession(page)
      const targetInfo = await probe.send('Target.getTargetInfo')
      const targetId = targetInfo?.targetInfo?.targetId
      if (!targetId) throw new Error('Target.getTargetInfo returned no targetId')
      const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true })
      const tabId = id && !this.tabs.has(id) ? id : `tab-${randomUUID().slice(0, 8)}`
      const tab = {
        id: tabId,
        ownerId,
        targetId,
        sessionId,
        page,
        url: page.url() || 'about:blank',
        title: '新标签页',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        pinned: pinned === true,
        selected: selected === true,
        refMap: new Map(),
        staleRefs: new Set(),
        snapshotGen: 1,
        nextRef: this._tabRefCounters.get(tabId) || 1,
        documentVersion: 0,
        consoleLogs: [],
        networkFailures: [],
        requestUrls: new Map(),
        dialog: null,
        cursor: { x: Math.round(this.viewportWidth * 0.5), y: Math.round(this.viewportHeight * 0.5) },
      }
      tab.onDialog = (dialog) => {
        if (!this.tabs.has(tab.id)) return
        tab.dialog = {
          dialog,
          type: dialog.type(),
          message: redactSensitiveText(dialog.message(), 400),
          at: Date.now(),
        }
        this._bumpState()
      }
      tab.onPageClose = () => {
        if (this.tabs.get(tab.id) !== tab) return
        tab.dialog = null
        if (this._stopping || this._disposed) return
        this._dropTab(tab, 'page-closed')
        this._bumpState()
      }
      page.on('dialog', tab.onDialog)
      page.on('close', tab.onPageClose)
      this.tabs.set(tabId, tab)
      this._tabRefCounters.set(tabId, tab.nextRef)
      if (!this.tabOrder.includes(tabId)) this.tabOrder.push(tabId)
      if (makeActive || !this.activeTabId) this.activeTabId = tabId

      await Promise.allSettled([
        this.cdp.send('Page.enable', {}, sessionId),
        this.cdp.send('Runtime.enable', {}, sessionId),
        this.cdp.send('Network.enable', {}, sessionId),
        this.cdp.send('DOM.enable', {}, sessionId),
        this.cdp.send('Accessibility.enable', {}, sessionId),
        this.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: this.viewportWidth,
          height: this.viewportHeight,
          deviceScaleFactor: 1,
          mobile: false,
        }, sessionId),
      ])
      try {
        const ver = await this.cdp.send('Browser.getVersion')
        const cleanUa = sanitizeUserAgent(ver?.userAgent)
        if (cleanUa) await this.cdp.send('Network.setUserAgentOverride', { userAgent: cleanUa }, sessionId)
      } catch { /* user-agent override is optional */ }
      await this._refreshTabMeta(tab)
      this._bumpState()
      return tab
    } finally {
      if (probe) await probe.detach().catch(() => {})
    }
  }

  async _attachExternalPage(page) {
    if (this._findTabByPage(page) || page.isClosed()) return
    if (this.tabs.size >= MAX_TABS) {
      await page.close().catch(() => {})
      return
    }
    let ownerId = ''
    try {
      const opener = await page.opener()
      if (opener) ownerId = this._findTabByPage(opener)?.ownerId || ''
    } catch { /* opener optional */ }
    try {
      const tab = await this._attachPlaywrightPage(page, { ownerId, makeActive: true })
      if (tab.ownerId) tab.selected = true
      if (this._hasActiveViewer()) void this._ensureScreencast()
      await this._persistTabsSafe()
    } catch (err) {
      this.logger?.warn?.(`ai-browser: attach popup failed ${sanitizeError(err)}`)
    }
  }

  async _createTabInternal(url = 'about:blank', ownerId = '', {
    id = '',
    pinned = false,
    selected = false,
    navigate = true,
  } = {}) {
    if (this.tabs.size >= MAX_TABS) {
      const oldestId = this.tabOrder.find(tabId => {
        const candidate = this.tabs.get(tabId)
        return candidate && candidate.ownerId === ownerId && !candidate.pinned
      })
      if (!oldestId) {
        throw browserError('TAB_LIMIT', '浏览器标签页已满，请先关闭不用的未固定标签页。')
      }
      await this._closeTabInternal(oldestId, { persist: false })
    }
    if (!this.playwrightContext) throw browserError('BROWSER_DISCONNECTED', '浏览器上下文不可用。')
    const page = await this.playwrightContext.newPage()
    let tab
    try {
      tab = await this._attachPlaywrightPage(page, { ownerId, id, pinned, selected, makeActive: true })
    } catch (err) {
      await page.close().catch(() => {})
      throw err
    }
    if (navigate && url && url !== 'about:blank') {
      try {
        await this._navigateTab(tab, url)
      } catch (err) {
        await this._closeTabInternal(tab.id, { persist: false })
        throw err
      }
    }
    if (this._hasActiveViewer()) void this._ensureScreencast()
    await this._persistTabsSafe()
    this._bumpState()
    return tab
  }

  async _navigateTab(tab, url, { timeoutMs = this.navigationTimeoutMs, waitUntil = 'domcontentloaded' } = {}) {
    if (!tab?.page || tab.page.isClosed()) throw browserError('PAGE_CLOSED', '目标标签页已关闭。')
    tab.loading = true
    this._bumpState()
    try {
      await tab.page.goto(url, { waitUntil, timeout: timeoutMs })
    } catch (err) {
      const wrapped = this._classifyOperationError(err, { navigation: true })
      tab.loading = false
      throw wrapped
    }
    tab.url = tab.page.url() || url
    this._invalidateRefs(tab, 'navigation')
    tab._skipFrameNavUrl = tab.url
    tab._skipFrameNavUntil = Date.now() + 750
    await this._waitForSettle(tab, 350)
    this._bumpState()
  }

  _reassignTabId(tab, savedId) {
    if (!savedId || savedId === tab.id || this.tabs.has(savedId)) return tab
    const oldId = tab.id
    this.tabs.delete(oldId)
    this._recordGlobalStaleRefs(tab)
    tab.id = savedId
    this.tabs.set(savedId, tab)
    this.tabOrder = this.tabOrder.map(id => id === oldId ? savedId : id)
    if (this.activeTabId === oldId) this.activeTabId = savedId
    return tab
  }

  async _restorePersistedTabs(saved, initialTab) {
    const failures = []
    let restored = 0
    let reusable = initialTab
    for (const savedTab of saved.tabs) {
      const check = validateNavigationUrl(savedTab.url, this._getBlockedOriginsList())
      if (!check.ok) {
        failures.push({ tabId: savedTab.id, error: check.error })
        continue
      }
      if (this.tabs.size >= MAX_TABS && !reusable) {
        failures.push({ tabId: savedTab.id, error: '达到标签页上限，已跳过' })
        continue
      }
      try {
        let tab
        if (reusable) {
          tab = reusable
          reusable = null
          this._reassignTabId(tab, savedTab.id)
          tab.ownerId = savedTab.ownerId || ''
          tab.pinned = savedTab.pinned === true
          tab.selected = savedTab.selected === true
        } else {
          tab = await this._createTabInternal('about:blank', savedTab.ownerId || '', {
            id: savedTab.id,
            pinned: savedTab.pinned === true,
            selected: savedTab.selected === true,
            navigate: false,
          })
        }
        await this._navigateTab(tab, check.url, { timeoutMs: Math.min(15_000, this.navigationTimeoutMs) })
        restored += 1
      } catch (err) {
        failures.push({ tabId: savedTab.id, error: sanitizeError(err, 180) })
      }
    }
    if (saved.activeTabId && this.tabs.has(saved.activeTabId)) this.activeTabId = saved.activeTabId
    else if (reusable && this.tabs.has(reusable.id)) this.activeTabId = reusable.id
    else if (!this.activeTabId || !this.tabs.has(this.activeTabId)) {
      this.activeTabId = saved.tabs.find(tab => this.tabs.has(tab.id))?.id || this.tabOrder[0] || null
    }
    const owners = new Set([...this.tabs.values()].map(tab => tab.ownerId))
    for (const ownerId of owners) {
      const owned = [...this.tabs.values()].filter(tab => tab.ownerId === ownerId)
      if (!owned.some(tab => tab.selected)) {
        const activeOwned = owned.find(tab => tab.id === this.activeTabId)
        ;(activeOwned || owned.at(-1)).selected = true
      }
    }
    this.restoreResult = {
      restored,
      failedCount: failures.length,
      failures: failures.slice(0, 8),
      at: Date.now(),
    }
    this._bumpState()
    return this.tabs.get(this.activeTabId) || initialTab
  }

  async _closeTabInternal(tabId, { persist = true } = {}) {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    if (this.humanWait?.tabId === tabId) await this._finishHuman('closed', { refresh: false })
    const wasActive = this.activeTabId === tabId
    this._recordGlobalStaleRefs(tab)
    if (this.cdp && !this.cdp.closed) {
      try { await this.cdp.send('Target.closeTarget', { targetId: tab.targetId }, undefined, 3000) } catch { /* ignore */ }
    }
    if (tab.page && !tab.page.isClosed()) await tab.page.close().catch(() => {})
    this._dropTab(tab, 'closed')
    if (!this.activeTabId && this.cdp && !this.cdp.closed && this.playwrightContext) {
      await this._createTabInternal('about:blank', '', { navigate: false })
    } else if (wasActive && this._hasActiveViewer()) {
      void this._ensureScreencast()
    }
    if (persist) await this._persistTabsSafe()
    this._bumpState()
  }

  async _persistTabsSafe() {
    if (!this.config.persistProfile || this.tabs.size === 0 || this._stopping || this._disposed) return
    try {
      saveBrowserState(this.statePath, this.tabOrder, this.tabs, this.activeTabId)
    } catch (err) {
      this.logger?.warn?.(`ai-browser: save tabs failed ${sanitizeError(err)}`)
    }
  }

  async _refreshTabMeta(tab) {
    if (!tab || !tab.page || tab.page.isClosed()) return
    try { tab.url = tab.page.url() || tab.url } catch { /* page may be closing */ }
    try {
      if (this.cdp && !this.cdp.closed) {
        const hist = await this.cdp.send('Page.getNavigationHistory', {}, tab.sessionId, 4000)
        const idx = Number(hist.currentIndex ?? 0)
        const entries = Array.isArray(hist.entries) ? hist.entries : []
        const cur = entries[idx]
        if (cur?.url) tab.url = cur.url
        if (cur?.title) tab.title = cur.title
        tab.canGoBack = idx > 0
        tab.canGoForward = idx < entries.length - 1
      }
    } catch { /* history optional */ }
    try {
      const title = await Promise.race([tab.page.title(), sleep(1200).then(() => '')])
      if (title) tab.title = title
    } catch { /* title refresh optional */ }
    this._bumpState()
  }

  _hasActiveViewer() {
    return Date.now() - this.lastViewerPollAt < SCREENCAST_IDLE_STOP_MS
  }

  async _ensureScreencast() {
    if (!this.cdp || this.cdp.closed || !this.activeTabId || this.state !== 'running') return
    const tab = this.tabs.get(this.activeTabId)
    if (!tab) return
    if (this.screencastSessionId === tab.sessionId) return
    this._stopScreencastInternal()
    this.screencastSessionId = tab.sessionId
    this.lastFrameReceivedAt = 0
    try {
      await this.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 72,
        maxWidth: this.viewportWidth,
        maxHeight: this.viewportHeight,
        everyNthFrame: 1,
      }, tab.sessionId, 8000)
    } catch { /* fallback frame capture handles errors */ }
    if (this.screencastSessionId !== tab.sessionId) return
    void this._captureFallbackFrame(tab)
    this.fallbackShotTimer = setInterval(() => {
      if (!this._hasActiveViewer() || !this.cdp || this.cdp.closed || this.state !== 'running') {
        this._stopScreencastInternal()
        return
      }
      if (Date.now() - this.lastFrameReceivedAt > 900) {
        const cur = this.tabs.get(this.activeTabId)
        if (cur) void this._captureFallbackFrame(cur)
      }
    }, 900)
    this.fallbackShotTimer.unref?.()
  }

  async _captureFallbackFrame(tab) {
    if (!this.cdp || this.cdp.closed || !tab || tab.page?.isClosed()) return
    try {
      const res = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, tab.sessionId, 6000)
      if (!res?.data || tab.id !== this.activeTabId) return
      this.frameSeq += 1
      this.lastFrameReceivedAt = Date.now()
      this.latestFrame = {
        seq: this.frameSeq,
        tabId: tab.id,
        data: res.data,
        mimeType: 'image/jpeg',
        width: this.viewportWidth,
        height: this.viewportHeight,
        timestamp: Date.now(),
      }
      this._wakeWaiters()
    } catch { /* frame capture failure is non-fatal */ }
  }

  _stopScreencastInternal() {
    if (this.fallbackShotTimer) {
      clearInterval(this.fallbackShotTimer)
      this.fallbackShotTimer = null
    }
    if (this.screencastSessionId && this.cdp && !this.cdp.closed) {
      const sid = this.screencastSessionId
      this.screencastSessionId = null
      void this.cdp.send('Page.stopScreencast', {}, sid, 3000).catch(() => {})
    } else {
      this.screencastSessionId = null
    }
  }

  _scheduleScreencastStop() {
    if (this.screencastStopTimer) clearTimeout(this.screencastStopTimer)
    this.screencastStopTimer = setTimeout(() => {
      if (!this._hasActiveViewer()) this._stopScreencastInternal()
    }, SCREENCAST_IDLE_STOP_MS + 500)
    this.screencastStopTimer.unref?.()
  }

  async _waitForSettle(tab, maxMs = 650) {
    const start = Date.now()
    while (tab?.loading && Date.now() - start < Math.max(maxMs, 3500)) {
      await sleep(60)
    }
    const elapsed = Date.now() - start
    await sleep(Math.max(0, Math.min(160, maxMs - elapsed)))
    if (tab?.page && !tab.page.isClosed() && !tab.dialog) await this._refreshTabMeta(tab)
  }

  _classifyOperationError(err, { navigation = false } = {}) {
    if (err instanceof BrowserError) return err
    const message = sanitizeError(err, 700)
    if (/Target page, context or browser has been closed|Target closed|browser has been closed|Page closed/i.test(message)) {
      if (!this.proc || this.cdp?.closed) {
        return browserError('BROWSER_DISCONNECTED', '浏览器连接已断开。', { retryable: true })
      }
      return browserError('PAGE_CLOSED', '目标标签页已关闭。')
    }
    if (/intercepts pointer events|element is not receiving pointer events|not stable/i.test(message)) {
      return browserError('ELEMENT_OBSCURED', '目标元素被遮挡或尚未稳定，无法安全操作。', { retryable: true, details: { cause: message } })
    }
    if (/element is not enabled|not enabled/i.test(message)) {
      return browserError('ELEMENT_DISABLED', '目标元素当前不可用（disabled）。', { retryable: true, details: { cause: message } })
    }
    if (/element is not visible|not visible/i.test(message)) {
      return browserError('ELEMENT_NOT_VISIBLE', '目标元素当前不可见。', { retryable: true, details: { cause: message } })
    }
    if (/element is not attached|not attached to the DOM/i.test(message)) {
      return browserError('ELEMENT_STALE', '目标元素已从页面移除。', { retryable: true, details: { cause: message } })
    }
    if (/strict mode violation/i.test(message)) {
      return browserError('ELEMENT_AMBIGUOUS', '定位器匹配到多个元素，无法确认唯一目标。', { details: { cause: message } })
    }
    if (/Execution context was destroyed|Cannot find context|frame was detached|Frame was detached/i.test(message)) {
      return browserError('FRAME_DETACHED', '目标页面或 iframe 已重新加载。', { retryable: true, details: { cause: message } })
    }
    if (/Timeout\s+\d+ms exceeded|Timeout .* exceeded|page\.goto: Timeout/i.test(message)) {
      return browserError(navigation ? 'NAVIGATION_TIMEOUT' : 'TIMEOUT', navigation ? '页面导航超时。' : '浏览器操作超时。', { retryable: true, details: { cause: message } })
    }
    return browserError('BROWSER_OPERATION_FAILED', message || '浏览器操作失败。')
  }

  async _errorResult(tab, err, { withSnapshot = true } = {}) {
    const error = this._classifyOperationError(err)
    const result = {
      ok: false,
      error: {
        code: error.code,
        message: sanitizeError(error, 600),
        retryable: Boolean(error.retryable),
        suggestedAction: error.suggestedAction,
        ...(error.details ? { details: error.details } : {}),
      },
    }
    if (tab?.page && !tab.page.isClosed() && withSnapshot
      && !['BROWSER_DISCONNECTED', 'PAGE_CLOSED', 'HUMAN_CONTROL_ACTIVE'].includes(error.code)) {
      try {
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 80, silent: true })
        result.snapshot = snap.snapshot
        result.url = snap.url
        result.title = snap.title
      } catch { /* fresh snapshot is best effort */ }
    }
    return result
  }

  _selectTab(ownerId, action = 'use', tabId = '') {
    const select = async () => {
      if (this.humanWait && ownerId) throw browserError('HUMAN_CONTROL_ACTIVE', '浏览器正在等待人工接管，请稍后重试。')
      const active = await this.ensureRunning()
      const owned = [...this.tabs.values()].filter(tab => !ownerId || tab.ownerId === ownerId)
      let tab = !ownerId ? active : (owned.find(t => t.selected) ?? owned.at(-1))
      if (action === 'list') return tab
      if (['switch', 'close', 'pin', 'unpin'].includes(action) && tabId) {
        tab = owned.find(t => t.id === tabId)
        if (!tab) throw browserError('ELEMENT_NOT_FOUND', `未找到标签页：${tabId}`)
      }
      if (action === 'close') {
        if (tab) await this._closeTabInternal(tab.id)
        return ownerId
          ? (owned.find(t => t.selected && t !== tab) ?? owned.filter(t => t !== tab).at(-1))
          : this.tabs.get(this.activeTabId)
      }
      if (action === 'pin' || action === 'unpin') {
        if (!tab) throw browserError('ELEMENT_NOT_FOUND', `未找到标签页：${tabId}`)
        tab.pinned = action === 'pin'
        await this._persistTabsSafe()
        this._bumpState()
        return tab
      }
      if (action === 'switch' && !tabId) throw browserError('INVALID_ARGUMENT', '请提供标签页 ID。')
      if (!tab && ownerId && !active?.ownerId && active?.url === 'about:blank') {
        tab = active
        tab.ownerId = ownerId
      } else if (!tab || action === 'new') {
        tab = await this._createTabInternal('about:blank', ownerId)
      }
      for (const t of this.tabs.values()) {
        if (t.ownerId === tab.ownerId) t.selected = t === tab
      }
      if (this.activeTabId !== tab.id) {
        this.activeTabId = tab.id
        if (this._hasActiveViewer()) void this._ensureScreencast()
        this._bumpState()
      }
      await this._persistTabsSafe()
      return tab
    }
    const selected = this.tabQueue.then(select, select)
    this.tabQueue = selected.then(() => {}, () => {})
    return selected
  }

  async _snapshotInternal(tab, {
    includeText = true,
    maxElements = 120,
    detail = 'compact',
    maxTextLength = 1600,
    silent = false,
  } = {}) {
    if (!tab?.page || tab.page.isClosed()) throw browserError('PAGE_CLOSED', '目标标签页已关闭。')
    if (!silent) this._emitAnim('scan', { tabId: tab.id, label: '扫描页面结构' })
    if (tab.dialog) {
      const dom = { title: tab.title || '', url: tab.url || '', scrollY: 0, scrollHeight: 0, viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight }
      const snapshot = formatSnapshot({
        tabId: tab.id, dom, frames: 1, elements: [], limit: [], totalElements: 0,
        includeText: false, detail, maxTextLength, truncated: false, scanTruncated: false,
        pendingDialog: tab.dialog,
      })
      return {
        tabId: tab.id, url: this._publicUrl(tab.url), title: redactSensitiveText(tab.title || '', 160),
        elementCount: 0, totalElements: 0, snapshot, truncated: false, detail,
        frameCount: 1, documentVersion: tab.documentVersion, snapshotGen: tab.snapshotGen,
        pendingDialog: { type: tab.dialog.type, message: tab.dialog.message },
      }
    }
    await this._refreshTabMeta(tab)
    const normalizedDetail = detail === 'detailed' || detail === 'verbose' ? 'detailed' : 'compact'
    const max = Math.max(1, Math.min(300, Math.round(Number(maxElements) || 120)))
    const textLimit = Math.max(0, Math.min(12_000, Math.round(Number(maxTextLength) || 1600)))
    const frames = tab.page.frames().filter(frame => !frame.isDetached())
    const prefix = `s${Date.now().toString(36)}-${++this.snapshotSeq}-`
    const perFrame = []
    let mainDom = null
    let scanTruncated = false
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
      const frame = frames[frameIndex]
      let frameLabel = ''
      let offsetX = 0
      let offsetY = 0
      if (frameIndex > 0) {
        try {
          const frameElement = await frame.frameElement()
          const box = await frameElement.boundingBox()
          if (box) {
            offsetX = box.x
            offsetY = box.y
          }
          const src = frameElement ? await frameElement.getAttribute('src') : ''
          frameLabel = frame.name() || (src ? src.split('/').filter(Boolean).slice(-2).join('/').slice(0, 60) : `iframe-${frameIndex}`)
        } catch {
          frameLabel = frame.name() || `iframe-${frameIndex}`
        }
      }
      try {
        const dom = await Promise.race([
          frame.evaluate(collectFrameInPage, {
            uidPrefix: `${prefix}f${frameIndex}-`,
            sensitiveSource: SENSITIVE_KEY_RE.source,
            sensitiveAutocomplete: SENSITIVE_AUTOCOMPLETE_RE.source,
            includeText: includeText && frameIndex === 0,
            maxTextLength: textLimit,
            maxCandidates: Math.min(800, Math.max(200, max * 4)),
            skipStructure: normalizedDetail !== 'detailed',
          }),
          sleep(8000).then(() => { throw new Error('snapshot frame timeout') }),
        ])
        if (frameIndex === 0) mainDom = dom
        else if (dom.bodyText && includeText) {
          if (mainDom) mainDom = { ...mainDom, bodyText: `${mainDom.bodyText}\n[iframe ${frameLabel}] ${dom.bodyText}`.slice(0, textLimit) }
        }
        if (scanTruncated || dom.scanTruncated) scanTruncated = true
        for (const el of dom.elements || []) {
          const rect = {
            x: Math.round(el.rect.x + offsetX),
            y: Math.round(el.rect.y + offsetY),
            width: el.rect.width,
            height: el.rect.height,
          }
          perFrame.push({
            ...el,
            rect,
            frameIndex,
            frameUrl: frame.url(),
            frameLabel,
            inViewport: rect.x + rect.width > 0 && rect.x < this.viewportWidth
              && rect.y + rect.height > 0 && rect.y < this.viewportHeight,
            locatorCandidates: buildLocatorCandidates(el),
          })
        }
        if (frameIndex > 0 && normalizedDetail === 'detailed' && dom.tables?.length) {
          if (mainDom) mainDom = { ...mainDom, tables: [...(mainDom.tables || []), ...dom.tables.map(t => ({ ...t, caption: `[iframe] ${t.caption}` }))].slice(0, 8) }
        }
      } catch (err) {
        if (frameIndex === 0) {
          mainDom = {
            title: tab.title || '', url: tab.url || '', scrollY: 0, scrollHeight: 0,
            viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
            elements: [], bodyText: '', headings: [], tables: [], scanTruncated: false,
            error: sanitizeError(err, 200),
          }
          scanTruncated = true
        }
      }
    }
    if (!mainDom) {
      mainDom = {
        title: tab.title || '', url: tab.url || '', scrollY: 0, scrollHeight: 0,
        viewportWidth: this.viewportWidth, viewportHeight: this.viewportHeight,
        elements: [], bodyText: '', headings: [], tables: [], scanTruncated: false,
      }
    }
    mainDom.title = tab.title || mainDom.title || ''
    mainDom.url = tab.url || mainDom.url || ''
    const priority = (el) => {
      if (el.isDialog) return -1000 + el.documentOrder
      if (el.isLive) return -500 + el.documentOrder
      if (el.inViewport) return el.documentOrder
      return 100_000 + Math.abs(el.rect.y) + el.documentOrder / 1000
    }
    perFrame.sort((a, b) => priority(a) - priority(b))
    const totalElements = perFrame.length
    const limited = perFrame.slice(0, max)
    this._invalidateRefs(tab, 'snapshot')
    for (const el of limited) {
      const ref = `e${tab.nextRef++}`
      this._tabRefCounters.set(tab.id, tab.nextRef)
      el.ref = ref
      const entry = {
        ref,
        snapshotGen: tab.snapshotGen,
        documentVersion: tab.documentVersion,
        targetId: tab.targetId,
        uid: el.uid,
        frameIndex: el.frameIndex,
        frameUrl: el.frameUrl,
        frameLabel: el.frameLabel,
        tag: el.tag,
        type: el.type,
        role: el.role,
        name: el.name,
        accessibleName: el.accessibleName,
        uniqueRoleName: el.uniqueRoleName === true,
        id: el.id,
        nameAttr: el.nameAttr,
        testidName: el.testidName,
        testidValue: el.testidValue,
        placeholder: el.placeholder,
        autocomplete: el.autocomplete,
        ariaLabel: el.ariaLabel,
        label: el.label,
        href: el.href,
        rect: el.rect,
        sensitive: el.sensitive,
        disabled: el.disabled,
        readOnly: el.readOnly,
        locatorCandidates: el.locatorCandidates,
      }
      tab.refMap.set(ref, entry)
    }
    const snapshot = formatSnapshot({
      tabId: tab.id,
      dom: mainDom,
      frames: frames.length,
      elements: perFrame,
      limit: limited,
      totalElements,
      includeText,
      detail: normalizedDetail,
      maxTextLength: textLimit,
      truncated: limited.length < totalElements,
      scanTruncated,
      pendingDialog: null,
    })
    this._bumpState()
    return {
      tabId: tab.id,
      url: this._publicUrl(mainDom.url || tab.url),
      title: redactSensitiveText(mainDom.title || tab.title || '', 160),
      elementCount: limited.length,
      totalElements,
      snapshot,
      truncated: limited.length < totalElements,
      detail: normalizedDetail,
      frameCount: frames.length,
      documentVersion: tab.documentVersion,
      snapshotGen: tab.snapshotGen,
    }
  }

  async _elementFingerprint(locator, expectedRole) {
    return await locator.evaluate((el, roleHint) => {
      const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim()
      const tag = String(el.tagName || '').toLowerCase()
      const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : ''
      const explicit = (el.getAttribute('role') || '').trim().toLowerCase().split(/\s+/)[0]
      let role = explicit && !['none', 'presentation'].includes(explicit) ? explicit : ''
      if (!role) {
        if (tag === 'a' && el.hasAttribute('href')) role = 'link'
        else if (tag === 'button' || tag === 'summary') role = 'button'
        else if (tag === 'select') role = el.multiple ? 'listbox' : 'combobox'
        else if (tag === 'textarea') role = 'textbox'
        else if (tag === 'dialog') role = 'dialog'
        else if (tag === 'input') {
          if (type === 'checkbox') role = 'checkbox'
          else if (type === 'radio') role = 'radio'
          else if (type === 'range') role = 'slider'
          else if (type === 'number') role = 'spinbutton'
          else if (type === 'search') role = 'searchbox'
          else if (['button', 'submit', 'reset', 'image', 'file'].includes(type)) role = 'button'
          else role = 'textbox'
        } else if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') role = 'textbox'
        else if (el.getAttribute('aria-modal') === 'true') role = 'dialog'
        else if (el.getAttribute('aria-live') === 'assertive') role = 'alert'
        else if (el.getAttribute('aria-live') === 'polite') role = 'status'
      }
      const root = el.getRootNode && el.getRootNode().getElementById ? el.getRootNode() : document
      const labelledBy = normalize((el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => {
        const node = typeof root.getElementById === 'function' ? root.getElementById(id) : null
        return node ? (node.innerText || node.textContent || '') : ''
      }).join(' '))
      let labels = ''
      try { labels = normalize(Array.from(el.labels || []).map(label => label.innerText || label.textContent || '').join(' ')) } catch { /* ignore */ }
      const aria = normalize(el.getAttribute('aria-label'))
      const placeholder = normalize(el.getAttribute('placeholder'))
      const title = normalize(el.getAttribute('title'))
      const alt = normalize(el.getAttribute('alt'))
      const inputValue = tag === 'input' && ['submit', 'button', 'reset'].includes(type) ? normalize(el.value) : ''
      const selfText = ['button', 'link', 'summary', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option'].includes(role)
        || tag === 'button' ? normalize(el.innerText || el.textContent || '') : ''
      let name = aria || labelledBy || labels || placeholder || title || alt || inputValue || selfText
      if ((role === 'dialog' || role === 'alertdialog') && !name) {
        const heading = el.querySelector && el.querySelector('h1,h2,h3,h4,h5,h6,[role="heading"]')
        name = heading ? normalize(heading.innerText || heading.textContent || '') : (labels || title)
      }
      if (!name) name = normalize(el.getAttribute('name')) || normalize(el.id)
      let testidName = ''
      let testidValue = ''
      for (const key of ['data-testid', 'data-test', 'data-cy', 'data-qa']) {
        if (el.hasAttribute(key)) { testidName = key; testidValue = el.getAttribute(key) || ''; break }
      }
      return {
        role: role || String(roleHint || ''),
        tag,
        type,
        name: name.slice(0, 160),
        id: el.id || '',
        nameAttr: el.getAttribute('name') || '',
        testidName,
        testidValue,
      }
    }, expectedRole)
  }

  async _resolveRefLocator(tab, rawRef) {
    const ref = String(rawRef ?? '').trim().replace(/^@/, '')
    if (!ref) throw browserError('INVALID_ARGUMENT', '请提供元素引用 ref（如 "e1"）。')
    if (!tab?.page || tab.page.isClosed()) throw browserError('PAGE_CLOSED', '目标标签页已关闭。')
    const entry = tab.refMap.get(ref)
    if (!entry) {
      if (tab.staleRefs.has(ref)) {
        throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 已失效；引用编号不会复用。请重新调用 browser_snapshot 获取新 ref。`, { retryable: true })
      }
      throw browserError('ELEMENT_NOT_FOUND', `未找到元素引用 "${ref}"，请先调用 browser_snapshot 获取最新页面元素编号。`)
    }
    if (entry.targetId !== tab.targetId || entry.documentVersion !== tab.documentVersion || entry.snapshotGen !== tab.snapshotGen) {
      throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 属于旧页面或旧快照，请重新获取快照。`, { retryable: true })
    }
    if (!tab.page || tab.page.isClosed()) throw browserError('PAGE_CLOSED', '目标标签页已关闭。')
    const frame = findBestFrame(tab.page, entry)
    if (!frame) throw browserError('FRAME_DETACHED', '目标 iframe 已失效或卸载，请重新获取快照。', { retryable: true })
    let ambiguous = false
    const marker = frame.locator(`[data-dsh-hub-uid="${entry.uid}"]`)
    let count = await marker.count().catch(() => 0)
    if (count === 1) {
      const actual = await this._elementFingerprint(marker, entry.role)
      if (entryMatchesFingerprint(entry, actual)) return { locator: marker, entry, frame }
      throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 对应节点的身份已变化，已阻止操作；请重新获取快照。`, { retryable: true })
    }
    if (count > 1) ambiguous = true
    for (const candidate of entry.locatorCandidates || []) {
      const locator = frame.locator(candidate.selector)
      const candidateCount = await locator.count().catch(() => 0)
      if (candidateCount > 1) {
        ambiguous = true
        continue
      }
      if (candidateCount === 1) {
        const actual = await this._elementFingerprint(locator, entry.role)
        if (entryMatchesFingerprint(entry, actual)) return { locator, entry, frame }
        throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 的稳定定位器现在指向了不同元素，已阻止误操作。`, { retryable: true })
      }
    }
    if (entry.accessibleName && entry.uniqueRoleName && entry.name && typeof frame.getByRole === 'function') {
      try {
        const roleLocator = frame.getByRole(entry.role, { name: entry.name, exact: true })
        const roleCount = await roleLocator.count()
        if (roleCount > 1) ambiguous = true
        if (roleCount === 1) {
          const actual = await this._elementFingerprint(roleLocator, entry.role)
          if (entryMatchesFingerprint(entry, actual)) return { locator: roleLocator, entry, frame }
          throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 的身份与快照不一致，请重新获取快照。`, { retryable: true })
        }
      } catch (err) {
        if (err instanceof BrowserError) throw err
      }
    }
    if (ambiguous) {
      throw browserError('ELEMENT_AMBIGUOUS', `元素引用 "${ref}" 无法唯一定位（存在多个同名或同属性元素），请重新获取快照。`, { retryable: true })
    }
    throw browserError('ELEMENT_STALE', `元素引用 "${ref}" 的目标已被删除或重新渲染，请重新获取快照；不会回退到历史坐标盲点。`, { retryable: true })
  }

  async _locatorBox(locator) {
    try {
      const box = await locator.boundingBox({ timeout: Math.min(3000, this.actionTimeoutMs) })
      if (!box) return null
      return {
        x: Math.round(box.x),
        y: Math.round(box.y),
        width: Math.max(1, Math.round(box.width)),
        height: Math.max(1, Math.round(box.height)),
      }
    } catch {
      return null
    }
  }

  async _animateRefAction(tab, locator, entry, label) {
    const rect = await this._locatorBox(locator)
    if (!rect) return null
    const x = Math.max(0, Math.min(this.viewportWidth, Math.round(rect.x + rect.width / 2)))
    const y = Math.max(0, Math.min(this.viewportHeight, Math.round(rect.y + rect.height / 2)))
    const from = tab.cursor
    const safeLabel = redactSensitiveText(label, 80)
    this._emitAnim('highlight', { tabId: tab.id, rect, label: safeLabel })
    this._emitAnim('move', { tabId: tab.id, fromX: from.x, fromY: from.y, x, y, label: safeLabel, rect })
    tab.cursor = { x, y }
    if (this.config.animationsEnabled && this._hasActiveViewer()) {
      try { await sleep(140) } catch { /* animation must never block */ }
    }
    return { x, y, rect }
  }

  async _animateCoordAction(tab, x, y, label) {
    const from = tab.cursor
    const safeLabel = redactSensitiveText(label, 80)
    this._emitAnim('move', { tabId: tab.id, fromX: from.x, fromY: from.y, x, y, label: safeLabel, rect: null })
    tab.cursor = { x, y }
    if (this.config.animationsEnabled && this._hasActiveViewer()) {
      try { await sleep(100) } catch { /* ignore */ }
    }
  }

  _isSensitiveEntry(entry) {
    return Boolean(entry?.sensitive || isSensitiveFieldMeta(entry || {}))
  }

  async _prepareRefTarget(tab, ref, {
    action = 'click',
    timeoutMs = this.actionTimeoutMs,
    probe = 'click',
  } = {}) {
    let resolved = await this._resolveRefLocator(tab, ref)
    try {
      if (typeof resolved.locator.scrollIntoViewIfNeeded === 'function') {
        await resolved.locator.scrollIntoViewIfNeeded({ timeout: Math.min(timeoutMs, 5000) })
      }
      if (typeof resolved.locator.waitFor === 'function') {
        await resolved.locator.waitFor({ state: 'visible', timeout: Math.min(timeoutMs, 5000) })
      }
      if (probe === 'click') {
        if (!await resolved.locator.isEnabled().catch(() => false)) {
          throw browserError('ELEMENT_DISABLED', `元素引用 "${ref}" 当前被禁用。`, { retryable: true })
        }
        await resolved.locator.click({ trial: true, timeout: timeoutMs })
      } else if (probe === 'fill') {
        if (!await resolved.locator.isEnabled().catch(() => false)) {
          throw browserError('ELEMENT_DISABLED', `元素引用 "${ref}" 当前被禁用。`, { retryable: true })
        }
        if (!await resolved.locator.isEditable().catch(() => false)) {
          throw browserError('ELEMENT_NOT_EDITABLE', `元素引用 "${ref}" 当前不可编辑。`)
        }
      } else if (probe === 'check') {
        const role = String(resolved.entry.role || '')
        if (!['checkbox', 'radio', 'switch'].includes(role)) {
          throw browserError('ELEMENT_NOT_CHECKABLE', `元素引用 "${ref}" 不是复选框、单选框或开关。`)
        }
        if (!await resolved.locator.isEnabled().catch(() => false)) {
          throw browserError('ELEMENT_DISABLED', `元素引用 "${ref}" 当前被禁用。`, { retryable: true })
        }
        await resolved.locator.click({ trial: true, timeout: timeoutMs })
      } else if (probe === 'hover') {
        await resolved.locator.hover({ trial: true, timeout: timeoutMs })
      } else if (probe === 'select') {
        if (!await resolved.locator.isEnabled().catch(() => false)) {
          throw browserError('ELEMENT_DISABLED', `元素引用 "${ref}" 当前被禁用。`, { retryable: true })
        }
      }
      return resolved
    } catch (err) {
      const wrapped = this._classifyOperationError(err)
      if (wrapped.code === 'ELEMENT_STALE' || wrapped.code === 'TIMEOUT') {
        const markerCount = await resolved.locator.count().catch(() => 0)
        if (markerCount === 0) {
          try {
            resolved = await this._resolveRefLocator(tab, ref)
            if (probe === 'click') await resolved.locator.click({ trial: true, timeout: timeoutMs })
            return resolved
          } catch (retryErr) {
            throw this._classifyOperationError(retryErr)
          }
        }
      }
      throw wrapped
    }
  }

  // ── Public AI tool operations ─────────────────────────────────────────────

  async open({ url, newTab = false, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      const check = validateNavigationUrl(url, this._getBlockedOriginsList())
      if (!check.ok) throw browserError('INVALID_ARGUMENT', check.error)
      const targetTab = await this._selectTab(sessionId, newTab ? 'new' : 'use')
      this._triggerAutoOpen(sessionId, `正在打开 ${check.url}`, check.url)
      try {
        await this._navigateTab(targetTab, check.url, { timeoutMs: this.navigationTimeoutMs })
        if (this._hasActiveViewer()) {
          void this._ensureScreencast()
          void this._captureFallbackFrame(targetTab)
        }
        const snap = await this._snapshotInternal(targetTab, { includeText: true, maxElements: 120, silent: true })
        return {
          tabId: targetTab.id,
          url: snap.url,
          title: snap.title,
          viewport: { width: this.viewportWidth, height: this.viewportHeight },
          elementCount: snap.elementCount,
          totalElements: snap.totalElements,
          truncated: snap.truncated,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        return await this._errorResult(targetTab, err)
      }
    })
  }

  async snapshot({ includeText = true, maxElements = 120, detail = 'compact', maxTextLength = 1600, silent = false, sessionId = '' } = {}, pinnedTab = null) {
    return await this._withAiOperation(async () => {
      const tab = pinnedTab ?? await this._selectTab(sessionId)
      return await this._snapshotInternal(tab, { includeText, maxElements, detail, maxTextLength, silent })
    })
  }

  async click({ ref, x, y, button = 'left', clickCount = 1, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        const btn = button === 'right' || button === 'middle' ? button : 'left'
        const count = Math.max(1, Math.min(3, Number(clickCount) || 1))
        const actionWord = btn === 'right' ? '右键' : (count >= 2 ? '双击' : '点击')
        let target = null
        let label = ''
        let resolved = null
        if (ref) {
          resolved = await this._prepareRefTarget(tab, ref, { action: 'click', probe: 'click' })
          label = safeElementLabel(resolved.entry)
          target = await this._animateRefAction(tab, resolved.locator, resolved.entry, `${actionWord} · ${label}`)
          if (!target) throw browserError('ELEMENT_NOT_VISIBLE', '目标元素没有可点击的可见区域。')
          this._emitAnim('click', {
            tabId: tab.id, x: target.x, y: target.y, rect: target.rect,
            button: btn, clickCount: count, label: `${actionWord} · ${label}`,
          })
          try {
            await resolved.locator.click({ button: btn, clickCount: count, timeout: this.actionTimeoutMs })
          } catch (err) {
            if (tab.dialog) {
              // The click opened a native dialog; Playwright's click waiter times out
              // until that dialog is handled, but the action itself already happened.
            } else {
            const wrapped = this._classifyOperationError(err)
            if (['TIMEOUT', 'PAGE_CLOSED', 'BROWSER_DISCONNECTED', 'BROWSER_OPERATION_FAILED'].includes(wrapped.code)) {
              throw browserError('ACTION_OUTCOME_UNKNOWN', `点击「${label}」的最终结果不明确，请先检查页面状态，不要自动重复点击。`, { details: { cause: wrapped.message, code: wrapped.code } })
            }
            throw wrapped
            }
          }
        } else {
          const nx = Number(x)
          const ny = Number(y)
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
            throw browserError('INVALID_ARGUMENT', '请提供 ref（如 "e1"）或坐标 (x, y)。')
          }
          if (nx < 0 || ny < 0 || nx > this.viewportWidth || ny > this.viewportHeight) {
            throw browserError('INVALID_ARGUMENT', `坐标 (${nx}, ${ny}) 超出当前视口 ${this.viewportWidth}×${this.viewportHeight}。`)
          }
          target = { x: Math.round(nx), y: Math.round(ny), rect: null }
          label = `(${target.x}, ${target.y})`
          await this._animateCoordAction(tab, target.x, target.y, `${actionWord} · ${label}`)
          this._emitAnim('click', {
            tabId: tab.id, x: target.x, y: target.y, rect: null,
            button: btn, clickCount: count, label: `${actionWord} · ${label}`,
          })
          await tab.page.mouse.click(target.x, target.y, { button: btn, clickCount: count })
        }
        await this._waitForSettle(tab, 500)
        if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 60, silent: true })
        return {
          ok: true,
          action: `${actionWord} ${label}`,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
          elementCount: snap.elementCount,
          ref: ref ? String(ref).replace(/^@/, '') : null,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async _readEditableMeta(locator) {
    return await locator.evaluate((el) => {
      const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim()
      const tag = String(el.tagName || '').toLowerCase()
      const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : ''
      let label = ''
      try { label = normalize(Array.from(el.labels || []).map(item => item.innerText || item.textContent || '').join(' ')) } catch { /* ignore */ }
      return {
        tag,
        type,
        role: (el.getAttribute('role') || '').toLowerCase() || (tag === 'textarea' ? 'textbox' : ''),
        id: el.id || '',
        name: el.getAttribute('name') || '',
        autocomplete: el.getAttribute('autocomplete') || '',
        placeholder: el.getAttribute('placeholder') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        label,
        nameForLabel: normalize(el.getAttribute('name') || el.id || ''),
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        readOnly: Boolean(el.readOnly || el.getAttribute('aria-readonly') === 'true'),
        contentEditable: el.isContentEditable || el.getAttribute('contenteditable') === 'true',
      }
    })
  }

  async _readEditableValue(locator) {
    const value = await locator.evaluate((el) => {
      const tag = String(el.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea') return String(el.value ?? '')
      return String(el.innerText ?? el.textContent ?? '')
    })
    return String(value ?? '').replace(/\r\n/g, '\n')
  }

  _isEditableMetadata(meta) {
    const tag = String(meta?.tag || '').toLowerCase()
    if (tag === 'textarea') return true
    if (tag === 'input') {
      return !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'hidden', 'range', 'color'].includes(String(meta.type || 'text').toLowerCase())
    }
    return Boolean(meta?.contentEditable)
  }

  async _focusCurrentEditable(tab) {
    const marker = `type-${randomUUID().slice(0, 8)}`
    const meta = await tab.page.evaluate((uid) => {
      let el = document.activeElement
      while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
      if (!el || el === document.body) return null
      el.setAttribute('data-dsh-hub-type-focus', uid)
      const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim()
      const tag = String(el.tagName || '').toLowerCase()
      const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : ''
      let label = ''
      try { label = normalize(Array.from(el.labels || []).map(item => item.innerText || item.textContent || '').join(' ')) } catch { /* ignore */ }
      return {
        tag, type, role: (el.getAttribute('role') || '').toLowerCase() || (tag === 'textarea' ? 'textbox' : ''),
        id: el.id || '', name: el.getAttribute('name') || '', autocomplete: el.getAttribute('autocomplete') || '',
        placeholder: el.getAttribute('placeholder') || '', ariaLabel: el.getAttribute('aria-label') || '', label,
        nameForLabel: normalize(el.getAttribute('name') || el.id || ''),
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        readOnly: Boolean(el.readOnly || el.getAttribute('aria-readonly') === 'true'),
        contentEditable: el.isContentEditable || el.getAttribute('contenteditable') === 'true',
      }
    }, marker)
    if (!meta) return null
    return {
      meta,
      locator: tab.page.locator(`[data-dsh-hub-type-focus="${marker}"]`),
      cleanup: async () => {
        await tab.page.evaluate((uid) => {
          document.querySelectorAll(`[data-dsh-hub-type-focus="${uid}"]`).forEach(node => node.removeAttribute('data-dsh-hub-type-focus'))
        }, marker).catch(() => {})
      },
    }
  }

  async _compatSetText(tab, locator, text, clear) {
    await locator.evaluate((el, payload) => {
      el.focus()
      const tag = String(el.tagName || '').toLowerCase()
      if (tag === 'input' || tag === 'textarea') {
        const next = payload.clear ? payload.text : `${el.value || ''}${payload.text}`
        const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
        if (setter) setter.call(el, next)
        else el.value = next
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: payload.clear ? 'insertReplacementText' : 'insertText', data: payload.text }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
        return
      }
      const next = payload.clear ? payload.text : `${el.innerText || ''}${payload.text}`
      el.textContent = next
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: payload.clear ? 'insertReplacementText' : 'insertText', data: payload.text }))
    }, { text, clear })
  }

  async type({ ref, text, clear = true, submit = false, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      let cleanup = null
      try {
        tab = await this._selectTab(sessionId)
        const str = String(text ?? '')
        let locator
        let meta
        let entry = null
        let targetInfo = null
        if (ref) {
          const resolved = await this._prepareRefTarget(tab, ref, { probe: 'fill' })
          locator = resolved.locator
          entry = resolved.entry
          meta = await this._readEditableMeta(locator)
          if (!this._isEditableMetadata(meta)) {
            throw browserError('ELEMENT_NOT_EDITABLE', '目标元素不是可编辑的文本控件。')
          }
          if (meta.disabled || meta.readOnly) {
            throw browserError('ELEMENT_DISABLED', '目标输入框当前不可编辑（disabled 或 readonly）。')
          }
          targetInfo = await this._animateRefAction(tab, locator, entry, '输入文本')
        } else {
          const focused = await this._focusCurrentEditable(tab)
          if (!focused) throw browserError('ELEMENT_NOT_EDITABLE', '当前没有聚焦的可编辑元素，请提供 ref。')
          cleanup = focused.cleanup
          locator = focused.locator
          meta = focused.meta
          if (!this._isEditableMetadata(meta)) {
            throw browserError('ELEMENT_NOT_EDITABLE', '当前聚焦元素不是可编辑的文本控件。')
          }
          if (meta.disabled || meta.readOnly) {
            throw browserError('ELEMENT_DISABLED', '当前聚焦输入框不可编辑（disabled 或 readonly）。')
          }
        }
        const sensitive = this._isSensitiveEntry(entry) || isSensitiveFieldMeta(meta)
        if (sensitive && this.config.permissionMode === 'daily') {
          throw browserError(
            'PERMISSION_DENIED',
            '日常模式禁止 AI 向密码、验证码、支付信息或令牌字段输入内容；请使用 browser_wait_for_human 由用户接管。',
            { suggestedAction: '调用 browser_wait_for_human 请求用户接管并在浏览器侧栏中亲自完成敏感输入。' },
          )
        }
        this._emitAnim('type', {
          tabId: tab.id,
          x: targetInfo?.x ?? tab.cursor.x,
          y: targetInfo?.y ?? tab.cursor.y,
          rect: targetInfo?.rect ?? null,
          label: sensitive ? '输入敏感内容（已隐藏）' : '输入文本',
        })
        const before = await this._readEditableValue(locator)
        const expected = (clear ? str : `${before}${str}`).replace(/\r\n/g, '\n')
        let mode = 'fill'
        if (clear) {
          try {
            await locator.fill(str, { timeout: this.actionTimeoutMs })
            mode = 'fill'
          } catch (err) {
            const wrapped = this._classifyOperationError(err)
            if (!['TIMEOUT', 'BROWSER_OPERATION_FAILED'].includes(wrapped.code)) throw wrapped
            await this._compatSetText(tab, locator, str, true)
            mode = 'compat'
          }
        } else {
          await locator.focus({ timeout: Math.min(5000, this.actionTimeoutMs) })
          await locator.evaluate((el) => {
            const tag = String(el.tagName || '').toLowerCase()
            if (tag === 'input' || tag === 'textarea') {
              const end = String(el.value || '').length
              try { el.setSelectionRange(end, end) } catch { /* unsupported input type */ }
            } else if (el.isContentEditable) {
              const range = document.createRange()
              range.selectNodeContents(el)
              range.collapse(false)
              const selection = window.getSelection()
              selection?.removeAllRanges()
              selection?.addRange(range)
            }
          })
          await tab.page.keyboard.insertText(str)
          mode = 'keyboard'
        }
        await sleep(90)
        let actual = await this._readEditableValue(locator)
        if (actual !== expected) {
          try {
            await this._compatSetText(tab, locator, str, clear)
            await sleep(90)
            actual = await this._readEditableValue(locator)
            mode = 'compat'
          } catch { /* verification below reports the failure */ }
        }
        if (actual !== expected) {
          throw browserError(
            'INPUT_VERIFICATION_FAILED',
            sensitive ? '敏感字段输入后无法确认页面保持了结果，请由用户接管核对。' : '输入事件已发送，但页面实际内容与预期不一致。',
            { details: { expectedLength: expected.length, actualLength: actual.length, mode } },
          )
        }
        let submitted = false
        if (submit) {
          await this._pressInternal(tab, 'Enter')
          submitted = true
        } else if (this._hasActiveViewer()) {
          void this._captureFallbackFrame(tab)
        }
        return {
          ok: true,
          verified: true,
          cleared: Boolean(clear),
          submitted,
          sensitive,
          inputMode: mode,
          ...(sensitive ? { typedLengthHidden: true } : { typedLength: str.length }),
          url: this._publicUrl(tab.url),
          title: redactSensitiveText(tab.title || '', 160),
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      } finally {
        if (cleanup) await cleanup()
      }
    })
  }

  async _pressInternal(tab, key = 'Enter') {
    if (!this.cdp || this.cdp.closed || !tab) throw browserError('BROWSER_DISCONNECTED', '浏览器连接不可用。')
    const combo = parseKeyCombo(key)
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: combo.text ? 'keyDown' : 'rawKeyDown',
      key: combo.key,
      code: combo.code,
      windowsVirtualKeyCode: combo.keyCode,
      modifiers: combo.modifiers,
      ...(combo.text ? { text: combo.text } : {}),
    }, tab.sessionId)
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: combo.key,
      code: combo.code,
      windowsVirtualKeyCode: combo.keyCode,
      modifiers: combo.modifiers,
    }, tab.sessionId)
    await this._waitForSettle(tab, 450)
    if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
    return { ok: true, key: String(key), url: this._publicUrl(tab.url), title: redactSensitiveText(tab.title || '', 160) }
  }

  async press({ key = 'Enter', sessionId = '' } = {}, pinnedTab = null) {
    return await this._withAiOperation(async () => {
      const tab = pinnedTab ?? await this._selectTab(sessionId)
      try {
        return await this._pressInternal(tab, key)
      } catch (err) {
        return await this._errorResult(tab, err)
      }
    })
  }

  async scroll({ direction = 'down', amount = 480, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        const dist = Math.max(80, Math.min(2400, Number(amount) || 480))
        const dir = String(direction || 'down').toLowerCase()
        const deltaX = dir === 'left' ? -dist : (dir === 'right' ? dist : 0)
        const deltaY = dir === 'up' ? -dist : (dir === 'down' ? dist : 0)
        const cx = Math.round(this.viewportWidth / 2)
        const cy = Math.round(this.viewportHeight / 2)
        this._emitAnim('scroll', { tabId: tab.id, x: cx, y: cy, direction: dir, deltaY, deltaX, label: dir === 'up' ? '向上滚动' : '向下滚动' })
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX, deltaY }, tab.sessionId)
        await this._waitForSettle(tab, 300)
        await this._refreshTabMeta(tab)
        if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 60, silent: true })
        return { ok: true, direction: dir, amount: dist, url: snap.url, title: snap.title, snapshot: snap.snapshot, elementCount: snap.elementCount }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async screenshot({ annotate = false, fullPage = false, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      let injected = false
      try {
        tab = await this._selectTab(sessionId)
        if (annotate) {
          if (tab.refMap.size === 0) await this._snapshotInternal(tab, { includeText: false, silent: true, maxElements: 120 })
          const boxes = [...tab.refMap.values()].filter(entry => entry.rect && entry.rect.x + entry.rect.width > 0 && entry.rect.y + entry.rect.height > 0
            && entry.rect.x < this.viewportWidth && entry.rect.y < this.viewportHeight).slice(0, 100)
            .map(entry => ({ ref: entry.ref, rect: entry.rect }))
          try {
            await this.cdp.send('Runtime.evaluate', {
              expression: `(() => {
                const old = document.getElementById('__dsh_som_overlay');
                if (old) old.remove();
                const root = document.createElement('div');
                root.id = '__dsh_som_overlay';
                root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
                const boxes = ${JSON.stringify(boxes)};
                for (const b of boxes) {
                  const r = b.rect;
                  const box = document.createElement('div');
                  box.style.cssText = 'position:fixed;left:'+r.x+'px;top:'+r.y+'px;width:'+r.width+'px;height:'+r.height+'px;border:2px solid #2563eb;border-radius:4px;box-sizing:border-box;background:rgba(37,99,235,0.06);';
                  const tag = document.createElement('span');
                  tag.textContent = b.ref;
                  tag.style.cssText = 'position:absolute;left:-2px;top:-16px;background:#2563eb;color:#fff;font:600 10px/14px ui-monospace,monospace;padding:0 4px;border-radius:3px;white-space:nowrap;';
                  box.appendChild(tag);
                  root.appendChild(box);
                }
                document.documentElement.appendChild(root);
              })()`,
            }, tab.sessionId, 5000)
            injected = true
            await sleep(50)
          } catch { /* annotation is visual only */ }
        }
        const res = await this.cdp.send('Page.captureScreenshot', {
          format: 'jpeg', quality: 78, captureBeyondViewport: Boolean(fullPage),
        }, tab.sessionId, 15_000)
        const data = String(res?.data || '')
        if (!data) throw new Error('浏览器未返回截图数据。')
        return {
          summary: `已截取「${redactSensitiveText(tab.title || this._publicUrl(tab.url), 120)}」(${this._publicUrl(tab.url)})，${this.viewportWidth}×${this.viewportHeight}${annotate ? '（已标注 ref 元素框）' : ''}`,
          url: this._publicUrl(tab.url),
          title: redactSensitiveText(tab.title || '', 160),
          width: this.viewportWidth,
          height: this.viewportHeight,
          mimeType: 'image/jpeg',
          base64: data,
          buffer: Buffer.from(data, 'base64'),
        }
      } finally {
        if (injected && tab && this.cdp && !this.cdp.closed) {
          await this.cdp.send('Runtime.evaluate', {
            expression: `document.getElementById('__dsh_som_overlay')?.remove()`,
          }, tab.sessionId, 3000).catch(() => {})
        }
      }
    })
  }

  async _manageTabsInternal({ action = 'list', url = '', tabId = '', sessionId = '' } = {}) {
    const act = String(action || 'list').toLowerCase()
    const check = act === 'new' && url ? validateNavigationUrl(url, this._getBlockedOriginsList()) : null
    if (check && !check.ok) throw browserError('INVALID_ARGUMENT', check.error)
    let tab = await this._selectTab(sessionId, act, tabId)
    if (check && tab) {
      await this._navigateTab(tab, check.url, { timeoutMs: Math.min(15_000, this.navigationTimeoutMs) }).catch(() => {})
    }
    if (act === 'close' && sessionId) tab = this.tabs.get(this.activeTabId)
    return {
      activeTabId: tab?.id ?? this.activeTabId ?? null,
      tabs: this._publicTabs(sessionId),
    }
  }

  async manageTabs({ action = 'list', url = '', tabId = '', sessionId = '' } = {}) {
    return await this._withAiOperation(() => this._manageTabsInternal({ action, url, tabId, sessionId }))
  }

  async inspect({ evalJs = '', includeConsole = true, includeNetwork = true, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        await this._refreshTabMeta(tab)
        if (this.config.permissionMode === 'daily') {
          return {
            tabId: tab.id,
            url: this._publicUrl(tab.url),
            title: redactSensitiveText(tab.title || '', 160),
            restricted: true,
            permissionMode: 'daily',
            message: '日常模式不执行页面 JavaScript，也不向 Agent 返回控制台、网络或存储诊断数据。切换到开发模式后可用。',
          }
        }
        const out = { tabId: tab.id, url: this._publicUrl(tab.url), title: redactSensitiveText(tab.title || '', 160), permissionMode: 'developer' }
        if (includeConsole) out.consoleLogs = tab.consoleLogs.slice(-40).map(item => ({ ...item, text: redactSensitiveText(item.text, 600) }))
        if (includeNetwork) out.networkFailures = tab.networkFailures.slice(-30).map(item => ({ ...item, url: sanitizeUrl(item.url) }))
        if (evalJs && String(evalJs).trim()) {
          const res = await this.cdp.send('Runtime.evaluate', {
            expression: String(evalJs), returnByValue: true, awaitPromise: true,
          }, tab.sessionId, 10_000)
          if (res?.exceptionDetails) {
            out.evalError = redactSensitiveText(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation error', 600)
          } else {
            let value = res?.result?.value
            if (typeof value === 'string') value = redactSensitiveText(value, 4000)
            out.evalResult = value
          }
        }
        return out
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err, { withSnapshot: false })
      }
    })
  }

  async hover({ ref, x, y, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        if (ref) {
          const resolved = await this._prepareRefTarget(tab, ref, { probe: 'hover' })
          const position = await this._animateRefAction(tab, resolved.locator, resolved.entry, '悬停')
          await resolved.locator.hover({ timeout: this.actionTimeoutMs })
          await this._waitForSettle(tab, 220)
          const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 80, silent: true })
          return { ok: true, action: `悬停在 ${safeElementLabel(resolved.entry)}`, x: position?.x, y: position?.y, url: snap.url, title: snap.title, snapshot: snap.snapshot }
        }
        const nx = Number(x)
        const ny = Number(y)
        if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || ny < 0 || nx > this.viewportWidth || ny > this.viewportHeight) {
          throw browserError('INVALID_ARGUMENT', '请提供有效的 ref 或视口坐标 (x, y)。')
        }
        await this._animateCoordAction(tab, Math.round(nx), Math.round(ny), '悬停')
        await tab.page.mouse.move(Math.round(nx), Math.round(ny))
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 80, silent: true })
        return { ok: true, action: `悬停在 (${Math.round(nx)}, ${Math.round(ny)})`, url: snap.url, title: snap.title, snapshot: snap.snapshot }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async select({ ref, value, values, label, index, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        if (!ref) throw browserError('INVALID_ARGUMENT', 'browser_select 需要元素引用 ref。')
        const resolved = await this._prepareRefTarget(tab, ref, { probe: 'select' })
        const role = String(resolved.entry.role || '')
        if (!['combobox', 'listbox'].includes(role)) {
          throw browserError('INVALID_ARGUMENT', '目标元素不是下拉框（combobox / listbox）。')
        }
        let option
        if (Array.isArray(values) && values.length > 0) option = { values: values.map(String) }
        else if (label !== undefined) option = { label: String(label) }
        else if (index !== undefined) option = { index: Number(index) }
        else if (value !== undefined) option = { value: String(value) }
        else if (Array.isArray(values) && values.length === 0) option = { values: [] }
        else throw browserError('INVALID_ARGUMENT', '请提供 value、values、label 或 index 之一。')
        await this._animateRefAction(tab, resolved.locator, resolved.entry, '选择选项')
        const selected = await resolved.locator.selectOption(option, { timeout: this.actionTimeoutMs })
        const actual = await resolved.locator.evaluate(el => Array.from(el.selectedOptions || []).map(item => ({
          label: String(item.label || item.textContent || '').slice(0, 120),
          value: String(item.value || '').slice(0, 120),
        })))
        await this._waitForSettle(tab, 220)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 70, silent: true })
        return {
          ok: true,
          action: `选择 ${safeElementLabel(resolved.entry)}`,
          selected: actual,
          selectedCount: selected.length,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async check({ ref, checked, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        if (!ref) throw browserError('INVALID_ARGUMENT', 'browser_check 需要元素引用 ref。')
        const resolved = await this._prepareRefTarget(tab, ref, { probe: 'check' })
        const role = String(resolved.entry.role || '')
        const current = await resolved.locator.isChecked().catch(() => false)
        const desired = checked === undefined ? (role === 'radio' ? true : !current) : Boolean(checked)
        if (role === 'radio' && !desired && current) {
          throw browserError('INVALID_ARGUMENT', '单选框不能直接取消选中，请选择同组的另一个单选框。')
        }
        if (current !== desired) {
          await this._animateRefAction(tab, resolved.locator, resolved.entry, desired ? '勾选' : '取消勾选')
          await resolved.locator.setChecked(desired, { timeout: this.actionTimeoutMs })
          await this._waitForSettle(tab, 220)
        }
        const actual = await resolved.locator.isChecked()
        if (actual !== desired) throw browserError('INPUT_VERIFICATION_FAILED', '复选框状态未按预期改变。')
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 70, silent: true })
        return {
          ok: true,
          action: `${desired ? '选中' : '取消选中'} ${safeElementLabel(resolved.entry)}`,
          checked: actual,
          changed: current !== actual,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async drag({ fromRef, toRef, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        if (!fromRef || !toRef) throw browserError('INVALID_ARGUMENT', 'browser_drag 需要 fromRef 和 toRef。')
        const source = await this._resolveRefLocator(tab, fromRef)
        const target = await this._resolveRefLocator(tab, toRef)
        await source.locator.scrollIntoViewIfNeeded({ timeout: Math.min(5000, this.actionTimeoutMs) })
        await target.locator.scrollIntoViewIfNeeded({ timeout: Math.min(5000, this.actionTimeoutMs) })
        if (!await source.locator.isEnabled().catch(() => false)) throw browserError('ELEMENT_DISABLED', '拖拽源元素当前被禁用。')
        if (!await target.locator.isVisible().catch(() => false)) throw browserError('ELEMENT_NOT_VISIBLE', '拖拽目标元素当前不可见。')
        const from = await this._animateRefAction(tab, source.locator, source.entry, '拖拽')
        const targetBox = await this._locatorBox(target.locator)
        if (targetBox) {
          const x = Math.round(targetBox.x + targetBox.width / 2)
          const y = Math.round(targetBox.y + targetBox.height / 2)
          this._emitAnim('move', { tabId: tab.id, fromX: tab.cursor.x, fromY: tab.cursor.y, x, y, rect: targetBox, label: '拖拽到目标' })
          tab.cursor = { x, y }
        }
        await source.locator.dragTo(target.locator, { timeout: this.actionTimeoutMs })
        await this._waitForSettle(tab, 450)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 70, silent: true })
        return {
          ok: true,
          action: `拖拽 ${safeElementLabel(source.entry)} 到 ${safeElementLabel(target.entry)}`,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async navigate({ action = 'reload', url = '', sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        const act = String(action || 'reload').toLowerCase()
        let moved = false
        const before = tab.page.url()
        if (act === 'goto') {
          const check = validateNavigationUrl(url, this._getBlockedOriginsList())
          if (!check.ok) throw browserError('INVALID_ARGUMENT', check.error)
          await this._navigateTab(tab, check.url)
          moved = true
        } else if (act === 'back' || act === 'forward') {
          const response = act === 'back'
            ? await tab.page.goBack({ waitUntil: 'commit', timeout: this.navigationTimeoutMs })
            : await tab.page.goForward({ waitUntil: 'commit', timeout: this.navigationTimeoutMs })
          moved = Boolean(response) || tab.page.url() !== before
          if (moved) {
            tab.url = tab.page.url()
            this._invalidateRefs(tab, 'navigation')
            await this._waitForSettle(tab, 350)
          }
        } else if (act === 'reload') {
          await tab.page.reload({ waitUntil: 'commit', timeout: this.navigationTimeoutMs })
          moved = true
          this._invalidateRefs(tab, 'navigation')
          await this._waitForSettle(tab, 350)
        } else {
          throw browserError('INVALID_ARGUMENT', `不支持的导航动作：${act}`)
        }
        if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 80, silent: true })
        return {
          ok: true,
          action: act,
          moved,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
          elementCount: snap.elementCount,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      }
    })
  }

  async dialog({ action = 'status', promptText, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        const pending = tab.dialog
        if (!pending) throw browserError('DIALOG_NOT_FOUND', '当前没有等待处理的网页原生对话框。')
        const act = String(action || 'status').toLowerCase()
        const info = { type: pending.type, message: pending.message, hasPrompt: pending.type === 'prompt' }
        if (act === 'status') return { ok: true, pending: true, dialog: info, url: this._publicUrl(tab.url) }
        if (act === 'accept') await pending.dialog.accept(promptText !== undefined ? String(promptText) : undefined)
        else if (act === 'dismiss') await pending.dialog.dismiss()
        else throw browserError('INVALID_ARGUMENT', `不支持的对话框动作：${act}`)
        tab.dialog = null
        await this._waitForSettle(tab, 350)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 70, silent: true })
        return {
          ok: true,
          handled: act,
          dialog: info,
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        if (!tab) throw err
        if (tab.dialog) tab.dialog = null
        return await this._errorResult(tab, err)
      }
    })
  }

  _allowedReadRoots(workspaceDir = '') {
    const roots = []
    if (workspaceDir) roots.push(workspaceDir)
    if (this.defaultWorkspaceDir) roots.push(this.defaultWorkspaceDir)
    for (const item of this.config.allowedFileRoots || []) roots.push(item)
    roots.push(this.config.downloadDir)
    return [...new Set(roots.filter(Boolean))]
  }

  _allowedWriteRoots(workspaceDir = '') {
    return this._allowedReadRoots(workspaceDir)
  }

  _checkAllowedPath(rawPath, roots) {
    let realFile
    try {
      realFile = realpathSync(resolve(String(rawPath)))
    } catch {
      throw browserError('FILE_NOT_FOUND', '指定路径不存在或无法访问。')
    }
    const allowedRoots = []
    for (const root of roots) {
      try { allowedRoots.push(realpathSync(resolve(String(root)))) } catch { /* missing configured root is skipped */ }
    }
    for (const root of allowedRoots) {
      if (pathInside(root, realFile)) return realFile
    }
    throw browserError('PATH_NOT_ALLOWED', '指定路径不在允许访问的工作区或配置目录内。', {
      details: { allowedRoots: allowedRoots.map(root => basename(root)) },
    })
  }

  _resolveLocalFile(rawPath, workspaceDir = '') {
    if (typeof rawPath !== 'string' || !rawPath.trim()) throw browserError('INVALID_ARGUMENT', '文件路径不能为空。')
    const candidate = isAbsolute(rawPath) ? rawPath : resolve(workspaceDir || this.defaultWorkspaceDir, rawPath)
    const realFile = this._checkAllowedPath(candidate, this._allowedReadRoots(workspaceDir))
    let stat
    try { stat = statSync(realFile) } catch { throw browserError('FILE_NOT_FOUND', '指定文件无法读取。') }
    if (!stat.isFile()) throw browserError('INVALID_ARGUMENT', '上传路径必须是普通文件，不能是目录。')
    return realFile
  }

  _resolveAllowedDirectory(rawDir, workspaceDir = '') {
    const candidate = rawDir
      ? (isAbsolute(rawDir) ? rawDir : resolve(workspaceDir || this.defaultWorkspaceDir, rawDir))
      : (workspaceDir || this.config.downloadDir)
    let realDir
    try {
      realDir = realpathSync(resolve(candidate))
      if (!statSync(realDir).isDirectory()) throw new Error('not a directory')
    } catch {
      throw browserError('FILE_NOT_FOUND', '目标保存目录不存在或不是目录。')
    }
    const roots = this._allowedWriteRoots(workspaceDir)
    let allowed = false
    for (const root of roots) {
      try {
        if (pathInside(realpathSync(resolve(root)), realDir)) { allowed = true; break }
      } catch { /* skip missing root */ }
    }
    if (!allowed) throw browserError('PATH_NOT_ALLOWED', '目标保存目录不在允许访问的工作区内。')
    if (this.config.persistProfile) {
      let profileReal = ''
      try { profileReal = realpathSync(this.profileDir) } catch { profileReal = resolve(this.profileDir) }
      if (pathInside(profileReal, realDir)) throw browserError('PATH_NOT_ALLOWED', '不允许把下载文件写入浏览器 Profile 目录。')
    }
    return realDir
  }

  async upload({ ref, paths, sessionId = '', workspaceDir = '', signal } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      let elementHandle = null
      try {
        signal?.throwIfAborted()
        tab = await this._selectTab(sessionId)
        if (!ref) throw browserError('INVALID_ARGUMENT', 'browser_upload 需要文件输入框或上传按钮的 ref。')
        const list = Array.isArray(paths) ? paths : (typeof paths === 'string' ? [paths] : [])
        if (list.length === 0) throw browserError('INVALID_ARGUMENT', '请提供至少一个待上传文件路径。')
        if (list.length > 20) throw browserError('INVALID_ARGUMENT', '一次最多上传 20 个文件。')
        const resolvedPaths = list.map(item => this._resolveLocalFile(item, workspaceDir))
        const resolved = await this._resolveRefLocator(tab, ref)
        const info = await resolved.locator.evaluate(el => ({
          tag: String(el.tagName || '').toLowerCase(),
          type: String(el.type || '').toLowerCase(),
          disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
          multiple: Boolean(el.multiple),
        }))
        if (info.disabled) throw browserError('ELEMENT_DISABLED', '上传控件当前被禁用。')
        if (resolved.locator.scrollIntoViewIfNeeded) await resolved.locator.scrollIntoViewIfNeeded({ timeout: Math.min(5000, this.actionTimeoutMs) })
        await this._animateRefAction(tab, resolved.locator, { ...resolved.entry, name: '上传文件' }, '上传文件')
        let names = []
        if (info.tag === 'input' && info.type === 'file') {
          if (!info.multiple && resolvedPaths.length > 1) throw browserError('INVALID_ARGUMENT', '该文件输入框不支持多选。')
          await resolved.locator.setInputFiles(resolvedPaths, { timeout: this.actionTimeoutMs })
          names = await resolved.locator.evaluate(el => Array.from(el.files || []).map(file => String(file.name)))
        } else {
          const chooserPromise = tab.page.waitForEvent('filechooser', { timeout: this.actionTimeoutMs })
          await resolved.locator.click({ timeout: this.actionTimeoutMs })
          const chooser = await chooserPromise
          if (!chooser.isMultiple() && resolvedPaths.length > 1) throw browserError('INVALID_ARGUMENT', '文件选择器不支持多选。')
          await chooser.setFiles(resolvedPaths)
          elementHandle = chooser.element()
          names = await elementHandle.evaluate(el => Array.from(el.files || []).map(file => String(file.name)))
        }
        if (names.length !== resolvedPaths.length) {
          throw browserError('INPUT_VERIFICATION_FAILED', '文件选择后未在页面文件控件中确认到预期数量的文件。', { details: { expected: resolvedPaths.length, actual: names.length } })
        }
        await this._waitForSettle(tab, 250)
        const snap = await this._snapshotInternal(tab, { includeText: false, maxElements: 70, silent: true })
        return {
          ok: true,
          action: `上传 ${names.length} 个文件到 ${safeElementLabel(resolved.entry)}`,
          count: names.length,
          files: names.map(name => basename(name)),
          url: snap.url,
          title: snap.title,
          snapshot: snap.snapshot,
        }
      } catch (err) {
        if (!tab) throw err
        return await this._errorResult(tab, err)
      } finally {
        if (elementHandle) await elementHandle.dispose().catch(() => {})
      }
    })
  }

  async _handleDownloadWillBegin(params = {}) {
    const guid = String(params.guid || '')
    if (!guid || this.downloadGuidMap.has(guid)) return
    const id = `dl-${++this.downloadSeq}`
    const suggested = sanitizeDownloadFilename(params.suggestedFilename)
    const record = {
      id,
      seq: this.downloadSeq,
      guid,
      url: sanitizeUrl(params.url || ''),
      suggestedFilename: suggested,
      filename: suggested,
      state: 'inProgress',
      receivedBytes: 0,
      totalBytes: 0,
      percent: null,
      startedAt: Date.now(),
      finishedAt: null,
      error: null,
      savedPath: '',
      ownerId: '',
      waiters: [],
      _lastBumpPercent: -1,
      _lastBumpState: '',
    }
    this.downloads.set(id, record)
    this.downloadGuidMap.set(guid, id)
    this._bumpState()
    if (params.frameId) await this._associateDownloadOwner(record, params.frameId).catch(() => {})
    this._bumpState()
  }

  async _associateDownloadOwner(record, frameId) {
    const contains = (node, target) => {
      if (!node?.frame) return false
      if (node.frame.id === target) return true
      return (node.childFrames || []).some(child => contains(child, target))
    }
    for (const tab of this.tabs.values()) {
      if (!this.cdp || this.cdp.closed) break
      try {
        const tree = await this.cdp.send('Page.getFrameTree', {}, tab.sessionId, 1500)
        if (contains(tree?.frameTree, frameId)) {
          record.ownerId = tab.ownerId || ''
          return
        }
      } catch { /* try other tabs */ }
    }
  }

  _handleDownloadProgress(params = {}) {
    const id = this.downloadGuidMap.get(String(params.guid || ''))
    const record = id ? this.downloads.get(id) : null
    if (!record) return
    const received = Math.max(0, Number(params.receivedBytes) || 0)
    const total = Math.max(0, Number(params.totalBytes) || 0)
    record.receivedBytes = received
    record.totalBytes = total
    record.percent = total > 0 ? Math.min(100, Math.round(received / total * 100)) : null
    const nextState = String(params.state || 'inProgress')
    if (nextState === 'canceled') {
      record.state = 'failed'
      record.error = '下载已取消'
      record.finishedAt = Date.now()
      try { unlinkSync(join(this.config.downloadDir, record.guid)) } catch { /* temp artifact may not exist */ }
      this._notifyDownloadWaiters(record)
      this._rememberDownload(record)
      this._bumpState()
      return
    }
    if (nextState === 'completed') {
      record.state = 'finalizing'
      record.percent = 100
      void this._finalizeDownload(record)
      this._bumpState()
      return
    }
    record.state = 'inProgress'
    const bumpedState = record._lastBumpState !== record.state
    const bumpedPercent = record.percent !== null && record.percent - record._lastBumpPercent >= 5
    if (bumpedState || bumpedPercent) {
      record._lastBumpState = record.state
      record._lastBumpPercent = record.percent ?? -1
      this._bumpState()
    }
  }

  async _finalizeDownload(record) {
    const tempPath = join(this.config.downloadDir, record.guid)
    try {
      if (!existsSync(tempPath)) throw new Error('浏览器未生成预期的下载文件')
      const destination = uniqueFilePath(this.config.downloadDir, sanitizeDownloadFilename(record.filename))
      try {
        renameSync(tempPath, destination)
      } catch (err) {
        if (err?.code !== 'EXDEV' && err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err
        copyFileSync(tempPath, destination, fsConstants.COPYFILE_EXCL)
        try { unlinkSync(tempPath) } catch { /* temp artifact cleanup is best effort */ }
      }
      const size = statSync(destination).size
      record.savedPath = destination
      record.filename = basename(destination)
      record.receivedBytes = size
      if (!record.totalBytes) record.totalBytes = size
      record.percent = 100
      record.state = 'completed'
      record.finishedAt = Date.now()
      this._notifyDownloadWaiters(record)
      this._rememberDownload(record)
      this._touch()
      this._bumpState()
    } catch (err) {
      record.state = 'failed'
      record.error = sanitizeError(err, 200)
      record.finishedAt = Date.now()
      try { unlinkSync(tempPath) } catch { /* ignore */ }
      this._notifyDownloadWaiters(record)
      this._rememberDownload(record)
      this._touch()
      this._bumpState()
    }
  }

  _downloadVisibleTo(record, sessionId) {
    return !record.ownerId || !sessionId || record.ownerId === sessionId
  }

  _waitForDownloadCompletion(record, { timeoutMs, signal }) {
    if (!['inProgress', 'pending', 'finalizing'].includes(record.state)) return Promise.resolve(this._downloadSummary(record))
    return new Promise((resolve, reject) => {
      let settled = false
      let timer = null
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        record.waiters = (record.waiters || []).filter(waiter => waiter !== onDone)
      }
      const onDone = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve(this._downloadSummary(record))
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(browserError('CANCELLED', '下载等待已取消；下载任务可能仍在浏览器后台继续。'))
      }
      record.waiters.push(onDone)
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        if (settled) return
        settled = true
        cleanup()
        reject(browserError('DOWNLOAD_TIMEOUT', '等待下载完成超时；可稍后再次调用 browser_download action="wait" 查询。', {
          retryable: true,
          details: { downloadId: record.id },
        }))
      }, Math.max(100, timeoutMs))
      timer.unref?.()
    })
  }

  async _waitForNewDownload({ sessionId, afterSeq, timeoutMs, signal }) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (signal?.aborted) throw browserError('CANCELLED', '下载等待已取消。')
      const found = [...this.downloads.values()]
        .filter(record => record.seq > afterSeq && this._downloadVisibleTo(record, sessionId))
        .sort((a, b) => a.seq - b.seq)[0]
      if (found) return found
      await sleep(100)
    }
    throw browserError('DOWNLOAD_TIMEOUT', '等待网页发起下载超时。', { retryable: true })
  }

  async download({
    action = 'list',
    downloadId = '',
    timeoutSec = 30,
    directory = '',
    filename = '',
    overwrite = false,
    sessionId = '',
    workspaceDir = '',
    signal,
  } = {}) {
    return await this._withAiOperation(async () => {
      try {
        signal?.throwIfAborted()
        const act = String(action || 'list').toLowerCase()
        const timeoutMs = Math.max(1000, Math.min(900_000, (Math.max(1, Number(timeoutSec) || 30)) * 1000))
        if (act === 'list' || act === 'status') {
          const allVisible = [...this.downloads.values()]
            .filter(record => this._downloadVisibleTo(record, sessionId))
            .map(record => this._downloadSummary(record))
          return {
            ok: true,
            downloads: allVisible.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, 40),
            activeCount: allVisible.filter(record => ['inProgress', 'pending', 'finalizing'].includes(record.state)).length,
          }
        }
        if (act === 'wait') {
          let record = null
          if (downloadId) {
            record = this.downloads.get(String(downloadId)) || null
            if (!record || !this._downloadVisibleTo(record, sessionId)) {
              const recent = this.recentDownloads.find(item => item.id === String(downloadId))
              if (recent) return { ok: true, download: recent }
              throw browserError('DOWNLOAD_NOT_FOUND', `未找到下载任务 ${downloadId}。`)
            }
          } else {
            const active = [...this.downloads.values()]
              .filter(item => ['inProgress', 'pending', 'finalizing'].includes(item.state) && this._downloadVisibleTo(item, sessionId))
              .sort((a, b) => b.seq - a.seq)[0]
            if (active) record = active
            else record = await this._waitForNewDownload({ sessionId, afterSeq: this.downloadSeq, timeoutMs, signal })
          }
          try {
            const download = await this._waitForDownloadCompletion(record, { timeoutMs, signal })
            if (download.state !== 'completed') {
              return {
                ok: false,
                download,
                error: { code: 'DOWNLOAD_FAILED', message: `下载未完成：${download.error || download.state}`, retryable: true, suggestedAction: '检查网络后重新触发下载。' },
              }
            }
            return { ok: true, download, savedPath: download.savedPath, completed: true }
          } catch (err) {
            const wrapped = this._classifyOperationError(err)
            return {
              ok: false,
              download: this._downloadSummary(record),
              error: { code: wrapped.code, message: wrapped.message, retryable: Boolean(wrapped.retryable), suggestedAction: wrapped.suggestedAction },
            }
          }
        }
        if (act === 'cancel') {
          if (!downloadId) throw browserError('INVALID_ARGUMENT', '取消下载需要 downloadId。')
          const record = this.downloads.get(String(downloadId))
          if (!record) throw browserError('DOWNLOAD_NOT_FOUND', `未找到下载任务 ${downloadId}。`)
          if (!this._downloadVisibleTo(record, sessionId)) throw browserError('DOWNLOAD_NOT_FOUND', `未找到下载任务 ${downloadId}。`)
          if (!['inProgress', 'pending', 'finalizing'].includes(record.state)) {
            return { ok: true, download: this._downloadSummary(record), alreadyFinished: true }
          }
          await this.cdp.send('Browser.cancelDownload', { guid: record.guid }).catch(() => {})
          return { ok: true, cancelRequested: true, download: this._downloadSummary(record) }
        }
        if (act === 'save') {
          if (!downloadId) throw browserError('INVALID_ARGUMENT', '另存下载文件需要 downloadId。')
          const record = this.downloads.get(String(downloadId)) || this.recentDownloads.find(item => item.id === String(downloadId))
          if (!record) throw browserError('DOWNLOAD_NOT_FOUND', `未找到下载任务 ${downloadId}。`)
          if (record.state !== 'completed' || !record.savedPath || !existsSync(record.savedPath)) {
            throw browserError('DOWNLOAD_FAILED', '下载尚未完成或文件不存在，无法另存。')
          }
          const destinationDir = this._resolveAllowedDirectory(directory || workspaceDir || this.config.downloadDir, workspaceDir)
          const targetName = sanitizeDownloadFilename(filename || record.filename)
          let destination = join(destinationDir, targetName)
          let overwritten = false
          if (resolve(destination) !== resolve(record.savedPath)) {
            if (existsSync(destination)) {
              if (!overwrite) destination = uniqueFilePath(destinationDir, targetName)
              else {
                overwritten = true
                const tempDestination = join(destinationDir, `.${targetName}.${randomUUID().slice(0, 8)}.tmp`)
                copyFileSync(record.savedPath, tempDestination, fsConstants.COPYFILE_EXCL)
                try { unlinkSync(destination) } catch { /* destination may have disappeared */ }
                try { renameSync(tempDestination, destination) } catch (err) {
                  try { unlinkSync(tempDestination) } catch { /* ignore */ }
                  throw err
                }
              }
            }
            if (!existsSync(destination)) copyFileSync(record.savedPath, destination, fsConstants.COPYFILE_EXCL)
          }
          return {
            ok: true,
            savedPath: destination,
            filename: basename(destination),
            bytes: statSync(destination).size,
            overwritten,
            download: this._downloadSummary(record),
          }
        }
        throw browserError('INVALID_ARGUMENT', `不支持的下载动作：${act}`)
      } catch (err) {
        const wrapped = this._classifyOperationError(err)
        return {
          ok: false,
          error: { code: wrapped.code, message: wrapped.message, retryable: Boolean(wrapped.retryable), suggestedAction: wrapped.suggestedAction },
        }
      }
    })
  }

  _matchUrlPattern(current, pattern) {
    if (!pattern) return true
    const text = String(pattern)
    if (text.includes('*')) {
      const escaped = text.split('*').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')
      return new RegExp(`^${escaped}$`).test(current)
    }
    return current === text || current.includes(text)
  }

  async wait({
    condition = 'element',
    state = 'visible',
    ref,
    text,
    url,
    timeoutSec = 15,
    durationMs,
    downloadId,
    sessionId = '',
    workspaceDir = '',
    signal,
  } = {}) {
    return await this._withAiOperation(async () => {
      let tab = null
      try {
        tab = await this._selectTab(sessionId)
        const cond = String(condition || 'element').toLowerCase()
        const desiredState = String(state || 'visible').toLowerCase()
        const timeoutMs = Math.max(1000, Math.min(900_000, (Math.max(1, Number(timeoutSec) || 15)) * 1000))
        const started = Date.now()
        const deadline = started + timeoutMs
        const checkAbort = () => {
          if (signal?.aborted) throw browserError('CANCELLED', '等待操作已取消。')
        }
        if (cond === 'time') {
          const ms = Math.max(50, Math.min(900_000, Number(durationMs ?? timeoutSec * 1000) || 1000))
          const end = Date.now() + ms
          while (Date.now() < end) {
            checkAbort()
            await sleep(Math.min(150, Math.max(1, end - Date.now())))
          }
          return { ok: true, condition: 'time', waitedMs: Date.now() - started }
        }
        if (cond === 'element' || cond === 'interactive' || cond === 'visible' || cond === 'hidden' || cond === 'detached' || cond === 'enabled' || cond === 'editable') {
          if (!ref) throw browserError('INVALID_ARGUMENT', '等待元素状态需要 ref。')
          const wanted = cond === 'element' ? desiredState : (cond === 'interactive' ? 'interactive' : cond)
          let lastCode = ''
          while (Date.now() < deadline) {
            checkAbort()
            let resolved = null
            try {
              resolved = await this._resolveRefLocator(tab, ref)
            } catch (err) {
              const wrapped = this._classifyOperationError(err)
              lastCode = wrapped.code
              if (['hidden', 'detached'].includes(wanted) && ['ELEMENT_STALE', 'ELEMENT_NOT_FOUND', 'FRAME_DETACHED'].includes(wrapped.code)) {
                return { ok: true, condition: 'element', state: wanted, ref: String(ref).replace(/^@/, ''), elapsedMs: Date.now() - started, url: this._publicUrl(tab.url), title: redactSensitiveText(tab.title || '', 160) }
              }
              if (wrapped.code === 'ELEMENT_AMBIGUOUS') throw wrapped
              await sleep(Math.min(150, Math.max(1, deadline - Date.now())))
              continue
            }
            const locator = resolved.locator
            let matched = false
            try {
              if (wanted === 'visible') matched = await locator.isVisible()
              else if (wanted === 'attached') matched = (await locator.count()) > 0
              else if (wanted === 'hidden') matched = !(await locator.isVisible())
              else if (wanted === 'detached') matched = (await locator.count()) === 0
              else if (wanted === 'enabled') matched = await locator.isEnabled()
              else if (wanted === 'editable') matched = await locator.isEditable()
              else if (wanted === 'interactive') {
                const visible = await locator.isVisible()
                const enabled = await locator.isEnabled()
                if (visible && enabled) {
                  await locator.click({ trial: true, timeout: Math.min(700, Math.max(100, deadline - Date.now())) })
                  matched = true
                }
              }
            } catch (err) {
              lastCode = this._classifyOperationError(err).code
              if (wanted === 'interactive' && ['ELEMENT_OBSCURED', 'TIMEOUT', 'ELEMENT_DISABLED', 'ELEMENT_STALE'].includes(lastCode)) matched = false
              else if (!['detached', 'hidden'].includes(wanted)) throw err
            }
            if (matched) {
              return {
                ok: true,
                condition: 'element',
                state: wanted,
                ref: String(ref).replace(/^@/, ''),
                elapsedMs: Date.now() - started,
                url: this._publicUrl(tab.url),
                title: redactSensitiveText(tab.title || '', 160),
                suggestedAction: wanted === 'visible' || wanted === 'interactive' ? '元素已就绪，可使用 browser_click / browser_type 继续。' : undefined,
              }
            }
            await sleep(Math.min(150, Math.max(1, deadline - Date.now())))
          }
          return await this._errorResult(tab, browserError('TIMEOUT', `等待元素 ${ref} 进入 ${wanted} 状态超时（${timeoutMs}ms）。${lastCode ? `最后状态：${lastCode}` : ''}`, { retryable: true }))
        }
        if (cond === 'text') {
          const needle = String(text ?? '')
          if (!needle) throw browserError('INVALID_ARGUMENT', '等待文本出现需要非空 text。')
          while (Date.now() < deadline) {
            checkAbort()
            for (const frame of tab.page.frames().filter(item => !item.isDetached())) {
              try {
                const locator = frame.getByText(needle, { exact: false }).first()
                if (await locator.count() > 0 && await locator.isVisible()) {
                  return {
                    ok: true,
                    condition: 'text',
                    matched: true,
                    elapsedMs: Date.now() - started,
                    url: this._publicUrl(tab.url),
                    title: redactSensitiveText(tab.title || '', 160),
                  }
                }
              } catch { /* continue polling other frames */ }
            }
            await sleep(Math.min(150, Math.max(1, deadline - Date.now())))
          }
          return await this._errorResult(tab, browserError('TIMEOUT', `等待文本出现超时（${timeoutMs}ms）。`, { retryable: true }))
        }
        if (cond === 'url') {
          const initialUrl = tab.url
          while (Date.now() < deadline) {
            checkAbort()
            await this._refreshTabMeta(tab)
            const current = tab.page.url()
            const matched = url ? this._matchUrlPattern(current, url) : current !== initialUrl
            if (matched) {
              return {
                ok: true,
                condition: 'url',
                url: this._publicUrl(current),
                title: redactSensitiveText(tab.title || '', 160),
                elapsedMs: Date.now() - started,
              }
            }
            await sleep(120)
          }
          return await this._errorResult(tab, browserError('TIMEOUT', `等待 URL 变化超时（${timeoutMs}ms）。`, { retryable: true }))
        }
        if (cond === 'load') {
          while (Date.now() < deadline) {
            checkAbort()
            try {
              if (await tab.page.evaluate(() => document.readyState === 'complete')) {
                await this._refreshTabMeta(tab)
                return {
                  ok: true,
                  condition: 'load',
                  readyState: 'complete',
                  elapsedMs: Date.now() - started,
                  url: this._publicUrl(tab.url),
                  title: redactSensitiveText(tab.title || '', 160),
                }
              }
            } catch { /* navigation may replace the execution context */ }
            await sleep(120)
          }
          return await this._errorResult(tab, browserError('TIMEOUT', `等待页面加载完成超时（${timeoutMs}ms）。`, { retryable: true }))
        }
        if (cond === 'download') {
          let record = null
          if (downloadId) {
            record = this.downloads.get(String(downloadId)) || null
            if (!record) throw browserError('DOWNLOAD_NOT_FOUND', `未找到下载任务 ${downloadId}。`)
          } else {
            const active = [...this.downloads.values()]
              .filter(item => ['inProgress', 'pending', 'finalizing'].includes(item.state) && this._downloadVisibleTo(item, sessionId))
              .sort((a, b) => b.seq - a.seq)[0]
            record = active || await this._waitForNewDownload({ sessionId, afterSeq: this.downloadSeq, timeoutMs, signal })
          }
          try {
            const download = await this._waitForDownloadCompletion(record, { timeoutMs, signal })
            if (download.state !== 'completed') return { ok: false, download, error: { code: 'DOWNLOAD_FAILED', message: download.error || '下载失败', retryable: true } }
            return { ok: true, condition: 'download', download, savedPath: download.savedPath, elapsedMs: Date.now() - started }
          } catch (err) {
            const wrapped = this._classifyOperationError(err)
            return { ok: false, download: this._downloadSummary(record), error: { code: wrapped.code, message: wrapped.message, retryable: Boolean(wrapped.retryable), suggestedAction: wrapped.suggestedAction } }
          }
        }
        throw browserError('INVALID_ARGUMENT', `不支持的等待条件：${cond}`)
      } catch (err) {
        if (!tab) throw err
        if (this._classifyOperationError(err).code === 'CANCELLED') {
          return { ok: false, error: { code: 'CANCELLED', message: '等待操作已取消。', retryable: true, suggestedAction: '如仍需等待，请重新调用。' } }
        }
        return await this._errorResult(tab, err)
      }
    })
  }

  _publicLease(lease) {
    return { id: lease.id, label: lease.label, createdAt: lease.createdAt, expiresAt: lease.expiresAt, ttlSec: lease.ttlSec }
  }

  async task({ action = 'list', leaseId = '', label = '', ttlSec = 1800, sessionId = '' } = {}) {
    return await this._withAiOperation(async () => {
      const act = String(action || 'list').toLowerCase()
      this._activeLeases()
      const own = item => !sessionId || item.ownerId === sessionId
      if (act === 'list') {
        return { ok: true, leases: [...this.leases.values()].filter(own).map(lease => this._publicLease(lease)), count: [...this.leases.values()].filter(own).length }
      }
      if (act === 'acquire') {
        const ttl = Math.max(30, Math.min(86_400, Math.round(Number(ttlSec) || 1800)))
        const mine = [...this.leases.values()].filter(lease => lease.ownerId === sessionId)
        if (mine.length >= 8) throw browserError('TASK_LIMIT', '当前会话的浏览器任务占用已达到上限（8 个），请先释放旧任务。')
        if (this.leases.size >= 64) throw browserError('TASK_LIMIT', '浏览器任务占用总数已达到上限（64 个）。')
        const lease = {
          id: `lease-${randomUUID().slice(0, 10)}`,
          ownerId: sessionId || '',
          label: redactSensitiveText(String(label || '长任务保护').replace(/\s+/g, ' ').trim(), 120),
          createdAt: Date.now(),
          expiresAt: Date.now() + ttl * 1000,
          ttlSec: ttl,
        }
        this.leases.set(lease.id, lease)
        this._touch()
        this._bumpState()
        return { ok: true, lease: this._publicLease(lease), message: '已阻止空闲回收；任务结束或取消后请调用 browser_task action="release" 释放。' }
      }
      if (act === 'renew') {
        const lease = this.leases.get(String(leaseId))
        if (!lease || !own(lease)) throw browserError('TASK_NOT_FOUND', `未找到任务占用 ${leaseId}。`)
        const ttl = Math.max(30, Math.min(86_400, Math.round(Number(ttlSec) || 1800)))
        lease.ttlSec = ttl
        lease.expiresAt = Date.now() + ttl * 1000
        this._touch()
        this._bumpState()
        return { ok: true, lease: this._publicLease(lease) }
      }
      if (act === 'release') {
        const lease = this.leases.get(String(leaseId))
        if (!lease || !own(lease)) throw browserError('TASK_NOT_FOUND', `未找到任务占用 ${leaseId}。`)
        this.leases.delete(String(leaseId))
        this._scheduleIdleCheck()
        this._bumpState()
        return { ok: true, released: true, leaseId: lease.id }
      }
      throw browserError('INVALID_ARGUMENT', `不支持的任务动作：${act}`)
    })
  }

  async waitForHuman({ reason = '请完成登录、扫码或验证码操作后点击「继续」', timeoutSec = 0, sessionId = '', signal, sensitive } = {}) {
    if (this._disposed) throw browserError('BROWSER_DISCONNECTED', 'AI 浏览器管理器已释放。')
    if (this.humanWait || this._humanPending) {
      throw browserError('HUMAN_CONTROL_ACTIVE', '已有人工接管请求正在等待或结束，请稍后重试。')
    }
    this._humanPending = true
    let tab
    try {
      if (signal?.aborted) return { status: 'aborted', reason: '等待在开始前已被取消。' }
      tab = await this._selectTab(sessionId)
      await this._waitForActiveAiOps()
      if (signal?.aborted) return { status: 'aborted', reason: '等待在接管开始前已被取消。' }
      if (this.humanWait) throw browserError('HUMAN_CONTROL_ACTIVE', '已有人工接管请求，请稍后重试。')
    } catch (err) {
      this._humanPending = false
      if (signal?.aborted) return { status: 'aborted', reason: '等待用户操作已取消。' }
      throw err
    }
    this._triggerAutoOpen(sessionId, reason, tab.url)
    this._emitAnim('human_wait', { tabId: tab.id, label: String(reason).slice(0, 80) })
    const waitId = `hw-${randomUUID().slice(0, 8)}`
    const seconds = Number(timeoutSec)
    const timeoutMs = Number.isFinite(seconds) && seconds > 0
      ? Math.min(2_147_000_000, Math.round(seconds * 1000))
      : 0
    const sensitiveWait = sensitive === true || (sensitive !== false && /(登录|密码|验证码|扫码|支付|银行卡|令牌|otp|captcha|login|password|payment|2fa)/i.test(String(reason)))
    return await new Promise((resolve) => {
      const settle = (value) => {
        try { resolve(value) } catch { /* ignore */ }
      }
      const hw = {
        id: waitId,
        tabId: tab.id,
        reason: redactSensitiveText(String(reason), 300),
        url: tab.url,
        title: tab.title,
        startedAt: Date.now(),
        phase: 'waiting',
        sensitive: sensitiveWait,
        resolve: settle,
        timer: null,
        signal,
        onAbort: null,
        _finishing: false,
        _finishPromise: null,
      }
      const onAbort = () => {
        if (this.humanWait?.id === waitId) void this._finishHuman('aborted', { refresh: false })
      }
      hw.onAbort = onAbort
      hw.signal = signal
      signal?.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) {
        hw.timer = setTimeout(() => {
          if (this.humanWait?.id === waitId) void this._finishHuman('timeout', { refresh: false })
        }, timeoutMs)
        hw.timer.unref?.()
      }
      this.humanWait = hw
      this._humanPending = false
      this._touch()
      this._bumpState()
    })
  }

  async _finishHuman(resolution = 'continued', { refresh = true, includeSnapshot = true } = {}) {
    const hw = this.humanWait
    if (!hw) return null
    if (hw._finishing) return hw._finishPromise
    hw._finishing = true
    hw.phase = 'resuming'
    const finish = async () => {
      if (hw.timer) clearTimeout(hw.timer)
      hw.timer = null
      try { hw.signal?.removeEventListener('abort', hw.onAbort) } catch { /* ignore */ }
      const outcome = {
        status: String(resolution || 'continued'),
        url: this._publicUrl(hw.url),
        title: redactSensitiveText(hw.title || '', 160),
      }
      if (resolution === 'timeout') outcome.reason = '等待用户接管超时'
      const tab = this.tabs.get(hw.tabId)
      if (refresh && tab?.page && !tab.page.isClosed() && this.state === 'running' && !this._stopping) {
        try {
          await this._refreshTabMeta(tab)
          this._invalidateRefs(tab, 'human-takeover')
          outcome.url = this._publicUrl(tab.url)
          outcome.title = redactSensitiveText(tab.title || '', 160)
          if (includeSnapshot && !hw.sensitive) {
            const snapshot = await this._snapshotInternal(tab, { includeText: true, maxElements: 80, silent: true })
            outcome.snapshot = snapshot.snapshot
            outcome.elementCount = snapshot.elementCount
            outcome.notice = '人工接管结束，已重新获取页面状态；接管前的元素引用已全部失效，请使用新快照继续。'
          } else if (hw.sensitive) {
            outcome.notice = '敏感接管已结束。为避免向模型泄露登录凭据，本次未返回页面快照；请按需重新调用 browser_snapshot。'
          }
        } catch (err) {
          outcome.notice = `人工接管已结束，但刷新页面状态失败：${sanitizeError(err, 200)}。请重新调用 browser_snapshot。`
        }
      } else if (refresh && tab?.page && !tab.page.isClosed()) {
        this._invalidateRefs(tab, 'human-takeover')
        if (!hw.sensitive) outcome.notice = '人工接管已结束，旧元素引用已失效；请重新调用 browser_snapshot。'
      }
      if (this.humanWait === hw) this.humanWait = null
      this._humanPending = false
      this._touch()
      this._bumpState()
      hw._finishPromise = outcome
      hw.resolve(outcome)
      return outcome
    }
    hw._finishPromise = finish()
    const mapped = await hw._finishPromise
    return mapped
  }

  resolveHuman(resolution = 'continued') {
    if (!this.humanWait) return { ok: false, message: '当前没有等待中的接管请求。' }
    if (this.humanWait.phase !== 'waiting') return { ok: false, message: '接管请求正在结束，请稍候。' }
    this.humanWait.phase = 'resuming'
    this._emitAnim('idle', { label: 'AI 恢复接管' })
    this._bumpState()
    void this._finishHuman(String(resolution || 'continued')).catch(() => {})
    return { ok: true, status: this.status() }
  }

  // ── Client UI transport (same-origin long-poll + direct human input) ─────

  async poll({ lastFrameSeq = 0, lastEventSeq = 0, lastStateSeq = 0, waitMs = 1500, includeFrame = true } = {}) {
    if (includeFrame) {
      this.lastViewerPollAt = Date.now()
      this._scheduleScreencastStop()
      if (this.proc && this.cdp && !this.cdp.closed && this.state === 'running') {
        void this._ensureScreencast()
      }
    }
    const hasUpdates = () => (
      this.stateSeq > lastStateSeq
      || this.eventSeq > lastEventSeq
      || (includeFrame && this.frameSeq > lastFrameSeq)
    )
    if (!hasUpdates() && waitMs > 0) {
      await new Promise((resolve) => {
        const clampedWait = Math.min(2500, Math.max(50, Number(waitMs) || 1500))
        let timer = null
        const onWake = () => {
          clearTimeout(timer)
          this.pollWaiters.delete(onWake)
          resolve()
        }
        timer = setTimeout(() => {
          this.pollWaiters.delete(onWake)
          resolve()
        }, clampedWait)
        this.pollWaiters.add(onWake)
      })
    }
    const newEvents = this.events.filter(e => e.seq > lastEventSeq && e.tabId === this.activeTabId)
    const sendFrame = includeFrame && this.state === 'running' && this.latestFrame
      && this.latestFrame.tabId === this.activeTabId && this.latestFrame.seq > lastFrameSeq
      ? {
          seq: this.latestFrame.seq,
          tabId: this.latestFrame.tabId,
          data: this.latestFrame.data,
          mimeType: this.latestFrame.mimeType,
          width: this.latestFrame.width,
          height: this.latestFrame.height,
        }
      : null
    return { status: this.status(), frame: sendFrame, events: newEvents }
  }

  async handleAction({ action, url, tabId } = {}) {
    this._touch()
    const act = String(action || '').toLowerCase()
    if (act === 'start') {
      this.desiredState = 'running'
      this.restartAttempts = 0
      await this.ensureRunning()
      if (this._hasActiveViewer()) void this._ensureScreencast()
      return this.status()
    }
    if (act === 'stop') {
      await this.stop({ intentional: true, reason: 'user-stop' })
      return this.status()
    }
    if (act === 'restart') {
      this.desiredState = 'running'
      await this.restart()
      return this.status()
    }
    if (act === 'navigate') {
      const check = validateNavigationUrl(url, this._getBlockedOriginsList())
      if (!check.ok) throw browserError('INVALID_ARGUMENT', check.error)
      const tab = await this.ensureRunning()
      await this._navigateTab(tab, check.url, { timeoutMs: 20_000 })
      if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      return this.status()
    }
    if (act === 'back' || act === 'forward') {
      const tab = await this.ensureRunning()
      const response = act === 'back'
        ? await tab.page.goBack({ waitUntil: 'commit', timeout: 15_000 }).catch(() => null)
        : await tab.page.goForward({ waitUntil: 'commit', timeout: 15_000 }).catch(() => null)
      if (response) {
        this._invalidateRefs(tab, 'navigation')
        await this._waitForSettle(tab, 400)
        if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      }
      return this.status()
    }
    if (act === 'reload') {
      const tab = await this.ensureRunning()
      await tab.page.reload({ waitUntil: 'commit', timeout: 15_000 }).catch(() => {})
      this._invalidateRefs(tab, 'navigation')
      await this._waitForSettle(tab, 400)
      if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      return this.status()
    }
    if (['newtab', 'switchtab', 'closetab', 'pin', 'unpin', 'pintab', 'unpintab'].includes(act)) {
      const mapped = act === 'newtab' ? 'new'
        : (act === 'switchtab' ? 'switch'
            : (act === 'closetab' ? 'close'
                : (act === 'pintab' ? 'pin' : (act === 'unpintab' ? 'unpin' : act))))
      await this._manageTabsInternal({ action: mapped, url, tabId, sessionId: '' })
      return this.status()
    }
    if (act === 'continue') {
      this.resolveHuman('continued')
      return this.status()
    }
    if (act === 'cancelhuman' || act === 'cancel') {
      this.resolveHuman('cancelled')
      return this.status()
    }
    throw browserError('INVALID_ARGUMENT', `未知浏览器操作：${act}`)
  }

  async forwardHumanInput(payload = {}) {
    if (!this.proc || !this.cdp || this.cdp.closed || !this.activeTabId) return { ok: false }
    if (payload.tabId && payload.tabId !== this.activeTabId) return { ok: false }
    if (this.activeAiOps > 0 && !this.humanWait) return { ok: false, error: 'AI_OPERATION_ACTIVE' }
    const tab = this.tabs.get(this.activeTabId)
    if (!tab || !tab.page || tab.page.isClosed()) return { ok: false }
    this._touch()
    const kind = String(payload.kind || '')
    const x = Number.isFinite(Number(payload.x)) ? Math.max(0, Math.min(this.viewportWidth, Math.round(Number(payload.x)))) : 0
    const y = Number.isFinite(Number(payload.y)) ? Math.max(0, Math.min(this.viewportHeight, Math.round(Number(payload.y)))) : 0
    try {
      if (kind === 'click') {
        const btn = payload.button === 'right' ? 'right' : (payload.button === 'middle' ? 'middle' : 'left')
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId)
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 }, tab.sessionId)
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 }, tab.sessionId)
        this._emitAnim('idle', { x, y })
        void this._captureFallbackFrame(tab)
        return { ok: true }
      }
      if (kind === 'mousemove') {
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId)
        return { ok: true }
      }
      if (kind === 'wheel') {
        const deltaX = Number(payload.deltaX) || 0
        const deltaY = Number(payload.deltaY) || 0
        await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY }, tab.sessionId)
        void this._captureFallbackFrame(tab)
        return { ok: true }
      }
      if (kind === 'text' && typeof payload.text === 'string' && payload.text) {
        await this.cdp.send('Input.insertText', { text: payload.text }, tab.sessionId)
        void this._captureFallbackFrame(tab)
        return { ok: true }
      }
      if (kind === 'key' && typeof payload.key === 'string' && payload.key) {
        await this._pressInternal(tab, payload.key)
        return { ok: true }
      }
    } catch (err) {
      return { ok: false, error: this._classifyOperationError(err).code }
    }
    return { ok: false }
  }

  async clearProfile(confirmation = false) {
    const confirmed = typeof confirmation === 'object' && confirmation !== null ? confirmation.confirm : confirmation
    if (confirmed !== true) {
      throw browserError('CONFIRMATION_REQUIRED', '清空全部浏览器数据不可恢复，需要明确二次确认（confirm=true）。')
    }
    await this.stop({ intentional: true, reason: 'clear-profile' })
    try {
      if (existsSync(this.profileDir)) rmSync(this.profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 160 })
      if (existsSync(this.statePath)) rmSync(this.statePath, { force: true })
      this._globalStaleRefs.clear()
      this.resolveHuman?.('stopped')
    } catch (err) {
      throw browserError('BROWSER_OPERATION_FAILED', `清空浏览器数据失败：${sanitizeError(err, 300)}`)
    }
    this.lastError = null
    this._bumpState()
    return { ok: true, cleared: true, status: this.status() }
  }

  async clearSiteData({ site, origin, confirm } = {}) {
    const confirmed = confirm
    if (confirmed !== true) {
      throw browserError('CONFIRMATION_REQUIRED', '清除指定网站数据不可恢复，需要明确二次确认（confirm=true）。')
    }
    const target = normalizeSiteInput(site ?? origin)
    if (this.humanWait || this._humanPending) {
      throw browserError('HUMAN_CONTROL_ACTIVE', '请先结束人工接管，再清除网站数据。')
    }
    const wasRunning = Boolean(this.proc && this.cdp && !this.cdp.closed && this.playwright)
    let launchedForClear = false
    if (!wasRunning) {
      await this.ensureRunning()
      launchedForClear = true
    }
    let cookiesRemoved = 0
    try {
      const clearSessionId = this.tabs.get(this.activeTabId)?.sessionId || [...this.tabs.values()][0]?.sessionId
      const cookiesResult = await this.cdp.send('Storage.getCookies', {}, clearSessionId)
      const cookies = Array.isArray(cookiesResult?.cookies) ? cookiesResult.cookies : []
      for (const cookie of cookies) {
        const domain = String(cookie.domain || '').replace(/^\./, '').toLowerCase()
        if (domain !== target.host && !domain.endsWith(`.${target.host}`)) continue
        try {
          await this.cdp.send('Network.deleteCookies', {
            name: cookie.name,
            domain: cookie.domain,
            path: cookie.path,
            ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
          }, clearSessionId, 4000)
          cookiesRemoved += 1
        } catch { /* try the remaining cookies */ }
      }
      const origins = new Set([target.origin])
      try {
        const parsed = new URL(target.origin)
        const alternate = new URL(target.origin)
        alternate.protocol = parsed.protocol === 'https:' ? 'http:' : 'https:'
        origins.add(alternate.origin)
      } catch { /* keep the validated origin */ }
      for (const item of origins) {
        await this.cdp.send('Storage.clearDataForOrigin', { origin: item, storageTypes: 'all' }, clearSessionId, 8000)
      }
      this._touch()
      this._bumpState()
    } finally {
      if (launchedForClear && this.desiredState === 'running') {
        await this.stop({ intentional: true, reason: 'clear-site-data' }).catch(() => {})
      }
    }
    return {
      ok: true,
      site: target.host,
      origin: target.origin,
      cookiesRemoved,
      originsCleared: [...new Set([target.origin])],
      status: this.status(),
    }
  }

  async dispose() {
    if (this._disposed) return
    this._disposed = true
    this.desiredState = 'stopped'
    process.removeListener('exit', this._onProcessExit)
    this._clearRestartTimer()
    this._clearIdleTimer()
    this._clearStableTimer()
    for (const timer of this._pageTimers) clearTimeout(timer)
    this._pageTimers.clear()
    this.leases.clear()
    await this.stop({ intentional: true, reason: 'dispose' }).catch(() => {})
    await this._cleanupRuntimeResources({ keepLock: false }).catch(() => {})
    this._releaseProfileLock()
  }
}
