(() => {
  // Billing add-ons: package quick-fill for quotes and invoices, printable quote and client progress report,
  // and an owner month summary. Reads the same owner-only finance API as the Billing tab.
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  if (!content || !identity || typeof window.api !== 'function') return;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = cents => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(cents || 0) / 100);
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  const PACKAGES = [
    ['One-Page Starter', 1500, 'One focused mobile page, a call or WhatsApp button, a contact form and one round of changes'],
    ['Five-Page Business', 3500, 'Five-page business website'],
    ['Restaurant and Cafe', 3950, 'Restaurant and cafe website'],
    ['Guest House and Stay', 4500, 'Guest house and stay website'],
    ['Bookings and Appointments', 5500, 'Website with bookings and appointments'],
    ['Small Online Shop', 7500, 'Small online shop'],
  ];
  const PLANS = [['Starter Brand email hosting (annual)', 1290], ['Business Pro email hosting (annual)', 2490], ['Team Unlimited email hosting (annual)', 4490], ['Starter Brand email hosting (monthly)', 129], ['Business Pro email hosting (monthly)', 249], ['Team Unlimited email hosting (monthly)', 449]];
  const presetOptions = (invoice) => {
    const rows = [];
    for (const [name, price, scope] of PACKAGES) {
      rows.push([`${name}, full price`, `${name}: ${scope}`, price]);
      if (invoice) {
        rows.push([`${name}, 50% to start`, `${name}: 50% to start the project`, price / 2]);
        rows.push([`${name}, 50% at launch`, `${name}: remaining 50% at launch`, price / 2]);
      }
    }
    for (const [name, price] of PLANS) rows.push([name, name, price]);
    return rows;
  };
  function addPresets() {
    for (const type of ['quote', 'invoice']) {
      const form = content.querySelector(`form[data-finance-form="${type}"]`);
      if (!form || form.dataset.presets === 'on') continue;
      form.dataset.presets = 'on';
      const rows = presetOptions(type === 'invoice');
      const label = document.createElement('label');
      label.innerHTML = `Package or plan (fills description and amount)<select data-preset><option value="">Custom</option>${rows.map((r, i) => `<option value="${i}">${esc(r[0])} - ${money(r[2] * 100)}</option>`).join('')}</select>`;
      const desc = form.elements.description?.closest('label');
      desc ? desc.before(label) : form.prepend(label);
      label.querySelector('select').addEventListener('change', e => {
        const row = rows[Number(e.target.value)];
        if (!row) return;
        form.elements.description.value = row[1];
        form.elements.amount.value = (Math.round(row[2] * 100) / 100).toFixed(2);
      });
    }
  }

  const win = html => {
    const w = window.open('', '_blank');
    if (!w) return false;
    w.opener = null;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    w.document.replaceChild(w.document.importNode(doc.documentElement, true), w.document.documentElement);
    return true;
  };
  const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
    <style>*{box-sizing:border-box}body{font:15px/1.5 Arial,sans-serif;color:#172018;margin:0;padding:40px}main{max-width:780px;margin:auto}.top{height:8px;background:#a8ff65;margin:-40px -40px 28px}h1{margin:0 0 4px;font-size:22px}h2{font-size:16px;margin:22px 0 6px}.muted{color:#637067;font-size:13px}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{border-bottom:1px solid #d9e0da;padding:8px;text-align:left;vertical-align:top}.right{text-align:right}button{margin-top:24px;padding:10px 16px}@media print{button{display:none}body{padding:0}.top{margin:0 0 24px}}</style></head>
    <body><main><div class="top"></div><h1>Straight Up Digital</h1><div class="muted">St. John Ritchie trading as Straight Up Digital, South Africa<br>straightupdigital@zohomail.com | 062 065 3503</div>${body}<button type="button" onclick="window.print()">Print / save as PDF</button></main></body></html>`;

  const monthKey = d => String(d || '').slice(0, 7);
  const thisMonth = () => new Date().toISOString().slice(0, 7);

  async function renderTools() {
    if (content.querySelector('[data-billing-extras]')) return;
    const holder = document.createElement('section');
    holder.className = 'card'; holder.dataset.billingExtras = 'on';
    holder.innerHTML = '<h2>Documents and monthly reports</h2><p class="muted">Loading...</p>';
    content.append(holder);
    let finance, contacts;
    try { [finance, contacts] = await Promise.all([window.api('/admin/finance'), window.crmListAllContacts()]); }
    catch (e) { holder.innerHTML = `<h2>Documents and monthly reports</h2><p class="error">${esc(e instanceof Error ? e.message : 'Could not load.')}</p>`; return; }
    const quotes = finance.quotes || [], projects = finance.projects || [], byId = Object.fromEntries(contacts.map(c => [c.id, c]));
    const clients = [...new Set([...projects.map(p => p.contact_id), ...(finance.invoices || []).map(i => i.contact_id), ...(finance.recurring || []).map(r => r.contact_id)])].filter(id => byId[id]);
    holder.innerHTML = `<h2>Documents and monthly reports</h2>
      <h3>Print a quote</h3>
      ${quotes.length ? `<div class="actions"><select data-quote-pick>${quotes.map(q => `<option value="${esc(q.id)}">${esc(q.quote_number)} - ${esc(q.business_name)} - ${money(q.amount_cents)}</option>`).join('')}</select><button type="button" data-quote-print>Open printable quote</button></div>` : '<p class="muted">No quotes yet.</p>'}
      <h3>Client progress report</h3><p class="muted">One client, one month. Shows project status, what was paid and what is coming up. No commission information.</p>
      ${clients.length ? `<div class="actions"><select data-report-client>${clients.map(id => `<option value="${esc(id)}">${esc(byId[id].business_name)}</option>`).join('')}</select><input type="month" data-report-month value="${thisMonth()}"><button type="button" data-report-open>Open printable report</button></div>` : '<p class="muted">Clients with a project, invoice or recurring item show up here.</p>'}
      <h3>Month summary (owner only)</h3><div class="actions"><input type="month" data-sum-month value="${thisMonth()}"><button type="button" data-sum-open>Show summary</button></div><div data-sum-out></div>
      <p class="error" data-extras-error aria-live="polite"></p>`;
    const err = holder.querySelector('[data-extras-error]');
    holder.querySelector('[data-quote-print]')?.addEventListener('click', () => {
      const q = quotes.find(x => x.id === holder.querySelector('[data-quote-pick]').value), c = q && byId[q.contact_id];
      if (!q || !c) { err.textContent = 'Quote or client details are unavailable.'; return; }
      const to = [c.business_name, personName(c), c.email, c.phone].filter(Boolean).map(v => `<div>${esc(v)}</div>`).join('');
      const html = shell(`Quote ${q.quote_number}`, `<h2>Quote ${esc(q.quote_number)}</h2><div class="muted">Date: ${esc(String(q.created_at || '').slice(0, 10))}${q.due_at ? ' | Valid until: ' + esc(q.due_at) : ''}</div>
        <h2>Prepared for</h2>${to}<table><thead><tr><th>Description</th><th class="right">Amount (ZAR)</th></tr></thead><tbody><tr><td>${esc(q.description || 'Professional services')}</td><td class="right">${money(q.amount_cents)}</td></tr></tbody></table>
        <p class="muted">Standard terms: 50% to start and 50% at launch. No VAT is shown; this is not a tax invoice. Prices are for the scope described above.</p>`);
      if (!win(html)) err.textContent = 'The window was blocked. Allow pop-ups for this CRM and try again.';
    });
    holder.querySelector('[data-report-open]')?.addEventListener('click', () => {
      const id = holder.querySelector('[data-report-client]').value, m = holder.querySelector('[data-report-month]').value, c = byId[id];
      const project = projects.find(p => p.contact_id === id) || {};
      const pays = (finance.payments || []).filter(p => p.contact_id === id && monthKey(p.paid_on) === m && p.payment_status === 'cleared');
      const upcoming = (finance.recurring || []).filter(r => r.contact_id === id && r.active === 1);
      const html = shell(`Progress report ${c.business_name} ${m}`, `<h2>Monthly progress report: ${esc(c.business_name)}</h2><div class="muted">Month: ${esc(m)}</div>
        <h2>Project</h2><table><tbody><tr><th>Status</th><td>${esc(String(project.status || 'No project recorded').replace(/_/g, ' '))}</td></tr><tr><th>Domain</th><td>${esc(project.domain || '')}</td></tr>
        <tr><th>Next milestone</th><td>${esc(project.next_milestone || '')} ${esc(project.next_milestone_on || '')}</td></tr><tr><th>Target go-live</th><td>${esc(project.go_live_on || '')}</td></tr></tbody></table>
        <h2>Payments received this month</h2>${pays.length ? `<table><tbody>${pays.map(p => `<tr><td>${esc(p.paid_on)}</td><td class="right">${money(p.amount_cents)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None this month.</p>'}
        <h2>Coming up</h2>${upcoming.length ? `<table><tbody>${upcoming.map(r => `<tr><td>${esc(r.description || r.item_type)}</td><td>${esc(r.next_due_on)}</td><td class="right">${money(r.amount_cents)} ${esc(r.frequency)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing scheduled.</p>'}
        <p class="muted">Questions? Reply to this report or WhatsApp 062 065 3503.</p>`);
      if (!win(html)) err.textContent = 'The window was blocked. Allow pop-ups for this CRM and try again.';
    });
    holder.querySelector('[data-sum-open]')?.addEventListener('click', () => {
      if (!isOwner()) return;
      const m = holder.querySelector('[data-sum-month]').value;
      const inM = rows => (rows || []).filter(r => monthKey(r.created_at || r.issued_on || r.paid_on) === m);
      const q = quotes.filter(x => monthKey(x.created_at) === m);
      const inv = (finance.invoices || []).filter(x => monthKey(x.issued_on) === m);
      const paid = (finance.payments || []).filter(p => monthKey(p.paid_on) === m && p.payment_status === 'cleared');
      const unver = (finance.payments || []).filter(p => monthKey(p.paid_on) === m && p.payment_status === 'unverified');
      const outstanding = (finance.invoices || []).filter(i => i.status !== 'void' && i.status !== 'paid').reduce((a, i) => a + Math.max(0, Number(i.amount_cents || 0) - Number(i.recorded_amount_cents || 0)), 0);
      const mrr = (finance.recurring || []).filter(r => r.active === 1).reduce((a, r) => a + (r.frequency === 'annual' ? Math.round(Number(r.amount_cents || 0) / 12) : Number(r.amount_cents || 0)), 0);
      const sum = rows => rows.reduce((a, r) => a + Number(r.amount_cents || 0), 0);
      holder.querySelector('[data-sum-out]').innerHTML = `<div class="tablewrap"><table><tbody>
        <tr><td>Quotes created</td><td class="right">${q.length} (${money(sum(q))})</td></tr>
        <tr><td>Quotes accepted</td><td class="right">${q.filter(x => x.status === 'accepted').length}</td></tr>
        <tr><td>Invoices issued</td><td class="right">${inv.length} (${money(sum(inv))})</td></tr>
        <tr><td>Payments cleared</td><td class="right">${paid.length} (${money(sum(paid))})</td></tr>
        <tr><td>Payments recorded but not yet confirmed</td><td class="right">${unver.length} (${money(sum(unver))})</td></tr>
        <tr><td>Outstanding on open invoices (all time)</td><td class="right">${money(outstanding)}</td></tr>
        <tr><td>Monthly recurring revenue (active items)</td><td class="right">${money(mrr)}</td></tr>
        <tr><td>Projects live</td><td class="right">${projects.filter(p => p.status === 'live').length} of ${projects.length}</td></tr></tbody></table></div>`;
    });
  }
  const personName = c => `${c.first_name || ''} ${c.surname || ''}`.trim();
  new MutationObserver(() => { if (!isOwner()) return; addPresets(); if (content.querySelector('form[data-finance-form="project"]') && !content.querySelector('[data-billing-extras]')) renderTools(); }).observe(content, { childList: true, subtree: true });
})();
