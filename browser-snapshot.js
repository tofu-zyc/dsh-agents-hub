/**
 * Playwright-based page perception: DOM/ARIA semantics, labels, state,
 * dialogs, alerts, frames, open shadow roots, tables and token-efficient
 * formatting. The returned refs are backed by unique per-tab markers plus
 * verified stable locator fallbacks in the manager.
 *
 * @module dsh-agents-hub/browser-snapshot
 */
import { SENSITIVE_AUTOCOMPLETE_RE, SENSITIVE_KEY_RE, redactSensitiveText, sanitizeUrl, safeInlineValue } from './browser-privacy.js'

/**
 * Runs inside a Playwright frame. Must stay self-contained: Playwright
 * serializes this function into the page, so it cannot close over Node state.
 */
export async function collectFrameInPage(arg) {
  const uidPrefix = String(arg.uidPrefix || 's-')
  const sensitiveSource = String(arg.sensitiveSource || '(?!)')
  const sensitiveAutocomplete = String(arg.sensitiveAutocomplete || '(?!)')
  const sensitiveRe = new RegExp(sensitiveSource, 'i')
  const autocompleteRe = new RegExp(sensitiveAutocomplete, 'i')
  const interactiveRoles = new Set([
    'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
    'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
    'menuitemradio', 'slider', 'spinbutton', 'treeitem', 'dialog', 'alertdialog',
  ])
  const extraRoles = new Set(['alert', 'status'])
  const seen = new Set()
  let sequence = 0
  let dialogCounter = 0

  const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim()
  const tagOf = el => String(el.tagName || '').toLowerCase()
  const attr = (el, name) => el.getAttribute?.(name) ?? ''

  function composedParent(node) {
    if (!node) return null
    if (node.parentElement) return node.parentElement
    const parent = node.parentNode
    return parent && parent.host ? parent.host : null
  }

  function isVisible(el) {
    if (!(el instanceof Element)) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    return true
  }

  function textOf(node) {
    if (!node) return ''
    return normalize(node.innerText || node.textContent || '')
  }

  function allElements(root) {
    const out = []
    const visit = (scope) => {
      if (!scope) return
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT)
      let node
      while ((node = walker.nextNode())) {
        out.push(node)
        if (node.shadowRoot) visit(node.shadowRoot)
      }
    }
    visit(root)
    return out
  }

  const elements = allElements(document)
  for (const el of elements) {
    if (el.hasAttribute?.('data-dsh-hub-uid')) el.removeAttribute('data-dsh-hub-uid')
    if (el.hasAttribute?.('data-dsh-hub-dialog-uid')) el.removeAttribute('data-dsh-hub-dialog-uid')
  }

  function rootFor(el) {
    return el.getRootNode && el.getRootNode().getElementById ? el.getRootNode() : document
  }

  function labelledByText(el) {
    const ids = attr(el, 'aria-labelledby').split(/\s+/).filter(Boolean)
    if (ids.length === 0) return ''
    const root = rootFor(el)
    const parts = []
    for (const id of ids.slice(0, 4)) {
      const node = typeof root.getElementById === 'function' ? root.getElementById(id) : null
      if (node) parts.push(textOf(node))
    }
    return normalize(parts.join(' '))
  }

  function labelText(el) {
    try {
      if (el.labels && el.labels.length > 0) {
        return normalize(Array.from(el.labels).slice(0, 4).map(label => textOf(label)).join(' '))
      }
    } catch { /* labels unavailable */ }
    return ''
  }

  function roleOf(el, tag, type) {
    const explicit = attr(el, 'role').trim().toLowerCase().split(/\s+/)[0]
    if (explicit && explicit !== 'none' && explicit !== 'presentation') return explicit
    if (tag === 'a' && el.hasAttribute('href')) return 'link'
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'select') return el.multiple ? 'listbox' : 'combobox'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'dialog') return 'dialog'
    if (tag === 'input') {
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'range') return 'slider'
      if (type === 'number') return 'spinbutton'
      if (type === 'search') return 'searchbox'
      if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button'
      if (type === 'file') return 'button'
      if (type === 'hidden') return ''
      return 'textbox'
    }
    if (el.isContentEditable || attr(el, 'contenteditable') === 'true') return 'textbox'
    const live = attr(el, 'aria-live').toLowerCase()
    if (attr(el, 'aria-modal') === 'true') return 'dialog'
    if (live === 'assertive') return 'alert'
    if (live === 'polite') return 'status'
    return ''
  }

  function accessibleNameFor(el, tag, type, role) {
    const aria = normalize(attr(el, 'aria-label'))
    const labelledBy = labelledByText(el)
    const labels = labelText(el)
    const placeholder = normalize(attr(el, 'placeholder'))
    const title = normalize(attr(el, 'title'))
    const alt = normalize(attr(el, 'alt'))
    const inputValue = tag === 'input' && ['submit', 'button', 'reset'].includes(type) ? normalize(el.value) : ''
    const selfText = ['button', 'link', 'summary', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option'].includes(role)
      || tag === 'button'
      ? textOf(el)
      : ''
    if (role === 'dialog' || role === 'alert' || role === 'alertdialog') {
      const heading = el.querySelector?.('h1,h2,h3,h4,h5,h6,[role="heading"]')
      const label = aria || labelledBy || normalize(textOf(heading))
      if (label) return { name: label, accessible: true }
      return { name: labels || title || '', accessible: Boolean(labels || title) }
    }
    if (role === 'alert' || role === 'status') {
      const label = aria || labelledBy || title
      if (label) return { name: label, accessible: true }
      return { name: textOf(el), accessible: false }
    }
    const candidate = aria || labelledBy || labels || placeholder || title || alt || inputValue || selfText
    if (candidate) return { name: candidate, accessible: true }
    const fallback = normalize(attr(el, 'name')) || normalize(el.id)
    return { name: fallback, accessible: false }
  }

  function findDialogAncestor(el) {
    let current = composedParent(el)
    while (current) {
      const tag = tagOf(current)
      const role = attr(current, 'role').trim().toLowerCase().split(/\s+/)[0]
      if ((tag === 'dialog' && current.hasAttribute('open')) || role === 'dialog' || role === 'alertdialog' || attr(current, 'aria-modal') === 'true') {
        return current
      }
      current = composedParent(current)
    }
    return null
  }

  function isCandidate(el, tag, type, role) {
    if (tag === 'input' && type === 'hidden') return false
    if (interactiveRoles.has(role) || extraRoles.has(role)) return true
    if (['a', 'button', 'summary', 'select', 'textarea', 'input'].includes(tag)) return true
    if (el.isContentEditable || attr(el, 'contenteditable') === 'true') return true
    const tabindex = attr(el, 'tabindex')
    if (tabindex === '0' && !['div', 'span'].includes(tag)) return true
    return false
  }

  const candidates = []
  let scanTruncated = false
  const maxCandidates = Math.max(100, Number(arg.maxCandidates) || 800)
  for (const el of elements) {
    if (candidates.length >= maxCandidates) { scanTruncated = true; break }
    const tag = tagOf(el)
    if (tag === 'iframe' || tag === 'frame' || tag === 'script' || tag === 'style' || tag === 'noscript') continue
    const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : ''
    const role = roleOf(el, tag, type)
    if (!role) continue
    if (!isCandidate(el, tag, type, role)) continue
    if (!isVisible(el)) continue
    sequence += 1
    const { name: rawName, accessible } = accessibleNameFor(el, tag, type, role)
    const combinedText = [el.value, attr(el, 'name'), el.id, attr(el, 'placeholder'), attr(el, 'aria-label')].join(' ')
    const labels = labelText(el)
    const sensitive = type === 'password'
      || autocompleteRe.test(attr(el, 'autocomplete'))
      || sensitiveRe.test(combinedText)
      || sensitiveRe.test(labels)
    const rect = el.getBoundingClientRect()
    let rawValue = ''
    if (!sensitive) {
      if (tag === 'select') rawValue = Array.from(el.selectedOptions || []).slice(0, 4).map(option => textOf(option)).join(', ')
      else if (['input', 'textarea'].includes(tag)) rawValue = String(el.value ?? '')
      else if (el.isContentEditable || attr(el, 'contenteditable') === 'true') rawValue = String(el.innerText || '')
    }
    const testidName = ['data-testid', 'data-test', 'data-cy', 'data-qa'].find(key => el.hasAttribute(key)) || ''
    const dialog = findDialogAncestor(el)
    let dialogUid = ''
    if (dialog) {
      dialogUid = attr(dialog, 'data-dsh-hub-dialog-uid')
      if (!dialogUid) {
        dialogCounter += 1
        dialogUid = `${uidPrefix}d${dialogCounter}`
        dialog.setAttribute('data-dsh-hub-dialog-uid', dialogUid)
      }
    }
    const uid = `${uidPrefix}${sequence}`
    el.setAttribute('data-dsh-hub-uid', uid)
    const focused = document.activeElement === el
      || (el.getRootNode?.().activeElement === el)
    const liveText = extraRoles.has(role)
      ? (rawName || textOf(el).slice(0, 400))
      : ''
    candidates.push({
      uid,
      tag,
      type,
      role,
      name: rawName.slice(0, 160),
      accessibleName: accessible,
      id: el.id || '',
      nameAttr: attr(el, 'name'),
      placeholder: attr(el, 'placeholder'),
      autocomplete: attr(el, 'autocomplete'),
      ariaLabel: attr(el, 'aria-label'),
      label: labels,
      testidName,
      testidValue: testidName ? attr(el, testidName) : '',
      href: tag === 'a' ? attr(el, 'href').slice(0, 300) : '',
      value: rawValue.slice(0, 300),
      sensitive,
      checked: ['checkbox', 'radio', 'switch'].includes(role) ? Boolean(el.checked) : undefined,
      disabled: Boolean(el.disabled || attr(el, 'aria-disabled') === 'true'),
      readOnly: Boolean(el.readOnly || attr(el, 'aria-readonly') === 'true'),
      required: Boolean(el.required || attr(el, 'aria-required') === 'true'),
      invalid: attr(el, 'aria-invalid') === 'true',
      expanded: attr(el, 'aria-expanded') === '' ? undefined : attr(el, 'aria-expanded') === 'true',
      selected: el.selected === true || attr(el, 'aria-selected') === 'true' || attr(el, 'aria-current') === 'true' || attr(el, 'aria-current') === 'page',
      pressed: attr(el, 'aria-pressed') === '' ? undefined : attr(el, 'aria-pressed') === 'true',
      focused: Boolean(focused),
      dialogUid,
      isDialog: role === 'dialog' || role === 'alertdialog',
      isLive: extraRoles.has(role),
      liveText,
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      inViewport: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
      order: sequence,
      tagIndex: 0,
      documentOrder: sequence,
    })
  }
  const roleNameCounts = new Map()
  for (const candidate of candidates) {
    if (!candidate.accessibleName || !candidate.name) continue
    const key = `${candidate.role}\u0000${candidate.name}`
    roleNameCounts.set(key, (roleNameCounts.get(key) || 0) + 1)
  }
  for (const candidate of candidates) {
    candidate.uniqueRoleName = Boolean(
      candidate.accessibleName
      && candidate.name
      && roleNameCounts.get(`${candidate.role}\u0000${candidate.name}`) === 1,
    )
  }

  const headings = []
  const tables = []
  if (!arg.skipStructure) {
    for (const el of elements) {
      if (headings.length < 16) {
        const tag = tagOf(el)
        if (/^h[1-6]$/.test(tag) || attr(el, 'role').toLowerCase() === 'heading') {
          const name = normalize(textOf(el)).slice(0, 120)
          if (name && isVisible(el) && !headings.includes(name)) headings.push(name)
        }
      }
      if (tables.length < 8 && tagOf(el) === 'table' && isVisible(el)) {
        const caption = normalize(textOf(el.querySelector('caption'))).slice(0, 80)
        const headers = Array.from(el.querySelectorAll('thead th, tr:first-child th')).slice(0, 10).map(th => normalize(textOf(th)).slice(0, 40)).filter(Boolean)
        const rowCount = Math.max(0, el.querySelectorAll('tbody tr').length || el.querySelectorAll('tr').length - (headers.length ? 1 : 0))
        tables.push({ caption, headers, rowCount })
      }
    }
  }

  const bodyText = arg.includeText
    ? normalize(document.body ? document.body.innerText : '').slice(0, Math.max(200, Number(arg.maxTextLength) || 1800))
    : ''

  return {
    title: document.title || '',
    url: location.href || '',
    scrollY: Math.round(window.scrollY || 0),
    scrollHeight: Math.round(document.documentElement?.scrollHeight || 0),
    viewportWidth: window.innerWidth || 1280,
    viewportHeight: window.innerHeight || 800,
    elements: candidates,
    bodyText,
    headings,
    tables,
    scanTruncated,
  }
}

