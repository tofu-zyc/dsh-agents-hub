/**
 * The outer provider still selects the CLI. A namespaced model ID carries
 * the exact DSH route through the existing model picker, session and worker APIs.
 */
export const GATEWAY_RUNTIMES = new Set(['codex', 'claude', 'pi', 'opencode'])
const prefix = 'dsh:'

export function routeId(provider, model) {
  return prefix + encodeURIComponent(provider) + '/' + encodeURIComponent(model)
}

function allowed(provider) {
  return typeof provider === 'string' && provider.length > 0 && !provider.startsWith('cli-')
}

export function parseRoute(id, runtime) {
  if (typeof id !== 'string' || !id.startsWith(prefix)) return null
  if (!GATEWAY_RUNTIMES.has(runtime)) throw new Error('当前 CLI 不支持 DSH 模型')
  const [provider, model] = id.slice(prefix.length).split('/').map(decodeURIComponent)
  if (!allowed(provider) || !model || routeId(provider, model) !== id) throw new Error('无效的 DSH 模型路径')
  return { provider, model }
}

// The host requests several CLI catalogs at once. Share only concurrent discovery.
const pendingCatalogs = new WeakMap()
export function nativeModels(llm) {
  const pending = pendingCatalogs.get(llm)
  if (pending) return pending
  const catalog = readCatalog(llm).finally(() => pendingCatalogs.delete(llm))
  pendingCatalogs.set(llm, catalog)
  return catalog
}

async function readCatalog(llm) {
  const providers = llm.listProviders().filter(p => allowed(p.id))
  const lists = await Promise.allSettled(providers.map(async p =>
    (await llm.listModels(p.id)).filter(m => m.provider === p.id)))
  return lists.flatMap(r => r.status === 'fulfilled' ? r.value : [])
}

export function virtualModel(entry, provider) {
  const { id, name, context, inputModalities, reasoning, defaultMaxTokens } = entry
  return {
    provider, id: routeId(entry.provider, id),
    name: name || id, description: 'DSH · ' + entry.provider + ' / ' + id,
    inputModalities: inputModalities?.includes('image') ? ['text', 'image'] : ['text'],
    ...(context && { context }), ...(reasoning && { reasoning }),
    ...(defaultMaxTokens && { defaultMaxTokens }),
  }
}

// A stale picker entry must never select the CLI's default subscription.
export async function resolveRoute(llm, route, signal) {
  const { provider, model } = route
  const available = llm.listProviders().some(p => p.id === provider && allowed(p.id))
  if (!available || !(await llm.listModels(provider)).some(m => m.id === model && m.provider === provider)) {
    throw new Error('DSH 模型已不可用，请重新选择供应商和模型。')
  }
  return llm.resolveModelInfo(provider, model, signal)
}
