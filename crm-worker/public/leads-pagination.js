(() => {
  const content = document.querySelector("#content");
  if (!content) return;

  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
  const stages = ["new", "contacted", "quoted", "accepted", "live", "lost"];

  function rowHtml(contact) {
    const stage = stages.includes(contact.pipeline_stage) ? contact.pipeline_stage : "new";
    const options = stages.map(value => `<option value="${value}"${value === stage ? " selected" : ""}>${escapeHtml(value.replace("_", " "))}</option>`).join("");
    const id = escapeHtml(contact.id);
    return `<tr>
      <td>${escapeHtml(contact.business_name)}</td><td>${escapeHtml(`${contact.first_name || ""} ${contact.surname || ""}`)}</td>
      <td>${escapeHtml(contact.email)}</td><td>${escapeHtml(contact.phone)}</td><td>${escapeHtml(stage)}</td>
      <td>${escapeHtml(contact.source)}</td><td>${escapeHtml(contact.next_follow_up_date)}</td>
      <td><details><summary>Update / log</summary>
        <form data-contact-update data-id="${id}">
          <label>Pipeline stage<select name="pipeline_stage">${options}</select></label>
          <label>Next follow-up<input type="date" name="next_follow_up_date" value="${escapeHtml(contact.next_follow_up_date)}"></label>
          <p class="error" data-form-error aria-live="polite"></p><button type="submit">Save follow-up</button>
        </form><hr>
        <form data-activity-form data-id="${id}">
          <label>Activity type<select name="eventType"><option value="call">Call</option><option value="message">Message</option><option value="email">Email</option><option value="meeting">Meeting</option><option value="note">Note</option></select></label>
          <label>Channel<select name="channel"><option value="phone">Phone</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option><option value="in_person">In person</option><option value="other">Other</option></select></label>
          <label>Summary<input name="summary" maxlength="2000" required></label>
          <label>Outcome<input name="outcome" maxlength="1000"></label>
          <p class="error" data-form-error aria-live="polite"></p><button type="submit">Log activity</button>
        </form>
      </details></td>
    </tr>`;
  }

  function addLoadButton() {
    const page = window.crmContactPage;
    const heading = content.querySelector("h2");
    const table = content.querySelector("table tbody");
    if (heading?.textContent !== "Leads and contacts" || !table || !page?.nextCursor) return;
    if (content.querySelector("#loadMoreLeads")) return;
    const button = document.createElement("button");
    button.id = "loadMoreLeads";
    button.type = "button";
    button.textContent = "Load more leads";
    button.setAttribute("aria-label", "Load the next page of leads");
    button.addEventListener("click", async () => {
      button.disabled = true;
      const error = content.querySelector("#loadMoreError");
      if (error) error.remove();
      try {
        const next = await window.api(`/contacts?cursor=${encodeURIComponent(page.nextCursor)}`);
        if (!content.contains(table)) return;
        const nextRows = Array.isArray(next.contacts) ? next.contacts : [];
        table.insertAdjacentHTML("beforeend", nextRows.map(rowHtml).join(""));
        window.crmContactPage = next;
        document.dispatchEvent(new CustomEvent("crm:contacts-appended", { detail: { contacts: nextRows } }));
        button.remove();
        addLoadButton();
      } catch (reason) {
        const message = document.createElement("p");
        message.id = "loadMoreError";
        message.className = "error";
        message.setAttribute("role", "alert");
        message.textContent = reason instanceof Error ? reason.message : "Could not load more leads.";
        button.after(message);
        button.disabled = false;
      }
    });
    const card = content.querySelector(".card");
    card?.append(button);
  }

  new MutationObserver(addLoadButton).observe(content, { childList: true, subtree: true });
  addLoadButton();
})();
