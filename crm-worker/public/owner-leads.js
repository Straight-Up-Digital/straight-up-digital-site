(() => {
  const identity = document.querySelector('#who');
  const content = document.querySelector('#content');
  const tabButton = document.querySelector('[data-tab="leads"]');
  if (!identity || !content || !tabButton) return;
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  let representatives = [];
  const pendingPages = [];

  function addAssignmentCells(contacts, rows) {
    const table = content.querySelector('table');
    const head = table?.querySelector('thead tr');
    if (head && !head.querySelector('[data-owner-assignment-header]')) {
      const th = document.createElement('th');
      th.dataset.ownerAssignmentHeader = 'true';
      th.textContent = 'Owner assignment';
      head.append(th);
    }
    contacts.forEach((contact, index) => {
      const row = rows[index];
      if (!row || row.dataset.ownerAssignmentReady === 'true') return;
      const td = document.createElement('td');
      const repOptions = representatives.map(rep => `<option value="${esc(rep.id)}" ${contact.assigned_user_id === rep.id ? 'selected' : ''}>${esc(rep.full_name)}${rep.active === 1 ? '' : ' (inactive)'}</option>`).join('');
      const allowedTiers = contact.source === 'website_inbound' ? ['tier3'] : ['unknown', 'tier1', 'tier2'];
      const tiers = allowedTiers.map(tier =>
        `<option value="${tier}" ${String(contact.lead_source_tier || 'unknown') === tier ? 'selected' : ''}>${tier === 'unknown' ? 'Unclassified' : tier.toUpperCase()}</option>`).join('');
      const currentRep = contact.assigned_user_id && !representatives.some(rep => rep.id === contact.assigned_user_id)
        ? `<option value="${esc(contact.assigned_user_id)}" selected disabled>Unavailable representative</option>` : '';
      td.innerHTML = `<form data-owner-contact-assign data-id="${esc(contact.id)}">
        <label>Representative<select name="userId"><option value="">Unassigned</option>${currentRep}${repOptions}</select></label>
        <p class="muted">Lead tier: ${({tier1:'Tier 1 (added by you or a rep)',tier2:'Tier 2 (Google Maps sweep)',tier3:'Tier 3 (website enquiry)'})[contact.lead_source_tier] || 'Not set'}</p>
        <label>Reason<select name="reason"><option value="">Not specified</option><option value="owner_review">Owner review</option><option value="rep_capacity">Representative capacity</option><option value="specialist_fit">Specialist fit</option><option value="client_request">Client request</option></select></label>
        <p class="error" data-owner-lead-error aria-live="polite"></p><button type="submit">Save assignment</button>
      </form>`;
      row.append(td);
      row.dataset.ownerAssignmentReady = 'true';
    });
  }

  async function enhanceLeads() {
    if (!isOwner() || content.dataset.ownerLeadsEnhanced === 'true'
        || content.querySelector('h2')?.textContent !== 'Leads and contacts') return;
    const root = content;
    const [data, team] = await Promise.all([Promise.resolve(window.crmContactPage), api('/users')]);
    if (root !== content || root.querySelector('h2')?.textContent !== 'Leads and contacts') return;
    if (!data || !Array.isArray(data.contacts)) throw new Error('Current contact page is unavailable.');
    const contacts = data.contacts;
    representatives = (team.users || []).filter(user => user.role === 'consultant' && user.active === 1);
    const card = content.querySelector('.card');
    if (!card) return;

    const createCard = document.createElement('section');
    createCard.className = 'card';
    createCard.innerHTML = `<h2>Add a lead</h2><p class="muted">Contact details are encrypted before storage. Creating a lead does not record marketing consent or assign commission terms.</p>
      <form data-owner-contact-create>
        <div class="grid">
          <label>Business name<input name="businessName" maxlength="120" required></label>
          <label>First name<input name="firstName" maxlength="120"></label>
          <label>Surname<input name="surname" maxlength="120"></label>
          <label>Work email<input name="email" type="email" maxlength="254"></label>
          <label>Phone<input name="phone" type="tel" maxlength="40"></label>
          <label>Town<input name="town" maxlength="120"></label>
          <label>Website<input name="websiteUrl" type="url" maxlength="300"></label>
          <label>Sector<input name="sector" maxlength="120"></label>
        </div>
        <label>Notes<textarea name="notes" maxlength="5000"></textarea></label>
        <p class="error" data-owner-lead-error aria-live="polite"></p>
        <button type="submit">Save encrypted lead</button>
      </form>`;
    card.before(createCard);

    const table = card.querySelector('table');
    const rows = [...(table?.querySelectorAll('tbody tr') || [])];
    addAssignmentCells(contacts, rows);
    content.dataset.ownerLeadsEnhanced = 'true';
    while (pendingPages.length) {
      const page = pendingPages.shift();
      const pageRows = [...(table?.querySelectorAll('tbody tr') || [])].slice(-page.length);
      addAssignmentCells(page, pageRows);
    }
  }

  document.addEventListener('crm:contacts-appended', event => {
    const contacts = event.detail?.contacts;
    if (!isOwner() || !Array.isArray(contacts) || contacts.length === 0) return;
    if (content.dataset.ownerLeadsEnhanced !== 'true') {
      pendingPages.push(contacts);
      return;
    }
    const table = content.querySelector('table');
    const rows = [...(table?.querySelectorAll('tbody tr') || [])].slice(-contacts.length);
    addAssignmentCells(contacts, rows);
  });

  const observer = new MutationObserver(() => {
    enhanceLeads().catch(error => {
      const card = content.querySelector('.card');
      if (!isOwner() || !card || content.dataset.ownerLeadsEnhanced === 'true') return;
      const message = document.createElement('p');
      message.className = 'error';
      message.textContent = error instanceof Error ? error.message : 'Owner lead controls could not be loaded.';
      card.prepend(message);
    });
  });
  observer.observe(content, { childList: true, subtree: true });
  tabButton.addEventListener('click', () => {
    delete content.dataset.ownerLeadsEnhanced;
    pendingPages.length = 0;
  });

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-owner-contact-create], [data-owner-contact-assign]')) return;
    if (!isOwner()) return;
    event.preventDefault();
    const error = form.querySelector('[data-owner-lead-error]');
    const submit = form.querySelector('button[type="submit"]');
    error.textContent = '';
    submit.disabled = true;
    const value = name => form.elements[name]?.value ?? '';
    try {
      if (form.matches('[data-owner-contact-create]')) {
        await api('/contacts', { method: 'POST', body: JSON.stringify({
          businessName: value('businessName'), firstName: value('firstName'), surname: value('surname'),
          email: value('email'), phone: value('phone'), town: value('town'), websiteUrl: value('websiteUrl'),
          sector: value('sector'), notes: value('notes'),
        }) });
      } else {
        await api('/admin/contacts/' + encodeURIComponent(form.dataset.id) + '/assign', {
          method: 'POST', body: JSON.stringify({ userId: value('userId'), reason: value('reason') }),
        });
      }
      content.dataset.ownerLeadsEnhanced = '';
      tabButton.click();
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'Lead could not be saved.';
      submit.disabled = false;
    }
  });
})();
