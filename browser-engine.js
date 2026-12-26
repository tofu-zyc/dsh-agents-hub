/**
 * Compatibility entry point for the AI Browser engine.
 *
 * The original low-level proxy/CDP/config helpers remain exported here, while
 * `AiBrowserManager` now lives in `browser-manager.js` and coordinates the
 * Playwright operation layer with the raw CDP streaming/debug transport.
 *
 * @module dsh-agents-hub/browser-engine
 */
export * from './browser-core.js'
export * from './browser-privacy.js'
export * from './browser-state.js'
export * from './browser-policy.js'
export { AiBrowserManager, BrowserError } from './browser-manager.js'