export function cssEscapeIdent(value) {
  return String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`)
}

export function cssEscapeAttr(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ')
}

export function buildLocatorCandidates(el) {
  const out = []
  const seen = new Set()
  const add = (selector, kind) => {
    if (!selector || seen.has(selector)) return
    seen.add(selector)
    out.push({ selector, kind })
  }
  if (el.id) add(`#${cssEscapeIdent(el.id)}`, 'id')
  if (el.testidName && el.testidValue) {
    add(`[${el.testidName}="${cssEscapeAttr(el.testidValue)}"]`, 'testid')
  }
  if (el.nameAttr) {
    const typePart = el.tag === 'input' && el.type ? `[type="${cssEscapeAttr(el.type)}"]` : ''
    add(`${el.tag}[name="${cssEscapeAttr(el.nameAttr)}"]${typePart}`, 'name')
  }
  return out
}

function fingerprintFromEntry(entry) {
  return {
    role: entry.role,
    tag: entry.tag,
    type: entry.type,
    name: entry.name,
    id: entry.id || '',
    nameAttr: entry.nameAttr || '',
    testidName: entry.testidName || '',
    testidValue: entry.testidValue || '',
  }
}

export function fingerprintForStorage(el) {
  return {
    role: el.role,
    tag: el.tag,
    type: el.type || '',
    name: String(el.name || '').slice(0, 160),
    id: el.id || '',
    nameAttr: el.nameAttr || '',
    testidName: el.testidName || '',
    testidValue: el.testidValue || '',
  }
}

