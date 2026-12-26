/**
 * Credential-aware sanitisation for AI Browser snapshots, animation labels,
 * tool results, status RPCs, logs and persisted tab URLs.
 *
 * @module dsh-agents-hub/browser-privacy
 */

export const SENSITIVE_KEY_RE = /(?:password|passwd|passcode|pass_word|pwd|密码|口令|支付密码|otp|totp|captcha|验证码|校验码|安全码|verification.?code|one.?time.?code|token|auth(?:orization|entication)?|secret|api.?key|access.?key|private.?key|session.?id|credit.?card|card.?number|cardnumber|ccnum|cc-number|cvc|cvv|iban|routing.?number|ssn|social.?security|pin)(?:[-_\s]|$)/i
export const SENSITIVE_AUTOCOMPLETE_RE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|cc-name|cc-type|transaction-currency|transaction-amount)(?:\s|$)/i
const SENSITIVE_URL_KEY_RE = /^(?:access_token|refresh_token|id_token|token|auth|authorization|code|key|api_key|apikey|secret|client_secret|password|passwd|pwd|session|sessionid|session_id|sid|sig|signature|sign|credential|credentials|ticket|otp|captcha)$/i

export function isSensitiveFieldMeta(meta = {}) {
  if (!meta || typeof meta !== 'object') return false
  if (String(meta.type || '').toLowerCase() === 'password') return true
  const auto = String(meta.autocomplete || '')
  if (SENSITIVE_AUTOCOMPLETE_RE.test(auto)) return true
  return [
    meta.name,
    meta.id,
    meta.placeholder,
    meta.ariaLabel,
    meta.label,
    meta.role,
  ].some(value => value && SENSITIVE_KEY_RE.test(String(value)))
}

function sensitiveKey(key) {
  return SENSITIVE_URL_KEY_RE.test(key) || SENSITIVE_KEY_RE.test(key)
}

/**
 * Redact common secret shapes and labelled credential values from free text.
 * This is a defence-in-depth filter, not a guarantee that arbitrary page text
 * cannot contain user data.
 */
export function redactSensitiveText(raw, maxLength = 2000) {
  let text = String(raw ?? '')
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [已脱敏]')
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT 已脱敏]')
  text = text.replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{12,}\b/g, '[密钥已脱敏]')
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '[GitHub 令牌已脱敏]')
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[访问密钥已脱敏]')
  text = text.replace(
    /((?:密码|口令|支付密码|验证码|校验码|安全码|password|passwd|passcode|pwd|otp|captcha|verification\s*code|token|secret|api[\s_-]?key|cvc|cvv)\s*[:=：]\s*)(?!\[已脱敏\])[^\s,;，。]+/gi,
    '$1[已脱敏]',
  )
  text = text.replace(
    /([?&](?:access_token|refresh_token|id_token|token|auth|authorization|code|key|api_key|apikey|secret|password|passwd|pwd|session|sessionid|session_id|sig|signature|ticket|otp|credential)=)[^&#\s]*/gi,
    '$1[已脱敏]',
  )
  if (maxLength > 0 && text.length > maxLength) {
    return `${text.slice(0, maxLength)}…`
  }
  return text
}

/**
 * Return a display/log-safe URL (credentials and sensitive query/fragment
 * parameters removed). Invalid input is returned as a redacted string.
 */
export function sanitizeUrl(raw, { forPersistence = false } = {}) {
  const input = String(raw ?? '').trim()
  if (!input) return ''
  if (input === 'about:blank') return input
  try {
    const url = new URL(input)
    url.username = ''
    url.password = ''
    for (const key of [...url.searchParams.keys()]) {
      if (sensitiveKey(key)) url.searchParams.delete(key)
    }
    if (url.hash) {
      const rawHash = url.hash.slice(1)
      const hashLooksLikeCredentials = /(?:^|[?#&;])(?:access_token|refresh_token|id_token|token|auth|authorization|code|key|secret|password|session|sig|signature|ticket)=/i.test(rawHash)
        || /\beyJ[A-Za-z0-9_-]{8,}\./.test(rawHash)
        || /\bBearer\s+/i.test(rawHash)
      if (hashLooksLikeCredentials) {
        url.hash = ''
      } else if (!forPersistence) {
        if (redactSensitiveText(rawHash, 0) !== rawHash) url.hash = ''
      } else if (rawHash.length > 512) {
        url.hash = ''
      }
    }
    return url.toString()
  } catch {
    return redactSensitiveText(input, 300)
  }
}

export function sanitizeProxyForDisplay(raw) {
  const input = String(raw ?? '').trim()
  if (!input) return ''
  if (input.includes('=') && input.includes(';')) {
    return input.replace(/\/\/[^/@;=]+@/g, '//***@')
  }
  try {
    const url = new URL(input)
    if (url.username || url.password) {
      url.username = '***'
      url.password = ''
    }
    return url.toString()
  } catch {
    return redactSensitiveText(input, 200)
  }
}

export function sanitizeError(err, maxLength = 500) {
  const raw = err && typeof err === 'object' && 'message' in err ? err.message : String(err ?? '')
  return redactSensitiveText(raw, maxLength)
}

export function safeElementLabel(entry = {}, fallback = '元素') {
  const role = String(entry.role || 'element').slice(0, 32)
  const name = redactSensitiveText(String(entry.name || '').replace(/\s+/g, ' ').trim(), 40)
  if (!name) return entry.sensitive ? `${role}「敏感字段」` : `${role} ${fallback}`
  return `${role}「${name}」`
}

export function safeInlineValue(raw, maxLength = 80) {
  return redactSensitiveText(String(raw ?? '').replace(/[\r\n]+/g, ' ').trim(), maxLength)
}
