// ACP clients without HTTP MCP launch this relay for the lifetime of the turn.
import { createInterface } from 'node:readline'

const { DSH_HUB_MCP_URL: url, DSH_HUB_MCP_TOKEN: token } = process.env
if (!token || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)) process.exit(1)

const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
const controller = new AbortController()
input.on('close', () => controller.abort())
input.on('line', async line => {
  let request
  try {
    request = JSON.parse(line)
    if (request?.id == null && request?.method !== 'notifications/cancelled') return
    const res = await fetch(url, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: line,
    })
    if (request?.id == null) return
    if (!res.ok) throw new Error()
    process.stdout.write(JSON.stringify(await res.json()) + '\n')
  } catch {
    if (request?.method === 'notifications/cancelled') return
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', id: request?.id ?? null,
      error: { code: -32603, message: 'DSH Hub MCP 请求失败，请检查当前会话是否仍在运行。' },
    }) + '\n')
  }
})