export function entryMatchesFingerprint(entry, actual) {
  const expected = fingerprintFromEntry(entry)
  if (!actual || typeof actual !== 'object') return false
  if (String(actual.tag || '').toLowerCase() !== expected.tag) return false
  if (String(actual.role || '').toLowerCase() !== expected.role) return false
  if (expected.type && String(actual.type || '').toLowerCase() !== expected.type) return false
  if (expected.name && String(actual.name || '') !== expected.name) return false
  for (const key of ['id', 'nameAttr', 'testidName', 'testidValue']) {
    if (expected[key] && String(actual[key] || '') !== expected[key]) return false
  }
  return true
}

function stateSuffix(el, detail) {
  const parts = []
  if (el.value && !el.sensitive && !['checkbox', 'radio', 'switch', 'button', 'link'].includes(el.role)) {
    parts.push(`当前值="${safeInlineValue(el.value, detail === 'detailed' ? 120 : 80)}"`)
  }
  if (el.checked !== undefined) parts.push(`checked=${el.checked}`)
  if (el.disabled) parts.push('disabled=true')
  if (el.readOnly) parts.push('readonly=true')
  if (el.required) parts.push('required=true')
  if (el.sensitive) parts.push('sensitive=true')
  if (detail === 'detailed') {
    if (el.expanded !== undefined) parts.push(`expanded=${el.expanded}`)
    if (el.selected) parts.push('selected=true')
    if (el.pressed !== undefined) parts.push(`pressed=${el.pressed}`)
    if (el.focused) parts.push('focused=true')
    if (el.invalid) parts.push('invalid=true')
  } else if (el.focused) {
    parts.push('focused')
  }
  if (el.href) parts.push(`→ ${sanitizeUrl(el.href, { forPersistence: true }) || el.href.slice(0, 100)}`)
  return parts.length ? ` ${parts.join(' ')}` : ''
}

