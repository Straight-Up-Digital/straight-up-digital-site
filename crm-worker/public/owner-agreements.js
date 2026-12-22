(() => {
  const identity = document.querySelector('#who');
  const content = document.querySelector('#content');
  if (!identity || !content) return;
  const isOwner = () => identity.textContent.split('·').at(-1)?.trim() === 'owner';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  // Shown to the owner as plain percentages and rand; stored as basis points and cents.
  const fields = [
    ['once_off_bps', 'Once-off sales (% of sale)', 'pct'],
    ['annual_hosting_bps', 'Annual hosting (% of sale)', 'pct'],
    ['monthly_hosting_trail_bps', 'Monthly hosting, every payment including the first (% of payment)', 'pct'],
    ['retainer_trail_bps', 'Monthly support retainer (% of payment)', 'pct'],
    ['audit_conversion_bonus_cents', 'Audit conversion bonus (R)', 'rand'],
    ['audit_conversion_days', 'Audit conversion window (days)', 'int'],
    ['tier3_multiplier_bps', 'Website enquiries (Tier 3) pay this % of the normal commission', 'pct'],
    ['clawback_days', 'Clawback window (days)', 'int'],
    ['payout_day', 'Payout day of month (1 to 28)', 'int'],
  ];
  const toStored = (kind, v) => kind === 'pct' ? Math.round(Number(v) * 100) : kind === 'rand' ? Math.round(Number(v) * 100) : Number(v);
  const toShown = (kind, v) => kind === 'pct' || kind === 'rand' ? v / 100 : v;
  const proposedTerms = {
    once_off_bps: 3500,
    annual_hosting_bps: 3000,
    monthly_hosting_trail_bps: 2000,
    retainer_trail_bps: 2000,
    audit_conversion_bonus_cents: 20000,
    audit_conversion_days: 30,
    tier3_multiplier_bps: 5000,
    clawback_days: 60,
    payout_day: 7,
  };

  async function enhanceTeam() {
    const teamCard = [...content.querySelectorAll('.card')]
      .find(card => card.querySelector('h2')?.textContent === 'Representative accounts');
    if (!isOwner() || !teamCard || teamCard.dataset.agreementsEnhanced === 'true') return;
    teamCard.dataset.agreementsEnhanced = 'true';
    const [roster, agreementData] = await Promise.all([api('/users'), api('/admin/commission-agreements')]);
    if (!teamCard.isConnected || !isOwner()) return;
    const representatives = (roster.users || []).filter(user => user.role === 'consultant');
    const agreements = agreementData.agreements || [];
    const section = document.createElement('section');
    section.className = 'card';
    const representativeOptions = representatives
      .map(user => `<option value="${esc(user.id)}">${esc(user.full_name)}${user.active === 1 ? '' : ' (inactive)'}</option>`).join('');
    const termFields = fields.map(([name, label, kind]) =>
      `<label>${label}<input name="${name}" type="number" min="0" step="${kind === 'int' ? '1' : '0.01'}" value="${toShown(kind, proposedTerms[name])}" required></label>`).join('');
    section.innerHTML = `<h2>Verified commission agreements</h2>
      <p class="muted">The prefilled values are a proposed schedule matching the supplied draft, not an active agreement. Enter terms exactly as written in each representative's signed agreement. Verify the signed copy outside this portal, then provide its SHA-256 fingerprint and confirm that verification. The fingerprint is not the document itself.</p>
      <form data-agreement-create>
        <div class="grid">
          <label>Representative<select name="userId" required><option value="">Select a representative</option>${representativeOptions}</select></label>
          <label>Agreement reference<input name="reference" maxlength="120" required></label>
          <label>Version<input name="version" maxlength="60" required></label>
          <label>Effective from<input name="effectiveFrom" type="date" required></label>
          <label>Effective to (optional)<input name="effectiveTo" type="date"></label>
          ${termFields}
        </div>
        <label>Signed document SHA-256<input name="signedDocumentSha256" minlength="64" maxlength="64" pattern="[A-Fa-f0-9]{64}" required></label>
        <label><input name="confirmSigned" type="checkbox" required> I verified this signed agreement and entered its terms accurately.</label>
        <p class="error" data-agreement-error aria-live="polite"></p>
        <button type="submit">Save verified agreement</button>
      </form>
      <h3>Agreement history</h3>
      <div class="tablewrap"><table><thead><tr><th>Representative</th><th>Reference / version</th><th>Effective period</th><th>Verified</th><th>Action</th></tr></thead><tbody></tbody></table></div>`;
    const tbody = section.querySelector('tbody');
    for (const agreement of agreements) {
      const representative = representatives.find(user => user.id === agreement.user_id);
      const row = document.createElement('tr');
      row.innerHTML = `<td>${esc(representative?.full_name || agreement.user_id)}</td>
        <td>${esc(agreement.agreement_reference)} · ${esc(agreement.agreement_version)}</td>
        <td>${esc(agreement.effective_from)} – ${esc(agreement.effective_to || 'No end date')}</td>
        <td>${esc(agreement.verified_at)}</td>`;
      const action = document.createElement('td');
      if (agreement.active === 1 && !agreement.effective_to) {
        action.innerHTML = `<form data-agreement-close data-id="${esc(agreement.id)}">
          <label>End date<input name="effectiveTo" type="date" min="${esc(agreement.effective_from)}" required></label>
          <p class="error" data-agreement-error aria-live="polite"></p><button type="submit">Close agreement period</button>
        </form>`;
      } else {
        action.textContent = 'Closed';
      }
      row.append(action);
      tbody.append(row);
    }
    teamCard.after(section);
  }

  const observer = new MutationObserver(() => {
    enhanceTeam().catch(error => {
      const teamCard = [...content.querySelectorAll('.card')]
        .find(card => card.querySelector('h2')?.textContent === 'Representative accounts');
      if (!isOwner() || !teamCard || teamCard.dataset.agreementsEnhanced === 'error') return;
      teamCard.dataset.agreementsEnhanced = 'error';
      const message = document.createElement('p');
      message.className = 'error';
      message.textContent = error instanceof Error ? `Commission agreements could not be loaded: ${error.message}` : 'Commission agreements could not be loaded.';
      teamCard.append(message);
    });
  });
  observer.observe(content, { childList: true, subtree: true });

  document.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-agreement-create], [data-agreement-close]') || !isOwner()) return;
    event.preventDefault();
    const error = form.querySelector('[data-agreement-error]');
    const button = form.querySelector('button[type="submit"]');
    error.textContent = '';
    button.disabled = true;
    try {
      if (form.matches('[data-agreement-create]')) {
        const values = Object.fromEntries(new FormData(form));
        const agreementTerms = Object.fromEntries(fields.map(([name, , kind]) => [name, toStored(kind, values[name])]));
        // Stored for compatibility: the first month is paid at the same flat rate as every other month.
        agreementTerms.monthly_hosting_first_bps = agreementTerms.monthly_hosting_trail_bps;
        await api('/admin/commission-agreements', { method: 'POST', body: JSON.stringify({
          userId: values.userId, reference: values.reference, version: values.version,
          effectiveFrom: values.effectiveFrom, effectiveTo: values.effectiveTo || '',
          signedDocumentSha256: values.signedDocumentSha256, confirmSigned: form.elements.confirmSigned.checked,
          terms: agreementTerms,
        }) });
      } else {
        await api('/admin/commission-agreements/' + encodeURIComponent(form.dataset.id) + '/close', {
          method: 'POST', body: JSON.stringify({ effectiveTo: form.elements.effectiveTo.value }),
        });
      }
      const teamTab = document.querySelector('[data-tab="team"]');
      if (!teamTab) throw new Error('Refresh the team access tab to view the saved agreement.');
      teamTab.click();
    } catch (caught) {
      error.textContent = caught instanceof Error ? caught.message : 'Commission agreement could not be saved.';
      button.disabled = false;
    }
  });
})();
