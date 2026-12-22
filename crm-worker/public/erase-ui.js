(() => {
  const identity = document.querySelector('#who');
  const content = document.querySelector('#content');
  if (!identity || !content) return;
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  function mount(composer) {
    const id = composer.dataset.contactId;
    if (!id || !isOwner() || content.querySelector('[data-erase-card="' + id + '"]')) return;
    const card = document.createElement('section');
    card.className = 'card';
    card.dataset.eraseCard = id;
    const title = document.createElement('h3'); title.textContent = 'Erase this contact';
    const info = document.createElement('p'); info.className = 'muted';
    info.textContent = 'Removes their details, notes, audits and checks for good (POPIA). Their email and phone go on the do-not-contact list as one-way codes so they are not added again. If you have invoices or payments for them, those stay but with no personal details.';
    const msg = document.createElement('p'); msg.className = 'muted'; msg.setAttribute('aria-live', 'polite');
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'ghost'; btn.textContent = 'Erase contact';
    btn.addEventListener('click', async () => {
      const typed = window.prompt('This cannot be undone. Type DELETE to erase this contact.');
      if (typed !== 'DELETE') { msg.textContent = 'Nothing was erased.'; return; }
      btn.disabled = true;
      try {
        const r = await window.api('/admin/contacts/' + encodeURIComponent(id) + '/erase', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }) });
        msg.textContent = (r.mode === 'deleted' ? 'Contact erased.' : 'Personal details erased. Money records were kept.') + ' Reloading...';
        setTimeout(() => location.reload(), 1200);
      } catch (e) { msg.textContent = e instanceof Error ? e.message : 'Could not erase.'; btn.disabled = false; }
    });
    card.append(title, info, btn, msg);
    content.append(card);
  }
  const scan = () => { const c = content.querySelector('#composer[data-contact-id]'); if (c) mount(c); };
  new MutationObserver(scan).observe(content, { childList: true, subtree: true });
  scan();
})();
