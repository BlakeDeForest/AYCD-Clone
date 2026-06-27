'use strict';

const $ = (id) => document.getElementById(id);
const state = { rows: [], abort: null, verified: false };

const els = {
  cookie: $('cookie'),
  verify: $('verify'),
  verifyStatus: $('verify-status'),
  account: $('account'),
  acctEmail: $('acct-email'),
  acctUsage: $('acct-usage'),
  count: $('count'),
  label: $('label'),
  note: $('note'),
  delay: $('delay'),
  run: $('run'),
  stop: $('stop'),
  runStatus: $('run-status'),
  progressWrap: $('progress-wrap'),
  bar: $('bar'),
  tbody: $('tbody'),
  badge: $('count-badge'),
  copy: $('copy'),
  csv: $('csv'),
  clear: $('clear'),
};

function payload(extra = {}) {
  return {
    cookie: els.cookie.value.trim(),
    ...extra,
  };
}

async function postJSON(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function setStatus(el, msg, kind = '') {
  el.textContent = msg;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

// --- Verify session -------------------------------------------------------
els.verify.addEventListener('click', async () => {
  if (!els.cookie.value.trim()) return setStatus(els.verifyStatus, 'Paste cookies first.', 'err');
  els.verify.disabled = true;
  setStatus(els.verifyStatus, 'Verifying…');
  try {
    const r = await postJSON('/api/auth', payload());
    state.verified = true;
    els.account.classList.remove('hidden');
    els.acctEmail.textContent = r.email || 'iCloud account';
    els.acctUsage.textContent = `${r.total}/750 used · ${r.remaining} remaining`;
    setStatus(els.verifyStatus, 'Session valid ✓', 'ok');
    els.run.disabled = false;
  } catch (err) {
    state.verified = false;
    els.run.disabled = true;
    setStatus(els.verifyStatus, err.message, 'err');
  } finally {
    els.verify.disabled = false;
  }
});

// --- Bulk generate (streamed NDJSON) -------------------------------------
els.run.addEventListener('click', async () => {
  const count = Math.max(1, Math.min(750, parseInt(els.count.value, 10) || 1));
  els.run.disabled = true;
  els.stop.classList.remove('hidden');
  els.progressWrap.classList.remove('hidden');
  els.bar.style.width = '0%';
  setStatus(els.runStatus, 'Starting…');

  let done = 0;
  state.abort = new AbortController();

  try {
    const res = await fetch('/api/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        payload({
          count,
          label: els.label.value.trim(),
          note: els.note.value.trim(),
          delayMs: parseInt(els.delay.value, 10) || 250,
        })
      ),
      signal: state.abort.signal,
    });

    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.error || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { value, done: streamDone } = await reader.read();
      if (streamDone) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === 'item') {
          addRow(msg.email, msg.record);
          done++;
          els.bar.style.width = `${(done / count) * 100}%`;
          setStatus(els.runStatus, `${done}/${count} created…`);
        } else if (msg.type === 'error') {
          setStatus(els.runStatus, `Error on #${msg.index + 1}: ${msg.error}`, 'err');
        } else if (msg.type === 'done') {
          const stoppedMsg = msg.stopped ? ` — stopped: ${msg.stopped}` : '';
          setStatus(
            els.runStatus,
            `Done — ${msg.created} created, ${msg.errors} failed${stoppedMsg}`,
            msg.errors ? 'err' : 'ok'
          );
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') setStatus(els.runStatus, 'Stopped.', '');
    else setStatus(els.runStatus, err.message, 'err');
  } finally {
    els.run.disabled = false;
    els.stop.classList.add('hidden');
    state.abort = null;
  }
});

els.stop.addEventListener('click', () => state.abort?.abort());

// --- Table + exports ------------------------------------------------------
function addRow(email, record) {
  state.rows.push({ email, label: record.label || '', created: Date.now(), record });
  renderTable();
}

function renderTable() {
  els.badge.textContent = state.rows.length;
  const has = state.rows.length > 0;
  els.copy.disabled = els.csv.disabled = els.clear.disabled = !has;

  if (!has) {
    els.tbody.innerHTML =
      '<tr class="empty"><td colspan="5">No addresses yet. Verify a session and hit generate.</td></tr>';
    return;
  }

  els.tbody.innerHTML = state.rows
    .map((r, i) => {
      const t = new Date(r.created).toLocaleTimeString();
      return `<tr>
        <td>${i + 1}</td>
        <td class="email">${escapeHtml(r.email)}</td>
        <td>${escapeHtml(r.label)}</td>
        <td>${t}</td>
        <td><button class="linkbtn" data-copy="${escapeHtml(r.email)}">copy</button></td>
      </tr>`;
    })
    .join('');
}

els.tbody.addEventListener('click', (e) => {
  const v = e.target.getAttribute?.('data-copy');
  if (v) {
    navigator.clipboard.writeText(v);
    e.target.textContent = 'copied';
    setTimeout(() => (e.target.textContent = 'copy'), 1000);
  }
});

els.copy.addEventListener('click', () => {
  navigator.clipboard.writeText(state.rows.map((r) => r.email).join('\n'));
  setStatus(els.runStatus, 'Copied all addresses.', 'ok');
});

els.csv.addEventListener('click', () => {
  const header = 'email,label,created_at\n';
  const body = state.rows
    .map((r) => `${r.email},${csvSafe(r.label)},${new Date(r.created).toISOString()}`)
    .join('\n');
  const blob = new Blob([header + body], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `hme-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
});

els.clear.addEventListener('click', () => {
  state.rows = [];
  renderTable();
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function csvSafe(s) {
  const v = String(s);
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
