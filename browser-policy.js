/**
 * Host-side browser permission policy helpers. They are evaluated before a
 * tool body executes and do not depend on model-visible tool descriptions.
 *
 * @module dsh-agents-hub/browser-policy
 */

const RISKY_TARGET_RE = /(?:支付|付款|购买|下单|提交订单|确认支付|立即支付|转账|提现|删除|移除|注销|解绑|发送|提交|发布|确认导出|确认删除|\bpay\b|\bpurchase\b|\btransfer\b|\bwithdraw\b|\bdelete\b|\bremove\b|\bsend\b|\bsubmit\b|\bpublish\b|place\s+order|checkout)/i

export function browserTargetRequiresApproval(entry) {
  if (!entry) return false
  return RISKY_TARGET_RE.test(String(entry.name || ''))
}

/**
 * Return a human-readable reason when a browser tool call requires DSH's
 * approval flow in daily mode; return '' when it can run without a prompt.
 * This function is intentionally side-effect free so it can be tested directly.
 */
export function classifyBrowserApproval({ toolName, args = {}, config = {}, refEntry = null }) {
  if (config.permissionMode !== 'daily') return ''
  const name = String(toolName || '')
  if (name === 'browser_upload') return '将本地文件上传到当前网站'
  if (name === 'browser_dialog' && String(args.action || '').toLowerCase() === 'accept') {
    return '接受网站弹出的原生对话框'
  }
  if (name === 'browser_download') {
    const action = String(args.action || 'list').toLowerCase()
    if (action === 'save' || args.overwrite === true || args.directory) return '将下载文件写入自定义目录或覆盖已有文件'
  }
  if (['browser_click', 'browser_check', 'browser_select', 'browser_drag'].includes(name)
    && browserTargetRequiresApproval(refEntry)) {
    return `目标元素「${String(refEntry?.name || '').slice(0, 40)}」可能触发具有副作用的操作`
  }
  return ''
}
