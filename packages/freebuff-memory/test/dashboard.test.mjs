import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

import { createDashboardServer } from '../src/dashboard.mjs'
import { initPlugin, scan, setMemoryMode, statusReport } from '../src/plugin.mjs'
import { resolvePaths } from '../src/paths.mjs'

async function withServer(paths, fn) {
  const server = createDashboardServer(paths, { scanOptions: { all: true } })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`, server.csrfToken)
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

    await withServer(paths, async (base, token) => {
      const page = await fetch(`${base}/`)
      assert.match(page.headers.get('content-type'), /text\/html/)
      const html = await page.text()
      assert.match(html, /Freebuff self-improvement/)
      assert.match(html, new RegExp(`name="freebuff-csrf-token" content="${token}"`))
      const actionHeaders = {
        'content-type': 'application/json',
        'x-freebuff-csrf-token': token,
      }

      const stateRes = await fetch(`${base}/api/state`)
      const state = await stateRes.json()
      assert.equal(state.diagnostics.mode, 'active')
      assert.equal(state.pending.length, 1)
      assert.ok(state.gates)
      assert.ok(state.policy.permissions)
      assert.doesNotMatch(JSON.stringify(state), /PRIVATE_CHAT_SENTENCE_MUST_NOT_APPEAR/)

      const preview = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: actionHeaders,
        body: JSON.stringify({ action: 'preview-approve', id: pending[0].id }),
      })).json()
      assert.equal(preview.result.reason, 'confirmation_required')
      assert.match(preview.result.diff, /Run focused tests before the full suite/)
      assert.equal(statusReport(paths).pending.length, 1, 'preview must not mutate')

      const approve = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: actionHeaders,
        body: JSON.stringify({ action: 'approve', id: pending[0].id }),
      })).json()
      assert.equal(approve.result.ok, true)
      assert.match(fs.readFileSync(paths.homeKnowledgePath, 'utf8'), /Run focused tests before the full suite/)

      const rollback = await (await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: actionHeaders,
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


test('dashboard refuses cross-site style writes without JSON, token and allowed origin', async () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fb-memory-csrf-'))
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
        id: 'a1', variant: 'ai', isComplete: true,
        blocks: [{ type: 'text', textType: 'text', content: 'MEMORY: global | lesson | 0.9 | Refused write must not activate. | source: test' }],
      },
    ]))
    scan(paths, { all: true })
    const pending = statusReport(paths).pending
    assert.equal(pending.length, 1)

    await withServer(paths, async (base, token) => {
      const body = JSON.stringify({ action: 'approve', id: pending[0].id })
      const textPlain = await fetch(`${base}/api/action`, {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body,
      })
      assert.equal(textPlain.status, 415)
      assert.equal((await textPlain.json()).error, 'content_type_required')

      const foreignOrigin = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-freebuff-csrf-token': token, origin: 'https://evil.example' },
        body,
      })
      assert.equal(foreignOrigin.status, 403)
      assert.equal((await foreignOrigin.json()).error, 'invalid_origin')

      const noToken = await fetch(`${base}/api/action`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body,
      })
      assert.equal(noToken.status, 403)
      assert.equal((await noToken.json()).error, 'csrf_token_required')

      const wrongToken = await fetch(`${base}/api/action`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-freebuff-csrf-token': '0'.repeat(token.length) }, body,
      })
      assert.equal(wrongToken.status, 403)

      const wrongHost = await new Promise((resolve, reject) => {
        const req = http.request(`${base}/api/state`, { headers: { host: 'evil.example' } }, (res) => {
          let data = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => { data += chunk })
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }))
        })
        req.on('error', reject)
        req.end()
      })
      assert.equal(wrongHost.status, 403)
      assert.equal(wrongHost.body.error, 'invalid_host')

      assert.equal(statusReport(paths).pending.length, 1, 'refused requests must not approve')
      assert.equal(statusReport(paths).activeEntries.length, 0, 'refused requests must not activate')
      assert.doesNotMatch(fs.readFileSync(paths.homeKnowledgePath, 'utf8'), /Refused write must not activate/)
    })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
