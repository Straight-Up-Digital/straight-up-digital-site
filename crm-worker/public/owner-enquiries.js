(() => {
  const tabButton = document.querySelector('[data-tab="enquiries"]');
  const identity = document.querySelector('#who');
  const content = document.querySelector('#content');
  if (!tabButton || !identity || !content) return;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  async function renderOwnerEnquiries(notice = '') {
    content.innerHTML = '<div class="card"><p>Loading enquiry assignments…</p></div>';
    try {
      const [data, team] = await Promise.all([api('/enquiries'), api('/users')]);
      const activeReps = (team.users || []).filter(user => user.role === 'consultant' && user.active === 1);
      const rows = data.enquiries || [];
      const html = rows.length ? '<div class="tablewrap"><table><thead><tr><th>Received</th><th>Business and request</th><th>Contact</th><th>Source / status</th><th>Owner triage</th></tr></thead><tbody>' + rows.map(e => {
        const reps = activeReps.map(user => `<option value="${esc(user.id)}" ${e.assigned_user_id === user.id ? 'selected' : ''}>${esc(user.full_name)} (${esc(user.email)})</option>`).join('');
        const currentInactive = e.assigned_user_id && !activeReps.some(user => user.id === e.assigned_user_id)
          ? `<option value="${esc(e.assigned_user_id)}" selected disabled>Previously assigned representative (inactive/unavailable)</option>` : '';
        const tiers = ['unknown', 'tier1', 'tier2', 'tier3'].map(tier => `<option value="${tier}" ${String(e.lead_source_tier || 'unknown') === tier ? 'selected' : ''} ${!e.linked_contact_id && tier !== 'unknown' ? 'disabled' : ''}>${tier === 'unknown' ? 'Not classified' : tier.toUpperCase()}</option>`).join('');
        return `<tr><td>${esc(e.received_at)}</td><td><strong>${esc(e.business_name)}</strong><br>${esc(e.service_interest || e.form_type)}<details><summary>Read enquiry</summary><p>${esc(e.message)}</p><p class="muted">Website: ${esc(e.website_url)}</p></details></td><td>${esc(e.contact_name)}<br>${esc(e.email)}<br>${esc(e.phone)}</td><td>${esc(e.source)}<br>${esc(e.status)}<br><span class="muted">Contact link: ${esc(e.linked_contact_id || 'pending')}</span>${!e.linked_contact_id ? `<p><button type="button" data-owner-enquiry-convert data-id="${esc(e.id)}">Convert to contact</button><span class="error" data-convert-error aria-live="polite"></span></p>` : ''}</td><td><form data-owner-enquiry-assign data-id="${esc(e.id)}"><label>Assigned representative<select name="userId"><option value="" ${!e.assigned_user_id ? 'selected' : ''}>Unassigned</option>${currentInactive}${reps}</select></label><label>Lead-source tier<select name="leadSourceTier">${tiers}</select></label><label>Assignment reason<select name="reason"><option value="">Not specified</option><option value="owner_review">Owner review</option><option value="rep_capacity">Representative capacity</option><option value="specialist_fit">Specialist fit</option><option value="client_request">Client request</option></select></label><p class="muted">Tier is an owner decision; no commission agreement or rate is created by assignment.</p><p class="error" data-enquiry-error aria-live="polite"></p><button type="submit">Save assignment</button></form></td></tr>`;
      }).join('') + '</tbody></table></div>' : '<p class="muted">No website enquiries yet.</p>';
      content.innerHTML = `<section class="card"><h2>Website enquiry triage</h2><p class="banner">Only active consultants can be assigned. Assignment synchronizes the linked contact so the representative can see that lead. The source tier must be selected explicitly; unassigned leads do not become commissionable.</p><p id="enquiryNotice" class="success" aria-live="polite">${esc(notice)}</p>${html}</section>`;
    } catch (error) {
      content.innerHTML = `<div class="card error">${esc(error?.message || 'Could not load website enquiries.')}</div>`;
    }
  }

  tabButton.addEventListener('click', () => {
    if (identity.textContent.split('·').at(-1)?.trim() === 'owner') renderOwnerEnquiries();
  });
  document.addEventListener('click', async event => {
    const button = event.target instanceof Element ? event.target.closest('[data-owner-enquiry-convert]') : null;
    if (!(button instanceof HTMLButtonElement) || identity.textContent.split('·').at(-1)?.trim() !== 'owner') return;
    button.disabled = true;
    const error = button.parentElement?.querySelector('[data-convert-error]');
    if (error) error.textContent = '';
    try {
      await api('/admin/enquiries/' + encodeURIComponent(button.dataset.id) + '/convert', { method: 'POST', body: '{}' });
      await renderOwnerEnquiries('Enquiry converted to a secure CRM contact. Assign it to an active representative when ready.');
    } catch (caught) {
      if (error) error.textContent = caught instanceof Error ? caught.message : 'Enquiry conversion failed.';
      button.disabled = false;
    }
  });
  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-owner-enquiry-assign]')) return;
    event.preventDefault();
    if (identity.textContent.split('·').at(-1)?.trim() !== 'owner') return;
    const error = form.querySelector('[data-enquiry-error]');
    const submit = form.querySelector('button[type="submit"]');
    error.textContent = '';
    submit.disabled = true;
    try {
      const result = await api('/admin/enquiries/' + encodeURIComponent(form.dataset.id) + '/assign', {
        method: 'POST', body: JSON.stringify({ userId: form.elements.userId.value, leadSourceTier: form.elements.leadSourceTier.value, reason: form.elements.reason.value }),
      });
      const message = result.assignedUserId ? 'Enquiry assigned; lead source tier saved.' : 'Enquiry unassigned; no representative commission applies.';
      await renderOwnerEnquiries(message);
    } catch (error) {
      error.textContent = error?.message || 'Assignment could not be saved.';
      submit.disabled = false;
    }
  });
})();
