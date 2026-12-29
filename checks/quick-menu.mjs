import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const source = readFileSync("smartdine-agent/src/lib/quickMenu.ts", "utf8");
const exports = {};
const code = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
new Function("exports", code)(exports);
const { menuIntent, matchMenuRequest, menuSuggestions } = exports;

const makeDish = (name, price, labels = []) => ({
  id: name, name, price, is_available: true,
  options: labels.map(([label, amount]) => ({ label, price: amount, menu_item_id: name })),
});
const menu = [
  makeDish("Rice Bowl", 470),
  makeDish("Soft Drink", 120),
  makeDish("Grilled Sandwich", 380, [["No mayo", 0], ["Extra cheese", 75]]),
  makeDish("Bean Burger", 540),
];
function match(text, items = menu) {
  const intent = menuIntent(text);
  if (!intent || intent.action === "suggest") return null;
  const lines = matchMenuRequest(intent, items);
  return lines && { action: intent.action, lines };
}

test("separate typed adds, removals and dish price questions in both languages", () => {
  const typed = match("Bhai 2 bean burgers cart mein daal do");
  assert.equal(typed.action, "add");
  assert.equal(typed.lines[0].quantity, 2);
  const custom = match("Please add a Grilled Sandwich without mayo to my cart.");
  assert.equal(custom.lines[0].option.label, "No mayo");
  assert.equal(match("Add 1 Grilled Sandwich with extra cheese").lines[0].option.price, 75);

  for (const text of ["Rice bowl aur soft drink ki price batao?", "How much is a rice bowl with a soft drink?"]) {
    const quote = match(text);
    assert.equal(quote.action, "quote");
    assert.deepEqual(quote.lines.map(line => line.item.price), [470, 120]);
  }
  const unsupported = match("Mujhe 2 grilled sandwiches bina onion chahiye, pehle price batao");
  assert.equal(unsupported.action, "quote");
  assert.equal(unsupported.lines[0].unavailableOption, "bina onion");
  assert.equal(unsupported.lines[0].quantity, 2);
});

test("defer ambiguity, delivery details, conditional orders and unknown dishes", () => {
  for (const text of [
    "Add a sandwich", "Add bean burger?", "Don't add a bean burger",
    "Add a bean burger if it's under 400", "Add 2 rice bowls and 1 burger",
    "Add a rice bowl, 12 Test Road delivery COD", "Price of fries", "1", "yes", "flow:confirm:123",
  ]) assert.equal(match(text), null, text);
  assert.equal(match("Add a Rice Bowl", [...menu, ...menu]), null);
  assert.equal(match("Add one Rice Bowl", [{...menu[0], is_available:false}]), null);
  assert.equal(match("Add one Rice Bowl", [makeDish("Rice Bowl", 520)]).lines[0].item.price, 520);
});

test("budget, drinks and unconfirmed spice levels use only supplied facts", () => {
  const suggest = message => menuSuggestions(menuIntent(message), menu, n => "PKR " + n);
  assert.deepEqual(suggest("400 se kam mein kya milega?").items.map(i => i.name), ["Grilled Sandwich"]);
  assert.deepEqual(suggest("What drinks do you recommend?").items.map(i => i.name), ["Soft Drink"]);
  const spicy = suggest("What would you suggest that's spicy but not a burger?");
  assert.ok(spicy.items.every(item => !item.name.includes("Burger")));
  assert.match(spicy.reply, /spice levels/);
  for (const question of ["What drinks are gluten free?", "What drinks should I order with my nut allergy?", "Please refund my drinks order"]) {
    assert.equal(menuIntent(question), null);
  }
});
