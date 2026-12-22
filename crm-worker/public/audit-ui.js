(() => {
  // Website audit card on a lead profile: run, history, plain-English fixes, and a one-click "use in message".
  const content = document.getElementById('content');
  if (!content || typeof window.api !== 'function') return;
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); }
    for (const kid of kids) if (kid) n.append(kid);
    return n;
  };
  const ICON = { pass: 'OK', warn: 'Improve', fail: 'Fix', info: 'Note' };
  const band = s => s >= 75 ? 'Strong' : s >= 50 ? 'Needs work' : 'Weak';

  function renderAudit(box, audit, onUse) {
    box.replaceChildren();
    const s = audit.summary || {};
    const checks = Array.isArray(s.checks) ? s.checks : [];
    box.append(el('div', { class: 'row-between' },
      el('div', {}, el('strong', { text: `Score ${audit.score}/100` }), el('span', { class: 'muted', text: ` ${band(audit.score)} · ${audit.auditDate} · confidence ${audit.confidence}` })),
      el('span', {}, el('button', { type: 'button', class: 'ghost', 'data-share-audit': '1', text: 'Client link' }), ' ', el('button', { type: 'button', class: 'ghost', 'data-print-audit': '1', text: 'Print report' }))),
      el('p', { class: 'muted', 'data-share-out': '1', 'aria-live': 'polite' }));
    const problems = checks.filter(c => c.status === 'fail' || c.status === 'warn').sort((a, b) => (b.weight * (b.status === 'fail' ? 1 : 0.5)) - (a.weight * (a.status === 'fail' ? 1 : 0.5)));
    if (s.pitch) {
      box.append(el('p', { class: 'muted', text: `Suggested wording: "${s.pitch}"` }),
        el('button', { type: 'button', class: 'ghost', 'data-use-pitch': '1', text: 'Use in message' }));
      box.querySelector('[data-use-pitch]').addEventListener('click', () => onUse(s.pitch));
    }
    const list = el('ul', { class: 'audit-list' });
    const doneSet = new Set(Array.isArray(audit.scopeDone) ? audit.scopeDone : []);
    for (const c of problems.slice(0, 12)) {
      const tick = el('input', { type: 'checkbox', 'aria-label': `Mark done: ${c.label}` }); tick.checked = doneSet.has(c.key);
      tick.addEventListener('change', async () => { tick.disabled = true; try { await window.api(`/contacts/${encodeURIComponent(audit.contactId)}/audits/${encodeURIComponent(audit.id)}/scope`, { method: 'PATCH', body: JSON.stringify({ key: c.key, done: tick.checked }) }); } catch { tick.checked = !tick.checked; } tick.disabled = false; });
      list.append(el('li', {}, el('label', {}, tick, el('strong', { text: ` ${ICON[c.status]}: ${c.label}` })), el('div', { text: c.detail }), el('div', { class: 'muted', text: `Fix: ${c.fix}` }), el('div', { class: 'muted', text: `Why it matters: ${c.why}` })));
    }
    if (!problems.length) list.append(el('li', { class: 'muted', text: 'No problems found.' }));
    box.append(list);
    const passed = checks.filter(c => c.status === 'pass').length;
    box.append(el('p', { class: 'muted', text: `${passed} of ${checks.length} checks passed.` }));
    box.querySelector('[data-print-audit]').addEventListener('click', () => printReport(audit, problems));
    const out = box.querySelector('[data-share-out]');
    box.querySelector('[data-share-audit]').addEventListener('click', async ev => {
      const b = ev.currentTarget; b.disabled = true; out.textContent = 'Making a link...';
      try {
        const r = await window.api(`/contacts/${encodeURIComponent(audit.contactId)}/audits/${encodeURIComponent(audit.id)}/share`, { method: 'POST', body: '{}' });
        out.replaceChildren(el('span', { text: 'Link ready (works for 30 days, no business name shown): ' }), el('input', { readonly: '', value: r.url, 'aria-label': 'Client report link', size: '38' }), ' ', el('button', { type: 'button', class: 'ghost', text: 'Copy' }));
        out.querySelector('input').addEventListener('focus', e => e.target.select());
        out.querySelector('button').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.url); out.querySelector('button').textContent = 'Copied'; } catch { out.querySelector('input').select(); } });
      } catch (e) { out.textContent = e instanceof Error ? e.message : 'Could not make a link.'; }
      b.disabled = false;
    });
  }

  function printReport(audit, problems) {
    const w = window.open('', '_blank');
    if (!w) return;
    const s = audit.summary || {};
    const doc = new DOMParser().parseFromString('<!doctype html><html><head><meta charset="utf-8"><title>Website audit</title><style>body{font:14px system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#111}h1{font-size:22px}li{margin:0 0 12px}.m{color:#555}</style></head><body></body></html>', 'text/html');
    const b = doc.body;
    const add = (tag, text, cls) => { const n = doc.createElement(tag); n.textContent = text; if (cls) n.className = cls; b.append(n); return n; };
    add('h1', `Website audit: ${s.host || ''}`);
    add('p', `Score ${audit.score}/100 on ${audit.auditDate}. Straight Up Digital.`);
    add('h2', 'What to fix');
    const ul = doc.createElement('ul');
    for (const c of problems) { const li = doc.createElement('li'); const st = doc.createElement('strong'); st.textContent = c.label; li.append(st); for (const [t, cls] of [[c.detail, ''], [`Fix: ${c.fix}`, 'm'], [`Why: ${c.why}`, 'm']]) { const d = doc.createElement('div'); d.textContent = t; if (cls) d.className = cls; li.append(d); } ul.append(li); }
    b.append(ul);
    w.document.open(); w.document.write('<!doctype html><html></html>'); w.document.close();
    w.document.replaceChild(w.document.importNode(doc.documentElement, true), w.document.documentElement);
    setTimeout(() => { try { w.print(); } catch { /* ignore */ } }, 300);
  }

  const PRESENCE = { listed: 'On Google Maps', rank: 'Google Maps rank', web_rank: 'Own website rank on Google', platforms: 'Found on' };
  const presenceText = c => c.kind === 'listed' ? (c.status === 'listed' ? 'Yes' : 'Not found') : c.kind === 'rank' ? (c.status === 'ranked' ? `Position ${c.position}` : 'Not in the top results')
    : c.kind === 'web_rank' ? (c.status === 'ranked' ? `Position ${c.position}` : c.status === 'no_website' ? 'No website' : 'Not in the first 20') : (c.status === 'found' ? c.platforms : 'No major platform found');
  async function drawPresence(box, id) {
    try {
      const r = await window.api(`/contacts/${encodeURIComponent(id)}/online-presence`);
      if (!r.checks.length) { box.replaceChildren(); return; }
      const rows = r.checks.map(c => el('tr', {}, el('td', { text: PRESENCE[c.kind] || c.kind }), el('td', { text: presenceText(c) }), el('td', { text: c.rating ? `${c.rating} stars, ${c.reviews || 0} reviews` : '' }), el('td', { class: 'muted', text: String(c.checked_at || '').slice(0, 10) })));
      box.replaceChildren(el('h4', { text: 'Online presence' }), el('div', { class: 'tablewrap' }, el('table', {}, el('tbody', {}, ...rows))));
    } catch { /* ignore */ }
  }

  async function mount(composer) {
    if (composer.previousElementSibling && composer.previousElementSibling.dataset.auditCard) return;
    const id = composer.dataset.contactId;
    if (!id) return;
    const body = el('div', {}, el('p', { class: 'muted', text: 'Loading...' }));
    const presence = el('div', {});
    const status = el('p', { class: 'muted', 'aria-live': 'polite' });
    const run = el('button', { type: 'button', text: 'Run audit and checks' });
    const card = el('section', { class: 'card', 'data-audit-card': '1' }, el('div', { class: 'row-between' }, el('h3', { text: 'Audit and online presence' }), run), status, body, presence);
    composer.before(card);
    const useIt = text => { const f = composer.querySelector('[data-finding]'); if (f) { f.value = text; f.dispatchEvent(new Event('input', { bubbles: true })); status.textContent = 'Added to the message below.'; } };
    const show = audit => renderAudit(body, { ...audit, contactId: id }, useIt);
    try {
      const r = await window.api(`/contacts/${encodeURIComponent(id)}/audits`);
      if (r.audits && r.audits.length) show(r.audits[0]); else body.replaceChildren(el('p', { class: 'muted', text: 'No audit yet. Run one to see what to fix and a ready-made line for your message.' }));
    } catch { body.replaceChildren(el('p', { class: 'muted', text: 'Could not load audit history.' })); }
    drawPresence(presence, id);
    const runChecks = async () => {
      const steps = [['/admin/maps-check', { kind: 'listed' }, 'Google Maps listing'], ['/admin/maps-check', { kind: 'rank' }, 'Maps rank'], ['/admin/web-check', { kind: 'web_rank' }, 'website rank'], ['/admin/web-check', { kind: 'platforms' }, 'social and review sites']];
      const notes = []; let done = 0, failed = 0, skipped = 0;
      for (const [i, [path, extra, label]] of steps.entries()) {
        status.textContent = `Checking ${label}...`;
        try { await window.api(path, { method: 'POST', body: JSON.stringify({ contactId: id, ...extra }) }); done++; }
        catch (e) { const m = e instanceof Error ? e.message : ''; failed++; if (/not switched on|limit/i.test(m)) { notes.push(m); skipped = steps.length - i - 1; break; } if (m) notes.push(`${label}: ${m}`); }
      }
      notes.unshift(`Checks: ${done} done${failed ? `, ${failed} failed` : ''}${skipped ? `, ${skipped} not run` : ''}.`);
      await drawPresence(presence, id);
      return notes;
    };
    run.addEventListener('click', async () => {
      run.disabled = true; status.textContent = 'Checking the website. This takes a few seconds...';
      try {
        const r = await window.api(`/contacts/${encodeURIComponent(id)}/audit`, { method: 'POST', body: '{}' });
        if (r.ok && r.audit) { show(r.audit); const notes = await runChecks(); status.textContent = (r.awaitingApproval ? 'Audit saved. Waiting for the owner to approve it before you contact this lead.' : 'Audit and checks saved.') + (notes.length ? ' ' + notes.join(' ') : ''); }
        else { status.textContent = r.message || (r.noWebsite ? 'This lead has no website saved.' : 'Could not audit.'); if (r.noWebsite) { const notes = await runChecks(); status.textContent = 'No website saved, so the website audit was skipped. Online checks done.' + (notes.length ? ' ' + notes.join(' ') : ''); } if (r.pitch) { body.replaceChildren(el('p', { class: 'muted', text: `Suggested wording: "${r.pitch}"` }), el('button', { type: 'button', class: 'ghost', text: 'Use in message' })); body.querySelector('button').addEventListener('click', () => useIt(r.pitch)); } }
      } catch (e) { status.textContent = e instanceof Error ? e.message : 'Could not audit.'; }
      run.disabled = false;
    });
  }

  const scan = () => { const c = content.querySelector('#composer[data-contact-id]'); if (c) mount(c); };
  new MutationObserver(scan).observe(content, { childList: true, subtree: true });
  scan();
})();