export function formatSnapshot({ tabId, dom, frames, elements, limit, totalElements, includeText, detail, maxTextLength, truncated, scanTruncated, pendingDialog }) {
  const lines = []
  if (pendingDialog) {
    lines.push(
      `页面: ${redactSensitiveText(dom.title || '（无标题）', 160)}`,
      `URL: ${sanitizeUrl(dom.url)}`,
      '',
      `原生对话框待处理: ${pendingDialog.type || 'dialog'} "${redactSensitiveText(pendingDialog.message || '', 300)}"`,
      '请使用 browser_dialog 接受或关闭对话框后再继续操作。',
    )
    return lines.join('\n')
  }
  lines.push(
    `页面: ${redactSensitiveText(dom.title || '（无标题）', 160)}`,
    `URL: ${sanitizeUrl(dom.url)}`,
    `状态: ${dom.scrollHeight > 0 ? '已加载' : '读取中'}`,
    `滚动: ${dom.scrollY}px / ${dom.scrollHeight}px（视口 ${dom.viewportWidth}×${dom.viewportHeight}）`,
  )
  if (detail === 'detailed') {
    lines.push(`快照模式: 详细 · 总数=${totalElements} · 已显示=${limit.length} · 帧=${frames}`)
    if (dom.headings?.length) lines.push(`页面标题: ${dom.headings.slice(0, 8).map(h => redactSensitiveText(h, 80)).join(' | ')}`)
  }
  lines.push('')
  lines.push('可交互元素（使用 ref 如 "e1" 调用 browser_click / browser_type）：')

  const refOfUid = new Map()
  for (const entry of limit) refOfUid.set(entry.uid, entry.ref)
  const main = limit.filter(el => !el.isDialog && !el.isLive)
  const dialogs = limit.filter(el => el.isDialog)
  const live = limit.filter(el => el.isLive)

  const renderOne = (el, indent = '') => {
    const parts = [`${indent}[${el.ref}]`, el.role]
    const safeName = redactSensitiveText(el.name || '', 160)
    if (safeName) parts.push(`"${safeName}"`)
    else if (el.sensitive) parts.push('"敏感字段"')
    const framePrefix = el.frameIndex > 0 ? `[iframe ${redactSensitiveText(el.frameLabel || String(el.frameIndex), 60)}] ` : ''
    const valueHidden = el.sensitive && el.value ? ' 值已隐藏' : ''
    return `${indent}${framePrefix}${parts.join(' ')}${stateSuffix(el, detail)}${valueHidden}`
  }

  if (dialogs.length > 0) {
    lines.push('', '对话框：')
    for (const dialog of dialogs) {
      lines.push(renderOne(dialog))
      for (const child of main.filter(el => el.dialogUid === dialog.uid)) {
        lines.push(renderOne(child, '  '))
      }
    }
  }
  if (live.length > 0) {
    lines.push('', '页面提示：')
    for (const item of live) {
      const label = redactSensitiveText(item.liveText || item.name || '', detail === 'detailed' ? 400 : 240)
      lines.push(`[${item.ref}] ${item.role}${label ? ` "${label}"` : ''}`)
    }
  }
  const remaining = main.filter(el => !el.dialogUid || !dialogs.some(dialog => dialog.uid === el.dialogUid))
  if (remaining.length > 0) {
    if (dialogs.length > 0 || live.length > 0) lines.push('')
    for (const el of remaining) lines.push(renderOne(el))
  }
  if (limit.length === 0) {
    lines.push('（当前页面未检测到可交互元素）')
  }

  if (detail === 'detailed' && dom.tables?.length) {
    lines.push('', '表格：')
    for (const table of dom.tables.slice(0, 5)) {
      lines.push(`- ${table.caption ? `"${redactSensitiveText(table.caption, 80)}"` : '(无标题)'} 列=[${table.headers.join(', ')}] 行≈${table.rowCount}`)
    }
  }
  if (detail === 'detailed' && frames > 1) {
    lines.push('', `页面包含 ${frames - 1} 个 iframe；iframe 内元素已用 [iframe ...] 标注。`)
  }
  if (includeText && dom.bodyText) {
    lines.push('', '页面正文摘录：', redactSensitiveText(dom.bodyText, Math.max(200, maxTextLength || 1400)))
  }
  if (truncated || scanTruncated) {
    lines.push('', `（快照已截断：显示 ${limit.length} / ${totalElements} 个元素${scanTruncated ? '，页面元素过多仅扫描了前部' : ''}。可增大 maxElements 或使用 detail="detailed"。）`)
  }
  return lines.join('\n')
}

export function findBestFrame(page, entry) {
  const frames = page.frames()
  const byIndex = frames[entry.frameIndex]
  if (byIndex && !byIndex.isDetached()) return byIndex
  return frames.find(frame => !frame.isDetached() && frame.url() === entry.frameUrl) || null
}
