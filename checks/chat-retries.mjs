import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const fs = require("node:fs"), ts = require("typescript"), assert = require("node:assert/strict");
const load = (name, overrides = {}) => {
    const src = fs.readFileSync('smartdine-agent/src/lib/' + name + '.ts', 'utf8');
    const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
    const instance = { exports: {} };
    new Function("require", "module", "exports", js)(name => name === "server-only" ? {} : overrides[name] ?? require(name), instance, instance.exports);
    return instance.exports;
};
const { looksLikeAddress } = load("address");
for (const text of ['How long will delivery take?', 'can you deliver in 20 minutes', 'Bhai order kitni der main aayega', 'how much is delivery in block 5', 'I want to add 2 more burgers?', 'Please cancel my order', 'kya aap block 8 aate hain?', 'کیا آپ ڈیلیوری کرتے ہیں؟'])
    assert.equal(looksLikeAddress(text), false, text);
for (const text of ['House 13, Street 6, DHA Lahore', 'Flat 4, G-11 Islamabad', 'مکان ۲۵، گلی ۴، لاہور'])
    assert.equal(looksLikeAddress(text), true, text);
const state = { cart: [], orders: [], responses: new Map(), queue: [] };
let lost = false, alertAttempt = 0, job = null;
const database = { from(table) {
        if (table === 'agent_drafts') {
            const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { items: structuredClone(state.cart), status: 'draft' } }) };
            return q;
        }
        if (table === 'agent_notification_queue') {
            const q = { update: obj => { Object.assign(job, obj); return q; }, eq: () => q };
            return q;
        }
        const q = { update: () => q, eq: () => q, is: () => q };
        return q;
    }, rpc: async (name, args) => {
        if (name === 'claim_agent_turn')
            return { data: state.responses.has(args.message_key_arg) ? { cached: state.responses.get(args.message_key_arg) } : { id: args.message_key_arg } };
        if (name === 'finish_agent_turn') {
            const { changes, result, turn_id } = args;
            state.responses.set(turn_id, result);
            if (changes.order)
                state.orders.push(changes.order);
            state.cart = changes.draft?.items ?? state.cart;
            if (lost) {
                lost = false;
                throw Error("simulated disconnect");
            }
            return { data: null };
        }
        if (name === 'reserve_chat_order_number')
            return { data: 7 };
        if (name === 'claim_chat_notification')
            return { data: job && !job.sent_at && Date.parse(job.retry_at) <= Date.now() ? job : null };
        throw Error(name);
    } };
const deps = { './db': { db: () => database, restaurantId: () => 'restaurant' } };
const turns = load('turn', deps);
deps['./turn'] = turns;
const cart = load('cart', deps);
deps['./cart'] = cart;
deps['./menuOptions'] = { resolveOptions: async () => [] };
const orders = load("orders", { ...deps, './cart': { ...cart, lookupMenuItem: async () => ({ id: 'dish', is_available: true, price: 300 }) } });
(async () => {
    const add = async () => {
        const draft = await cart.getDraft('conv');
        if (draft.items.length)
            draft.items[0].quantity++;
        else
            draft.items.push({ name: 'Pizza', menu_item_id: 'dish', quantity: 1, unit_price: 300 });
        await cart.saveDraft('conv', draft);
        return { reply: 'Pizza', conversationId: 'conv' };
    };
    await assert.rejects(turns.runTurn('conv', 'whatsapp:add', async () => { await add(); throw Error("Gemini round 2 failed"); }));
    assert.equal(state.cart.length, 0);
    await turns.runTurn("conv", "whatsapp:add", add);
    assert.equal(state.cart[0].quantity, 1);
    lost = true;
    const typed = async () => {
        const result = await orders.placeOrder({ restaurant: { id: 'restaurant', currency: 'PKR', deliveryFee: 100 }, conversationId: 'conv', customerRef: 'demo', customerName: null, customerPhone: null, fulfillment: 'delivery', deliveryAddress: '12 Test Road, area 6', paymentMethod: 'cod', channel: 'whatsapp' });
        assert.equal(result.ok, true);
        return { reply: 'Order #' + result.order.orderNumber, conversationId: 'conv' };
    };
    await assert.rejects(turns.runTurn('conv', 'whatsapp:buy', typed));
    assert.equal((await turns.runTurn('conv', 'whatsapp:buy', typed)).reply, 'Order #7');
    assert.equal(state.orders.length, 1);
    assert.equal(state.orders[0].total_amount, 400);
    assert.equal(state.cart.length, 0);
    job = { id: 'job', number: 7, event: 'manager_cod', to: 'fake', lines: [], status: 'received', attempts: 1, retry_at: new Date(0).toISOString() };
    const alerts = load('orderAlerts', { ...deps, './whatsapp': { sendWhatsApp: async (...args) => { assert.equal(args[2].required, true); if (++alertAttempt === 1)
                throw Error('Offline'); } } });
    await alerts.drainOrderAlerts();
    assert.equal(alertAttempt, 1);
    assert.ok(new Date(job.retry_at) > new Date());
    job.retry_at = new Date(0).toISOString();
    await alerts.drainOrderAlerts();
    assert.ok(job.sent_at);
    await alerts.drainOrderAlerts();
    assert.equal(alertAttempt, 2);
    console.log("PASS: staged cart after failed Gemini call, repeated typed order after lost commit reply, address validation, alert retry and completion.");
})().catch(error => { console.error(error.message, error.stack?.split('\n').slice(1, 4)); process.exitCode = 1; });
