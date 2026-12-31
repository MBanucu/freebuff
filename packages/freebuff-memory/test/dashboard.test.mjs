import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createDashboardServer } from '../src/dashboard.mjs'
import { initPlugin, scan, setMemoryMode, statusReport } from '../src/plugin.mjs'
import { resolvePaths } from '../src/paths.mjs'

async function withServer(paths, fn) {
  const server = createDashboardServer(paths, { scanOptions: { all: true } })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('dashboard is local-only, reads the store, previews diffs and performs explicit actions', async () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fb-memory-dash-'))
  const home = path.join(root, 'home')
  const configDir = path.join(root, 'config')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(configDir, { recursive: true })
  const paths = resolvePaths({ FREEBUFF_CONFIG_DIR: configDir }, home)
  try {
    initPlugin(paths, { by: 'tester' })
    setMemoryMode(paths, 'active', { by: 'owner' })
    const chatDir = path.join(configDir, 'projects', 'demo', 'chats', 'chat-1')
    fs.mkdirSync(chatDir, { recursive: true })
    fs.writeFileSync(path.join(chatDir, 'chat-messages.json'), JSON.stringify([
      {
        id: 'a1',
        variant: 'ai',
        isComplete: true,
        blocks: [{
          type: 'text',
          textType: 'text',
          content: 'PRIVATE_CHAT_SENTENCE_MUST_NOT_APPEAR\nMEMORY: global | lesson | 0.9 | Run focused tests before the full suite. | source: test-run',
        }],
      },
    ]))
    scan(paths, { all: true })
    const pending = statusReport(paths).pending
    assert.equal(pending.length, 1)

    await withServer(paths, async (base) => {
      const page = await fetch(`${base}/`)
      assert.match(page.headers.get('content-type'), /text\/html/)
      assert.match(await page.text(), /Freebuff self-improvement/)

      const stateRes = await fetch(`${base}/api/state`)
      const state = await stateRes.json()
      assert.equal(state.diagnostics.mode, 'active')
      assert.equal(state.pending.length, 1)
      assert.ok(state.gates)
      assert.ok(state.policy.permissions)
      assert.doesNotMatch(JSON.stringify(state), /PRIVATE_CHAT_SENTENCE_MUST_NOT_APPEAR/)

      const preview = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'preview-approve', id: pending[0].id }),
      })).json()
      assert.equal(preview.result.reason, 'confirmation_required')
      assert.match(preview.result.diff, /Run focused tests before the full suite/)
      assert.equal(statusReport(paths).pending.length, 1, 'preview must not mutate')

      const approve = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'approve', id: pending[0].id }),
      })).json()
      assert.equal(approve.result.ok, true)
      assert.match(fs.readFileSync(paths.homeKnowledgePath, 'utf8'), /Run focused tests before the full suite/)

      const rollback = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'set-memory-mode', mode: 'disabled' }),
      })).json()
      assert.equal(rollback.result.ok, true)
      assert.equal(fs.existsSync(paths.homeKnowledgePath), false)
      assert.equal(statusReport(paths).activeEntries.length, 1)
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
