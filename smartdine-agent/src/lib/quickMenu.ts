import type { MenuItem } from "./cart";
import type { menuOptions } from "./menuOptions";

type Option = Awaited<ReturnType<typeof menuOptions>>[number];
type Dish = MenuItem & { description?: string | null; options: Option[] };
export type MenuLine = { item: Dish; quantity: number; option?: Option; unavailableOption?: string };
type ExactRequest = { action: "add" | "quote"; body: string; romanUrdu: boolean };
export type MenuIntent = ExactRequest | Suggestion;

// Only exact requests qualify. Defer unfamiliar phrasing and checkout details to the agent.
export function menuIntent(message: string): MenuIntent | null {
  if (message.length > 240) return null;
  const text = message.trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ")
    .replace(/^(?:please|bhai|bro|yaar|salam|hi|hello)[, ]+/, "");
  const romanUrdu = /\b(?:aur|ki|ka|mein|main|daal|dalo|kardo|chahiye|batao|kitne|bina|bataiye|batayenge)\b/.test(text);

  const question = text.match(/^(?:how much (?:is|are|for|does)|price (?:of|for)|what(?:'s| is) the price of) (.+)$/)
    ?? text.match(/^(.+?) (?:ka |ki |ke )?(?:prices?|rates?|cost|qeemat|keemat)(?: (?:please|batao|bata dein|batayenge|batayein|batayen|batayengein|bataenge|batain|kitni hai|kya hai))?$/)
    ?? text.match(/^(.+?) (?:kitne ka hai|kitne ki hai|kitnay ka hai)$/);
  if (question) {
    const body = question[1].replace(/ cost$/, "").replace(/[, ]+(?:pehle|pehlay|first)$/, "")
      .replace(/ chahiye$/, "").replace(/^(?:mujhe|mujhay|mujhy) /, "");
    return { action: "quote", body, romanUrdu };
  }

  if (/[?؟]/.test(message)) return suggestion(text, romanUrdu);
  const add = text.match(/^add (.+?)(?: to (?:my |the )?(?:cart|basket|order))?(?: please)?$/)
    ?? text.match(/^(.+?) (?:cart (?:me|main|mein) )?(?:add kar do|add kardo|daal do|dal do|daal den|daal dein|ڈال دو)$/)
    ?? text.match(/^(?:mujhe|mujhay|mujhy) (.+) (?:chahiye|chahye|chahiyen)$/);
  if (!add) return suggestion(text, romanUrdu);
  const body = add[1].replace(/^(?:mujhe|mujhay|mujhy) /, "");
  return { action: "add", body, romanUrdu };
}

const quantities = new Map([
  ["one", 1], ["a", 1], ["an", 1], ["ek", 1], ["aik", 1],
  ["two", 2], ["do", 2], ["three", 3], ["teen", 3], ["four", 4], ["five", 5],
]);

function removal(text: string) {
  return text.replace(/^(?:without|bina|baghair) /, "no ").replace(/ onions$/, " onion");
}

function parseLine(part: string, dishes: Dish[]): MenuLine | null {
  const words = part.trim().split(" ");
  const quantity = quantities.get(words[0]) ?? (/^(?:[1-9]|10)$/.test(words[0]) ? Number(words[0]) : null);
  const food = (quantity ? words.slice(1) : words).join(" ");
  const matches = dishes.flatMap(item => {
    const name = item.name.toLowerCase().trim().replace(/\s+/g, " ");
    if (!name || /^(?:[0-9]+|one|two|three|a|an) /.test(name) || !item.is_available) return [];
    const plural = name.endsWith("s") ? name : name + (/(?:ch|sh|x)$/.test(name) ? "es" : "s");
    const match = [name, plural].find(alias => food === alias || food.startsWith(alias + " "));
    return match ? [{ item, modifier: food.slice(match.length).trim() }] : [];
  });
  if (matches.length !== 1) return null;

  const { item, modifier } = matches[0];
  const line = { item, quantity: quantity ?? 1 };
  if (!modifier) return line;
  const label = modifier.replace(/^with /, "");
  if (!/^(?:extra|no|without|bina|baghair) /.test(label)) return null;
  const options = item.options.filter(o => removal(o.label.toLowerCase()) === removal(label));
  if (options.length === 1) return { ...line, option: options[0] };
  if (/^(?:no|without|bina|baghair|extra) [a-z]+$/.test(label)) return { ...line, unavailableOption: label };
  return null;
}

export function matchMenuRequest(request: ExactRequest, dishes: Dish[]) {
  const parts = request.action === "quote" ? request.body.split(/(?:, | (?:and|aur|&|\+) )/) : [request.body];
  if (parts.length > 5) return null;
  const lines: MenuLine[] = [];
  for (const part of parts) {
    const line = parseLine(part, dishes);
    if (line) {
      lines.push(line);
    } else if (request.action === "quote" && part.includes(" with ")) {
      const pair = part.split(" with ").map(dish => parseLine(dish, dishes));
      if (pair.length !== 2 || !pair[0] || !pair[1]) return null;
      lines.push(pair[0], pair[1]);
    } else {
      return null;
    }
  }
  return lines;
}

// Read-only recommendations use published menu facts. Leave dietary questions,
// order changes and requests needing more context to the full conversation.
type Suggestion = { action: "suggest"; romanUrdu: boolean; limit?: number; drinks: boolean; spicy: boolean; exclude?: string };

function suggestion(text: string, romanUrdu: boolean): Suggestion | null {
  if (!/\b(?:recommend|suggest|options?|what|how much|are there|kya|kuch|konsa|kounsa|dikhao|batao)\b/.test(text)) return null;
  if (/\b(?:add|send|order|cancel|deliver\w*|remove|checkout|cart|refund|complaint)\b/.test(text)) return null;
  if (/\b(?:charge|support|allerg\w*|gluten|vegan|vegetarian|halal|dairy|nuts?|sugar|free)\b/.test(text)) return null;
  if (/\b(?:diet|except|without|bina|only|cheapest|at least|veggies?|lactose|meatless|sensitive)\b/.test(text)) return null;
  if (/\b(?:alerg\w*|child|children|medical|religious|diabet\w*|rider|booking|customi[sz]\w*)\b/.test(text)) return null;

  const under = text.match(/\b(?:under|below|less than) (?:pkr |rs\.? )?(\d{2,6})\b/)
    ?? text.match(/\b(\d{2,6}) (?:se|say) (?:kam|kum)\b/);
  if (/\d/.test(text) && (!under || /\d/.test(text.replace(under[0], "")))) return null;
  const drinks = /\b(?:drinks?|beverages?|peenay|peene)\b/.test(text);
  const spicy = /\b(?:spicy|teekha|teekhi|chatpata|chatpati)\b/.test(text);
  if (!drinks && !spicy && !under) return null;
  const exclude = text.match(/\b(?:not|no) (?:a )?([a-z]+)\b/)?.[1];
  if (/\b(?:don't|avoid|non|nahi|nahin|not very|not too|no extra)\b/.test(text) ||
      (exclude && (drinks || !spicy))) return null;
  return { action: "suggest", romanUrdu, drinks, spicy, limit: under ? Number(under[1]) : undefined, exclude };
}

export function menuSuggestions(request: Suggestion, dishes: Dish[], money: (n: number) => string) {
  const { limit, romanUrdu, drinks, spicy, exclude } = request;
  // Do not ignore an exclusion unless it identifies a dish on this menu.
  if (exclude && !dishes.some(item => item.name.toLowerCase().split(" ").includes(exclude.replace(/s$/, "")))) return null;
  const items = dishes.filter(item => {
    if (!item.is_available || (limit !== undefined && item.price >= limit)) return false;
    const name = item.name.toLowerCase();
    if (exclude && name.includes(exclude.replace(/s$/, ""))) return false;
    const beverage = /\b(?:drink|coffee|chai|juice|soda|tea|shake|water|lassi|lemonade|cola|smoothie|mojito|milkshake)\b/i.test(name);
    return drinks === beverage;
  }).sort((a, b) => a.price - b.price);
  if (!items.length) return null;

  const hot = spicy ? items.filter(item => /\b(?:spicy|fiery|teekha|teekhi)\b/i.test(item.name + " " + (item.description ?? ""))) : [];
  const shortlist = (hot.length ? hot : items).slice(0, 3);
  let heading: string;
  if (spicy && !hot.length) {
    heading = romanUrdu
      ? "Spice level menu pe nahi likha. Team se confirm kar sakte hain. Yeh options hain:" : "The menu doesn’t list spice levels. The team can check for you. Here are some options:";
  } else if (limit !== undefined) {
    heading = romanUrdu ? money(limit) + " se kam mein yeh options hain:" : "Here are some options under " + money(limit) + ":";
  } else if (drinks) {
    heading = romanUrdu ? "Yeh drinks available hain:" : "These drinks are available:";
  } else {
    heading = romanUrdu ? "Menu par yeh spicy hain:" : "These dishes are listed as spicy:";
  }
  const details = shortlist.map(dish => dish.name + " · " + money(dish.price));
  return { reply: [heading, ...details].join("\n"), items: shortlist };
}

// Direct, read-only answers for questions that can be verified from the
// restaurant settings or the dish description, without a model tool loop.
export function factsIntent(message: string) {
  const text = message.trim().toLowerCase();
  if (text.length > 200 || /\b(?:refund|complaint|cancel|allerg\w*|diet|halal|nut|gluten|lactose|vegan|vegetarian|medical|cart|add|remove|manager|complain|tracking|my order|mera order)\b/.test(text)) return null;
  if (/\b(?:pickup|pick up|takeaway|take away|collect|collection|khud le)\b/.test(text)
    && /\b(?:can i pay|payment methods?|how do i pay|payment kaise)\b/.test(text)) return "collection";
  if (/\b(?:compare|difference between|what(?:'s| is) in|describe|ingredients? in|farq|faraq)\b/.test(text)) return "describe";
  if (/\b(?:enough for|portions? size|serving size|kitne log|kitne band|(?:ek|aik) band[ae]y? ke liye)\b/.test(text)) return "portion";
  return null;
}

export function describeDishes(text: string, dishes: Dish[], money: (n: number) => string) {
  const query = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
  const terms = query.split(" ");
  const found = dishes.filter(item => item.is_available && (" " + query + " ").includes(" " + item.name.toLowerCase() + " "));
  const portion = factsIntent(text) === "portion";
  if (found.length < 1 || found.length > 3 || (portion && found.length !== 1)) return null;
  if (found.length === 1 && /\b(?:compare|difference|versus|vs|farq|faraq)\b/.test(text)) return null;
  const descriptions = found.map(item => item.name + " · " + money(item.price) +
    "\n" + (item.description?.trim() || "The restaurant hasn't shared a description yet."));
  const urdu = terms.some(t => ["liye", "mujhe", "agar", "farq", "faraq", "mein", "aur", "kitne"].includes(t));
  if (portion) {
    descriptions.push(urdu ? "Ek serving ka size team se confirm kar lein."
      : "The team can confirm the serving size before you order.");
  }
  return { reply: descriptions.join("\n\n"), items: found };
}
