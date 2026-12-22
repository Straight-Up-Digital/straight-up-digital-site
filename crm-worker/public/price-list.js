(() => {
  // Price list for the owner and every rep. Prices only, no commission.
  const content = document.getElementById('content'), nav = document.querySelector('nav.nav');
  if (!content || !nav || typeof window.api !== 'function') return;
  const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v); } n.append(...kids.filter(Boolean)); return n; };
  const rand = c => 'R' + (Number(c) / 100).toLocaleString('en-ZA', { maximumFractionDigits: 2 });
  const tab = document.createElement('button'); tab.dataset.tab = 'pricelist'; tab.textContent = 'Price list'; nav.append(tab);
  async function show() {
    content.dataset.leadsPro = 'off';
    const msg = el('p', { class: 'muted', 'aria-live': 'polite' });
    content.replaceChildren(el('section', { class: 'card' }, el('h2', { text: 'Price list' }), el('p', { class: 'muted', text: 'What we charge, as on the website.' })), msg);
    try {
      const r = await window.api('/pricing');
      const groups = new Map();
      for (const p of r.products) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); }
      for (const [name, items] of groups) {
        const details = el('details', {}, el('summary', { text: `${name} (${items.length})` }), el('ul', {}, ...items.map(p => el('li', { text: `${p.label}: ${rand(p.priceCents)}` }))));
        content.append(el('section', { class: 'card' }, details));
      }
    } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not load prices.'; }
  }
  tab.addEventListener('click', () => show());
})();
