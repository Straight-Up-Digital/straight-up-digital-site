(() => {
  const content = document.querySelector("#content");
  if (!content) return;

  const stages = [
    ["new", "New"], ["contacted", "Contacted"], ["quoted", "Quoted"],
    ["accepted", "Accepted"], ["live", "Live"], ["lost", "Lost"],
  ];
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const currency = cents => new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR" }).format(count(cents) / 100);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);

  function enhance() {
    const data = window.crmDashboardData?.pipeline;
    if (!data || !content.querySelector(".metric") || content.dataset.pipelineInsights === "true") return;
    const card = document.createElement("section");
    card.className = "card";
    const stagesHtml = stages.map(([key, label]) => `<tr><th scope="row">${label}</th><td>${count(data.stages?.[key])}</td></tr>`).join("");
    card.innerHTML = `<h2>Pipeline snapshot</h2>
      <div class="grid">
        <div><div class="muted">Conversion</div><div class="metric">${escapeHtml(Number(data.conversionPercent || 0))}%</div><div class="muted">${count(data.wonCount)} won of ${count(data.leadCount)} leads</div></div>
        <div><div class="muted">Weighted forecast</div><div class="metric">${currency(data.weightedPipelineCents)}</div><div class="muted">Indicative, not booked income</div></div>
        <div><div class="muted">Unweighted pipeline</div><div class="metric">${currency(data.unweightedPipelineCents)}</div><div class="muted">Saved quote amounts</div></div>
        <div><div class="muted">Live monthly fees</div><div class="metric">${currency(data.monthlyLiveCents)}</div><div class="muted">Saved live-stage clients</div></div>
      </div>
      <h3>Leads by stage</h3><div class="tablewrap"><table><thead><tr><th scope="col">Stage</th><th scope="col">Leads</th></tr></thead><tbody>${stagesHtml}</tbody></table></div>`;
    content.append(card);
    content.dataset.pipelineInsights = "true";
  }

  new MutationObserver(enhance).observe(content, { childList: true, subtree: true });
  document.querySelector('[data-tab="overview"]')?.addEventListener("click", () => {
    delete content.dataset.pipelineInsights;
  });
  enhance();
})();
