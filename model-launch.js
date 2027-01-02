/** Child-only overrides. No profile writes or host environment changes. */
export const MODEL_ALIAS = 'dsh-model'
const provider = 'dsh_hub'
const localModel = provider + '/' + MODEL_ALIAS
const claudeLimitKey = 'CLAUDE_CODE_MAX_OUTPUT_TOKENS'

// Unknown model aliases have a CLI ceiling of 128k. If neither side sets
// a budget, let Claude Code choose its own default (also on older CLIs).
export function claudeOutputLimit(maxTokens, env = process.env) {
  const key = env[claudeLimitKey] === undefined
    ? Object.keys(env).find(name => name.toUpperCase() === claudeLimitKey)
    : claudeLimitKey
  const raw = String(key ? env[key] : '').trim()
  const requested = /^\d+$/.test(raw) ? Number(raw) : undefined
  const limits = [maxTokens, requested].filter(n => Number.isSafeInteger(n) && n > 0)
  return limits.length ? Math.min(128_000, ...limits) : undefined
}

export function modelLaunch(runtime, gateway, env = process.env) {
  if (!gateway) return { env, args: [] }
  const { url, token, contextWindow, maxTokens, vision } = gateway
  const child = { ...env }
  // Do not send loopback requests (or the turn capability) through the host's proxy.
  const bypass = [child.NO_PROXY, child.no_proxy, 'localhost', '127.0.0.1'].filter(Boolean).join(',')
  for (const key of Object.keys(child)) {
    if (/^(?:no_proxy|ANTHROPIC_.+|CLAUDE_CODE_(?:OAUTH_TOKEN.*|USE_.*)|OPENAI_API_KEY|CODEX_API_KEY|DSH_MODEL_.+|OPENCODE_CONFIG.*|OPENCODE_CLI_CONFIG_CONTENT)$/i.test(key)) delete child[key]
    // Avoid forwarding unrelated environment-based provider and service credentials.
    else if (/(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i.test(key)) delete child[key]
  }
  Object.assign(child, { NO_PROXY: bypass, no_proxy: bypass, DSH_MODEL_TOKEN: token })
  const args = []
  let model = MODEL_ALIAS
  if (runtime === 'codex') {
    const overrides = {
      model_provider: provider, model,
      ['model_providers.' + provider]: {
        name: 'DSH Hub', base_url: url + '/v1', env_key: 'DSH_MODEL_TOKEN',
        wire_api: 'responses', supports_websockets: false, requires_openai_auth: false,
        stream_max_retries: 0, request_max_retries: 0,
      },
      ...(contextWindow && { model_context_window: contextWindow }),
      web_search: 'disabled',
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) args.push('-c', key + '.' + k + '=' + JSON.stringify(v))
      } else args.push('-c', key + '=' + JSON.stringify(value))
    }
  } else if (runtime === 'claude') {
    Object.assign(child, {
      ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: token, ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    })
    const limit = claudeOutputLimit(maxTokens, env)
    for (const key of Object.keys(child)) {
      if (key.toUpperCase() === claudeLimitKey) delete child[key]
    }
    if (limit !== undefined) child[claudeLimitKey] = String(limit)
    args.push('--setting-sources', '')
  } else if (runtime === 'pi') {
    model = localModel
    child.DSH_MODEL_PI = JSON.stringify({
      provider, baseUrl: url + '/v1', model: MODEL_ALIAS, contextWindow, maxTokens, vision,
    })
  } else if (runtime === 'opencode') {
    model = localModel
    child.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      model,
      providers: {
        [provider]: {
          name: 'DSH Hub', env: ['DSH_MODEL_TOKEN'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: url + '/v1' },
          models: { [MODEL_ALIAS]: { name: 'DSH Hub' } },
        },
      },
    })
  } else throw new Error('此 CLI 尚未接入 DSH 模型')
  return { env: child, args, model, provider }
}
