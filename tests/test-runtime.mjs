import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'

// Resolve the plugin's peers like the host does. The surrounding workspace
// may have a much older dsh-llm with an incompatible tool-result format.
const channels = process.env.DSH_TEST_RUNTIME ? [process.env.DSH_TEST_RUNTIME] : ['rc', 'alpha']
const runtime = channels.map(ch => new URL(`../../.dsh-runtime/${ch}/node_modules/@deepseek-ai/dsh/package.json`, import.meta.url))
  .find(url => existsSync(url))
if (runtime) {
  const plugin = new URL('../', import.meta.url).href
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return specifier.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(plugin)
        ? nextResolve(specifier, { ...context, parentURL: runtime.href })
        : nextResolve(specifier, context)
    },
  })
}
