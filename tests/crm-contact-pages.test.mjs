import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../crm-worker/public/contact-pages.js", import.meta.url), "utf8");

function install(api) {
  const context = { window: { api } };
  runInNewContext(source, context);
  return context.window.crmListAllContacts;
}

test("owner contact consumers follow every cursor page", async () => {
  const paths = [];
  const listAll = install(async path => {
    paths.push(path);
    if (path === "/contacts?limit=500") return { contacts: [{ id: "first" }], nextCursor: "cursor-one" };
    if (path === "/contacts?limit=500&cursor=cursor-one") return { contacts: [{ id: "second" }], nextCursor: null };
    throw new Error("Unexpected contacts path");
  });

  const contacts = await listAll();
  assert.deepEqual(JSON.parse(JSON.stringify(contacts)), [{ id: "first" }, { id: "second" }]);
  assert.deepEqual(paths, ["/contacts?limit=500", "/contacts?limit=500&cursor=cursor-one"]);
});

test("owner contact consumers reject invalid and repeating cursors", async () => {
  const invalidList = install(async () => ({ contacts: [] }));
  await assert.rejects(invalidList(), /Contact list response is invalid/u);

  const repeatedList = install(async () => ({ contacts: [], nextCursor: "same-cursor" }));
  await assert.rejects(repeatedList(), /Contact pagination did not advance/u);
});
