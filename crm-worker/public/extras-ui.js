(() => {
  // Next actions (everyone) and Tools (owner/admin): audit queue, Maps checks, CSV paste import, monthly report, first-contact speed.
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  const nav = document.querySelector('nav.nav');
  if (!content || !identity || !nav || typeof window.api !== 'function') return;
  const role = () => identity.textContent.split('·').at(-1)?.trim();
  const isAdmin = () => ['owner', 'admin'].includes(role());
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); } n.append(...kids.filter(x => x !== null && x !== undefined && x !== false)); return n; };
  const rand = c => 'R' + (Number(c) / 100).toLocaleString('en-ZA', { maximumFractionDigits: 0 });
  const mkTab = (key, label) => { const b = document.createElement('button'); b.dataset.tab = key; b.className = 'hidden'; b.textContent = label; nav.append(b); return b; };
  const nextTab = mkTab('nextactions', 'Next actions'), reviewTab = mkTab('auditreview', 'Audit review'), toolsTab = mkTab('tools', 'Tools');
  const sync = () => { nextTab.classList.toggle('hidden', !role()); toolsTab.classList.toggle('hidden', !isAdmin()); reviewTab.classList.toggle('hidden', !isAdmin()); };
  new MutationObserver(sync).observe(identity, { childList: true, characterData: true, subtree: true }); sync();
  const section = (title, intro) => el('section', { class: 'card' }, el('h2', { text: title }), intro ? el('p', { class: 'muted', text: intro }) : null);
  const table = (heads, rows) => el('div', { class: 'tablewrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h })))), el('tbody', {}, ...rows.map(r => el('tr', {}, ...r.map(c => el('td', {}, c instanceof Node ? c : String(c ?? ''))))))));

  // ---------- Next actions ----------
  const KIND = { overdue: 'Overdue', today: 'Due today', quote_chase: 'Chase the quote', first_contact: 'First contact' };
  async function showNext() {
    content.dataset.leadsPro = 'off';
    const wrap = el('section', { class: 'card' }, el('h2', { text: 'Next actions' }), el('p', { class: 'muted', text: 'Who to contact today, in order: overdue follow-ups, today, quotes going cold, then new leads nobody has contacted yet.' }), el('p', { class: 'muted', text: 'Loading...' }));
    content.replaceChildren(wrap);
    try {
      const r = await window.api('/next-actions');
      wrap.querySelector('p.muted:last-child').remove();
      if (!r.items.length) { wrap.append(el('p', { text: 'Nothing waiting. You are all caught up.' })); return; }
      wrap.append(table(['What', 'Business', 'Town', 'Phone', 'Due', 'Quote', ''], r.items.map(i => [KIND[i.kind] || i.kind, i.businessName, i.town, i.phone, i.dueDate, i.quoteCents ? rand(i.quoteCents) : '', el('button', { type: 'button', 'data-goto-lead': i.id, text: 'Open' })])));
      wrap.addEventListener('click', ev => { const b = ev.target instanceof Element ? ev.target.closest('[data-goto-lead]') : null; if (!b) return; sessionStorage.setItem('sud-open-lead', b.dataset.gotoLead); document.querySelector('nav [data-tab="leads"]')?.click(); });
    } catch (e) { wrap.append(el('p', { class: 'error', text: e instanceof Error ? e.message : 'Could not load.' })); }
  }

  // ---------- Tools ----------
  const csvParse = text => {
    const rows = []; let row = [], cell = '', q = false;
    const t = text.replace(/\r\n?/gu, '\n');
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true;
      else if (ch === ',' || ch === '\t') { row.push(cell); cell = ''; }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    row.push(cell); if (row.some(c => c.trim())) rows.push(row);
    return rows.filter(r => r.some(c => c.trim()));
  };
  const ALIASES = { businessName: ['business name', 'business', 'name', 'company', 'title'], phone: ['phone', 'whatsapp', 'mobile', 'cell', 'tel', 'telephone'], email: ['email', 'e-mail'], websiteUrl: ['website', 'url', 'site', 'web'], town: ['town', 'city', 'suburb'], sector: ['sector', 'category', 'type', 'industry', 'trade'], location: ['address', 'location'], notes: ['notes', 'note'], foundVia: ['found via', 'source'], rating: ['rating', 'stars'], reviewCount: ['reviews', 'review count', 'reviewcount'] };
  const toRecords = grid => {
    const head = grid[0].map(h => h.trim().toLowerCase()); const idx = {};
    for (const [k, names] of Object.entries(ALIASES)) { const i = head.findIndex(h => names.includes(h)); if (i >= 0) idx[k] = i; }
    return { idx, records: grid.slice(1).map(r => { const o = {}; for (const [k, i] of Object.entries(idx)) o[k] = (r[i] || '').trim(); return o; }) };
  };

  function importCard() {
    const card = section('Paste a list to import', 'Paste rows from a spreadsheet or CSV. The first row must be headings such as Business name, Phone, Email, Website, Town, Sector. You see a preview first. Nothing is added until you press Import.');
    const area = el('textarea', { rows: '8', placeholder: 'Business name,Phone,Email,Website,Town,Sector', 'aria-label': 'Rows to import' });
    const preview = el('button', { type: 'button', text: 'Preview' });
    const out = el('div', {}), msg = el('p', { class: 'muted', 'aria-live': 'polite' });
    card.append(area, el('p', {}, preview), msg, out);
    let ready = [];
    preview.addEventListener('click', async () => {
      out.replaceChildren(); ready = []; msg.className = 'muted';
      const grid = csvParse(area.value);
      if (grid.length < 2) { msg.textContent = 'Paste a heading row and at least one lead.'; return; }
      const { idx, records } = toRecords(grid);
      if (idx.businessName === undefined) { msg.className = 'error'; msg.textContent = 'No Business name column found. Check the first row.'; return; }
      if (records.length > 500) { msg.className = 'error'; msg.textContent = 'Please paste 500 rows or fewer at a time.'; return; }
      preview.disabled = true; msg.textContent = 'Checking for duplicates and opt-outs...';
      try {
        const r = await window.api('/admin/import/preview', { method: 'POST', body: JSON.stringify({ rows: records }) });
        ready = r.rows.filter(x => x.status === 'ok').map(x => records[x.row]);
        msg.textContent = `${r.summary.ok} ready, ${r.summary.duplicate} already in the CRM or repeated, ${r.summary.optedOut} opted out, ${r.summary.invalid} need fixing.`;
        const bad = r.rows.filter(x => x.status !== 'ok').slice(0, 50);
        if (bad.length) out.append(table(['Row', 'Business', 'Problem'], bad.map(x => [x.row + 2, records[x.row].businessName, x.reason])));
        if (ready.length && role() === 'owner') {
          const go = el('button', { type: 'button', text: `Import ${ready.length} lead${ready.length === 1 ? '' : 's'}` });
          out.prepend(go);
          go.addEventListener('click', async () => {
            go.disabled = true; let added = 0, skipped = 0;
            for (const rec of ready) {
              const body = { businessName: rec.businessName, phone: rec.phone || '', email: rec.email || '', websiteUrl: rec.websiteUrl || '', town: rec.town || '', sector: rec.sector || '', location: rec.location || '', notes: rec.notes || '', source: 'csv_import' };
              const extra = {}; if (rec.foundVia) extra.foundVia = rec.foundVia; if (rec.rating && !Number.isNaN(Number(rec.rating))) extra.rating = Number(rec.rating); if (rec.reviewCount && Number.isInteger(Number(rec.reviewCount))) extra.reviewCount = Number(rec.reviewCount);
              if (Object.keys(extra).length) body.extra = extra;
              msg.textContent = `Importing ${added + skipped + 1} of ${ready.length}...`;
              try { await window.api('/contacts', { method: 'POST', body: JSON.stringify(body) }); added++; } catch { skipped++; }
            }
            msg.textContent = `Done. Added ${added}. Skipped ${skipped}.`;
          });
        } else if (ready.length) msg.textContent += ' Only the owner can import.';
      } catch (e) { msg.className = 'error'; msg.textContent = e instanceof Error ? e.message : 'Preview failed.'; }
      preview.disabled = false;
    });
    return card;
  }

  function queueCard() {
    const card = section('Audit queue', 'Leads with a website that have never been audited. Tick up to 5 at a time and run them. Leads with no website are your best targets for a new site.');
    const town = el('select', { 'aria-label': 'Town' }, el('option', { value: '', text: 'All towns' }));
    const load = el('button', { type: 'button', class: 'ghost', text: 'Load queue' });
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' }), list = el('div', {});
    card.append(el('p', {}, town, ' ', load), msg, list);
    const draw = async () => {
      msg.textContent = 'Loading...'; list.replaceChildren();
      try {
        const q = await window.api('/admin/audit-queue' + (town.value ? `?town=${encodeURIComponent(town.value)}` : ''));
        if (town.options.length === 1) for (const [t, n] of Object.entries(q.towns).sort((a, b) => b[1] - a[1])) town.append(el('option', { value: t === '(no town)' ? '' : t, text: `${t} (${n})` }));
        msg.textContent = `${q.total} waiting. ${q.noWebsite} leads have no website at all.`;
        if (!q.queue.length) return;
        const boxes = q.queue.slice(0, 60).map(i => { const b = el('input', { type: 'checkbox', 'data-id': i.id }); return b; });
        list.append(table(['', 'Business', 'Town', 'Website'], q.queue.slice(0, 60).map((i, n) => [boxes[n], i.businessName, i.town, i.website])));
        const run = el('button', { type: 'button', text: 'Audit ticked (max 5)' }); const res = el('p', { class: 'muted', 'aria-live': 'polite' });
        list.append(run, res);
        run.addEventListener('click', async () => {
          const ids = boxes.filter(b => b.checked).map(b => b.dataset.id).slice(0, 5);
          if (!ids.length) { res.textContent = 'Tick at least one lead.'; return; }
          run.disabled = true; res.textContent = 'Auditing. This takes a little while...';
          try { const r = await window.api('/admin/audit-queue/run', { method: 'POST', body: JSON.stringify({ contactIds: ids }) }); res.textContent = r.results.map(x => x.ok ? `Score ${x.score}` : (x.message || 'Failed')).join(' | '); await draw(); } catch (e) { res.textContent = e instanceof Error ? e.message : 'Could not audit.'; }
          run.disabled = false;
        });
      } catch (e) { msg.className = 'error'; msg.textContent = e instanceof Error ? e.message : 'Could not load.'; }
    };
    load.addEventListener('click', draw); town.addEventListener('change', draw);
    return card;
  }

  function mapsCard() {
    const card = section('Google Maps checks', 'Each check uses one search credit. "Listed?" looks the business up by name. "Rank" shows where it appears for its trade in its town. Businesses that are not listed are strong prospects for a Google profile set-up.');
    const pick = el('select', { 'aria-label': 'Lead' }, el('option', { value: '', text: 'Choose a lead...' }));
    const listed = el('button', { type: 'button', text: 'Listed on Maps?' }), rank = el('button', { type: 'button', text: 'Check rank' });
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' }), out = el('div', {});
    card.append(el('p', {}, pick), el('p', {}, listed, ' ', rank), msg, out);
    (window.crmListAllContacts ? window.crmListAllContacts() : Promise.resolve([])).then(cs => { for (const c of cs.filter(c => c.town && c.lead_status !== 'do_not_contact').slice(0, 800)) pick.append(el('option', { value: c.id, text: `${c.business_name} (${c.town})` })); }).catch(() => {});
    const refresh = async () => {
      try {
        const r = await window.api('/admin/maps-checks');
        out.replaceChildren(table(['Business', 'Town', 'Check', 'Result', 'Rating', 'Checked'], r.checks.map(c => [c.businessName, c.town, c.kind === 'listed' ? 'Listed?' : 'Rank', c.status === 'not_listed' ? 'NOT LISTED' : c.status === 'listed' ? 'Listed' : c.position ? `#${c.position}` : 'Not in top results', c.rating ? `${c.rating} (${c.reviews || 0})` : '', String(c.checkedAt).slice(0, 10)])));
        msg.textContent = r.configured ? `Searches used today: ${r.usedToday} of ${r.cap}.` : 'Not switched on yet: the SerpApi key has not been added.';
      } catch { /* ignore */ }
    };
    const check = kind => async () => {
      if (!pick.value) { msg.textContent = 'Choose a lead first.'; return; }
      listed.disabled = rank.disabled = true; msg.textContent = 'Searching...';
      try { const r = await window.api('/admin/maps-check', { method: 'POST', body: JSON.stringify({ contactId: pick.value, kind }) }); msg.textContent = kind === 'listed' ? (r.status === 'listed' ? 'Listed on Google Maps.' : 'Not listed. Good prospect.') : (r.position ? `Ranks #${r.position} for its trade in its town.` : 'Does not appear in the top results.'); await refresh(); }
      catch (e) { msg.textContent = e instanceof Error ? e.message : 'Check failed.'; }
      listed.disabled = rank.disabled = false;
    };
    listed.addEventListener('click', check('listed')); rank.addEventListener('click', check('rank')); refresh();
    return card;
  }

  function webCard() {
    const card = section('Web search checks', 'Each check uses one search credit. "Website rank" shows where the lead\'s own website appears on Google for its trade and town. "Platforms" shows whether the business turns up on Facebook, Booking.com and similar sites, and any rating Google shows for it.');
    const pick = el('select', { 'aria-label': 'Lead' }, el('option', { value: '', text: 'Choose a lead...' }));
    const rank = el('button', { type: 'button', text: 'Website rank' }), plat = el('button', { type: 'button', text: 'Platforms' });
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' }), out = el('div', {});
    card.append(el('p', {}, pick), el('p', {}, rank, ' ', plat), msg, out);
    (window.crmListAllContacts ? window.crmListAllContacts() : Promise.resolve([])).then(cs => { for (const c of cs.filter(c => c.town && c.lead_status !== 'do_not_contact').slice(0, 800)) pick.append(el('option', { value: c.id, text: `${c.business_name} (${c.town})` })); }).catch(() => {});
    const word = c => c.kind === 'web_rank' ? (c.status === 'ranked' ? `Position ${c.position}` : c.status === 'no_website' ? 'No website' : 'Not in the first 20') : (c.status === 'found' ? c.platforms : 'Not found on any');
    const refresh = async () => {
      try {
        const r = await window.api('/admin/web-checks');
        out.replaceChildren(table(['Business', 'Town', 'Check', 'Result', 'Rating', 'Checked'], r.checks.map(c => [c.businessName, c.town, c.kind === 'web_rank' ? 'Website rank' : 'Platforms', word(c), c.rating ? `${c.rating} (${c.reviews || 0})` : '', String(c.checkedAt || '').slice(0, 10)])));
        msg.textContent = r.configured ? `Searches used today: ${r.usedToday} of ${r.cap}.` : 'Not switched on yet: the SerpApi key has not been added.';
      } catch { /* ignore */ }
    };
    const check = kind => async () => {
      if (!pick.value) { msg.textContent = 'Choose a lead first.'; return; }
      rank.disabled = plat.disabled = true; msg.textContent = 'Searching...';
      try { await window.api('/admin/web-check', { method: 'POST', body: JSON.stringify({ contactId: pick.value, kind }) }); await refresh(); }
      catch (e) { msg.textContent = e instanceof Error ? e.message : 'Check failed.'; }
      rank.disabled = plat.disabled = false;
    };
    rank.addEventListener('click', check('web_rank')); plat.addEventListener('click', check('platforms')); refresh();
    return card;
  }

  function reportCard() {
    const card = section('Monthly report', 'A one-page summary for the month. Print it to save as a PDF.');
    const month = el('input', { type: 'month', value: new Date().toISOString().slice(0, 7), 'aria-label': 'Month' });
    const go = el('button', { type: 'button', text: 'Show report' }); const out = el('div', {});
    card.append(el('p', {}, month, ' ', go), out);
    go.addEventListener('click', async () => {
      out.replaceChildren(el('p', { class: 'muted', text: 'Loading...' }));
      try {
        const r = await window.api('/admin/monthly-report?month=' + encodeURIComponent(month.value));
        const rows = [['New leads', r.newLeads], ['Website enquiries', r.websiteEnquiries], ['Leads contacted', r.contacted], ['Audits run', r.audits], ['Quotes created', r.quotes], ['Deals accepted or live', r.accepted], ['Payments cleared', rand(r.clearedPaymentsCents)]];
        if (r.commissionCents !== null) rows.push(['Commission earned', rand(r.commissionCents)]);
        const print = el('button', { type: 'button', class: 'ghost', text: 'Print / save as PDF' });
        print.addEventListener('click', () => { document.body.classList.add('print-report'); window.print(); setTimeout(() => document.body.classList.remove('print-report'), 500); });
        out.replaceChildren(el('h3', { text: `Straight Up Digital: ${r.month}` }), table(['Measure', 'Total'], rows), print);
      } catch (e) { out.replaceChildren(el('p', { class: 'error', text: e instanceof Error ? e.message : 'Could not load.' })); }
    });
    return card;
  }

  function speedCard() {
    const card = section('First-contact speed', 'How fast website enquiries get a first reply. The faster the reply, the more of them turn into clients.');
    window.api('/insights/first-contact').then(r => {
      card.append(el('p', { text: r.answered ? `Median first reply: ${r.medianHours} hours. ${r.withinHour} answered within an hour, ${r.withinDay} within a day. ${r.waiting} still waiting for a first reply.` : `No replies recorded yet. ${r.waiting} enquir${r.waiting === 1 ? 'y' : 'ies'} waiting.` }));
    }).catch(() => card.append(el('p', { class: 'muted', text: 'Not available.' })));
    return card;
  }

  async function showReviews(status = 'pending') {
    content.dataset.leadsPro = 'off';
    const card = section('Audit review', 'Audits that reps run wait here. Approve one and that rep can contact the lead. Reject one and the lead stays locked for them.');
    const tabs = el('p', {}), msg = el('p', { class: 'muted', 'aria-live': 'polite' }), list = el('div', {});
    for (const [k, l] of [['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Rejected']]) { const b = el('button', { type: 'button', class: k === status ? '' : 'ghost', text: l }); b.addEventListener('click', () => showReviews(k)); tabs.append(b, ' '); }
    card.append(tabs, msg, list); content.replaceChildren(card);
    try {
      const r = await window.api('/admin/audit-reviews?status=' + status);
      if (!r.reviews.length) { msg.textContent = status === 'pending' ? 'Nothing waiting. All caught up.' : 'None yet.'; return; }
      for (const a of r.reviews) {
        const note = el('input', { type: 'text', placeholder: 'Note to the rep (optional)', maxlength: '500', 'aria-label': 'Note' });
        const yes = el('button', { type: 'button', text: 'Approve' }), no = el('button', { type: 'button', class: 'ghost', text: 'Reject' });
        const decide = d => async () => { yes.disabled = no.disabled = true; try { await window.api('/admin/audit-reviews/' + encodeURIComponent(a.auditId), { method: 'POST', body: JSON.stringify({ decision: d, note: note.value }) }); if (window.crmListAllContacts) window.crmListAllContacts = window.crmListAllContacts; showReviews(status); } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not save.'; yes.disabled = no.disabled = false; } };
        yes.addEventListener('click', decide('approved')); no.addEventListener('click', decide('rejected'));
        const open = el('button', { type: 'button', class: 'ghost', 'data-goto-lead': a.contactId, text: 'Open lead' });
        open.addEventListener('click', () => { sessionStorage.setItem('sud-open-lead', a.contactId); document.querySelector('[data-tab="leads"]')?.click(); });
        list.append(el('div', { class: 'card' },
          el('div', { class: 'row-between' }, el('div', {}, el('strong', { text: a.businessName || 'Lead' }), el('span', { class: 'muted', text: ` ${a.town || ''} · run by ${a.repName} · ${a.auditDate}${a.reviewedBy ? ' · reviewed by ' + a.reviewedBy : ''}` })), el('strong', { text: `Score ${a.score ?? '?'}/100` })),
          a.findings.length ? el('p', { text: 'Main problems: ' + a.findings.join(', ') }) : null,
          a.pitch ? el('p', { class: 'muted', text: `Suggested wording: "${a.pitch}"` }) : null,
          status === 'pending' ? (r.canDecide ? el('p', {}, note, ' ', yes, ' ', no, ' ', open) : el('p', { class: 'muted' }, 'Only the owner can approve or reject. ', open)) : el('p', { class: 'muted', text: a.status === 'approved' ? 'Approved' : 'Rejected' + (a.note ? ': ' + a.note : '') })));
      }
    } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not load.'; }
  }

  function showTools() {
    content.dataset.leadsPro = 'off';
    content.replaceChildren(speedCard(), queueCard(), mapsCard(), webCard(), importCard(), reportCard());
  }

  nextTab.addEventListener('click', showNext);
  reviewTab.addEventListener('click', () => { if (isAdmin()) showReviews(); });
  toolsTab.addEventListener('click', () => { if (isAdmin()) showTools(); });
})();
