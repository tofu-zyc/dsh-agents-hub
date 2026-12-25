/**
 * Lightweight Git Worktree isolation helpers for parallel delegated CLI workers.
 *
 * When a lead agent calls `hub_delegate({ ..., worktree: true })`, we create a
 * dedicated Git worktree under `<repoRoot>/.dsh-worktrees/<name>-<id>` on its
 * own branch `dsh-worker/<name>-<id>`, and add `.dsh-worktrees/` to
 * `.git/info/exclude` so the user's working tree stays clean without modifying
 * tracked `.gitignore` files.
 *
 * @module dsh-plugin-cli-agents/worktree
 */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

function runGit(args, cwd, timeoutMs = 15_000) {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolvePromise({
          ok: !error,
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout ?? '').trim(),
          stderr: String(stderr ?? '').trim(),
        })
      },
    )
  })
}

export function sanitizeWorkerBranchSegment(raw) {
  const cleaned = String(raw || 'worker')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  return cleaned || 'worker'
}

/**
 * Resolve the Git repository top-level root for `cwd`, or `null` if `cwd` is
 * not inside a Git working tree.
 */
export async function resolveGitRoot(cwd) {
  if (!cwd || !existsSync(cwd)) return null
  const res = await runGit(['rev-parse', '--show-toplevel'], cwd)
  if (!res.ok || !res.stdout) return null
  return resolve(res.stdout)
}

/**
 * Ensure `.dsh-worktrees/` is listed in `.git/info/exclude` so isolated worker
 * checkouts never show up as untracked noise in `git status`.
 */
async function ensureLocalExclude(repoRoot) {
  const gitDirRes = await runGit(['rev-parse', '--git-common-dir'], repoRoot)
  if (!gitDirRes.ok || !gitDirRes.stdout) return
  const gitCommonDir = resolve(repoRoot, gitDirRes.stdout)
  const excludePath = join(gitCommonDir, 'info', 'exclude')
  try {
    mkdirSync(join(gitCommonDir, 'info'), { recursive: true })
    const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : ''
    if (!existing.split(/\r?\n/).some(line => line.trim() === '.dsh-worktrees/')) {
      const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''
      appendFileSync(excludePath, `${prefix}.dsh-worktrees/\n`, 'utf8')
    }
  } catch { /* non-fatal */ }
}

/**
 * Create an isolated Git worktree for a delegated worker.
 * Pin the starting commit so summaries include commits made by the worker.
 */
export async function createWorkerWorktree({ cwd, workerName }) {
  const repoRoot = await resolveGitRoot(cwd)
  if (!repoRoot) {
    throw new Error(`worktree: true requires a Git repository, but "${cwd}" is not inside a Git repo.`)
  }
  await ensureLocalExclude(repoRoot)

  const suffix = randomUUID().slice(0, 6)
  const slug = sanitizeWorkerBranchSegment(workerName)
  const branch = `dsh-worker/${slug}-${suffix}`
  const baseDir = join(repoRoot, '.dsh-worktrees')
  mkdirSync(baseDir, { recursive: true })
  const worktreePath = join(baseDir, `${slug}-${suffix}`)

  const base = await runGit(['rev-parse', '--verify', 'HEAD'], repoRoot)
  if (!base.ok) throw new Error(`Cannot resolve worktree base: ${base.stderr}`)
  const baseRef = base.stdout
  const res = await runGit(['worktree', 'add', '-b', branch, worktreePath, baseRef], repoRoot, 30_000)
  if (!res.ok) {
    throw new Error(`Failed to create Git worktree: ${res.stderr || res.stdout || 'unknown git error'}`)
  }
  return { repoRoot, worktreePath, branch, baseRef }
}

/**
 * Summarize uncommitted and committed changes inside a worker worktree so the
 * lead agent can review or merge them accurately.
 */
export async function summarizeWorktreeChanges(worktreePath, baseRef = 'HEAD') {
  if (!worktreePath || !existsSync(worktreePath)) return null
  const [tracked, untracked, diffStatRes] = await Promise.all([
    runGit(['diff', '--name-status', baseRef, '--'], worktreePath),
    runGit(['ls-files', '--others', '--exclude-standard'], worktreePath),
    runGit(['diff', '--stat', baseRef, '--'], worktreePath),
  ])
  const lines = result => result.ok && result.stdout ? result.stdout.split(/\r?\n/) : []
  const changedFiles = [...lines(tracked), ...lines(untracked).map(file => `?? ${file}`)].slice(0, 40)
  return {
    worktreePath,
    baseRef,
    changedFiles,
    diffStat: diffStatRes.ok ? diffStatRes.stdout.slice(0, 2000) : '',
  }
}

/**
 * Remove a worker worktree (best-effort cleanup).
 */
export async function removeWorkerWorktree({ repoRoot, worktreePath, branch }) {
  if (!repoRoot || !worktreePath) return
  await runGit(['worktree', 'remove', '--force', worktreePath], repoRoot, 20_000)
  if (branch) {
    await runGit(['branch', '-D', branch], repoRoot, 10_000)
  }
}
