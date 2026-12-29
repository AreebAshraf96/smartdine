import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const assert = require('node:assert/strict'), fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const id = n => '00000000-0000-4000-a000-' + String(n).padStart(12, '0');
const sql = n => fs.readFileSync('smartdine-agent/sql/' + fs.readdirSync('smartdine-agent/sql').find(name => name.startsWith(String(n).padStart(3, '0') + '_')), 'utf8');
(async () => {
    const db = new PGlite();
    const one = async (query, params = []) => Object.values((await db.query(query, params)).rows[0])[0];
    await db.exec("create role anon; create role authenticated; create role service_role;");
    for (const n of [1, 2, 10, 11, 13, 14, 17, 18, 19]) {
        let s = sql(n);
        if (n === 1)
            s = s.replace(/create extension.*pgcrypto.*/gi, '');
        if (n === 11)
            s = s.slice(0, s.indexOf('create or replace view')) + 'commit;';
        if (n === 13)
            await db.exec(`
   create table agent_staff_restaurant_links(agent_restaurant_id uuid, restaurant_id uuid);
   create table restaurant_staff(user_id uuid,restaurant_id uuid,role text,is_active boolean);
   create table agent_restaurant_managers(restaurant_id uuid,user_id uuid);
   create table order_refunds(payment_id uuid primary key,order_id uuid,provider text, restaurant_id uuid, amount numeric, currency text, method text, reason text, refunded_by uuid);
   create table agent_menu_item_options(id uuid,price numeric);
   alter table agent_orders add column receipt_storage_path text;
   `);
        if (n === 19) {
            // Exercise the real refund transaction without the QR reconciliation view.
            const refunds = sql(16);
            await db.exec(refunds.slice(0, refunds.indexOf('create or replace function public.smartdine_')) + 'commit;');
        }
        await db.exec(s);
        console.log('Applied SQL', n);
    }
    await db.exec(`
   insert into agent_restaurants(id,name) values ('${id(1)}','Kitchen');
   insert into agent_staff_restaurant_links values ('${id(1)}','${id(2)}');
   insert into restaurant_staff values ('${id(3)}','${id(2)}','manager',true);
   insert into agent_conversations(id,restaurant_id,customer_ref,channel) values ('${id(4)}','${id(1)}','demo','whatsapp');
 `);
    const claim = async (k, w = 5) => one('select claim_agent_turn($1,$2,$3)', [id(4), k, id(w)]);
    const finish = async (i, changes, w = 5) => one('select finish_agent_turn($1,$2,$3,$4,$5)', [id(4), i, id(w), JSON.stringify(changes), JSON.stringify({ reply: 'ok' })]);
    assert.equal(await one("select has_column_privilege('service_role','agent_chat_turns','lease_until','UPDATE')"), true);
    const first = await claim('a');
    assert.equal(await claim('b'), null);
    assert.equal(await claim('a', 8), null);
    const lines = [{ name: 'Burger', quantity: 1, unit_price: 550 }];
    const messages = [{ role: 'user', body: 'order', created_at: new Date().toISOString() }];
    const order = { items: lines, subtotal: 550, total_amount: 650, delivery_fee: 100, payment_method: 'cod', payment_status: 'cod_pending', customer_phone: 'demo', delivery_address: 'House 15, Test Road, Lahore', fulfillment: 'delivery', order_number: await one('select reserve_chat_order_number()') };
    const changes = { order, messages, draft: { items: lines, status: 'draft' } };
    await assert.rejects(finish(first.id, { ...changes, messages: [{ ...messages[0], role: 'bad' }] }));
    assert.equal(await one('select count(*)::integer from agent_orders'), 0);
    assert.equal(await one('select count(*)::integer from agent_drafts'), 0);
    await finish(first.id, changes);
    assert.deepEqual(await claim('a', 9), { cached: { reply: 'ok' } });
    assert.equal(await one('select count(*)::integer from agent_orders'), 1);
    assert.equal(await one('select items from agent_drafts').then(a => a.length), 0);
    const b = await claim('b');
    await finish(b.id, { messages, draft: { items: lines, status: 'draft' } });
    const addr = order.delivery_address;
    const confirm = id(7);
    const review = { step: 'review', mode: 'delivery', confirmation: confirm, items: lines, total: 650, payment: 'cod', address: addr };
    const c = await claim('c');
    await finish(c.id, { messages, guide: review });
    const d = await claim('d');
    await finish(d.id, { messages, order: { ...order, confirmation: confirm, order_number: await one('select reserve_chat_order_number()') } });
    assert.equal(await one("select count(*)::int from agent_orders"), 2);
    assert.equal(await one("select count(*)::int from agent_notification_queue"), 2);
    const alert = await one("select claim_chat_notification($1,$2)", [id(1), id(11)]);
    assert.equal(alert.event, 'manager_cod');
    assert.equal(alert.attempts, 1);
    await db.query("update agent_notification_queue set retry_at=now()-interval '1 minute' where id=$1", [alert.id]);
    assert.equal((await one("select claim_chat_notification($1,$2)", [id(1), id(12)])).attempts, 2);
    const update = (user, position = 0) => db.query("select * from agent_update_managed_order($1,$2,(select id from agent_orders order by order_number limit 1 offset $3),'cancel')", [id(1), id(user), position]);
    assert.equal((await update(44)).rows.length, 0);
    assert.equal((await update(3)).rows.length, 1);
    assert.equal((await update(3)).rows.length, 0);
    assert.equal(await one("select count(*)::int from agent_notification_queue where event='cancelled'"), 1);

    const guard = () => one("select agent_check_ai_turn($1,$2,false)", [id(1), id(4)]);
    assert.equal(await guard(), 'allowed');
    assert.equal(await guard(), 'allowed');
    for (let i = 0; i < 3; i++) {
        const lag = await one("select schedule_agent_ai_call(6000)");
        assert.ok(lag >= 6000 * i - 300);
    }
    console.log('PASS: atomic rollback, duplicate event replay, typed/guided checkout, FIFO, cancellation, refunds, retry, pacing, rapid turns');
    await db.exec("update agent_orders set payment_method='online_transfer', payment_status='verification_pending' where order_status='received'");
    const transfer = await one("select to_jsonb(t) from smartdine_pending_chat_transfers t");
    assert.equal(transfer.delivery_address, addr);
    assert.equal(Number(transfer.delivery_fee), 100);
    assert.deepEqual(transfer.items, lines);
    assert.equal((await update(3, 1)).rows.length, 0);
    const orderId = await one("select id from agent_orders where payment_status='verification_pending'");
    const manage = async action => (await db.query("select * from agent_update_managed_order($1,$2,$3,$4)", [id(1), id(3), orderId, action])).rows.length;
    assert.equal(await manage('dispatch'), 0);
    assert.equal(await manage('reject'), 1);
    assert.equal(await manage('approve'), 0);
    await db.query("update agent_orders set payment_status='verification_pending' where id=$1", [orderId]);
    assert.equal(await manage('approve'), 1);
    assert.equal(await manage('approve'), 0);
    assert.equal(await manage('cancel'), 0);
    const refund = (actor, returned) => one("select record_chat_order_refund($1,$2,'Test returned funds',$3)", [orderId, id(actor), returned]);
    assert.equal(await refund(44, true), 'not_found');
    assert.equal(await refund(3, false), 'confirmation_required');
    assert.equal(await refund(3, true), 'recorded');
    assert.equal(await refund(3, true), 'already_refunded');
    assert.equal(await one("select count(*)::int from agent_notification_queue where event='refunded'"), 1);
    assert.equal(await one("select count(*)::int from agent_notification_queue where event='cancelled'"), 1);
    assert.equal(await manage('dispatch'), 0);
    await db.close();
})().catch(err => { console.error(err.message, err.detail, err.where); process.exitCode = 1; });
