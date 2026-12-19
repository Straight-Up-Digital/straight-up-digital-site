(() => {
  let cache = null, cacheAt = 0;
  if (typeof document !== 'undefined') document.addEventListener('click', e => { if (e.target instanceof Element && e.target.closest('button,form') && !e.target.closest('.nav')) cache = null; }, true);
  window.crmListAllContacts = () => {
    if (cache && Date.now() - cacheAt < 20000) return cache;
    cacheAt = Date.now();
    cache = load().catch(e => { cache = null; throw e; });
    return cache;
  };
  const load = async () => {
    const contacts = [];
    const seenCursors = new Set();
    let cursor = null;
    do {
      const path = cursor ? `/contacts?limit=500&cursor=${encodeURIComponent(cursor)}` : "/contacts?limit=500";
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
