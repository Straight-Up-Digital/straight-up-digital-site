(() => {
  // Owner/admin: search Google Maps by town and business type, then add the ones you want as leads.
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  const nav = document.querySelector('nav.nav');
  if (!content || !identity || !nav || typeof window.api !== 'function') return;
  const button = document.createElement('button');
  button.dataset.tab = 'sweeps'; button.className = 'hidden'; button.textContent = 'Sweeps';
  nav.append(button);
  const role = () => identity.textContent.split('·').at(-1)?.trim();
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); } n.append(...kids.filter(Boolean)); return n; };
  const digits = v => { let d = String(v || '').replace(/\D/gu, ''); if (d.startsWith('27')) d = '0' + d.slice(2); return d; };
  const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/gu, '');

  async function show() {
    content.dataset.leadsPro = 'off';
    const status = el('p', { class: 'muted', 'aria-live': 'polite' });
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' });
    const town = el('input', { maxlength: '80', placeholder: 'e.g. Port Alfred', required: '' });
    const niche = el('input', { maxlength: '80', placeholder: 'e.g. plumber, guest house, restaurant', required: '' });
    const run = el('button', { type: 'submit', text: 'Search Google Maps' });
    const form = el('form', {}, el('div', { class: 'grid' }, el('label', { text: 'Town' }), el('label', { text: 'Business type' })), run);
    form.querySelectorAll('label')[0].append(town); form.querySelectorAll('label')[1].append(niche);
    const results = el('div', {});
    content.replaceChildren(el('section', { class: 'card' }, el('h2', { text: 'Sweeps' }),
      el('p', { class: 'muted', text: 'One search costs one SerpApi credit and finds up to 20 businesses. Repeat searches within 30 days are free. Nothing is added to your leads until you tick it and press Add.' }), status, form, msg), results);
    const refresh = async () => {
      try { const s = await window.api('/admin/sweeps/status'); status.textContent = s.configured ? `Searches used today: ${s.usedToday} of ${s.cap}.` : 'Sweeps are not switched on yet: the SerpApi key has not been added.'; }
      catch { status.textContent = 'Could not load sweep status.'; }
    };
    await refresh();

    form.addEventListener('submit', async ev => {
      ev.preventDefault(); run.disabled = true; msg.className = 'muted'; msg.textContent = 'Searching...'; results.replaceChildren();
      try {
        const r = await window.api('/admin/sweeps', { method: 'POST', body: JSON.stringify({ town: town.value, niche: niche.value }) });
        msg.textContent = r.cached ? `Showing a saved search from ${String(r.searchedAt).slice(0, 10)}. No credit used.` : 'Search done. 1 credit used.';
        await refresh(); await renderCandidates(r.candidates || [], town.value.trim(), niche.value.trim());
      } catch (e) { msg.className = 'error'; msg.textContent = e instanceof Error ? e.message : 'Search failed.'; }
      run.disabled = false;
    });

    async function renderCandidates(list, townName, nicheName) {
      let existing = [];
      try { existing = await window.crmListAllContacts(); } catch { /* ignore */ }
      const phones = new Set(existing.map(c => digits(c.phone)).filter(Boolean));
      const names = new Set(existing.map(c => norm(c.business_name)).filter(Boolean));
      const isOwner = role() === 'owner';
      if (!list.length) { results.replaceChildren(el('section', { class: 'card' }, el('p', { class: 'muted', text: 'No businesses found for that search.' }))); return; }
      const rows = list.map((c, i) => {
        const dup = (digits(c.phone) && phones.has(digits(c.phone))) || names.has(norm(c.name));
        const box = el('input', { type: 'checkbox', 'data-i': String(i) }); if (dup || !isOwner) box.disabled = true; else if (!dup) box.checked = Boolean(c.phone);
        const meta = [c.category, c.address, c.phone, c.website ? 'has website' : 'NO WEBSITE', c.rating ? `${c.rating} stars (${c.reviews || 0})` : ''].filter(Boolean).join(' · ');
        return el('li', {}, el('label', { class: 'inline' }, box, el('strong', { text: ` ${c.name}` }), dup ? el('span', { class: 'muted', text: ' already a lead' }) : null), el('div', { class: 'muted', text: meta }));
      });
      const addMsg = el('p', { class: 'muted', 'aria-live': 'polite' });
      const add = el('button', { type: 'button', text: 'Add ticked as leads' }); if (!isOwner) { add.disabled = true; addMsg.textContent = 'Only the owner can add leads.'; }
      results.replaceChildren(el('section', { class: 'card' }, el('h3', { text: `${list.length} businesses` }), el('p', { class: 'muted', text: 'Businesses with no website are the best targets. Those with a phone number are ticked for you.' }), el('ul', { class: 'audit-list' }, ...rows), add, addMsg));
      add.addEventListener('click', async () => {
        const picks = [...results.querySelectorAll('input[data-i]:checked')].map(b => list[Number(b.dataset.i)]);
        if (!picks.length) { addMsg.textContent = 'Tick at least one business.'; return; }
        add.disabled = true; let added = 0, dups = 0, failed = 0;
        for (const c of picks) {
          addMsg.textContent = `Adding ${added + dups + failed + 1} of ${picks.length}...`;
          const phone = digits(c.phone).length >= 7 ? c.phone : '';
          try {
            await window.api('/contacts', { method: 'POST', body: JSON.stringify({ source: 'sweep', businessName: c.name, phone, town: townName, websiteUrl: c.website, sector: nicheName, location: c.address, notes: `Found by Google Maps sweep: ${nicheName} in ${townName}.${c.website ? '' : ' No website listed.'}` }) });
            added++;
          } catch (e) { if (e instanceof Error && /already exists/iu.test(e.message)) dups++; else failed++; }
        }
        addMsg.textContent = `Added ${added}. Already existed ${dups}. Failed ${failed}.`; add.disabled = false;
      });
    }
  }

  const update = () => button.classList.toggle('hidden', !['owner', 'admin'].includes(role()));
  new MutationObserver(update).observe(identity, { childList: true, characterData: true, subtree: true });
  update();
  button.addEventListener('click', () => { if (['owner', 'admin'].includes(role())) show(); });
})();
