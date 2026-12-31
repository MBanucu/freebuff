import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'

import {
  approveCandidate,
  rejectCandidateById,
  revokeEntry,
  scan,
  setApproachEnabled,
  setApproachMode,
  setLayerEnabled,
  setMemoryMode,
  statusReport,
} from './plugin.mjs'

export function dashboardHtml(csrfToken = '') {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="freebuff-csrf-token" content="${csrfToken}">
<title>Freebuff self-improvement</title>
<style>
  :root { color-scheme: light dark; --bg:#111; --card:#1c1c1e; --line:#333; --text:#eee; --muted:#aaa; --ok:#4ade80; --warn:#fbbf24; --bad:#f87171; --accent:#60a5fa; }
  * { box-sizing: border-box; }
  body { margin:0; font: 15px/1.5 system-ui, sans-serif; background:#0e0e10; color:#eee; }
  header { padding:16px 20px; border-bottom:1px solid #333; display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; }
  h1 { font-size:20px; margin:0; } h2 { font-size:16px; margin:22px 0 8px; } h3 { font-size:14px; margin:12px 0 4px; }
  main { max-width:1100px; margin:0 auto; padding:16px 20px 48px; }
  .card { background:#1c1c1e; border:1px solid #333; border-radius:8px; padding:12px 14px; margin:8px 0; }
  .row { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
  .grow { flex:1; min-width:220px; } .muted { color:#aaa; font-size:13px; }
  .badge { inline-size:fit-content; padding:2px 8px; border-radius:999px; font-size:12px; border:1px solid #444; }
  .ok { color:#4ade80; border-color:#2c6b45; } .warn { color:#fbbf24; border-color:#6b5a2c; } .bad { color:#f87171; border-color:#6b2c2c; }
  button, select { font:inherit; padding:5px 10px; border-radius:6px; border:1px solid #555; background:#2a2a2e; color:#eee; cursor:pointer; }
  button:hover { border-color:#60a5fa; } button.danger { border-color:#7f1d1d; color:#fecaca; }
  button.primary { border-color:#2563eb; background:#1d4ed8; }
  textarea, pre { width:100%; font:12px/1.45 ui-monospace, monospace; background:#0b0b0c; color:#ddd; border:1px solid #333; border-radius:6px; padding:10px; overflow:auto; }
  pre { white-space:pre-wrap; word-break:break-word; max-height:320px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(260px,1fr)); gap:10px; }
  .layer { border:1px solid #333; border-radius:8px; padding:10px 12px; }
  .layer.off { opacity:.65; }
  table { width:100%; border-collapse:collapse; } td, th { text-align:left; padding:6px 8px; border-bottom:1px solid #2b2b2b; vertical-align:top; }
  dialog { max-width:850px; width:92vw; background:#1c1c1e; color:#eee; border:1px solid #444; border-radius:8px; }
  .pill { font-size:12px; padding:1px 6px; border:1px solid #444; border-radius:4px; }
  .entry { padding:8px 0; border-bottom:1px solid #2b2b2b; } .entry:last-child { border-bottom:0; }
</style>
</head>
<body>
<header>
  <div><h1>Freebuff self-improvement</h1><div class="muted" id="paths"></div></div>
  <div class="row" id="top-actions">
    <span id="mode-badge" class="badge"></span>
    <button id="scan-btn">Run scan</button>
    <button id="rollback-btn" class="danger">Rollback: turn memory off</button>
  </div>
</header>
<main>
  <div id="notice" class="muted"></div>
  <div id="errors"></div>

  <h2>Layers and approaches</h2>
  <div class="muted">Each layer and strategy has its own switch. Turning a layer off removes every file effect it owns; the local store stays on disk.</div>
  <div id="layers" class="grid"></div>

  <h2>Pending memory candidates <span id="pending-count" class="muted"></span></h2>
  <div class="muted">Sessions can only propose. Approving shows the exact ~/.AGENTS.md diff before anything becomes recallable.</div>
  <div id="pending"></div>

  <h2>Active global memory <span id="active-count" class="muted"></span></h2>
  <div id="active"></div>

  <h2>Recall and injection diagnostics</h2>
  <div id="diagnostics" class="grid"></div>

  <h2>Generated ~/.AGENTS.md memory block</h2>
  <pre id="generated"></pre>

  <h2>Evaluation, gates and weakness clusters</h2>
  <div id="gates"></div>
  <div id="evaluations"></div>

  <h2>Policy, permissions and budgets</h2>
  <div id="policy"></div>

  <h2>Recent audit</h2>
  <div id="audit" class="muted"></div>
</main>
<dialog id="confirm-dialog">
  <h3 id="dialog-title"></h3>
  <div id="dialog-body"></div>
  <div class="row" style="justify-content:flex-end; margin-top:12px">
    <button id="dialog-cancel">Cancel</button>
    <button id="dialog-ok" class="primary">Apply</button>
  </div>
</dialog>
<script>
const $ = (id) => document.getElementById(id);
let state = null;
let pendingAction = null;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function originText(o) {
  if (!o) return 'manual';
  if (o.type === 'freebuff-chat') return 'Freebuff chat ' + (o.project || '?') + ' / ' + (o.chat || '?') + ' / ' + (o.messageId || 'assistant message');
  return String(o.type || 'manual');
}

async function api(action, payload = {}) {
  const token = document.querySelector('meta[name="freebuff-csrf-token"]')?.content || '';
  const res = await fetch('/api/action', { method:'POST', headers:{'content-type':'application/json','x-freebuff-csrf-token':token}, body: JSON.stringify({action, ...payload}) });
  return await res.json();
}

async function refresh() {
  const res = await fetch('/api/state');
  state = await res.json();
  render();
}

function notice(text) { $('notice').textContent = text || ''; }

function render() {
  const s = state;
  $('paths').textContent = s.paths.configDir + ' · store ' + s.paths.memoryDir;
  const mode = s.diagnostics.mode;
  const badge = $('mode-badge');
  badge.textContent = 'memory: ' + mode;
  badge.className = 'badge ' + (mode === 'active' ? 'ok' : mode === 'shadow' ? 'warn' : 'bad');
  $('scan-btn').disabled = mode === 'disabled';
  const errors = [];
  for (const c of s.conflicts || []) errors.push('write conflict: ' + c.a + ' and ' + c.b + ' both write ' + c.target);
  for (const v of s.permissionViolations || []) errors.push('permission ceiling: ' + v.approach + ' -> ' + v.target + ' (' + v.reason + ')');
  $('errors').innerHTML = errors.map(e => '<div class="card bad">' + esc(e) + '</div>').join('');

  $('layers').innerHTML = s.layers.map(layer => {
    const approaches = layer.approaches.length
      ? layer.approaches.map(a => {
          const modeControl = a.modes.includes('active') && a.modes.includes('shadow')
            ? '<select data-approach-mode="' + esc(a.id) + '">' + a.modes.map(m => '<option value="' + m + '"' + (a.mode === m ? ' selected' : '') + '>' + m + '</option>').join('') + '</select>'
            : '';
          return '<div class="card"><div class="row"><strong class="grow">' + esc(a.title) + '</strong><span class="pill">' + esc(a.id) + '</span></div>'
            + '<div class="muted">' + esc(a.description) + '</div>'
            + '<div class="row" style="margin-top:6px"><label><input type="checkbox" data-approach="' + esc(a.id) + '"' + (a.configuredEnabled ? ' checked' : '') + '> enabled</label>' + modeControl
            + '<span class="badge ' + (a.enabled ? 'ok' : '') + '">' + esc(a.enabled ? a.effectiveMode : 'off') + '</span></div>'
            + '<div class="muted">writes: ' + esc((a.writes || []).join(', ') || 'none') + '</div>'
            + '<div class="muted">approval: ' + esc(a.approval || '') + '</div>'
            + '<div class="muted">rollback: ' + esc(a.rollback || '') + '</div></div>';
        }).join('')
      : '<div class="muted">No approaches installed in this layer yet.</div>';
    return '<div class="layer ' + (layer.enabled ? '' : 'off') + '"><div class="row"><label><input type="checkbox" data-layer="' + esc(layer.id) + '"' + (layer.enabled ? ' checked' : '') + '> <strong>' + esc(layer.title) + '</strong></label><span class="muted grow">' + esc(layer.id) + '</span></div>'
      + '<div class="muted">' + esc(layer.description) + '</div>'
      + '<div class="muted">approval: ' + esc(layer.approval) + '<br>rollback: ' + esc(layer.rollback) + '</div>'
      + approaches + '</div>';
  }).join('');

  $('pending-count').textContent = '(' + s.pending.length + ')';
  $('pending').innerHTML = s.pending.length ? s.pending.map(c =>
    '<div class="card"><div class="row"><strong class="grow">' + esc(c.text) + '</strong></div>'
    + '<div class="muted">' + esc(c.kind) + ' · confidence ' + esc(c.confidence) + ' · source ' + esc(c.source) + ' · origin ' + esc(originText(c.origin)) + ' · proposed ' + esc(c.proposedAt || '') + '</div>'
    + '<div class="row" style="margin-top:8px"><button data-preview-approve="' + esc(c.id) + '" class="primary">Approve...</button><button data-reject="' + esc(c.id) + '" class="danger">Reject</button></div></div>'
  ).join('') : '<div class="muted">No pending candidates. In active mode every Freebuff session can propose a truthful MEMORY line; the scanner queues it here.</div>';

  $('active-count').textContent = '(' + s.activeEntries.length + ')';
  $('active').innerHTML = s.activeEntries.length ? s.activeEntries.map(e =>
    '<div class="entry"><div class="row"><strong class="grow">' + esc(e.text) + '</strong><button data-preview-revoke="' + esc(e.id) + '" class="danger">Revoke...</button></div>'
    + '<div class="muted">' + esc(e.kind) + ' · scope ' + esc(e.scope) + ' · approved ' + esc((e.approvedAt || '').slice(0,10)) + ' · source ' + esc(e.source) + ' · ' + esc(e.id) + '</div></div>'
  ).join('') : '<div class="muted">No approved entries yet.</div>';

  const d = s.diagnostics;
  const diagCards = [
    ['Injection mode', d.mode + (d.mode === 'shadow' ? ' (capture only; prompt unchanged)' : d.mode === 'disabled' ? ' (plugin off; no store access by sessions/scanner)' : '')],
    ['Knowledge file', d.agentsFile.present ? d.agentsFile.path : 'not present (removed while off)'],
    ['Managed blocks', 'memory: ' + (d.agentsFile.memoryBlockPresent ? 'yes' : 'no') + ', protocol: ' + (d.agentsFile.protocolBlockPresent ? 'yes' : 'no')],
    ['Injected entries', d.agentsFile.injectedEntries + ' of ' + d.agentsFile.activeEntries + ' active' + (d.agentsFile.omittedEntries ? ' (' + d.agentsFile.omittedEntries + ' omitted by cap)' : '')],
    ['Injection size', (d.agentsFile.memoryBlockChars || 0) + ' / ' + d.agentsFile.memoryBlockCap + ' chars'],
    ['Last scan', d.scan ? (d.scan.at + ' · files ' + d.scan.filesScanned + ' · messages ' + d.scan.messagesScanned + ' · queued ' + d.scan.queued + ' · rejected ' + d.scan.rejected + ' · errors ' + d.scan.errors) : 'no scan yet'],
    ['Generated entries', (d.agentsFile.injectedIds || []).join(', ') || 'none'],
  ];
  $('diagnostics').innerHTML = diagCards.map(([k,v]) => '<div class="card"><strong>' + esc(k) + '</strong><div class="muted">' + esc(v) + '</div></div>').join('');
  $('generated').textContent = s.generatedMemoryBlock || '(empty)';

  const g = s.gates;
  const gateRows = [
    ['Status', (g.ready ? (g.passed ? 'passed' : 'not passed') : 'not ready') + ' — ' + g.reason],
    ['Splits', 'held-in ' + g.heldInTasks + ' · held-out ' + g.heldOutTasks + (g.holdoutReady ? '' : ' (need a genuine held-out split)')],
    ['Regression gate', g.zeroRegressions ? 'zero regressions recorded' : 'not certified'],
    ['Cost tracking', g.costTracked ? 'cost and tokens per solved task recorded' : 'missing'],
    ['Repeated-failure threshold', 'at least ' + g.minRepeatedFailures + ' repetitions before a lesson is proposed'],
    ['Evaluator isolation', g.evaluatorIsolation.isolated ? 'read-only report; plugin never runs the evaluator' : 'unknown'],
  ];
  let gatesHtml = '<div class="grid">' + gateRows.map(([k,v]) => '<div class="card"><strong>' + esc(k) + '</strong><div class="muted">' + esc(v) + '</div></div>').join('') + '</div>';
  if (g.weaknessClusters && g.weaknessClusters.length) {
    gatesHtml += '<h3>Weakness clusters</h3><div class="card">' + g.weaknessClusters.map(c => '<div class="entry">' + esc(typeof c === 'string' ? c : JSON.stringify(c)) + '</div>').join('') + '</div>';
  } else {
    gatesHtml += '<div class="muted" style="margin-top:8px">No weakness clusters recorded in evaluations.json yet.</div>';
  }
  $('gates').innerHTML = gatesHtml;
  if (s.evaluations) {
    const rows = ['baseline','shadow','learn'].map(k => '<tr><th>' + k + '</th><td>' + (g.metrics?.[k]?.taskSuccess ?? '—') + '</td><td>' + (g.metrics?.[k]?.costPerSolvedTask ?? '—') + '</td><td>' + (g.metrics?.[k]?.tokensPerSolvedTask ?? '—') + '</td><td>' + (g.metrics?.[k]?.avgLatencyMs ?? '—') + '</td></tr>').join('');
    $('evaluations').innerHTML = '<div class="card"><div class="muted">Run ' + esc(g.runId || '?') + ' · commit ' + esc(g.commit || '?') + ' · ' + esc(g.ranAt || '') + ' · decision ' + esc(g.decision || 'none') + '</div><table><tr><th>mode</th><th>task success</th><th>cost/solved</th><th>tokens/solved</th><th>latency ms</th></tr>' + rows + '</table></div>';
  } else {
    $('evaluations').innerHTML = '<div class="muted">No local evaluations.json report available.</div>';
  }

  const p = s.policy;
  $('policy').innerHTML = '<div class="grid"><div class="card"><strong>Permission ceiling</strong><div class="muted">network: ' + esc(p.permissions.network) + ' · subprocess: ' + esc(p.permissions.subprocess) + '<br>writes: ' + esc(p.permissions.writeRoots.join(', ')) + '<br>reads: ' + esc(p.permissions.readRoots.join(', ')) + '</div></div>'
    + '<div class="card"><strong>Budgets</strong><div class="muted">max entries ' + esc(p.budgets.maxMemoryEntries) + ' · max injected chars ' + esc(p.budgets.maxInjectedChars) + ' · max candidate chars ' + esc(p.budgets.maxCandidateTextChars) + ' · cost per solved task required: ' + esc(p.budgets.requireCostPerSolvedTask) + '</div></div>'
    + '<div class="card"><strong>Evaluator</strong><div class="muted">isolated ' + esc(p.evaluator.isolated) + ' · read-only report ' + esc(p.evaluator.readOnlyReport) + ' · plugin executes evaluator: ' + esc(p.evaluator.pluginExecutesEvaluator) + '</div></div></div>';

  $('audit').innerHTML = (s.auditTail || []).slice().reverse().map(e => '<div>' + esc(e.ts) + ' · ' + esc(e.action) + (e.id ? ' · ' + esc(e.id) : '') + (e.details && Object.keys(e.details).length ? ' · ' + esc(JSON.stringify(e.details)) : '') + '</div>').join('') || 'No audit entries yet.';
}

function openConfirm(title, bodyHtml, action) {
  $('dialog-title').textContent = title;
  $('dialog-body').innerHTML = bodyHtml;
  pendingAction = action;
  $('confirm-dialog').showModal();
}

$('dialog-cancel').addEventListener('click', () => { pendingAction = null; $('confirm-dialog').close(); });
$('dialog-ok').addEventListener('click', async () => {
  const action = pendingAction; pendingAction = null; $('confirm-dialog').close();
  if (action) await action();
});

document.addEventListener('change', async (event) => {
  const t = event.target;
  if (!t.matches('input,select')) return;
  let res;
  if (t.dataset.layer) res = await api('set-layer', { layerId: t.dataset.layer, enabled: t.checked });
  else if (t.dataset.approach) res = await api('set-approach', { approachId: t.dataset.approach, enabled: t.checked });
  else if (t.dataset.approachMode) res = await api('set-approach-mode', { approachId: t.dataset.approachMode, mode: t.value });
  if (res) {
    notice(res.result && res.result.ok === false ? 'Not changed: ' + res.result.reason : '');
    await refresh();
  }
});

document.addEventListener('click', async (event) => {
  const t = event.target.closest('button');
  if (!t) return;
  if (t.id === 'scan-btn') {
    const res = await api('scan', {});
    notice(res.result && res.result.skipped ? 'Scan skipped: plugin is off.' : 'Scan finished: queued ' + (res.result?.queued ?? 0) + ', rejected ' + (res.result?.rejected ?? 0) + '.');
    await refresh();
  } else if (t.id === 'rollback-btn') {
    openConfirm('Turn memory off and roll back?', '<div class="muted">This removes the managed blocks from ~/.AGENTS.md so prompts match plain Freebuff. The local memory store and candidates stay on disk and can be restored by switching the layer back on.</div>', async () => {
      const res = await api('set-memory-mode', { mode: 'disabled' });
      notice(res.result?.ok === false ? 'Not changed: ' + res.result.reason : 'Memory is off; managed blocks removed.');
      await refresh();
    });
  } else if (t.dataset.previewApprove) {
    const res = await api('preview-approve', { id: t.dataset.previewApprove });
    const r = res.result || {};
    const body = r.ok === false && r.reason === 'confirmation_required'
      ? '<div class="muted">Candidate: ' + esc(r.candidate?.text || '') + '<br>Origin: ' + esc(originText(r.candidate?.origin)) + ' · source ' + esc(r.candidate?.source || '') + '</div><pre>' + esc(r.diff || '(no ~/.AGENTS.md change while shadow mode is on)') + '</pre>'
      : '<div class="bad">' + esc(r.reason || 'preview failed') + '</div>';
    openConfirm('Approve memory candidate?', body, async () => {
      const applied = await api('approve', { id: t.dataset.previewApprove });
      notice(applied.result?.ok ? (applied.result.wouldActivate === false ? 'Approved; injection is off in shadow mode.' : 'Approved and written to ~/.AGENTS.md.') : 'Not approved: ' + applied.result?.reason);
      await refresh();
    });
  } else if (t.dataset.reject) {
    openConfirm('Reject candidate?', '<div class="muted">The candidate is removed from the queue and remembered as rejected.</div>', async () => {
      const res = await api('reject', { id: t.dataset.reject });
      notice(res.result?.ok ? 'Candidate rejected.' : 'Not rejected: ' + res.result?.reason);
      await refresh();
    });
  } else if (t.dataset.previewRevoke) {
    const res = await api('preview-revoke', { id: t.dataset.previewRevoke });
    const r = res.result || {};
    const body = r.ok === false && r.reason === 'confirmation_required'
      ? '<div class="muted">Revoke: ' + esc(r.entry?.text || '') + '</div><pre>' + esc(r.diff || '(no ~/.AGENTS.md change while shadow mode is on)') + '</pre>'
      : '<div class="bad">' + esc(r.reason || 'preview failed') + '</div>';
    openConfirm('Revoke active memory?', body, async () => {
      const applied = await api('revoke', { id: t.dataset.previewRevoke });
      notice(applied.result?.ok ? 'Entry revoked.' : 'Not revoked: ' + applied.result?.reason);
      await refresh();
    });
  }
});

refresh().catch((err) => { $('notice').textContent = 'Failed to load dashboard: ' + err.message; });
</script>
</body>
</html>`
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(data),
  })
  res.end(data)
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) throw new Error('body_too_large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function isLoopbackHost(host, port) {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

function isAllowedOrigin(origin, port) {
  if (!origin) return true
  try {
    const parsed = new URL(origin)
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      Number(parsed.port || 80) === port
    )
  } catch {
    return false
  }
}

function hasValidToken(req, token) {
  const provided = req.headers['x-freebuff-csrf-token']
  if (typeof provided !== 'string' || provided.length !== token.length) return false
  try {
    return timingSafeEqual(Buffer.from(provided), Buffer.from(token))
  } catch {
    return false
  }
}

export function createDashboardServer(paths, options = {}) {
  const csrfToken = options.csrfToken || randomBytes(24).toString('hex')
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      const localPort = req.socket.localPort
      res.setHeader('x-content-type-options', 'nosniff')
      res.setHeader('referrer-policy', 'no-referrer')
      if (!isLoopbackHost(String(req.headers.host || ''), localPort)) {
        sendJson(res, 403, { ok: false, error: 'invalid_host' })
        return
      }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const page = dashboardHtml(csrfToken)
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(page),
        })
        res.end(page)
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(res, 200, statusReport(paths))
        return
      }
      if (req.method === 'POST' && url.pathname === '/api/action') {
        const contentType = String(req.headers['content-type'] || '')
          .split(';')[0]
          .trim()
          .toLowerCase()
        if (contentType !== 'application/json') {
          sendJson(res, 415, { ok: false, error: 'content_type_required' })
          return
        }
        if (!isAllowedOrigin(req.headers.origin, localPort)) {
          sendJson(res, 403, { ok: false, error: 'invalid_origin' })
          return
        }
        if (!hasValidToken(req, csrfToken)) {
          sendJson(res, 403, { ok: false, error: 'csrf_token_required' })
          return
        }
        const raw = await readBody(req)
        let payload
        try {
          payload = JSON.parse(raw || '{}')
        } catch {
          sendJson(res, 400, { ok: false, error: 'invalid_json' })
          return
        }
        const by = 'owner'
        let result
        switch (payload.action) {
          case 'set-memory-mode':
            result = setMemoryMode(paths, payload.mode, { by })
            break
          case 'set-layer':
            result = setLayerEnabled(paths, payload.layerId, Boolean(payload.enabled), { by })
            break
          case 'set-approach':
            result = setApproachEnabled(paths, payload.approachId, Boolean(payload.enabled), { by })
            break
          case 'set-approach-mode':
            result = setApproachMode(paths, payload.approachId, payload.mode, { by })
            break
          case 'scan':
            result = scan(paths, options.scanOptions || {})
            break
          case 'preview-approve':
            result = approveCandidate(paths, payload.id, { by, yes: false })
            break
          case 'approve':
            result = approveCandidate(paths, payload.id, { by, yes: true })
            break
          case 'reject':
            result = rejectCandidateById(paths, payload.id, { by })
            break
          case 'preview-revoke':
            result = revokeEntry(paths, payload.id, { by, yes: false })
            break
          case 'revoke':
            result = revokeEntry(paths, payload.id, { by, yes: true })
            break
          default:
            sendJson(res, 400, { ok: false, error: 'unknown_action' })
            return
        }
        sendJson(res, 200, { ok: true, result })
        return
      }
      sendJson(res, 404, { ok: false, error: 'not_found' })
    } catch (error) {
      sendJson(res, 500, { ok: false, error: 'internal_error', message: String(error?.message || error) })
    }
  })
  server.csrfToken = csrfToken
  return server
}

export function startDashboard(paths, options = {}) {
  const host = options.host || '127.0.0.1'
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error('dashboard must bind to a loopback address')
  }
  const port = options.port ?? 18085
  const server = createDashboardServer(paths, options)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.removeListener('error', reject)
      resolve(server)
    })
  })
}
