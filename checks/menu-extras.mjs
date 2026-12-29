import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require("node:fs"), ts = require("typescript"), assert = require("node:assert/strict");
const p = 'src/app/api/staff/menu/route.ts';
const next = ts.transpileModule(fs.readFileSync(p, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
let allowed = true;
const writes = [];
const data = {
    menu_items: [{ id: id(1), restaurant_id: id(2), name: "Burger", is_archived: false }, { id: id(4), restaurant_id: id(5), name: 'Other kitchen', is_archived: false }],
    menu_categories: [],
    menu_item_options: [{ id: id(3), menu_item_id: id(1), label: 'Extra', kind: 'extra', price: 40 }, { id: id(9), menu_item_id: id(1), label: 'Less', kind: 'remove', price: 0 }],
    agent_staff_restaurant_links: [{ restaurant_id: id(2), agent_restaurant_id: id(6) }],
    agent_menu_items: [{ id: id(7), restaurant_id: id(6), name: 'Burger' }],
    agent_menu_item_options: [{ id: id(8), menu_item_id: id(7), label: 'Chat extra', kind: 'extra', price: 20 }],
};
const db = { from(table) {
        let records = data[table];
        let update;
        const q = { select: () => q, eq(key, value) { records = records.filter(r => r[key] === value); return q; }, in(key, array) { records = records.filter(r => array.includes(r[key])); return q; }, order: () => q,
            update: v => { update = v; return q; }, maybeSingle() { if (update && records.length)
                writes.push({ table, ...update }); return { data: records[0] ?? null }; }, then: resolve => resolve({ data: records }) };
        return q;
    } };
const deps = { 'next/server': { connection: async () => { }, NextResponse: { json: (body, meta) => ({ body, status: meta?.status ?? 200 }) } },
    "@/lib/staffAuth": { authenticateStaff: async () => ({ ok: true, memberships: [{ restaurant_id: id(2), role: allowed ? 'manager' : 'guest' }] }) },
    "@/lib/supabaseAdmin": { getSupabaseAdmin: () => db } };
const routes = {};
new Function('require', 'exports', next)(name => deps[name], routes);
(async () => {
    const patch = (itemId, optionId, price, extra = 'qr') => routes.PATCH(new Request('http://localhost/api/staff/menu', { method: 'PATCH', body: JSON.stringify({ id: id(optionId), itemId: id(itemId), extra, price }) }));
    const res = await routes.GET(new Request('http://localhost/api/staff/menu'));
    assert.equal(res.body.extras.length, 1);
    assert.equal(res.body.chatExtras.length, 1);
    assert.equal((await patch(1, 3, 48.5)).status, 200);
    assert.equal((await patch(7, 8, 55, 'chat')).status, 200);
    assert.equal((await patch(4, 3, 1)).status, 404);
    assert.equal((await patch(1, 9, 1)).status, 404);
    assert.equal((await patch(1, 3, 1.333)).status, 400);
    assert.equal((await patch(1, 3, -1)).status, 400);
    allowed = false;
    assert.equal((await patch(1, 3, 5)).status, 403);
    assert.equal(writes.length, 2);
    console.log('PASS: QR and agent extras, linked restaurant scope, denied foreign dishes and removals, roles and price validation.');
})().catch(e => { console.error(e.message); process.exitCode = 1; });
