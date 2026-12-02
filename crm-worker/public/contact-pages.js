(() => {
  window.crmListAllContacts = async () => {
    const contacts = [];
    const seenCursors = new Set();
    let cursor = null;
    do {
      const path = cursor ? `/contacts?cursor=${encodeURIComponent(cursor)}` : "/contacts";
      const page = await window.api(path);
      if (!page || !Array.isArray(page.contacts) || (page.nextCursor !== null && typeof page.nextCursor !== "string")) {
        throw new Error("Contact list response is invalid");
      }
      contacts.push(...page.contacts);
      cursor = page.nextCursor;
      if (cursor && seenCursors.has(cursor)) throw new Error("Contact pagination did not advance");
      if (cursor) seenCursors.add(cursor);
    } while (cursor);
    return contacts;
  };
})();
