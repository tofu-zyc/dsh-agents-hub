/**
 * Atomic, privacy-aware persistence for restorable browser tab environments.
 * Only tab navigation metadata is stored; cookies/storage stay in Chromium's
 * own profile and page memory is never serialized.
 *
 * @module dsh-agents-hub/browser-state
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { sanitizeUrl } from './browser-privacy.js'

export const BROWSER_STATE_VERSION = 1
export const MAX_PERSISTED_TABS = 16

export function defaultBrowserStatePath(configPath) {
  return join(dirname(configPath), 'ai-browser-tabs.json')
}

export function atomicWriteJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  const fd = openSync(tmpPath, 'w')
  try {
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmpPath, filePath)
}

function normalizeSavedTab(raw, index, usedIds) {
  if (!raw || typeof raw !== 'object') return null
  const url = sanitizeUrl(raw.url, { forPersistence: true })
  if (!/^https?:\/\//i.test(url)) return null
  let id = typeof raw.id === 'string' && /^tab-[A-Za-z0-9_-]{1,64}$/.test(raw.id)
    ? raw.id
    : `tab-restored-${index + 1}`
  while (usedIds.has(id)) {
    id = `${id}-${usedIds.size + 1}`
  }
  usedIds.add(id)
  return {
    id,
    url,
    ownerId: typeof raw.ownerId === 'string' ? raw.ownerId.slice(0, 128) : '',
    pinned: raw.pinned === true,
    selected: raw.selected === true,
  }
}

export function normalizeBrowserState(raw) {
  let source = raw
  if (Array.isArray(raw)) source = { tabs: raw }
  if (!source || typeof source !== 'object') {
    return { version: BROWSER_STATE_VERSION, tabs: [], activeTabId: null, savedAt: 0, recovered: false }
  }
  const list = Array.isArray(source.tabs) ? source.tabs : []
  const usedIds = new Set()
  const tabs = []
  for (let index = 0; index < list.length && tabs.length < MAX_PERSISTED_TABS; index += 1) {
    const tab = normalizeSavedTab(list[index], index, usedIds)
    if (tab) tabs.push(tab)
  }
  let activeTabId = typeof source.activeTabId === 'string' && tabs.some(t => t.id === source.activeTabId)
    ? source.activeTabId
    : null
  if (!activeTabId) activeTabId = tabs.find(t => t.selected)?.id ?? tabs.at(-1)?.id ?? null
  if (activeTabId) {
    for (const tab of tabs) tab.selected = tab.id === activeTabId
  }
  return {
    version: BROWSER_STATE_VERSION,
    tabs,
    activeTabId,
    savedAt: Number.isFinite(Number(source.savedAt)) ? Number(source.savedAt) : 0,
    recovered: false,
  }
}

export function loadBrowserState(statePath) {
  try {
    if (!existsSync(statePath)) return normalizeBrowserState({ tabs: [] })
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    return normalizeBrowserState(parsed)
  } catch {
    return { ...normalizeBrowserState({ tabs: [] }), recovered: true }
  }
}

export function saveBrowserState(statePath, tabOrder, tabs, activeTabId) {
  const savedTabs = []
  for (const id of tabOrder) {
    const tab = tabs.get(id)
    if (!tab) continue
    const url = sanitizeUrl(tab.url, { forPersistence: true })
    if (!/^https?:\/\//i.test(url)) continue
    savedTabs.push({
      id: tab.id,
      url,
      ownerId: tab.ownerId || '',
      pinned: tab.pinned === true,
      selected: tab.id === activeTabId || tab.selected === true,
    })
    if (savedTabs.length >= MAX_PERSISTED_TABS) break
  }
  const chosenActive = savedTabs.some(tab => tab.id === activeTabId)
    ? activeTabId
    : (savedTabs.find(tab => tab.selected)?.id ?? savedTabs.at(-1)?.id ?? null)
  for (const tab of savedTabs) tab.selected = tab.id === chosenActive
  const payload = {
    version: BROWSER_STATE_VERSION,
    tabs: savedTabs,
    activeTabId: chosenActive,
    savedAt: Date.now(),
  }
  atomicWriteJson(statePath, payload)
  return payload
}
