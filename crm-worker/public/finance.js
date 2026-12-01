(() => {
  const button = document.querySelector('[data-tab="billing"]');
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  if (!button || !content || !identity) return;
  let projectByContact = {};
  const escFinance = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = cents => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(cents || 0) / 100);
  const contactOptions = (contacts, selected = '') => '<option value="">Choose a client</option>' + contacts.map(c => `<option value="${escFinance(c.id)}" ${c.id === selected ? 'selected' : ''}>${escFinance(c.business_name || c.id)}</option>`).join('');
  const statusOptions = (current = 'draft') => ['draft', 'sent', 'accepted', 'declined', 'expired'].map(s => `<option value="${s}" ${s === current ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('');
  const setField = (form, name, value) => { if (form.elements[name]) form.elements[name].value = value || ''; };
  const commissionReasonText = reason => ({ verified_agreement_required: 'no active verified agreement for the assigned representative', representative_not_assigned: 'no representative was assigned to this payment', verified_lead_tier_required: 'the lead source tier is not verified', source_tier_mismatch: 'the lead source and tier do not match', invalid_agreement_terms: 'the representative agreement terms are invalid', agreement_not_effective: 'the representative agreement was not effective on the cleared date', no_net_collected_revenue: 'the payment has no net collected revenue after deductions', zero_commission: 'the verified agreement calculates no commission' }[reason] || String(reason || 'no eligible commission'));
  const paymentAction = p => {
    if (p.payment_status === 'unverified') return `<form data-finance-form="payment-clear" data-id="${escFinance(p.id)}"><button type="submit">Confirm funds cleared</button><p class="muted">Only after bank/provider confirmation.</p><p class="error" data-finance-error aria-live="polite"></p></form>`;
    if (p.payment_status === 'cleared' && p.commission_item_type && !p.commission_recorded) return `<form data-finance-form="payment-clear" data-id="${escFinance(p.id)}"><button type="submit">Recheck commission</button><p class="error" data-finance-error aria-live="polite"></p></form>`;
    return p.commission_recorded ? 'Commission posted' : '—';
  };

  async function renderFinance(notice = '') {
    content.innerHTML = '<div class="card"><p>Loading owner finance records…</p></div>';
    try {
      const [finance, contactData] = await Promise.all([api('/admin/finance'), api('/contacts')]);
      const contacts = contactData.contacts || [];
      projectByContact = Object.fromEntries((finance.projects || []).map(p => [p.contact_id, p]));
      const quoteRows = finance.quotes?.length ? '<div class="tablewrap"><table><thead><tr><th>Quote</th><th>Client</th><th>Description</th><th>Amount</th><th>Expiry</th><th>Lifecycle</th></tr></thead><tbody>' + finance.quotes.map(q => `<tr><td>${escFinance(q.quote_number)}</td><td>${escFinance(q.business_name)}</td><td>${escFinance(q.description)}</td><td>${money(q.amount_cents)}</td><td>${escFinance(q.due_at)}</td><td><form data-finance-form="quote-status" data-id="${escFinance(q.id)}"><select name="status">${statusOptions(q.status)}</select><button type="submit">Save</button><p class="error" data-finance-error aria-live="polite"></p></form></td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No quotes yet.</p>';
      const invoiceRows = finance.invoices?.length ? '<div class="tablewrap"><table><thead><tr><th>Invoice</th><th>Client</th><th>Description</th><th>Total</th><th>Recorded</th><th>Cleared</th><th>Due</th><th>Status</th></tr></thead><tbody>' + finance.invoices.map(i => `<tr><td>${escFinance(i.invoice_number)}</td><td>${escFinance(i.business_name)}</td><td>${escFinance(i.description)}</td><td>${money(i.amount_cents)}</td><td>${money(i.recorded_amount_cents)}</td><td>${money(i.cleared_amount_cents)}</td><td>${escFinance(i.due_on)}</td><td>${escFinance(i.status)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No invoices yet.</p>';
      const paymentRows = finance.payments?.length ? '<div class="tablewrap"><table><thead><tr><th>Payment ID</th><th>Invoice</th><th>Amount</th><th>Date recorded</th><th>Method</th><th>Commission category</th><th>Status</th><th>Cleared at</th><th>Action</th></tr></thead><tbody>' + finance.payments.map(p => `<tr><td>${escFinance(p.id)}</td><td>${escFinance(p.invoice_id || 'Unlinked')}</td><td>${money(p.amount_cents)}</td><td>${escFinance(p.paid_on)}</td><td>${escFinance(p.method)}</td><td>${escFinance(p.commission_item_type || 'None')}</td><td>${escFinance(p.payment_status)}</td><td>${escFinance(p.cleared_at || '—')}</td><td>${paymentAction(p)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No payment records yet.</p>';
      const recurringRows = finance.recurring?.length ? '<div class="tablewrap"><table><thead><tr><th>Client</th><th>Item</th><th>Amount</th><th>Frequency</th><th>Next due</th><th>Action</th></tr></thead><tbody>' + finance.recurring.map(r => `<tr><td>${escFinance(contacts.find(c => c.id === r.contact_id)?.business_name || r.contact_id)}</td><td>${escFinance(r.description || r.item_type)}</td><td>${money(r.amount_cents)}</td><td>${escFinance(r.frequency)}</td><td>${escFinance(r.next_due_on || '—')}</td><td>${r.active ? `<form data-finance-form="recurring-paid" data-id="${escFinance(r.id)}"><input type="date" name="paidOn" value="${new Date().toISOString().slice(0, 10)}" required><button type="submit">Log paid / advance due date</button><p class="muted">Tracking only; this does not verify or process a payment.</p><p class="error" data-finance-error aria-live="polite"></p></form>` : 'Inactive'}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No recurring items yet.</p>';
      const projectRows = finance.projects?.length ? '<div class="tablewrap"><table><thead><tr><th>Client</th><th>Status</th><th>Domain</th><th>Next milestone</th><th>Target date</th></tr></thead><tbody>' + finance.projects.map(p => `<tr><td>${escFinance(p.business_name)}</td><td>${escFinance(p.status)}</td><td>${escFinance(p.domain)}</td><td>${escFinance(p.next_milestone)}</td><td>${escFinance(p.next_milestone_on)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No projects yet.</p>';
      const invoiceOptions = '<option value="">No invoice link</option>' + (finance.invoices || []).filter(i => i.status !== 'void').map(i => `<option value="${escFinance(i.id)}">${escFinance(i.invoice_number)} — ${escFinance(i.business_name)} — ${money(i.amount_cents)}</option>`).join('');
      const quoteOptions = '<option value="">No quote link</option>' + (finance.quotes || []).map(q => `<option value="${escFinance(q.id)}">${escFinance(q.quote_number)} — ${escFinance(q.business_name)}</option>`).join('');
      content.innerHTML = `<div class="card"><h2>Owner billing and projects</h2><p class="banner">Owner-only workspace. Money fields are entered in rand; the API stores integer cents. Recorded payments stay <strong>unverified</strong> until the owner confirms cleared funds against bank/provider evidence. This CRM does not process payments. Commission is calculated only from the payment's recorded category, attributed representative, source tier, net collected amount and that representative's active verified agreement.</p><p id="financeNotice" class="success" aria-live="polite">${escFinance(notice)}</p></div>
        <section class="card"><h2>Create quote</h2><form data-finance-form="quote"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Description<input name="description" maxlength="2000" required></label><label>Amount (R)<input name="amount" type="number" min="0" step="0.01" required></label><label>Expiry date (optional)<input name="dueAt" type="date"></label><p class="muted">New quotes start as draft. Use the lifecycle control in the quote table to set sent, accepted, declined or expired.</p><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Save draft quote</button></form></section>
        <section class="card"><h2>Quote lifecycle</h2>${quoteRows}</section>
        <section class="card"><h2>Create invoice</h2><form data-finance-form="invoice"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Link quote (optional)<select name="quoteId">${quoteOptions}</select></label><label>Description<input name="description" maxlength="2000" required></label><label>Amount (R)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Due date<input name="dueOn" type="date" required></label><p class="muted">Invoice PDFs and delivery are not enabled in this cloud slice; this records an issued invoice only.</p><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Create invoice record</button></form></section>
        <section class="card"><h2>Invoice register</h2>${invoiceRows}</section>
        <section class="card"><h2>Record a payment note</h2><p class="banner">This only records a payment note. It remains unverified until the owner separately confirms cleared funds. VAT and pass-through fields are deductions from the payment for net-commission calculations; enter zero only when none applies. Commission category is optional and must match the invoice/service.</p><form data-finance-form="payment"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Invoice (optional)<select name="invoiceId">${invoiceOptions}</select></label><label>Amount (R)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>VAT included in this payment (R)<input name="vatAmount" type="number" min="0" step="0.01" value="0.00" required></label><label>Third-party pass-through fees (R)<input name="passThroughAmount" type="number" min="0" step="0.01" value="0.00" required></label><label>Commission category (optional)<select name="commissionItemType"><option value="">No representative commission</option><option value="once_off">Once-off service</option><option value="annual_hosting">Annual hosting</option><option value="monthly_hosting_first">First monthly hosting payment</option><option value="monthly_hosting_trail">Monthly hosting trail</option><option value="retainer_trail">Monthly retainer trail</option></select></label><label>Date recorded<input name="paidOn" type="date" value="${new Date().toISOString().slice(0, 10)}" required></label><label>Method<input name="method" maxlength="40" value="manual"></label><label>Reference<input name="reference" maxlength="200"></label><label>Notes<input name="notes" maxlength="2000"></label><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Record as unverified</button></form><h3>Payment register</h3>${paymentRows}</section>
        <section class="card"><h2>Add recurring item</h2><form data-finance-form="recurring"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Service type<select name="itemType"><option value="hosting">Hosting</option><option value="retainer">Retainer</option><option value="domain_renewal">Domain renewal</option><option value="other">Other</option></select></label><label>Description<input name="description" maxlength="500"></label><label>Amount (R)<input name="amount" type="number" min="0" step="0.01" required></label><label>Frequency<select name="frequency"><option value="monthly">Monthly</option><option value="annual">Annual</option></select></label><label>Next due date<input name="nextDueOn" type="date"></label><p class="muted">Mark-paid advances the due date by one month or year but does not process or verify payment.</p><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Save recurring item</button></form><h3>Recurring register</h3>${recurringRows}</section>
        <section class="card"><h2>Client project</h2><form data-finance-form="project"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Status<select name="status">${['waiting_content', 'in_design', 'in_build', 'review', 'live', 'paused'].map(x => `<option value="${x}">${x.replaceAll('_', ' ')}</option>`).join('')}</select></label><label>Domain<input name="domain" maxlength="255"></label><label>Hosting notes<textarea name="hostingNotes" maxlength="4000"></textarea></label><label>Project notes<textarea name="projectNotes" maxlength="4000"></textarea></label><label>Started<input name="startedOn" type="date"></label><label>Go-live date<input name="goLiveOn" type="date"></label><label>Next milestone<input name="nextMilestone" maxlength="500"></label><label>Milestone due<input name="nextMilestoneOn" type="date"></label><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Save client project</button></form><h3>Project register</h3>${projectRows}</section>`;
    } catch (error) {
      content.innerHTML = `<div class="card error">${escFinance(error?.message || 'Could not load owner finance records.')}</div>`;
    }
  }

  function updateOwnerVisibility() {
    const role = identity.textContent.split('·').at(-1)?.trim() || '';
    button.classList.toggle('hidden', role !== 'owner');
  }
  new MutationObserver(updateOwnerVisibility).observe(identity, { childList: true, characterData: true, subtree: true });
  updateOwnerVisibility();
  button.addEventListener('click', () => {
    if (identity.textContent.split('·').at(-1)?.trim() === 'owner') renderFinance();
  });

  document.addEventListener('change', event => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.name !== 'contactId' || !select.form?.matches('[data-finance-form="project"]')) return;
    const project = projectByContact[select.value] || {};
    const form = select.form;
    setField(form, 'status', project.status || 'waiting_content');
    setField(form, 'domain', project.domain);
    setField(form, 'hostingNotes', project.hosting_notes);
    setField(form, 'projectNotes', project.project_notes);
    setField(form, 'startedOn', project.started_on);
    setField(form, 'goLiveOn', project.go_live_on);
    setField(form, 'nextMilestone', project.next_milestone);
    setField(form, 'nextMilestoneOn', project.next_milestone_on);
  });

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-finance-form]')) return;
    event.preventDefault();
    if (identity.textContent.split('·').at(-1)?.trim() !== 'owner') return;
    const type = form.dataset.financeForm;
    const errorNode = form.querySelector('[data-finance-error]');
    const submit = form.querySelector('button[type="submit"]');
    errorNode.textContent = '';
    submit.disabled = true;
    const val = name => form.elements[name]?.value ?? '';
    const cents = name => Math.round(Number(val(name)) * 100);
    try {
      let path, method = 'POST', body;
      if (type === 'quote') {
        path = '/admin/quotes'; body = { contactId: val('contactId'), description: val('description'), amountCents: cents('amount'), dueAt: val('dueAt') };
      } else if (type === 'quote-status') {
        path = '/admin/quotes/' + encodeURIComponent(form.dataset.id); method = 'PATCH'; body = { status: val('status') };
      } else if (type === 'invoice') {
        path = '/admin/invoices'; body = { contactId: val('contactId'), quoteId: val('quoteId'), description: val('description'), amountCents: cents('amount'), dueOn: val('dueOn') };
      } else if (type === 'payment') {
        path = '/admin/payments'; body = { contactId: val('contactId'), invoiceId: val('invoiceId'), amountCents: cents('amount'), vatAmountCents: cents('vatAmount'), passThroughAmountCents: cents('passThroughAmount'), commissionItemType: val('commissionItemType'), paidOn: val('paidOn'), method: val('method'), reference: val('reference'), notes: val('notes') };
      } else if (type === 'payment-clear') {
        path = '/admin/payments/' + encodeURIComponent(form.dataset.id) + '/clear'; body = {};
      } else if (type === 'recurring') {
        path = '/admin/recurring'; body = { contactId: val('contactId'), itemType: val('itemType'), description: val('description'), amountCents: cents('amount'), frequency: val('frequency'), nextDueOn: val('nextDueOn') };
      } else if (type === 'recurring-paid') {
        path = '/admin/recurring/' + encodeURIComponent(form.dataset.id) + '/paid'; body = { paidOn: val('paidOn') };
      } else if (type === 'project') {
        path = '/admin/projects'; method = 'PUT'; body = { contactId: val('contactId'), status: val('status'), domain: val('domain'), hostingNotes: val('hostingNotes'), projectNotes: val('projectNotes'), startedOn: val('startedOn'), goLiveOn: val('goLiveOn'), nextMilestone: val('nextMilestone'), nextMilestoneOn: val('nextMilestoneOn') };
      } else return;
      const result = await api(path, { method, body: JSON.stringify(body) });
      const msg = result.paymentStatus === 'cleared'
        ? result.commissionCreated ? `Funds marked cleared; commission posted: ${money(result.commissionCents)}.`
          : result.commissionId ? `Payment is already cleared; the commission row already exists (${money(result.commissionCents)}). No duplicate was created.`
            : `Funds marked cleared. No commission posted: ${commissionReasonText(result.commissionReason)}.`
        : result.paymentStatus ? `Saved as ${result.paymentStatus}. No commission was created.` : 'Saved.';
      await renderFinance(msg);
    } catch (error) {
      errorNode.textContent = error?.message || 'The change could not be saved.';
      submit.disabled = false;
    }
  });
})();
