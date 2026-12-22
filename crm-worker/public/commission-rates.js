(() => {
  // Owner screen: pick percent, rand amount or none for each product, and see what the three lead tiers mean.
  const identity = document.querySelector('#who'), content = document.getElementById('content'), nav = document.querySelector('nav.nav');
  if (!identity || !content || !nav || typeof window.api !== 'function') return;
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); } n.append(...kids.filter(Boolean)); return n; };
  const rand = c => 'R' + (Number(c) / 100).toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  const tab = document.createElement('button'); tab.dataset.tab = 'commissionrates'; tab.className = 'hidden'; tab.textContent = 'Commission rates'; nav.append(tab);
  const sync = () => tab.classList.toggle('hidden', !isOwner());
  new MutationObserver(sync).observe(identity, { childList: true, characterData: true, subtree: true }); sync();

  async function show() {
    content.dataset.leadsPro = 'off';
    const intro = el('section', { class: 'card' }, el('h2', { text: 'Commission rates' }),
      el('p', { text: 'For every product, choose what a rep earns when their lead pays: a percentage of the sale, a fixed rand amount, or nothing. Percentages are worked out on what was actually collected, after VAT and any pass-through costs. A rand amount is never more than that either.' }),
      el('p', { class: 'muted', text: 'Products left on "Not set" use the percentage in the rep\'s signed agreement.' }),
      el('h3', { text: 'The three lead tiers' }),
      el('ul', {}, el('li', { text: 'Tier 1: leads you or a rep add yourselves.' }), el('li', { text: 'Tier 2: leads that come from the Google Maps sweeps.' }), el('li', { text: 'Tier 3: enquiries and orders that come in through the website.' })),
      el('p', { class: 'muted', text: 'The tier is set automatically from where the lead came from. Tier 3 pays the share of the normal commission written in the rep\'s agreement, shown there as a plain percentage.' }));
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' }), box = el('div', {});
    content.replaceChildren(intro, msg, box);
    try {
      const r = await window.api('/admin/product-commissions');
      const groups = new Map();
      for (const p of r.products) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); }
      for (const [name, items] of groups) {
        const rows = items.map(p => {
          const mode = el('select', { 'aria-label': `Commission type for ${p.label}` },
            el('option', { value: '', text: 'Not set' }), el('option', { value: 'percent', text: '% of sale' }), el('option', { value: 'rand', text: 'Rand amount (R)' }), el('option', { value: 'none', text: 'None' }));
          const val = el('input', { type: 'number', min: '0', step: '0.01', 'aria-label': `Amount for ${p.label}`, style: 'width:110px' });
          const save = el('button', { type: 'button', text: 'Save' }), note = el('span', { class: 'muted' });
          if (p.rule) { mode.value = p.rule.mode; val.value = p.rule.mode === 'percent' ? p.rule.percent : p.rule.mode === 'rand' ? p.rule.rand : ''; }
          const draw = () => { val.style.display = mode.value === 'percent' || mode.value === 'rand' ? '' : 'none'; val.placeholder = mode.value === 'percent' ? '%' : 'R'; };
          mode.addEventListener('change', draw); draw();
          save.addEventListener('click', async () => {
            save.disabled = true; note.textContent = '';
            try {
              const path = '/admin/product-commissions/' + encodeURIComponent(p.id);
              if (!mode.value) await window.api(path, { method: 'DELETE' });
              else {
                const body = { mode: mode.value };
                if (mode.value === 'percent') body.percent = Number(val.value); if (mode.value === 'rand') body.rand = Number(val.value);
                if ((mode.value === 'percent' || mode.value === 'rand') && (val.value === '' || Number.isNaN(Number(val.value)))) { note.textContent = 'Enter a number first.'; save.disabled = false; return; }
                await window.api(path, { method: 'PUT', body: JSON.stringify(body) });
              }
              note.textContent = 'Saved';
            } catch (e) { note.textContent = e instanceof Error ? e.message : 'Could not save.'; }
            save.disabled = false;
          });
          return el('tr', {}, el('td', { text: p.label }), el('td', { text: rand(p.priceCents) }), el('td', {}, mode, ' ', val), el('td', {}, save, ' ', note));
        });
        box.append(el('section', { class: 'card' }, el('h3', { text: name }), el('div', { class: 'tablewrap' }, el('table', {}, el('thead', {}, el('tr', {}, ...['Product', 'Price', 'Rep earns', ''].map(h => el('th', { text: h })))), el('tbody', {}, ...rows)))));
      }
    } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not load products.'; }
  }
  tab.addEventListener('click', () => { if (isOwner()) show(); });
})();
