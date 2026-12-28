import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectTurnDeliverables,
  createWorkspaceLinkStream,
  extractCandidatePathsFromText,
  extractCandidatePathsFromTool,
} from '../deliverables.js'
import { extractText, mapDshPermissionForRuntime } from '../drivers.js'
import { pathToFileURL } from 'node:url'
import { symlinkSync } from 'node:fs'

test('workspace links support split file URLs, spaces, escaped Unicode, parentheses and anchors', t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'workspace')
  mkdirSync(dir)
  const file = join(dir, '报告 (2).pptx')
  writeFileSync(file, 'slide')
  const uri = pathToFileURL(file).href
  const expected = '[打开](./%E6%8A%A5%E5%91%8A%20%282%29.pptx#L3)'
  for (const dest of [uri, file, 'sandbox:/mnt/data/报告%20(2).pptx', '<报告 (2).pptx#L3>']) {
    const text = '[打开](' + (dest.startsWith('<') ? dest : dest + '#L3') + ')'
    assert.deepEqual(extractCandidatePathsFromText(text, dir), [file])
    const stream = createWorkspaceLinkStream(dir)
    assert.equal([...text].map(c => stream(c)).join('') + stream('', true), expected)
  }
  const untouched = '[web](https://example.org/foo.md) and `[example](' + uri + ')` [partial](file:'
  const stream = createWorkspaceLinkStream(dir)
  assert.equal(stream(untouched) + stream('', true), untouched)
  assert.deepEqual(extractCandidatePathsFromText('已交付 `result.pdf` 和 [报告](./output/book.xlsx "说明")', dir).sort(),
    [join(dir, 'result.pdf'), join(dir, 'output/book.xlsx')].sort())
  const out = join(root, 'outside')
  mkdirSync(out)
  writeFileSync(join(out, 'x.md'), 'outside')
  symlinkSync(out, join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  const escaped = '[x](<link/x.md>) [y](../outside/x.md) [z](%2E%2E/outside/x.md)'
  assert.deepEqual(collectTurnDeliverables({ cwd: dir, toolPaths: extractCandidatePathsFromText(escaped, dir) }), [])
  assert.deepEqual(extractCandidatePathsFromTool('read', '{"files":["x.md"]}', dir), [])
})

test('extractCandidatePathsFromTool handles Pi, Kimi, Codex, and Antigravity mutating tool shapes', () => {
  const cwd = 'D:\\program\\test'

  // Pi write tool
  const pi = extractCandidatePathsFromTool('write', JSON.stringify({ path: 'pelican/index.html', content: '<svg/>' }), cwd)
  assert.equal(pi.length, 1)
  assert.ok(pi[0].endsWith(join('pelican', 'index.html')))

  // Kimi ACP title format
  const kimi = extractCandidatePathsFromTool('Writing D:\\program\\test\\pelican-svg\\index.html', '{}', cwd)
  assert.equal(kimi.length, 1)
  assert.ok(kimi[0].endsWith(join('pelican-svg', 'index.html')))

  // Codex file_change
  const codex = extractCandidatePathsFromTool('file_change', JSON.stringify({ changes: [{ path: 'src/app.ts', kind: 'update' }] }), cwd)
  assert.equal(codex.length, 1)
  assert.ok(codex[0].endsWith(join('src', 'app.ts')))

  // Antigravity write_to_file
  const agy = extractCandidatePathsFromTool('write_to_file', JSON.stringify({ TargetFile: 'D:\\program\\test\\chart.html', CodeContent: '<html/>' }), cwd)
  assert.equal(agy.length, 1)
  assert.ok(agy[0].endsWith('chart.html'))

  // Read-only tool must NOT match
  const readOnly = extractCandidatePathsFromTool('read', JSON.stringify({ path: 'README.md' }), cwd)
  assert.equal(readOnly.length, 0)
})

test('collectTurnDeliverables verifies workspace membership, ignores untouched text mentions, and prioritizes deliverables', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-deliv-'))
  try {
    mkdirSync(join(dir, 'sub'), { recursive: true })
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })

    // Old untouched file mentioned in text (must NOT be presented!)
    const oldFile = join(dir, 'old.md')
    writeFileSync(oldFile, '# old', 'utf8')
    const past = new Date(Date.now() - 60_000)
    utimesSync(oldFile, past, past)

    const turnStartedAt = Date.now()
    const htmlFile = join(dir, 'sub', 'index.html')
    const jsFile = join(dir, 'sub', 'helper.js')
    const ignoredFile = join(dir, 'node_modules', 'pkg', 'index.js')
    writeFileSync(htmlFile, '<html>\n<body>hi</body>\n</html>', 'utf8')
    writeFileSync(jsFile, 'export const x = 1\n', 'utf8')
    writeFileSync(ignoredFile, 'ignored', 'utf8')

    const textPaths = extractCandidatePathsFromText(
      `已创建 \`sub/index.html\`，参考了 \`old.md\` 和 \`${ignoredFile}\``,
      dir,
    )
    const files = collectTurnDeliverables({
      toolPaths: [jsFile, htmlFile, ignoredFile],
      textPaths,
      existedBefore: new Map(),
      cwd: dir,
      turnStartedAt,
      agentName: 'Kimi CLI',
    })

    assert.equal(files.length, 2)
    // High-priority .html comes before .js
    assert.equal(files[0].path, htmlFile)
    assert.match(files[0].description, /新建 · 3 行 · 由 Kimi CLI/)
    assert.equal(files[1].path, jsFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mapDshPermissionForRuntime maps DSH permission presets and Plan mode across all 4 CLIs', () => {
  const c1 = mapDshPermissionForRuntime('codex', { preset: 'read-only', planActive: false })
  assert.equal(c1.sandbox, 'read-only')
  assert.equal(c1.approvalPolicy, 'on-request')
  assert.equal(c1.autoApproveAll, false)

  const c2 = mapDshPermissionForRuntime('codex', { preset: 'workspace-write', planActive: false })
  assert.equal(c2.sandbox, 'workspace-write')
  assert.equal(c2.approvalPolicy, 'on-request')
  assert.equal(c2.autoApproveAll, false)

  const c3 = mapDshPermissionForRuntime('codex', { preset: 'danger-full-access', planActive: false })
  assert.equal(c3.sandbox, 'danger-full-access')
  assert.equal(c3.approvalPolicy, 'never')
  assert.equal(c3.autoApproveAll, true)

  const k1 = mapDshPermissionForRuntime('kimi', { preset: 'workspace-write', planActive: true })
  assert.equal(k1.mode, 'plan')
  assert.equal(k1.autoApproveAll, false)

  const k2 = mapDshPermissionForRuntime('kimi', { preset: 'workspace-write', planActive: false })
  assert.equal(k2.mode, 'yolo')
  assert.equal(k2.autoApproveAll, false)

  const a1 = mapDshPermissionForRuntime('agy', { preset: 'workspace-write', planActive: false })
  assert.equal(a1.mode, 'accept-edits')
  assert.equal(a1.autoApproveAll, false)

  const p1 = mapDshPermissionForRuntime('pi', { preset: 'read-only', planActive: false })
  assert.deepEqual(p1.extraArgs, ['--tools', 'read,grep,find,ls'])
  assert.equal(p1.autoApproveAll, false)
})

test('extractText unwraps nested ACP toolCall.content question text cleanly', () => {
  const kimiContent = [
    { type: 'content', content: { type: 'text', text: 'What is your favorite color?' } },
  ]
  assert.equal(extractText(kimiContent), 'What is your favorite color?')
})
