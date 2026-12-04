(() => {
  const button = document.querySelector('[data-tab="billing"]');
  const content = document.querySelector('#content');
  const identity = document.querySelector('#who');
  if (!button || !content || !identity) return;
  let projectByContact = {};
  let loadedInvoices = [];
  let loadedContacts = [];
  const escFinance = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const money = cents => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(cents || 0) / 100);
  const contactOptions = (contacts, selected = '') => '<option value="">Choose a client</option>' + contacts.map(c => `<option value="${escFinance(c.id)}" ${c.id === selected ? 'selected' : ''}>${escFinance(c.business_name || c.id)}</option>`).join('');
  const statusOptions = (current = 'draft') => ['draft', 'sent', 'accepted', 'declined', 'expired'].map(s => `<option value="${s}" ${s === current ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('');
  const setField = (form, name, value) => { if (form.elements[name]) form.elements[name].value = value || ''; };
  const todaySast = () => {
    const parts = new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  };
  const daysUntil = (dueOn, today = todaySast()) => {
    if (typeof dueOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(dueOn) || !/^\d{4}-\d{2}-\d{2}$/u.test(today)) return null;
    const [year, month, day] = dueOn.split('-').map(Number);
    const due = new Date(Date.UTC(year, month - 1, day));
    if (due.toISOString().slice(0, 10) !== dueOn) return null;
    const start = Date.parse(`${today}T00:00:00.000Z`);
    return Number.isFinite(start) ? Math.round((due.getTime() - start) / 86_400_000) : null;
  };
  const dueLabel = dueOn => {
    const days = daysUntil(dueOn);
    if (days === null) return 'No due date';
    if (days < 0) return `Overdue by ${Math.abs(days)} day${days === -1 ? '' : 's'}`;
    if (days === 0) return 'Due today';
    if (days <= 30) return `Due in ${days} day${days === 1 ? '' : 's'}`;
    return 'Upcoming';
  };
  const invoiceHtml = (invoice, contact) => {
    const amount = Number(invoice.amount_cents || 0);
    const recorded = Number(invoice.recorded_amount_cents || 0);
    const balance = Math.max(0, amount - recorded);
    const billTo = [contact.business_name, `${contact.first_name || ''} ${contact.surname || ''}`.trim(), contact.email, contact.phone, contact.location || contact.town]
      .filter(Boolean).map(value => `<div>${escFinance(value)}</div>`).join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Invoice ${escFinance(invoice.invoice_number)}</title>
      <style>
        *{box-sizing:border-box}body{font:15px/1.5 Arial,sans-serif;color:#172018;margin:0;padding:40px}.invoice{max-width:780px;margin:auto}.top{height:8px;background:#a8ff65;margin:-40px -40px 32px}.brand{font-size:21px;font-weight:700}.muted{color:#637067;font-size:13px}.head{display:flex;justify-content:space-between;gap:24px;margin:28px 0}.title{text-align:right;font-size:30px;font-weight:700}table{width:100%;border-collapse:collapse;margin:24px 0}th,td{text-align:left;padding:12px;border:1px solid #d9ded8}th{background:#eef4ea}.right{text-align:right}.balance{font-size:18px;font-weight:700;border-top:2px solid #a8ff65}button{padding:10px 16px;background:#a8ff65;border:0;border-radius:4px;font-weight:700;cursor:pointer}@media print{body{padding:18mm}.top{margin:-18mm -18mm 16mm}button{display:none}}
      </style></head><body><main class="invoice"><div class="top"></div><header class="brand">Straight Up Digital</header>
      <div class="muted">St. John Ritchie trading as Straight Up Digital · Port Alfred, Eastern Cape, South Africa<br>straightupdigital@zohomail.com · 062 065 3503</div>
      <div class="head"><section><h2>Invoice details</h2><div><b>Number:</b> ${escFinance(invoice.invoice_number)}</div><div><b>Issued:</b> ${escFinance(invoice.issued_on)}</div><div><b>Due:</b> ${escFinance(invoice.due_on)}</div></section>
      <section><div class="title">INVOICE</div><h2>Bill to</h2>${billTo || '<div>Client details unavailable</div>'}</section></div>
      <table><thead><tr><th>Description</th><th class="right">Amount (ZAR)</th></tr></thead><tbody><tr><td>${escFinance(invoice.description || 'Professional services')}</td><td class="right">${money(amount)}</td></tr></tbody></table>
      <table><tbody><tr><th>Invoice total</th><td class="right">${money(amount)}</td></tr><tr><th>Payments recorded</th><td class="right">${money(recorded)}</td></tr><tr class="balance"><th>Balance due</th><td class="right">${money(balance)}</td></tr></tbody></table>
      <p class="muted">Payments are recorded manually. A payment redirect or note is not confirmation that funds have cleared.</p>
      <p class="muted">No VAT amount or VAT registration details are shown. This document is not represented as a tax invoice.</p>
      <button type="button" onclick="window.print()">Print / save as PDF</button></main></body></html>`;
  };
  const commissionReasonText = reason => ({ verified_agreement_required: 'no active verified agreement for the assigned representative', representative_not_assigned: 'no representative was assigned to this payment', verified_lead_tier_required: 'the lead source tier is not verified', source_tier_mismatch: 'the lead source and tier do not match', invalid_agreement_terms: 'the representative agreement terms are invalid', agreement_not_effective: 'the representative agreement was not effective on the cleared date', no_net_collected_revenue: 'the payment has no net collected revenue after deductions', zero_commission: 'the verified agreement calculates no commission' }[reason] || String(reason || 'no eligible commission'));
  const paymentCommissionLabel = payment => Number(payment.commission_bundle_build_list_cents) > 0 && Number(payment.commission_bundle_annual_hosting_list_cents) > 0
    ? 'Website + annual hosting bundle'
    : ({ once_off: 'Once-off project / package', annual_hosting: 'Annual hosting', monthly_hosting_first: 'First monthly hosting payment', monthly_hosting_trail: 'Monthly hosting trail', retainer_trail: 'Monthly retainer trail' }[payment.commission_item_type] || 'None');
  const paymentAction = p => {
    if (p.payment_status === 'unverified') return `<form data-finance-form="payment-clear" data-id="${escFinance(p.id)}"><button type="submit">Confirm funds cleared</button><p class="muted">Only after bank/provider confirmation.</p><p class="error" data-finance-error aria-live="polite"></p></form>`;
    if (p.payment_status === 'cleared' && p.commission_item_type && !p.commission_recorded) return `<form data-finance-form="payment-clear" data-id="${escFinance(p.id)}"><button type="submit">Recheck commission</button><p class="error" data-finance-error aria-live="polite"></p></form>`;
    return p.commission_recorded ? 'Commission posted' : '—';
  };

  async function renderFinance(notice = '') {
    content.innerHTML = '<div class="card"><p>Loading owner finance records…</p></div>';
    try {
      const [finance, contacts] = await Promise.all([api('/admin/finance'), window.crmListAllContacts()]);
      loadedInvoices = finance.invoices || [];
      loadedContacts = contacts;
      projectByContact = Object.fromEntries((finance.projects || []).map(p => [p.contact_id, p]));
      const quoteRows = finance.quotes?.length ? '<div class="tablewrap"><table><thead><tr><th>Quote</th><th>Client</th><th>Description</th><th>Amount</th><th>Expiry</th><th>Lifecycle</th></tr></thead><tbody>' + finance.quotes.map(q => `<tr><td>${escFinance(q.quote_number)}</td><td>${escFinance(q.business_name)}</td><td>${escFinance(q.description)}</td><td>${money(q.amount_cents)}</td><td>${escFinance(q.due_at)}</td><td><form data-finance-form="quote-status" data-id="${escFinance(q.id)}"><select name="status">${statusOptions(q.status)}</select><button type="submit">Save</button><p class="error" data-finance-error aria-live="polite"></p></form></td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No quotes yet.</p>';
      const invoiceRows = finance.invoices?.length ? '<div class="tablewrap"><table><thead><tr><th>Invoice</th><th>Client</th><th>Description</th><th>Total</th><th>Recorded</th><th>Cleared</th><th>Due</th><th>Status</th><th>Document</th></tr></thead><tbody>' + finance.invoices.map(i => `<tr><td>${escFinance(i.invoice_number)}</td><td>${escFinance(i.business_name)}</td><td>${escFinance(i.description)}</td><td>${money(i.amount_cents)}</td><td>${money(i.recorded_amount_cents)}</td><td>${money(i.cleared_amount_cents)}</td><td>${escFinance(i.due_on)}</td><td>${escFinance(i.status)}</td><td><button type="button" data-print-invoice="${escFinance(i.id)}">Print / save PDF</button></td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No invoices yet.</p>';
      const paymentRows = finance.payments?.length ? '<div class="tablewrap"><table><thead><tr><th>Payment ID</th><th>Invoice</th><th>Amount</th><th>Date recorded</th><th>Method</th><th>Commission category</th><th>Status</th><th>Cleared at</th><th>Action</th></tr></thead><tbody>' + finance.payments.map(p => `<tr><td>${escFinance(p.id)}</td><td>${escFinance(p.invoice_id || 'Unlinked')}</td><td>${money(p.amount_cents)}</td><td>${escFinance(p.paid_on)}</td><td>${escFinance(p.method)}</td><td>${escFinance(paymentCommissionLabel(p))}</td><td>${escFinance(p.payment_status)}</td><td>${escFinance(p.cleared_at || '—')}</td><td>${paymentAction(p)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No payment records yet.</p>';
      const activeRecurring = (finance.recurring || []).filter(item => item.active === 1);
      const dueRecurring = activeRecurring.filter(item => {
        const days = daysUntil(item.next_due_on);
        return days !== null && days <= 30;
      });
      const renewalReminders = dueRecurring.length
        ? '<div class="tablewrap"><table><thead><tr><th>Client</th><th>Item</th><th>Amount</th><th>Due</th><th>Reminder</th></tr></thead><tbody>' + dueRecurring.map(item => `<tr><td>${escFinance(contacts.find(c => c.id === item.contact_id)?.business_name || item.contact_id)}</td><td>${escFinance(item.description || item.item_type)}</td><td>${money(item.amount_cents)}</td><td>${escFinance(item.next_due_on)}</td><td>${escFinance(dueLabel(item.next_due_on))}</td></tr>`).join('') + '</tbody></table></div>'
        : '<p class="muted">No overdue or upcoming recurring items in the next 30 days.</p>';
      const recurringRows = finance.recurring?.length ? '<div class="tablewrap"><table><thead><tr><th>Client</th><th>Item</th><th>Amount</th><th>Frequency</th><th>Next due</th><th>Reminder</th><th>Action</th></tr></thead><tbody>' + finance.recurring.map(r => `<tr><td>${escFinance(contacts.find(c => c.id === r.contact_id)?.business_name || r.contact_id)}</td><td>${escFinance(r.description || r.item_type)}</td><td>${money(r.amount_cents)}</td><td>${escFinance(r.frequency)}</td><td>${escFinance(r.next_due_on || '—')}</td><td>${escFinance(dueLabel(r.next_due_on))}</td><td>${r.active ? `<form data-finance-form="recurring-paid" data-id="${escFinance(r.id)}"><input type="date" name="paidOn" value="${new Date().toISOString().slice(0, 10)}" required><button type="submit">Log paid / advance due date</button><p class="muted">Tracking only; this does not verify or process a payment.</p><p class="error" data-finance-error aria-live="polite"></p></form>` : 'Inactive'}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No recurring items yet.</p>';
      const projectRows = finance.projects?.length ? '<div class="tablewrap"><table><thead><tr><th>Client</th><th>Status</th><th>Domain</th><th>Next milestone</th><th>Target date</th></tr></thead><tbody>' + finance.projects.map(p => `<tr><td>${escFinance(p.business_name)}</td><td>${escFinance(p.status)}</td><td>${escFinance(p.domain)}</td><td>${escFinance(p.next_milestone)}</td><td>${escFinance(p.next_milestone_on)}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="muted">No projects yet.</p>';
      const invoiceOptions = '<option value="">No invoice link</option>' + (finance.invoices || []).filter(i => i.status !== 'void').map(i => `<option value="${escFinance(i.id)}">${escFinance(i.invoice_number)} — ${escFinance(i.business_name)} — ${money(i.amount_cents)}</option>`).join('');
      const quoteOptions = '<option value="">No quote link</option>' + (finance.quotes || []).map(q => `<option value="${escFinance(q.id)}">${escFinance(q.quote_number)} — ${escFinance(q.business_name)}</option>`).join('');
      content.innerHTML = `<div class="card"><h2>Owner billing and projects</h2><p class="banner">Owner-only workspace. Money fields are entered in rand; the API stores integer cents. Recorded payments stay <strong>unverified</strong> until the owner confirms cleared funds against bank/provider evidence. This CRM does not process payments. Commission is calculated only from the payment's recorded category, attributed representative, source tier, net collected amount and that representative's active verified agreement.</p><p id="financeNotice" class="success" aria-live="polite">${escFinance(notice)}</p></div>
        <section class="card"><h2>Create quote</h2><form data-finance-form="quote"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Description<input name="description" maxlength="2000" required></label><label>Amount (R)<input name="amount" type="number" min="0" step="0.01" required></label><label>Expiry date (optional)<input name="dueAt" type="date"></label><p class="muted">New quotes start as draft. Use the lifecycle control in the quote table to set sent, accepted, declined or expired.</p><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Save draft quote</button></form></section>
        <section class="card"><h2>Quote lifecycle</h2>${quoteRows}</section>
        <section class="card"><h2>Create invoice</h2><form data-finance-form="invoice"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Link quote (optional)<select name="quoteId">${quoteOptions}</select></label><label>Description<input name="description" maxlength="2000" required></label><label>Amount (R)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Due date<input name="dueOn" type="date" required></label><p class="muted">Invoice records can be printed or saved as PDF from the register. Delivery and payment processing are not enabled.</p><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Create invoice record</button></form></section>
        <section class="card"><h2>Invoice register</h2>${invoiceRows}</section>
        <section class="card"><h2>Renewal reminders</h2><p class="muted">Overdue and next-30-day recurring items need manual owner follow-up. No messages are sent and no payment is processed automatically.</p>${renewalReminders}</section>
        <section class="card"><h2>Record a payment note</h2><p class="banner">This only records a payment note. It remains unverified until the owner separately confirms cleared funds. VAT and pass-through fields are deductions from the payment for net-commission calculations; enter zero only when none applies. Commission category is optional and must match the invoice/service.</p><form data-finance-form="payment"><label>Client<select name="contactId" required>${contactOptions(contacts)}</select></label><label>Invoice (optional)<select name="invoiceId">${invoiceOptions}</select></label><label>Amount (R)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>VAT included in this payment (R)<input name="vatAmount" type="number" min="0" step="0.01" value="0.00" required></label><label>Third-party pass-through fees (R)<input name="passThroughAmount" type="number" min="0" step="0.01" value="0.00" required></label><label>Commission category (optional)<select name="commissionItemType"><option value="">No representative commission</option><option value="once_off">Once-off project / website package</option><option value="annual_hosting">Annual hosting</option><option value="monthly_hosting_first">First monthly hosting payment</option><option value="monthly_hosting_trail">Monthly hosting trail</option><option value="retainer_trail">Monthly retainer trail</option></select></label><label><input name="bundleCommission" type="checkbox"> This payment is a discounted website + first-year hosting bundle</label><div data-bundle-fields hidden><label>Build list price before bundle discount (R)<input name="bundleBuildListAmount" type="number" min="0.01" step="0.01"></label><label>Annual hosting list price before bundle discount (R)<input name="bundleAnnualHostingListAmount" type="number" min="0.01" step="0.01"></label><p class="muted">The actual paid amount, VAT and pass-through fees are allocated proportionally using these list prices. The build receives the signed once-off rate; first-year hosting receives the annual hosting rate. The bundle discount is therefore split proportionally, not treated entirely as build revenue.</p></div><label>Date recorded<input name="paidOn" type="date" value="${new Date().toISOString().slice(0, 10)}" required></label><label>Method<select name="method"><option value="manual">Manual</option><option value="eft">EFT</option><option value="paystack">Paystack</option><option value="cash">Cash</option><option value="card">Card</option><option value="other">Other</option></select></label><label>Reference<input name="reference" maxlength="200"></label><label>Notes<input name="notes" maxlength="2000"></label><p class="error" data-finance-error aria-live="polite"></p><button type="submit">Record as unverified</button></form><h3>Payment register</h3>${paymentRows}</section>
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
    if ((select instanceof HTMLSelectElement && select.name === 'commissionItemType')
        || (select instanceof HTMLInputElement && select.name === 'bundleCommission')) {
      const form = select.form;
      const bundleFields = form?.querySelector('[data-bundle-fields]');
      if (select.name === 'commissionItemType' && select.value !== 'once_off') form.elements.bundleCommission.checked = false;
      if (bundleFields) bundleFields.hidden = form.elements.bundleCommission.checked !== true || form.elements.commissionItemType.value !== 'once_off';
    }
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

  document.addEventListener('click', event => {
    const printButton = event.target?.closest?.('[data-print-invoice]');
    if (!printButton || identity.textContent.split('·').at(-1)?.trim() !== 'owner') return;
    event.preventDefault();
    const invoice = loadedInvoices.find(item => item.id === printButton.dataset.printInvoice);
    const contact = invoice && loadedContacts.find(item => item.id === invoice.contact_id);
    if (!invoice || !contact) {
      const notice = content.querySelector('#financeNotice');
      if (notice) notice.textContent = 'Invoice or client details are unavailable. Reload the billing register and try again.';
      return;
    }
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      const notice = content.querySelector('#financeNotice');
      if (notice) notice.textContent = 'The invoice window was blocked. Allow pop-ups for this CRM and try again.';
      return;
    }
    printWindow.opener = null;
    const invoiceDocument = new DOMParser().parseFromString(invoiceHtml(invoice, contact), 'text/html');
    const documentElement = printWindow.document.importNode(invoiceDocument.documentElement, true);
    printWindow.document.replaceChild(documentElement, printWindow.document.documentElement);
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
        path = '/admin/payments'; body = { contactId: val('contactId'), invoiceId: val('invoiceId'), amountCents: cents('amount'), vatAmountCents: cents('vatAmount'), passThroughAmountCents: cents('passThroughAmount'), commissionItemType: val('commissionItemType'), bundleBuildListAmountCents: form.elements.bundleCommission.checked ? cents('bundleBuildListAmount') : 0, bundleAnnualHostingListAmountCents: form.elements.bundleCommission.checked ? cents('bundleAnnualHostingListAmount') : 0, paidOn: val('paidOn'), method: val('method'), reference: val('reference'), notes: val('notes') };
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
