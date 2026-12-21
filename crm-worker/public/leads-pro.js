(() => {
  // Leads home, business profiles, activity log, templates and WhatsApp / email drafts.
  // Everything personal is fetched from the encrypted API for the signed-in role only and kept in memory in this tab.
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  const nav = document.querySelector('nav.nav');
  if (!content || !identity || !nav || typeof window.api !== 'function') return;

  const STAGES = [['new', 'New'], ['contacted', 'Contacted'], ['quoted', 'Quoted'], ['accepted', 'Accepted'], ['live', 'Live'], ['lost', 'Lost']];
  const STATUSES = [['new', 'New'], ['contacted', 'Contacted'], ['qualified', 'Qualified'], ['proposal_sent', 'Proposal sent'], ['active_client', 'Active client'], ['not_interested', 'Not interested'], ['do_not_contact', 'Do not contact']];
  const PAGE = 50;
  const role = () => identity.textContent.split('·').at(-1)?.trim() || '';
  const isOwner = () => role() === 'owner';
  const canEditTemplates = () => role() === 'owner' || role() === 'admin';
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const label = (list, key) => (list.find(([k]) => k === key) || [key, key])[1];
  const money = cents => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(cents || 0) / 100);
  const sast = (offsetDays = 0) => {
    const d = new Date(Date.now() + offsetDays * 86400000);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
  const fmtDate = s => (s || '').slice(0, 10);

  const state = { contacts: [], loaded: false, loading: false, nextCursor: null, error: '', f: { q: '', stage: '', status: '', source: '', town: '', has: '', sort: 'updated' }, page: 0, selected: new Set(), view: null, templates: null, team: null, flash: '' };
  const hay = new WeakMap();
  const haystack = c => {
    let h = hay.get(c);
    if (h === undefined) {
      h = [c.business_name, c.first_name, c.surname, c.email, c.town, c.sector, c.location, c.website_url].join(' ').toLowerCase() + ' ' + String(c.phone || '').replace(/\D/g, '');
      hay.set(c, h);
    }
    return h;
  };

  async function loadAll(force = false) {
    if (state.loading) return;
    if (state.loaded && !force) return;
    state.loading = true; state.error = ''; state.contacts = []; state.loaded = false; state.nextCursor = null;
    try {
      let cursor = null, guard = 0;
      do {
        const page = await window.api(cursor ? `/contacts?limit=500&cursor=${encodeURIComponent(cursor)}` : '/contacts?limit=100');
        state.contacts.push(...(page.contacts || []));
        cursor = page.nextCursor || null;
        if (guard++ === 0 && state.view === null) { renderList(); }
        else if (state.view === null && guard % 3 === 0) updateProgress();
      } while (cursor && guard < 400);
      state.loaded = true;
    } catch (e) { state.error = e instanceof Error ? e.message : 'Could not load leads.'; }
    state.loading = false;
    if (state.view === null) renderList();
  }
  const updateProgress = () => { const el = content.querySelector('[data-load-status]'); if (el) el.textContent = `Loaded ${state.contacts.length} so far...`; };

  const hasContactInfo = c => Boolean((c.phone || '').replace(/\D/g, '').length >= 7 || c.email);
  const dnc = c => c.lead_status === 'do_not_contact';
  const locked = c => role() === 'consultant' && c.outreach_cleared === 0;
  const filtered = () => {
    const f = state.f, q = f.q.trim().toLowerCase(), qd = q.replace(/\D/g, '');
    let rows = state.contacts.filter(c => {
      if (f.stage && c.pipeline_stage !== f.stage) return false;
      if (f.status && c.lead_status !== f.status) return false;
      if (f.source && c.source !== f.source) return false;
      if (f.has === 'phone' && !(c.phone || '').replace(/\D/g, '').length) return false;
      if (f.has === 'email' && !c.email) return false;
      if (f.has === 'website' && !c.website_url) return false;
      if (f.has === 'nosite' && c.website_url) return false;
      if (f.has === 'fresh' && !(c.lead_status === 'new' && c.pipeline_stage === 'new')) return false;
      if (f.town && (c.town || '') !== f.town) return false;
      if (f.has === 'due' && !(c.next_follow_up_date && c.next_follow_up_date <= sast() && !['lost', 'live'].includes(c.pipeline_stage) && !dnc(c))) return false;
      if (q) { const h = haystack(c); if (!h.includes(q) && !(qd.length >= 4 && h.includes(qd))) return false; }
      return true;
    });
    const by = {
      updated: (a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')),
      business: (a, b) => String(a.business_name || '').localeCompare(String(b.business_name || ''), 'en', { sensitivity: 'base' }),
      followup: (a, b) => (a.next_follow_up_date || '9999').localeCompare(b.next_follow_up_date || '9999'),
      score: (a, b) => (a.audit_score ?? 999) - (b.audit_score ?? 999),
      newest: (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')),
    };
    return rows.sort(by[f.sort] || by.updated);
  };

  function stats() {
    const today = sast();
    const s = { mrr: 0, mrrClients: 0, total: state.contacts.length, stages: Object.fromEntries(STAGES.map(([k]) => [k, 0])), due: [], ready: [], dnc: 0, noInfo: 0 };
    for (const c of state.contacts) {
      if (s.stages[c.pipeline_stage] !== undefined) s.stages[c.pipeline_stage]++;
      if (c.pipeline_stage === 'live' && Number(c.monthly_fee_cents) > 0) { s.mrr += Number(c.monthly_fee_cents); s.mrrClients++; }
      if (dnc(c)) { s.dnc++; continue; }
      if (!hasContactInfo(c)) s.noInfo++;
      if (c.next_follow_up_date && c.next_follow_up_date <= today && !['lost', 'live'].includes(c.pipeline_stage)) s.due.push(c);
      if (c.pipeline_stage === 'new' && (c.phone || '').replace(/\D/g, '').length >= 7) s.ready.push(c);
    }
    s.due.sort((a, b) => a.next_follow_up_date.localeCompare(b.next_follow_up_date));
    s.ready.sort((a, b) => (a.audit_score ?? 999) - (b.audit_score ?? 999));
    return s;
  }

  const pill = c => `<span class="pill pill-${esc(c.pipeline_stage)}">${esc(label(STAGES, c.pipeline_stage))}</span>${dnc(c) ? ' <span class="pill pill-dnc">Do not contact</span>' : ''}`;
  const personName = c => `${c.first_name || ''} ${c.surname || ''}`.trim();

  // ---------- list view ----------
  function renderList() {
    state.view = null;
    const s = stats(), rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    if (state.page >= pages) state.page = pages - 1;
    const slice = rows.slice(state.page * PAGE, state.page * PAGE + PAGE);
    const sources = [...new Set(state.contacts.map(c => c.source).filter(Boolean))].sort();
    const towns = [...new Set(state.contacts.map(c => (c.town || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en'));
    const f = state.f;
    const opt = (list, cur) => list.map(([k, l]) => `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const stageButtons = STAGES.map(([k, l]) => `<button type="button" class="stage-btn${f.stage === k ? ' on' : ''}" data-stage-filter="${k}"><span>${s.stages[k]}</span>${l}</button>`).join('');
    const dueHtml = s.due.slice(0, 8).map(c => `<li><div><strong>${esc(c.business_name)}</strong><span class="muted">${esc(personName(c))}${c.town ? ' · ' + esc(c.town) : ''}</span></div><div><span class="${c.next_follow_up_date < sast() ? 'error' : 'muted'}">${esc(c.next_follow_up_date)}</span> <button type="button" data-open="${esc(c.id)}">Open</button> <button type="button" class="ghost" data-fu-done="${esc(c.id)}">Done</button> <button type="button" class="ghost" data-fu-snooze="${esc(c.id)}">Snooze 2 days</button></div></li>`).join('');
    const readyHtml = s.ready.slice(0, 8).map(c => `<li><div><strong>${esc(c.business_name)}</strong><span class="muted">${esc(c.town || c.sector || '')}${c.audit_score != null ? ' · score ' + esc(c.audit_score) : ''}</span></div><div><button type="button" data-open="${esc(c.id)}" data-compose="1">Message</button></div></li>`).join('');
    const kpis = `<div class="kpis"><div class="kpi k1"><span>Total leads</span><strong>${s.total}</strong></div><div class="kpi k2"><span>Ready to message</span><strong>${s.ready.length}</strong></div><div class="kpi k3"><span>Follow up due</span><strong>${s.due.length}</strong></div><div class="kpi k4"><span>Quoted or accepted</span><strong>${(s.stages.quoted || 0) + (s.stages.accepted || 0)}</strong></div><div class="kpi k5"><span>Live clients</span><strong>${s.stages.live || 0}</strong></div></div>`;
    const mrrCard = isOwner() ? `<section class="mrr"><span>Monthly recurring income</span><strong>${esc(money(s.mrr))}</strong><em>${s.mrrClients} live client${s.mrrClients === 1 ? '' : 's'} on a monthly fee</em></section>` : '';
    const findPanel = isOwner() ? `<section class="card find-leads"><div class="row-between"><div><h3>Find more leads</h3><p class="muted">Pick towns and a trade, run a Google Maps search, and add the businesses that are not already in here. Searches that were run recently are reused, so they cost nothing twice.</p></div><div class="actions"><button type="button" data-go-tab="sweeps">Plan a Maps search</button><button type="button" data-go-tab="nextactions" class="ghost">Next actions</button></div></div></section>` : '';
    const chipDefs = [['', 'All'], ['website', 'Own website'], ['nosite', 'No website'], ['phone', 'Has phone'], ['email', 'Has email'], ['due', 'Follow-up due'], ['fresh', 'Not contacted yet']];
    const chips = `<div class="chips">${chipDefs.map(([k, l]) => `<button type="button" class="chip-f${f.has === k ? ' on' : ''}" data-chip="${k}">${l}</button>`).join('')}</div>`;
    const bulk = state.selected.size ? `<div class="bulkbar" data-bulkbar>
        <strong>${state.selected.size} selected</strong>
        <select data-bulk-stage><option value="">Set stage...</option>${opt(STAGES, '')}</select>
        <input type="date" data-bulk-follow aria-label="Follow-up date">
        <button type="button" data-bulk-apply>Apply</button>
        ${isOwner() && state.team && state.team.length ? `<select data-bulk-rep aria-label="Representative"><option value="">Assign to...</option>${state.team.map(u => `<option value="${esc(u.id)}">${esc(u.full_name)}</option>`).join('')}</select>
        <select data-bulk-tier aria-label="Lead tier"><option value="tier1">Tier 1</option><option value="tier2">Tier 2</option></select>
        <button type="button" data-bulk-assign>Assign</button>` : ''}
        <button type="button" data-bulk-dnc class="ghost">Mark do not contact</button>
        <button type="button" data-bulk-clear class="ghost">Clear</button>
        <span class="muted" data-bulk-msg aria-live="polite"></span></div>` : '';
    const allChecked = slice.length > 0 && slice.every(c => state.selected.has(c.id));
    const body = slice.map(c => `<tr>
        <td><input type="checkbox" data-select="${esc(c.id)}" aria-label="Select ${esc(c.business_name)}"${state.selected.has(c.id) ? ' checked' : ''}></td>
        <td><a href="#" data-open="${esc(c.id)}"><strong>${esc(c.business_name)}</strong></a><div class="muted">${esc(personName(c))}</div></td>
        <td>${esc(c.town || c.location || '')}<div class="muted">${esc(c.sector || '')}</div></td>
        <td>${esc(c.phone || '')}<div class="muted">${esc(c.email || '')}</div></td>
        <td>${pill(c)}</td>
        <td class="right">${c.audit_score != null ? esc(c.audit_score) : ''}</td>
        <td>${esc(c.next_follow_up_date || '')}</td></tr>`).join('');
    content.innerHTML = `
      ${state.flash ? `<div class="banner" role="status">${esc(state.flash)}</div>` : ''}
      ${kpis}
      ${mrrCard}
      ${findPanel}
      <section class="card"><div class="row-between"><h2>Leads</h2><div class="actions">
        ${isOwner() ? '<button type="button" data-add-toggle>Add a lead</button><button type="button" data-export class="ghost">Export CSV</button><button type="button" data-optout-open class="ghost">Opt-out list</button><button type="button" data-dups-open class="ghost">Duplicates</button><button type="button" data-insights-open class="ghost">By town and sector</button>' : ''}
        <button type="button" data-reload class="ghost">Refresh</button></div></div>
        <p class="muted" data-load-status aria-live="polite">${state.error ? '' : state.loading ? `Loaded ${state.contacts.length} so far...` : `${s.total} leads${s.dnc ? ', ' + s.dnc + ' do not contact' : ''}${s.noInfo ? ', ' + s.noInfo + ' with no phone or email' : ''}`}</p>
        ${state.error ? `<p class="error">${esc(state.error)}</p>` : ''}
        <div class="stages">${stageButtons}</div></section>
      <div class="pair">
        <section class="card"><h3>Follow-ups due (${s.due.length})</h3>${dueHtml ? `<ul class="todo">${dueHtml}</ul>` : '<p class="muted">Nothing due. Set a follow-up date on a lead and it shows up here.</p>'}${s.due.length > 8 ? '<p><button type="button" class="ghost" data-filter-due>See all due</button></p>' : ''}</section>
        <section class="card"><h3>Ready for a first message (${s.ready.length})</h3>${readyHtml ? `<ul class="todo">${readyHtml}</ul>` : '<p class="muted">New leads with a phone number show up here, lowest audit score first.</p>'}</section>
      </div>
      <div data-add-slot></div>
      <section class="card">
        ${chips}
        <div class="filters">
          <label>Search<input type="search" data-q value="${esc(f.q)}" placeholder="Name, business, phone, email, town" autocomplete="off"></label>
          <label>Stage<select data-f="stage"><option value="">All</option>${opt(STAGES, f.stage)}</select></label>
          <label>Status<select data-f="status"><option value="">All</option>${opt(STATUSES, f.status)}</select></label>
          <label>Source<select data-f="source"><option value="">All</option>${sources.map(x => `<option value="${esc(x)}"${x === f.source ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
          <label>Town<select data-f="town"><option value="">All</option>${towns.map(x => `<option value="${esc(x)}"${x === f.town ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
          <label>Has<select data-f="has"><option value="">Anything</option>${opt([['phone', 'Phone'], ['email', 'Email'], ['website', 'Website'], ['nosite', 'No website'], ['due', 'Follow-up due'], ['fresh', 'Not contacted yet']], f.has)}</select></label>
          <label>Sort<select data-f="sort">${opt([['updated', 'Recently updated'], ['newest', 'Newest'], ['business', 'Business A to Z'], ['followup', 'Follow-up date'], ['score', 'Audit score, lowest first']], f.sort)}</select></label>
        </div>
        <p class="muted">${rows.length} match${rows.length === 1 ? '' : 'es'}.</p>
        ${bulk}
        ${rows.length ? `<div class="tablewrap"><table><thead><tr><th><input type="checkbox" data-select-page aria-label="Select this page"${allChecked ? ' checked' : ''}></th><th>Business</th><th>Town</th><th>Contact</th><th>Stage</th><th class="right">Score</th><th>Follow-up</th></tr></thead><tbody>${body}</tbody></table></div>
        <div class="pager"><button type="button" class="ghost" data-page="-1"${state.page === 0 ? ' disabled' : ''}>Previous</button><span class="muted">Page ${state.page + 1} of ${pages}</span><button type="button" class="ghost" data-page="1"${state.page >= pages - 1 ? ' disabled' : ''}>Next</button></div>` : '<p class="muted">No leads match.</p>'}
      </section>`;
    state.flash = '';
    const q = content.querySelector('[data-q]');
    if (q && state.keepFocus) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); state.keepFocus = false; }
  }

  function addForm() {
    const slot = content.querySelector('[data-add-slot]');
    if (!slot || slot.innerHTML) { if (slot) slot.innerHTML = ''; return; }
    slot.innerHTML = `<section class="card"><h3>Add a lead</h3><p class="muted">Details are encrypted before they are stored. Adding a lead does not record marketing consent.</p>
      <form data-add-form><div class="grid">
        <label>Business name<input name="businessName" maxlength="120" required></label><label>First name<input name="firstName" maxlength="120"></label>
        <label>Surname<input name="surname" maxlength="120"></label><label>Phone<input name="phone" maxlength="40"></label>
        <label>Email<input name="email" type="email" maxlength="254"></label><label>Town<input name="town" maxlength="120"></label>
        <label>Sector<input name="sector" maxlength="120"></label><label>Website<input name="websiteUrl" maxlength="300"></label>
        <label>Next follow-up<input name="nextFollowUpDate" type="date"></label></div>
        <label>Notes<textarea name="notes" maxlength="5000"></textarea></label>
        <p class="error" data-add-error aria-live="polite"></p><button type="submit">Save lead</button></form></section>`;
  }

  // ---------- helpers: drafts ----------
  const waNumber = phone => {
    let d = String(phone || '').replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('0')) d = '27' + d.slice(1);
    return d.length >= 9 && d.length <= 15 ? d : '';
  };
  const render = (text, c, finding) => {
    const first = (c.first_name || '').trim().split(/\s+/)[0] || '';
    const cap = first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : '';
    const map = { greeting: cap ? `Hey ${cap}` : 'Hey there', first_name: cap, business: c.business_name || '', finding: finding || '{finding}', town: c.town || '', sender: 'St. John' };
    return String(text || '').replace(/\{([a-z_]{1,30})\}/gu, (m, k) => (k in map ? map[k] : m));
  };

  async function ensureTemplates() {
    if (state.templates) return state.templates;
    try { state.templates = (await window.api('/templates')).templates || []; } catch { state.templates = []; }
    return state.templates;
  }
  async function ensureTeam() {
    if (state.team || !isOwner()) return state.team || [];
    try { state.team = ((await window.api('/users')).users || []).filter(u => u.role === 'consultant' && u.active === 1); } catch { state.team = []; }
    return state.team;
  }

  async function openOptOut(note = '') {
    state.view = 'optout';
    content.innerHTML = '<section class="card"><p class="muted">Loading the opt-out list...</p></section>';
    let data = { total: 0, entries: [] };
    try { data = await window.api('/admin/suppression'); } catch (e) { content.innerHTML = `<section class="card"><p class="error">${esc(e instanceof Error ? e.message : 'Could not load the list.')}</p><p><button type="button" class="ghost" data-optout-back>Back to leads</button></p></section>`; return; }
    const rows = (data.entries || []).slice(0, 200).map(e => `<tr><td>${esc(e.identity_type)}</td><td>${esc(String(e.reason || '').replace(/_/g, ' '))}</td><td>${esc(fmtDate(e.created_at))}</td><td><button type="button" class="ghost" data-optout-del="${esc(e.id)}">Remove</button></td></tr>`).join('');
    content.innerHTML = `<p><button type="button" class="ghost" data-optout-back>Back to leads</button></p>
      <section class="card"><h2>Opt-out list</h2>
        <p class="muted">Anyone on this list cannot be added as a lead and should never be messaged. Only scrambled codes are stored, never the email or number. ${esc(String(data.total))} on the list.</p>
        ${note ? `<div class="banner" role="status">${esc(note)}</div>` : ''}
        <form data-optout-form><label>Emails or phone numbers, one per line<textarea name="list" rows="6" maxlength="100000" placeholder="name@example.co.za&#10;082 123 4567"></textarea></label>
          <label>Reason<select name="reason"><option value="compliance_list">Do-not-contact list</option><option value="opted_out">Asked to stop</option><option value="complaint">Complaint</option><option value="wrong_number">Wrong number</option></select></label>
          <p class="error" data-optout-msg aria-live="polite"></p><button type="submit">Add to list</button></form></section>
      <section class="card"><h3>Recent entries</h3>${rows ? `<div class="tablewrap"><table><thead><tr><th>Type</th><th>Reason</th><th>Added</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">Nothing on the list yet.</p>'}</section>`;
  }

  // ---------- duplicates (read only) and town/sector insights ----------
  const normPhone = v => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-9) : ''; };
  const normName = v => String(v || '').toLowerCase().replace(/\b(pty|ltd|cc|the|and|&)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  function openDuplicates() {
    state.view = 'dups';
    const groups = [];
    for (const [label, keyOf] of [['Same phone number', c => normPhone(c.phone)], ['Same email', c => String(c.email || '').trim().toLowerCase()], ['Same business name and town', c => { const n = normName(c.business_name); return n.length >= 4 ? n + '|' + String(c.town || '').toLowerCase() : ''; }]]) {
      const map = new Map();
      for (const c of state.contacts) { const k = keyOf(c); if (k) { if (!map.has(k)) map.set(k, []); map.get(k).push(c); } }
      for (const list of map.values()) if (list.length > 1) groups.push({ label, list });
    }
    const html = groups.slice(0, 100).map(g => `<section class="card"><h3>${esc(g.label)} (${g.list.length})</h3><ul class="todo">${g.list.map(c => `<li><div><strong>${esc(c.business_name)}</strong><span class="muted">${esc(c.phone || '')} ${esc(c.email || '')} · ${esc(label(STAGES, c.pipeline_stage))}${c.assigned_user_id ? ' · assigned' : ''}</span></div><div><button type="button" data-open="${esc(c.id)}">Open</button>${isOwner() ? ` <button type="button" class="ghost" data-merge-keep="${esc(c.id)}" data-merge-with="${esc(g.list.filter(o => o.id !== c.id).map(o => o.id).join(','))}">Keep this one, merge the rest into it</button>` : ''}</div></li>`).join('')}</ul></section>`).join('');
    content.innerHTML = `<p><button type="button" class="ghost" data-optout-back>Back to leads</button></p>
      <section class="card"><h2>Possible duplicates</h2><p class="muted">${groups.length} group${groups.length === 1 ? '' : 's'} found among ${state.contacts.length} leads. This only lists them. Press 'Keep this one' on the lead you want to keep. Everything from the others (notes, activity, audits, payments, quotes) moves across and the extras are removed. This cannot be undone.</p></section>${html}`;
  }
  function openInsights() {
    state.view = 'insights';
    const tally = keyFn => {
      const m = new Map();
      for (const c of state.contacts) { const k = keyFn(c) || 'Unknown'; if (!m.has(k)) m.set(k, { n: 0, contacted: 0, quoted: 0, won: 0, value: 0 }); const r = m.get(k); r.n++; if (c.pipeline_stage !== 'new') r.contacted++; if (['quoted', 'accepted', 'live'].includes(c.pipeline_stage)) r.quoted++; if (['accepted', 'live'].includes(c.pipeline_stage)) { r.won++; r.value += Number(c.quote_amount_cents || 0); } }
      return [...m.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 40);
    };
    const table = (title, rows) => `<section class="card"><h3>${esc(title)}</h3><div class="tablewrap"><table><thead><tr><th>${esc(title.replace('By ', ''))}</th><th>Leads</th><th>Contacted</th><th>Quoted or won</th><th>Won</th><th>Won value</th></tr></thead><tbody>${rows.map(([k, r]) => `<tr><td>${esc(k)}</td><td>${r.n}</td><td>${r.contacted}</td><td>${r.quoted}</td><td>${r.won}</td><td>${r.value ? esc(money(r.value)) : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
    content.innerHTML = `<p><button type="button" class="ghost" data-optout-back>Back to leads</button></p>${table('By town', tally(c => (c.town || '').trim()))}${table('By sector', tally(c => (c.sector || '').trim()))}`;
  }

  // ---------- profile view ----------
  async function openProfile(id, compose = false) {
    const c = state.contacts.find(x => x.id === id);
    if (!c) { state.flash = 'That lead is no longer in the list. Refresh and try again.'; renderList(); return; }
    state.view = id;
    content.innerHTML = '<section class="card"><p class="muted">Opening profile...</p></section>';
    let activities = [], activityError = '';
    const [, templates, team] = await Promise.all([Promise.resolve(), ensureTemplates(), ensureTeam()]);
    try { activities = (await window.api(`/activities?contactId=${encodeURIComponent(id)}`)).activities || []; } catch (e) { activityError = e instanceof Error ? e.message : 'Could not load activity.'; }
    if (state.view !== id) return;
    const stageOpts = STAGES.map(([k, l]) => `<option value="${k}"${k === c.pipeline_stage ? ' selected' : ''}>${l}</option>`).join('');
    const statusOpts = STATUSES.map(([k, l]) => `<option value="${k}"${k === c.lead_status ? ' selected' : ''}>${l}</option>`).join('');
    const tplOpts = templates.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
    const phoneOk = Boolean(waNumber(c.phone)), mailOk = Boolean(c.email);
    const timeline = activities.length ? activities.map(a => `<li><div><strong>${esc(a.event_type)}</strong> <span class="muted">${esc(a.channel)} · ${esc(a.direction)} · ${esc(fmtDate(a.created_at))}</span></div><div>${esc(a.summary)}</div>${a.outcome ? `<div class="muted">Outcome: ${esc(a.outcome)}</div>` : ''}</li>`).join('') : '<li class="muted">No activity logged yet.</li>';
    const rep = isOwner() ? `<section class="card"><h3>Assignment</h3><form data-assign-form>
        <label>Representative<select name="userId"><option value="">Unassigned</option>${(team || []).map(u => `<option value="${esc(u.id)}"${c.assigned_user_id === u.id ? ' selected' : ''}>${esc(u.full_name)}</option>`).join('')}</select></label>
        <label>Lead tier<select name="leadSourceTier">${(c.source === 'website_inbound' ? ['tier3'] : ['unknown', 'tier1', 'tier2']).map(t => `<option value="${t}"${(c.lead_source_tier || 'unknown') === t ? ' selected' : ''}>${t === 'unknown' ? 'Unclassified' : t.toUpperCase()}</option>`).join('')}</select></label>
        <label>Reason<select name="reason"><option value="owner_review">Owner review</option><option value="rep_capacity">Representative capacity</option><option value="">Not specified</option></select></label>
        <p class="error" data-assign-error aria-live="polite"></p><button type="submit">Save assignment</button></form></section>` : '';
    content.innerHTML = `
      <p><button type="button" class="ghost" data-back>Back to leads</button></p>
      <div class="profile">
        <div>
          <section class="card"><div class="row-between"><div><h2>${esc(c.business_name)}</h2><p class="muted">${esc(personName(c))}${c.town ? ' · ' + esc(c.town) : ''}${c.sector ? ' · ' + esc(c.sector) : ''}</p></div><div>${pill(c)}</div></div>
            <div class="facts">
              <div><span class="muted">Phone</span><br>${c.phone ? esc(c.phone) : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Email</span><br>${c.email ? esc(c.email) : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Website</span><br>${c.website_url ? `<a href="${esc(/^https?:\/\//i.test(c.website_url) ? c.website_url : 'https://' + c.website_url)}" target="_blank" rel="noopener noreferrer">${esc(c.website_url)}</a>` : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Audit score</span><br>${c.audit_score != null ? esc(c.audit_score) + ' / 100' : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Quote</span><br>${c.quote_amount_cents ? esc(money(c.quote_amount_cents)) : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Monthly fee</span><br>${c.monthly_fee_cents ? esc(money(c.monthly_fee_cents)) : '<span class="muted">none</span>'}</div>
              <div><span class="muted">Source</span><br>${esc(c.source || '')}</div>
              <div><span class="muted">Added</span><br>${esc(fmtDate(c.created_at))}</div>
            </div></section>
          <section class="card" id="composer" data-contact-id="${esc(c.id)}"><h3>Message</h3>
            ${dnc(c) ? '<p class="error">This lead is marked do not contact. Messages are switched off.</p>' : ''}
            <div class="grid">
              <label>Template<select data-tpl>${tplOpts || '<option value="">No templates yet</option>'}</select></label>
              <label>What you noticed (fills {finding})<input data-finding maxlength="300" placeholder="e.g. your site loads slowly on phones"></label>
            </div>
            <label>Subject (email)<input data-subject maxlength="200"></label>
            <label>Message<textarea data-msg rows="9" maxlength="2000"></textarea></label>
            <label class="inline"><input type="checkbox" data-optout checked> Add an opt-out line to WhatsApp messages</label>
            <p class="muted" data-draft-note aria-live="polite"></p>
            <div class="actions">
              <a class="btn${phoneOk && !dnc(c) ? '' : ' disabled'}" data-wa target="_blank" rel="noopener noreferrer"${phoneOk && !dnc(c) ? '' : ' aria-disabled="true"'}>Open WhatsApp</a>
              <a class="btn${mailOk && !dnc(c) ? '' : ' disabled'}" data-mail${mailOk && !dnc(c) ? '' : ' aria-disabled="true"'}>Open email</a>
              <button type="button" data-copy class="ghost">Copy message</button>
              <button type="button" data-mark-sent="whatsapp" class="ghost"${dnc(c) ? ' disabled' : ''}>Mark WhatsApp sent</button>
              <button type="button" data-mark-sent="email" class="ghost"${dnc(c) ? ' disabled' : ''}>Mark email sent</button>
            </div>
            <p class="muted">Nothing is sent from here. WhatsApp and your email app open with the message ready; press send there, then mark it sent so it is logged and the lead moves to Contacted with a follow-up in 3 days.</p>
            <p class="error" data-msg-error aria-live="polite"></p>
          </section>
          <section class="card"><h3>Activity</h3>
            ${activityError ? `<p class="error">${esc(activityError)}</p>` : ''}
            <form data-activity-form><div class="grid">
              <label>Type<select name="eventType"><option value="call">Call</option><option value="message">Message</option><option value="email">Email</option><option value="meeting">Meeting</option><option value="note">Note</option></select></label>
              <label>Channel<select name="channel"><option value="phone">Phone</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option><option value="in_person">In person</option><option value="other">Other</option></select></label>
              <label>Direction<select name="direction"><option value="outbound">Outbound</option><option value="inbound">Inbound</option><option value="internal">Internal</option></select></label></div>
              <label>What happened<input name="summary" maxlength="2000" required></label><label>Outcome<input name="outcome" maxlength="1000"></label>
              <p class="error" data-activity-error aria-live="polite"></p><button type="submit">Log activity</button></form>
            <ul class="timeline">${timeline}</ul></section>
        </div>
        <aside>
          <section class="card"><h3>Pipeline</h3><form data-pipe-form>
            <label>Stage<select name="pipeline_stage">${stageOpts}</select></label>
            <label>Status<select name="lead_status">${statusOpts}</select></label>
            <label>Next follow-up<input type="date" name="next_follow_up_date" value="${esc(c.next_follow_up_date || '')}"></label>
            <label>Quote given (R)<input type="number" name="quote_rand" min="0" max="1000000" step="1" inputmode="numeric" value="${c.quote_amount_cents ? Math.round(c.quote_amount_cents / 100) : ''}"></label>
            <p class="error" data-pipe-error aria-live="polite"></p><p class="muted" data-pipe-ok aria-live="polite"></p><button type="submit">Save</button></form>
            <p><button type="button" class="ghost" data-optout-contact="${esc(c.id)}">They asked to stop: opt out permanently</button></p><p class="error" data-optout-error aria-live="polite"></p></section>
          <section class="card"><h3>Contact details</h3><form data-details-form>
            <label>Business name<input name="businessName" maxlength="120" required value="${esc(c.business_name || '')}"></label>
            <label>First name<input name="firstName" maxlength="120" value="${esc(c.first_name || '')}"></label>
            <label>Surname<input name="surname" maxlength="120" value="${esc(c.surname || '')}"></label>
            <label>WhatsApp / phone<input name="phone" type="tel" maxlength="40" value="${esc(c.phone || '')}"></label>
            <label>Email<input name="email" type="email" maxlength="254" value="${esc(c.email || '')}"></label>
            <label>Website<input name="websiteUrl" maxlength="300" value="${esc(c.website_url || '')}"></label>
            <label>Town<input name="town" maxlength="120" value="${esc(c.town || '')}"></label>
            <label>Sector<input name="sector" maxlength="120" value="${esc(c.sector || '')}"></label>
            <details><summary>More details</summary>
            <label>Retainer name<input name="x_retainerName" maxlength="120" value="${esc((c.extra || {}).retainerName || '')}"></label>
            <label>Quote type<input name="x_quoteType" maxlength="60" value="${esc((c.extra || {}).quoteType || '')}" placeholder="e.g. once-off, monthly"></label>
            <label>Categories<input name="x_categories" maxlength="200" value="${esc((c.extra || {}).categories || '')}"></label>
            <label>Google rating (0 to 5)<input name="x_rating" type="number" min="0" max="5" step="0.1" value="${(c.extra || {}).rating ?? ''}"></label>
            <label>Review count<input name="x_reviewCount" type="number" min="0" step="1" value="${(c.extra || {}).reviewCount ?? ''}"></label>
            <label>Found via<input name="x_foundVia" maxlength="120" value="${esc((c.extra || {}).foundVia || '')}" placeholder="e.g. Google Maps, referral"></label>
            <label>Facebook<input name="x_facebook" maxlength="200" value="${esc((c.extra || {}).facebook || '')}"></label>
            <label>Instagram<input name="x_instagram" maxlength="200" value="${esc((c.extra || {}).instagram || '')}"></label>
            <label>LinkedIn<input name="x_linkedin" maxlength="200" value="${esc((c.extra || {}).linkedin || '')}"></label>
            <label>TikTok<input name="x_tiktok" maxlength="200" value="${esc((c.extra || {}).tiktok || '')}"></label>
            <label class="inline"><input type="checkbox" name="x_detailsVerified"${(c.extra || {}).detailsVerified ? ' checked' : ''}> Details checked and correct</label>
            <label class="inline"><input type="checkbox" name="x_outreachAllowed"${(c.extra || {}).outreachAllowed ? ' checked' : ''}> OK to reach out (permission confirmed)</label>
            </details>
            <p class="error" data-details-error aria-live="polite"></p><p class="muted" data-details-ok aria-live="polite"></p><button type="submit">Save details</button></form></section>
          <section class="card"><h3>Notes</h3><form data-notes-form><textarea name="notes" maxlength="5000" rows="7">${esc(c.notes || '')}</textarea>
            <p class="error" data-notes-error aria-live="polite"></p><p class="muted" data-notes-ok aria-live="polite"></p><button type="submit">Save notes</button></form></section>
          ${rep}
        </aside>
      </div>`;
    const tplSel = content.querySelector('[data-tpl]');
    const refreshDraft = (fromTemplate) => {
      const t = templates.find(x => x.id === tplSel.value);
      const msg = content.querySelector('[data-msg]'), subj = content.querySelector('[data-subject]'), finding = content.querySelector('[data-finding]').value.trim();
      if (fromTemplate && t) { msg.dataset.raw = t.body; subj.dataset.raw = t.subject || ''; msg.value = render(t.body, c, finding); subj.value = render(t.subject || '', c, finding); }
      else if (t && msg.dataset.raw) { msg.value = render(msg.dataset.raw, c, finding); subj.value = render(subj.dataset.raw || '', c, finding); }
      updateLinks();
    };
    const updateLinks = () => {
      const msg = content.querySelector('[data-msg]').value, subj = content.querySelector('[data-subject]').value;
      const optout = content.querySelector('[data-optout]').checked;
      const waText = optout && !/\bSTOP\b/.test(msg) ? `${msg}\n\nReply STOP and I'll remove you.` : msg;
      const wa = content.querySelector('[data-wa]'), mail = content.querySelector('[data-mail]');
      const n = waNumber(c.phone);
      if (n && !dnc(c) && !locked(c)) wa.href = `https://wa.me/${n}?text=${encodeURIComponent(waText)}`; else wa.removeAttribute('href');
      if (c.email && !dnc(c) && !locked(c)) mail.href = `mailto:${c.email}?subject=${encodeURIComponent(subj)}&body=${encodeURIComponent(msg)}`; else mail.removeAttribute('href');
      const left = /\{[a-z_]+\}/.test(msg + subj);
      content.querySelector('[data-draft-note]').textContent = locked(c) ? 'Locked: run the audit and wait for the owner to approve it before you contact this lead.' : left ? 'Fill in the highlighted placeholder (for example {finding}) before sending.' : '';
      state.waText = waText;
    };
    tplSel.addEventListener('change', () => refreshDraft(true));
    content.querySelector('[data-finding]').addEventListener('input', () => refreshDraft(false));
    if (c.audit_score != null && !dnc(c)) {
      window.api(`/contacts/${encodeURIComponent(c.id)}/audits`).then(r => {
        const pitch = r && r.audits && r.audits[0] && r.audits[0].summary && r.audits[0].summary.pitch;
        const box = content.querySelector('[data-finding]');
        if (pitch && box && !box.value.trim() && state.view === c.id) { box.value = String(pitch).slice(0, 300); refreshDraft(false); }
      }).catch(() => {});
    }
    content.querySelector('[data-msg]').addEventListener('input', e => { delete e.target.dataset.raw; updateLinks(); });
    content.querySelector('[data-subject]').addEventListener('input', updateLinks);
    content.querySelector('[data-optout]').addEventListener('change', updateLinks);
    if (templates.length) refreshDraft(true);
    if (compose) content.querySelector('#composer')?.scrollIntoView({ block: 'start' });
  }

  // ---------- actions ----------
  const patchContact = (id, body) => window.api(`/contacts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) });
  const applyLocal = (c, body) => { Object.assign(c, body); c.updated_at = new Date().toISOString(); hay.delete(c); };

  async function mapLimit(items, limit, fn) {
    let i = 0, ok = 0, failed = 0, lastError = '';
    const worker = async () => { while (i < items.length) { const item = items[i++]; try { await fn(item); ok++; } catch (e) { failed++; lastError = e instanceof Error ? e.message : 'Failed'; } } };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return { ok, failed, lastError };
  }

  async function bulkApply(kind) {
    const msg = content.querySelector('[data-bulk-msg]');
    const stage = content.querySelector('[data-bulk-stage]').value, follow = content.querySelector('[data-bulk-follow]').value;
    let body;
    if (kind === 'dnc') body = { lead_status: 'do_not_contact' };
    else { body = {}; if (stage) body.pipeline_stage = stage; if (follow) body.next_follow_up_date = follow; if (!Object.keys(body).length) { msg.textContent = 'Choose a stage or a follow-up date first.'; return; } }
    const ids = [...state.selected];
    msg.textContent = `Updating ${ids.length}...`;
    content.querySelectorAll('[data-bulkbar] button').forEach(b => { b.disabled = true; });
    const res = await mapLimit(ids, 4, async id => { await patchContact(id, body); const c = state.contacts.find(x => x.id === id); if (c) applyLocal(c, body); });
    state.selected.clear();
    state.flash = `${res.ok} updated${res.failed ? `, ${res.failed} failed (${res.lastError})` : ''}.`;
    renderList();
  }

  function exportCsv() {
    const rows = filtered();
    const cols = [['business_name', 'Business'], ['first_name', 'First name'], ['surname', 'Surname'], ['phone', 'Phone'], ['email', 'Email'], ['town', 'Town'], ['sector', 'Sector'], ['website_url', 'Website'], ['pipeline_stage', 'Stage'], ['lead_status', 'Status'], ['next_follow_up_date', 'Follow-up'], ['audit_score', 'Audit score']];
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const csv = [cols.map(([, l]) => cell(l)).join(','), ...rows.map(c => cols.map(([k]) => cell(c[k])).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `leads-${sast()}.csv`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return rows.length;
  }

  async function markSent(channel, button) {
    const c = state.contacts.find(x => x.id === state.view);
    if (!c || dnc(c)) return;
    const err = content.querySelector('[data-msg-error]'); err.textContent = '';
    const tpl = state.templates?.find(t => t.id === content.querySelector('[data-tpl]').value);
    button.disabled = true;
    try {
      await window.api(`/contacts/${encodeURIComponent(c.id)}/activities`, { method: 'POST', body: JSON.stringify({ eventType: channel === 'email' ? 'email' : 'message', channel, direction: 'outbound', summary: `Sent ${tpl ? tpl.name : 'message'}`, outcome: '' }) });
      const update = {};
      if (c.pipeline_stage === 'new') update.pipeline_stage = 'contacted';
      if (c.lead_status === 'new') update.lead_status = 'contacted';
      let sends = 1;
      try { sends = ((await window.api(`/activities?contactId=${encodeURIComponent(c.id)}`)).activities || []).filter(a => a.direction === 'outbound' && (a.event_type === 'message' || a.event_type === 'email')).length || 1; } catch { sends = 1; }
      // Follow up 3 days after the first message, 7 days after the second, then stop after the third.
      update.next_follow_up_date = sends <= 1 ? sast(3) : sends === 2 ? sast(7) : '';
      if (Object.keys(update).length) { await patchContact(c.id, update); applyLocal(c, update); }
      state.flash = `Logged. ${c.business_name} is now ${label(STAGES, c.pipeline_stage)}${update.next_follow_up_date ? ', follow-up ' + update.next_follow_up_date : ', no more follow-ups (3 messages sent)'}.`;
      await openProfile(c.id);
      const note = content.querySelector('[data-pipe-ok]'); if (note) note.textContent = state.flash;
      state.flash = '';
    } catch (e) { err.textContent = e instanceof Error ? e.message : 'Could not log that.'; button.disabled = false; }
  }

  // ---------- templates tab ----------
  async function renderTemplates() {
    state.view = 'templates';
    content.innerHTML = '<section class="card"><p class="muted">Loading templates...</p></section>';
    state.templates = null;
    const list = await ensureTemplates();
    const edit = canEditTemplates();
    content.innerHTML = `<section class="card"><h2>Message templates</h2>
      <p class="muted">Placeholders you can use: {greeting}, {first_name}, {business}, {finding}, {town}, {sender}. They are filled in on each lead's profile.</p>
      ${list.map(t => `<form class="tpl" data-tpl-form="${esc(t.id)}"><div class="row-between"><strong>${esc(t.name)}</strong><span class="muted">${esc(t.channel)}${t.is_default ? ' · standard' : ''}</span></div>
        ${edit ? `<label>Name<input name="name" value="${esc(t.name)}" maxlength="80" required></label>` : ''}
        ${t.channel === 'email' ? `<label>Subject<input name="subject" value="${esc(t.subject)}" maxlength="200"${edit ? '' : ' readonly'}></label>` : ''}
        <label>Message<textarea name="body" rows="6" maxlength="2000"${edit ? '' : ' readonly'}>${esc(t.body)}</textarea></label>
        ${edit ? `<p class="error" data-tpl-error aria-live="polite"></p><div class="actions"><button type="submit">Save</button>${t.is_default || !isOwner() ? '' : '<button type="button" class="ghost" data-tpl-delete>Delete</button>'}</div>` : ''}</form>`).join('')}
      </section>
      ${edit ? `<section class="card"><h3>New template</h3><form data-tpl-new><div class="grid"><label>Name<input name="name" maxlength="80" required></label>
        <label>Channel<select name="channel"><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select></label></div>
        <label>Subject (email only)<input name="subject" maxlength="200"></label><label>Message<textarea name="body" rows="6" maxlength="2000" required></textarea></label>
        <p class="error" data-tpl-new-error aria-live="polite"></p><button type="submit">Add template</button></form></section>` : ''}`;
  }

  // ---------- events ----------
  content.addEventListener('click', async ev => {
    const t = ev.target instanceof Element ? ev.target.closest('button,a,[data-open]') : null;
    if (!t || !content.contains(t) || content.dataset.leadsPro !== 'on') return;
    if (t.dataset.open) { ev.preventDefault(); await openProfile(t.dataset.open, t.dataset.compose === '1'); return; }
    if (t.matches('[data-back]')) { renderList(); return; }
    if (t.matches('[data-go-tab]')) { const b = document.querySelector(`[data-tab="${t.dataset.goTab}"]`); if (b) b.click(); return; }
    if (t.matches('[data-chip]')) { state.f.has = t.dataset.chip; state.page = 0; renderList(); return; }
    if (t.matches('[data-stage-filter]')) { state.f.stage = state.f.stage === t.dataset.stageFilter ? '' : t.dataset.stageFilter; state.page = 0; renderList(); return; }
    if (t.matches('[data-reload]')) { state.selected.clear(); loadAll(true); renderList(); return; }
    if (t.matches('[data-filter-due]')) { state.f.has = 'due'; state.f.sort = 'followup'; state.page = 0; renderList(); return; }
    if (t.matches('[data-page]')) { state.page += Number(t.dataset.page); renderList(); window.scrollTo({ top: 0 }); return; }
    if (t.matches('[data-add-toggle]')) { addForm(); return; }
    if (t.matches('[data-export]')) {
      if (t.dataset.confirm !== 'yes') { t.dataset.confirm = 'yes'; t.textContent = `Click again to download ${filtered().length} leads`; setTimeout(() => { if (t.isConnected) { delete t.dataset.confirm; t.textContent = 'Export CSV'; } }, 6000); return; }
      const n = exportCsv(); delete t.dataset.confirm; t.textContent = `Exported ${n}`; return;
    }
    if (t.matches('[data-fu-done],[data-fu-snooze]')) {
      const id = t.dataset.fuDone || t.dataset.fuSnooze, c = state.contacts.find(x => x.id === id);
      if (!c) return;
      const update = { next_follow_up_date: t.dataset.fuDone ? '' : sast(2) };
      t.disabled = true;
      try { await patchContact(id, update); applyLocal(c, update); state.flash = t.dataset.fuDone ? `${c.business_name} marked done.` : `${c.business_name} snoozed to ${update.next_follow_up_date}.`; renderList(); } catch (e) { state.flash = e instanceof Error ? e.message : 'Could not update.'; renderList(); }
      return;
    }
    if (t.matches('[data-optout-contact]')) {
      if (t.dataset.confirm !== 'yes') { t.dataset.confirm = 'yes'; t.textContent = 'Click again to confirm: stop all contact with this person'; return; }
      const c = state.contacts.find(x => x.id === t.dataset.optoutContact);
      try { await window.api(`/contacts/${encodeURIComponent(t.dataset.optoutContact)}/opt-out`, { method: 'POST', body: '{}' }); if (c) applyLocal(c, { lead_status: 'do_not_contact', next_follow_up_date: '' }); state.flash = 'Opted out. They will not be added again.'; state.view = null; renderList(); } catch (e) { const el = content.querySelector('[data-optout-error]'); if (el) el.textContent = e instanceof Error ? e.message : 'Could not opt out.'; }
      return;
    }
    if (t.matches('[data-optout-open]')) { await openOptOut(); return; }
    if (t.matches('[data-dups-open]')) { openDuplicates(); return; }
    if (t.matches('[data-merge-keep]')) {
      const ids = String(t.dataset.mergeWith || '').split(',').filter(Boolean);
      if (!ids.length || !window.confirm(`Merge ${ids.length} other lead${ids.length === 1 ? '' : 's'} into this one? This cannot be undone.`)) return;
      t.disabled = true;
      try { for (const other of ids) await window.api('/admin/contacts/merge', { method: 'POST', body: JSON.stringify({ keepId: t.dataset.mergeKeep, mergeId: other }) }); location.reload(); }
      catch (e) { t.disabled = false; window.alert(e instanceof Error ? e.message : 'Could not merge.'); }
      return;
    }
    if (t.matches('[data-insights-open]')) { openInsights(); return; }
    if (t.matches('[data-optout-back]')) { state.view = null; renderList(); return; }
    if (t.matches('[data-optout-del]')) {
      try { await window.api(`/admin/suppression/${encodeURIComponent(t.dataset.optoutDel)}`, { method: 'DELETE' }); await openOptOut(); } catch (e) { const el = content.querySelector('[data-optout-msg]'); if (el) el.textContent = e instanceof Error ? e.message : 'Could not remove.'; }
      return;
    }
    if (t.matches('[data-bulk-apply]')) { await bulkApply('set'); return; }
    if (t.matches('[data-bulk-assign]')) {
      const rep = content.querySelector('[data-bulk-rep]').value, tier = content.querySelector('[data-bulk-tier]').value, msg = content.querySelector('[data-bulk-msg]');
      if (!rep) { msg.textContent = 'Choose a representative first.'; return; }
      const ids = [...state.selected]; msg.textContent = `Assigning ${ids.length}...`;
      content.querySelectorAll('[data-bulkbar] button').forEach(b => { b.disabled = true; });
      const res = await mapLimit(ids, 4, async id => { const r = await window.api(`/admin/contacts/${encodeURIComponent(id)}/assign`, { method: 'POST', body: JSON.stringify({ userId: rep, leadSourceTier: tier, reason: 'owner_review' }) }); const c = state.contacts.find(x => x.id === id); if (c) applyLocal(c, { assigned_user_id: (r && r.assignedUserId) || rep, lead_source_tier: tier }); });
      state.selected.clear(); state.flash = `${res.ok} assigned${res.failed ? `, ${res.failed} failed (${res.lastError})` : ''}.`; renderList(); return;
    }
    if (t.matches('[data-bulk-dnc]')) {
      if (t.dataset.confirm !== 'yes') { t.dataset.confirm = 'yes'; t.textContent = `Click again to mark ${state.selected.size} do not contact`; return; }
      await bulkApply('dnc'); return;
    }
    if (t.matches('[data-bulk-clear]')) { state.selected.clear(); renderList(); return; }
    if (t.matches('[data-copy]')) { const m = content.querySelector('[data-msg]').value; try { await navigator.clipboard.writeText(m); t.textContent = 'Copied'; } catch { content.querySelector('[data-msg]').select(); t.textContent = 'Press Ctrl+C'; } return; }
    if (t.matches('[data-mark-sent]')) { await markSent(t.dataset.markSent, t); return; }
    if (t.matches('[data-wa],[data-mail]') && t.getAttribute('aria-disabled') === 'true') { ev.preventDefault(); return; }
    if (t.matches('[data-tpl-delete]')) {
      const form = t.closest('form');
      if (t.dataset.confirm !== 'yes') { t.dataset.confirm = 'yes'; t.textContent = 'Click again to delete'; return; }
      try { await window.api(`/templates/${encodeURIComponent(form.dataset.tplForm)}`, { method: 'DELETE' }); await renderTemplates(); } catch (e) { form.querySelector('[data-tpl-error]').textContent = e instanceof Error ? e.message : 'Could not delete.'; }
    }
  });

  content.addEventListener('input', ev => {
    if (content.dataset.leadsPro !== 'on') return;
    const t = ev.target;
    if (t instanceof HTMLInputElement && t.matches('[data-q]')) {
      clearTimeout(state.qTimer);
      state.qTimer = setTimeout(() => { state.f.q = t.value; state.page = 0; state.keepFocus = true; renderList(); }, 180);
    }
  });

  content.addEventListener('change', ev => {
    if (content.dataset.leadsPro !== 'on') return;
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.matches('[data-f]')) { state.f[t.dataset.f] = t.value; state.page = 0; renderList(); return; }
    if (t.matches('[data-select]')) { t.checked ? state.selected.add(t.dataset.select) : state.selected.delete(t.dataset.select); renderList(); return; }
    if (t.matches('[data-select-page]')) {
      const rows = filtered().slice(state.page * PAGE, state.page * PAGE + PAGE);
      rows.forEach(c => (t.checked ? state.selected.add(c.id) : state.selected.delete(c.id))); renderList();
    }
  });

  content.addEventListener('submit', async ev => {
    if (content.dataset.leadsPro !== 'on') return;
    const form = ev.target;
    if (!(form instanceof HTMLFormElement)) return;
    const get = n => form.elements[n]?.value ?? '';
    const submit = form.querySelector('button[type="submit"]');
    const fail = (sel, e, fallback) => { const el = form.querySelector(sel); if (el) el.textContent = e instanceof Error ? e.message : fallback; if (submit) submit.disabled = false; };
    if (form.matches('[data-add-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const body = {}; for (const k of ['businessName', 'firstName', 'surname', 'phone', 'email', 'town', 'sector', 'websiteUrl', 'notes', 'nextFollowUpDate']) if (get(k).trim()) body[k] = get(k).trim();
      try { await window.api('/contacts', { method: 'POST', body: JSON.stringify(body) }); state.flash = 'Lead added.'; await loadAll(true); } catch (e) { fail('[data-add-error]', e, 'Could not add the lead.'); }
    } else if (form.matches('[data-pipe-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const c = state.contacts.find(x => x.id === state.view);
      const body = { pipeline_stage: get('pipeline_stage'), lead_status: get('lead_status'), next_follow_up_date: get('next_follow_up_date'), quote_amount_cents: Math.round(Math.max(0, Number(get('quote_rand')) || 0) * 100) };
      form.querySelector('[data-pipe-error]').textContent = '';
      try { await patchContact(c.id, body); applyLocal(c, body); form.querySelector('[data-pipe-ok]').textContent = 'Saved.'; submit.disabled = false; if (dnc(c)) await openProfile(c.id); } catch (e) { fail('[data-pipe-error]', e, 'Could not save.'); }
    } else if (form.matches('[data-details-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const c = state.contacts.find(x => x.id === state.view);
      const body = {}; for (const k of ['businessName', 'firstName', 'surname', 'phone', 'email', 'websiteUrl', 'town', 'sector']) body[k] = get(k).trim();
      const extra = {};
      for (const k of ['retainerName', 'quoteType', 'categories', 'foundVia', 'facebook', 'instagram', 'linkedin', 'tiktok']) extra[k] = get('x_' + k).trim();
      extra.rating = get('x_rating') === '' ? null : Number(get('x_rating')); extra.reviewCount = get('x_reviewCount') === '' ? null : Number(get('x_reviewCount'));
      extra.detailsVerified = Boolean(form.elements.x_detailsVerified?.checked); extra.outreachAllowed = Boolean(form.elements.x_outreachAllowed?.checked);
      body.extra = extra;
      form.querySelector('[data-details-error]').textContent = ''; form.querySelector('[data-details-ok]').textContent = '';
      try {
        await patchContact(c.id, body);
        const nextExtra = {}; for (const [k, v] of Object.entries(extra)) if (v !== '' && v !== null && v !== false) nextExtra[k] = v;
        applyLocal(c, { business_name: body.businessName, first_name: body.firstName, surname: body.surname, phone: body.phone, email: body.email, website_url: body.websiteUrl, town: body.town, sector: body.sector, extra: nextExtra });
        form.querySelector('[data-details-ok]').textContent = 'Saved.'; submit.disabled = false;
      } catch (e) { fail('[data-details-error]', e, 'Could not save details.'); }
    } else if (form.matches('[data-optout-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const lines = get('list').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      const entries = lines.map(x => x.includes('@') ? { email: x, reason: get('reason') } : { phone: x, reason: get('reason') });
      const msg = form.querySelector('[data-optout-msg]'); msg.textContent = '';
      if (!entries.length) { msg.textContent = 'Paste at least one email or phone number.'; submit.disabled = false; return; }
      try { for (let i = 0; i < entries.length; i += 200) await window.api('/admin/suppression', { method: 'POST', body: JSON.stringify({ entries: entries.slice(i, i + 200) }) }); await openOptOut(`${entries.length} added.`); } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not add.'; submit.disabled = false; }
    } else if (form.matches('[data-notes-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const c = state.contacts.find(x => x.id === state.view);
      try { await patchContact(c.id, { notes: get('notes') }); applyLocal(c, { notes: get('notes') }); form.querySelector('[data-notes-error]').textContent = ''; form.querySelector('[data-notes-ok]').textContent = 'Saved.'; submit.disabled = false; } catch (e) { fail('[data-notes-error]', e, 'Could not save notes.'); }
    } else if (form.matches('[data-activity-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const c = state.contacts.find(x => x.id === state.view);
      try { await window.api(`/contacts/${encodeURIComponent(c.id)}/activities`, { method: 'POST', body: JSON.stringify({ eventType: get('eventType'), channel: get('channel'), direction: get('direction'), summary: get('summary'), outcome: get('outcome') }) }); await openProfile(c.id); } catch (e) { fail('[data-activity-error]', e, 'Could not log that.'); }
    } else if (form.matches('[data-assign-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const c = state.contacts.find(x => x.id === state.view);
      try { const r = await window.api(`/admin/contacts/${encodeURIComponent(c.id)}/assign`, { method: 'POST', body: JSON.stringify({ userId: get('userId'), leadSourceTier: get('leadSourceTier'), reason: get('reason') }) }); applyLocal(c, { assigned_user_id: (r && r.assignedUserId) || get('userId') || null, lead_source_tier: get('leadSourceTier') }); submit.disabled = false; form.querySelector('[data-assign-error]').textContent = 'Saved.'; } catch (e) { fail('[data-assign-error]', e, 'Could not save assignment.'); }
    } else if (form.matches('[data-tpl-form]')) {
      ev.preventDefault(); submit.disabled = true;
      const body = { name: get('name'), body: get('body') }; if (form.elements.subject) body.subject = get('subject');
      try { await window.api(`/templates/${encodeURIComponent(form.dataset.tplForm)}`, { method: 'PATCH', body: JSON.stringify(body) }); form.querySelector('[data-tpl-error]').textContent = 'Saved.'; state.templates = null; submit.disabled = false; } catch (e) { fail('[data-tpl-error]', e, 'Could not save.'); }
    } else if (form.matches('[data-tpl-new]')) {
      ev.preventDefault(); submit.disabled = true;
      try { await window.api('/templates', { method: 'POST', body: JSON.stringify({ name: get('name'), channel: get('channel'), subject: get('subject'), body: get('body') }) }); await renderTemplates(); } catch (e) { fail('[data-tpl-new-error]', e, 'Could not add.'); }
    }
  });

  // ---------- wiring into the tab bar ----------
  const tplButton = document.createElement('button');
  tplButton.dataset.tab = 'templates'; tplButton.textContent = 'Templates'; tplButton.className = 'hidden';
  nav.append(tplButton);
  const syncVisibility = () => tplButton.classList.toggle('hidden', !(role() === 'owner' || role() === 'admin' || role() === 'consultant'));
  new MutationObserver(syncVisibility).observe(identity, { childList: true, characterData: true, subtree: true });
  syncVisibility();
  tplButton.addEventListener('click', () => { content.dataset.leadsPro = 'on'; renderTemplates(); });
  nav.addEventListener('click', ev => {
    const b = ev.target instanceof Element ? ev.target.closest('[data-tab]') : null;
    if (b && b.dataset.tab !== 'leads' && b.dataset.tab !== 'templates') { content.dataset.leadsPro = 'off'; state.view = null; }
  });

  window.renderLeadsPro = async () => {
    content.dataset.leadsPro = 'on';
    state.view = null;
    await ensureTeam();
    renderList();
    await loadAll(false);
    let pending = ''; try { pending = sessionStorage.getItem('sud-open-lead') || ''; sessionStorage.removeItem('sud-open-lead'); } catch { /* ignore */ }
    if (pending && state.contacts.some(x => x.id === pending)) await openProfile(pending);
  };
})();
