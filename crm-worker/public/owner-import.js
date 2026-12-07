(() => {
  // Owner-only: read the old local CRM SQLite file inside this browser tab and send it, batch by batch,
  // to the existing encrypted import API. The file is never uploaded as a file and nothing is stored in the browser.
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  const nav = document.querySelector('nav.nav');
  if (!content || !identity || !nav) return;
  const button = document.createElement('button');
  button.dataset.tab = 'import';
  button.className = 'hidden';
  button.textContent = 'Import contacts';
  nav.append(button);

  const STAGES = new Set(['new', 'contacted', 'quoted', 'accepted', 'live', 'lost']);
  const STATUSES = new Set(['new', 'contacted', 'qualified', 'proposal_sent', 'active_client', 'not_interested', 'do_not_contact']);
  const REQUIRED = ['id', 'business_name', 'first_name', 'surname', 'email', 'phone', 'location', 'town', 'website_url', 'sector', 'lead_status', 'pipeline_stage', 'notes', 'audit_score', 'report_date', 'next_follow_up_date', 'quote_amount', 'monthly_fee', 'hosting_enabled', 'marketing_consent', 'consent_recorded_at', 'created_at', 'updated_at', 'found_via'];
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
  const BATCH = 10;
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const normEmail = v => { const s = String(v).normalize('NFKC').trim().toLowerCase(); return s && EMAIL_RE.test(s) ? s : null; };
  const normPhone = v => { let d = String(v).replace(/\D/gu, ''); if (d.startsWith('27')) d = '0' + d.slice(2); return d.length >= 7 && d.length <= 15 ? d : null; };
  class Unsafe extends Error {}
  const cents = v => {
    if (v === null || v === undefined || v === '') return null;
    const s = String(v).trim();
    if (!/^\d+(\.\d+)?$/u.test(s)) throw new Unsafe();
    const [whole, frac = ''] = s.split('.');
    if (/[1-9]/u.test(frac.slice(2))) throw new Unsafe();
    const n = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
    if (!Number.isSafeInteger(n)) throw new Unsafe();
    return n;
  };
  const strictDate = s => {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  };
  const stamp = s => s.length >= 10 && s.length <= 64 && /^\d{4}-\d{2}-\d{2}/u.test(s) && Number.isFinite(Date.parse(s.replace(' ', 'T')));
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

  function prepare(db, counts) {
    const cols = new Set();
    const info = db.prepare('PRAGMA table_info(contacts)');
    while (info.step()) cols.add(info.getAsObject().name);
    info.free();
    if (!REQUIRED.every(c => cols.has(c))) throw new Error('This database does not have the expected contacts table.');
    const rows = [];
    const st = db.prepare('SELECT * FROM contacts ORDER BY id');
    while (st.step()) rows.push(st.getAsObject());
    st.free();
    const emails = new Map(), phones = new Map();
    for (const r of rows) {
      const e = normEmail(r.email ?? ''), p = normPhone(r.phone ?? '');
      if (e) emails.set(e, (emails.get(e) || 0) + 1);
      if (p) phones.set(p, (phones.get(p) || 0) + 1);
      if (!p && r.phone) counts.invalidPhone++;
    }
    counts.contacts = rows.length;
    counts.dupEmail = [...emails.values()].reduce((a, n) => a + Math.max(0, n - 1), 0);
    counts.dupPhone = [...phones.values()].reduce((a, n) => a + Math.max(0, n - 1), 0);
    counts.consented = rows.filter(r => r.marketing_consent).length;
    const out = [];
    for (const r of rows) {
      try {
        const S = k => String(r[k] ?? '');
        const stage = S('pipeline_stage') || 'new', status = S('lead_status') || 'new';
        if (!STAGES.has(stage) || !STATUSES.has(status)) throw new Unsafe();
        if (!/^[1-9]\d{0,19}$/u.test(String(r.id))) throw new Unsafe();
        const biz = S('business_name'), notes = S('notes');
        if (!biz || biz.length > 120 || notes.length > 5000) throw new Unsafe();
        const lim = [['first_name', 120], ['surname', 120], ['email', 254], ['phone', 40], ['website_url', 300], ['location', 200], ['town', 120], ['sector', 120], ['found_via', 120], ['report_date', 120], ['next_follow_up_date', 120]];
        if (lim.some(([k, n]) => S(k).length > n)) throw new Unsafe();
        const score = r.audit_score;
        if (score !== null && score !== undefined && (!Number.isInteger(score) || score < 0 || score > 100)) throw new Unsafe();
        let auditDate = S('report_date'), followUp = S('next_follow_up_date'), legacyAudit = '', legacyFollow = '';
        if (auditDate && !strictDate(auditDate)) { legacyAudit = auditDate; auditDate = ''; counts.badAuditDate++; }
        if (followUp && !strictDate(followUp)) { legacyFollow = followUp; followUp = ''; counts.badFollowDate++; }
        const created = S('created_at'), updated = S('updated_at');
        if (!stamp(created) || !stamp(updated)) throw new Unsafe();
        if (![0, 1, null, undefined].includes(r.marketing_consent)) throw new Unsafe();
        const consent = Boolean(r.marketing_consent), consentAt = S('consent_recorded_at');
        if (consent !== Boolean(consentAt)) throw new Unsafe();
        if (consentAt && !stamp(consentAt)) throw new Unsafe();
        const e = normEmail(S('email')), p = normPhone(S('phone'));
        out.push({
          sourceId: String(r.id),
          pii: { businessName: biz, firstName: S('first_name'), surname: S('surname'), email: S('email'), phone: S('phone'), location: S('location'), town: S('town'), websiteUrl: S('website_url'), sector: S('sector'), notes, legacySource: S('found_via') || 'legacy-import', legacyAuditDate: legacyAudit, legacyNextFollowUpDate: legacyFollow, legacyMarketingConsent: consent, legacyConsentRecordedAt: consent ? consentAt : '' },
          indexEmail: Boolean(e && emails.get(e) === 1), indexPhone: Boolean(p && phones.get(p) === 1),
          leadStatus: status, pipelineStage: stage, auditScore: score ?? null, auditDate, nextFollowUpDate: followUp,
          quoteAmountCents: cents(r.quote_amount), monthlyFeeCents: cents(r.monthly_fee), hostingEnabled: Boolean(r.hosting_enabled),
          marketingConsent: false, consentRecordedAt: '', createdAt: created, updatedAt: updated,
        });
      } catch (e) { if (!(e instanceof Unsafe)) throw e; counts.quarantined++; }
    }
    return out;
  }

  let sqlPromise;
  const loadSql = () => sqlPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/sql-wasm.js';
    s.onload = () => window.initSqlJs({ locateFile: f => '/vendor/' + f }).then(resolve, reject);
    s.onerror = () => reject(new Error('Could not load the database reader.'));
    document.head.append(s);
  });

  function show() {
    content.innerHTML = `<section class="card"><h2>Import contacts from the old CRM</h2>
      <p class="muted">Pick your old CRM database file (<code>straight_up_digital.sqlite3</code>, in <code>business_auditor\\reports</code>). It is read inside this browser tab, checked, then sent over HTTPS to be stored encrypted. Nothing is deleted. Running it twice is safe: contacts already imported are skipped.</p>
      <p class="muted">Imported contacts start with marketing consent switched off. Do-not-contact status is kept.</p>
      <label>Database file<input type="file" id="impFile" accept=".sqlite3,.sqlite,.db"></label>
      <p id="impMsg" class="muted" aria-live="polite"></p>
      <div id="impSummary"></div></section>`;
    const msg = document.querySelector('#impMsg'), summary = document.querySelector('#impSummary');
    document.querySelector('#impFile').addEventListener('change', async ev => {
      const file = ev.target.files?.[0];
      summary.innerHTML = '';
      if (!file) return;
      msg.className = 'muted'; msg.textContent = 'Reading and checking the file. This stays on your computer.';
      let db;
      try {
        const [SQL, bytes] = await Promise.all([loadSql(), file.arrayBuffer()]);
        const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
        db = new SQL.Database(new Uint8Array(bytes));
        const ic = db.exec('PRAGMA integrity_check')[0]?.values?.[0]?.[0];
        if (ic !== 'ok') throw new Error('The database file failed its integrity check. Nothing was sent.');
        const counts = { contacts: 0, quarantined: 0, dupEmail: 0, dupPhone: 0, consented: 0, invalidPhone: 0, badAuditDate: 0, badFollowDate: 0 };
        const records = prepare(db, counts);
        db.close(); db = null;
        msg.textContent = '';
        summary.innerHTML = `<div class="tablewrap"><table><tbody>
          <tr><td>Contacts in file</td><td class="right">${counts.contacts}</td></tr>
          <tr><td>Ready to import</td><td class="right">${records.length}</td></tr>
          <tr><td>Skipped as unsafe</td><td class="right">${counts.quarantined}</td></tr>
          <tr><td>Share a phone number with another contact</td><td class="right">${counts.dupPhone}</td></tr>
          <tr><td>Share an email with another contact</td><td class="right">${counts.dupEmail}</td></tr>
          <tr><td>With recorded marketing consent</td><td class="right">${counts.consented}</td></tr>
          <tr><td>Odd dates kept as notes</td><td class="right">${counts.badAuditDate + counts.badFollowDate}</td></tr></tbody></table></div>
          <p class="muted">File fingerprint: ${esc(sha.slice(0, 12))}</p>
          <label><input type="checkbox" id="impConfirm"> This is my own contact database and I want these ${records.length} contacts imported.</label>
          <p><button type="button" id="impGo" disabled>Import ${records.length} contacts</button></p>
          <progress id="impBar" max="${records.length}" value="0" class="hidden" style="width:100%"></progress>
          <p id="impProg" class="muted" aria-live="polite"></p><p id="impErr" class="error" aria-live="polite"></p>`;
        const go = document.querySelector('#impGo'), chk = document.querySelector('#impConfirm');
        chk.addEventListener('change', () => { go.disabled = !chk.checked || !records.length; });
        go.addEventListener('click', async () => {
          go.disabled = true; chk.disabled = true;
          const bar = document.querySelector('#impBar'), prog = document.querySelector('#impProg'), errEl = document.querySelector('#impErr');
          bar.classList.remove('hidden'); errEl.textContent = '';
          let inserted = 0, present = 0, done = 0;
          try {
            for (let i = 0; i < records.length; i += BATCH) {
              const batch = records.slice(i, i + BATCH), last = i + BATCH >= records.length;
              const r = await api('/admin/migration/contacts', { method: 'POST', body: JSON.stringify({ sourceSha256: sha, expectedContactCount: records.length, contacts: batch, complete: last }) });
              if (r.processed !== batch.length) throw new Error('The server did not accept batch ' + (i / BATCH + 1) + '. Running the import again is safe.');
              inserted += Number(r.inserted || 0); present += Number(r.alreadyPresent || 0); done += batch.length;
              bar.value = done; prog.textContent = `${done} of ${records.length} processed.`;
            }
            prog.className = 'success';
            prog.textContent = `Done. ${inserted} imported, ${present} were already in. Open the Leads tab to see them.`;
          } catch (e) {
            errEl.textContent = (e instanceof Error ? e.message : 'Import stopped.') + ' Running the import again is safe.';
            go.disabled = false; chk.disabled = false;
          }
        });
      } catch (e) {
        if (db) try { db.close(); } catch { /* ignore */ }
        msg.className = 'error'; msg.textContent = e instanceof Error ? e.message : 'Could not read that file.';
      }
    });
  }

  const update = () => button.classList.toggle('hidden', !isOwner());
  new MutationObserver(update).observe(identity, { childList: true, characterData: true, subtree: true });
  update();
  button.addEventListener('click', () => { if (isOwner()) show(); });
})();
