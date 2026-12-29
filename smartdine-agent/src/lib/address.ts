// Questions and instructions should never become a shipping destination.
export function looksLikeAddress(text: string) {
  const value = text.trim();
  if (value.length < 12 || value.length > 300 || /[?؟]/.test(value)) return false;
  if (/^(?:what\b|where\b|when\b|which\b|how\b|why\b|is |are |can |could |do |does |will |would |please (?:tell|show)|kya |kab |kitn|kidhar|kahan|kia |کیسے|کیا|کتنا|کب)/iu.test(value)) return false;
  if (/\b(?:what|where|when|which|how|why|kya|kia|kab|kahan|charges?|price|discount|eta|minutes?|payment|refund|cancel|menu|track|kitn[aeiy]|deliver karte|available)\b/iu.test(value)) return false;
  const words = value.match(/\p{L}+/gu) ?? [];
  if (/\b(?:i want|i need|add|remove|change|send me|please send|my order|mera order|mujhe|chahiye|chahta|chahye)\b/iu.test(value)) return false;
  return words.length >= 2 && (/\p{N}/u.test(value) || /\b(?:house|flat|floor|street|st|road|rd|lane|avenue|block|sector|gali|mohalla|plot|shop|phase|apartment|building|chowk|colony|market|society|town|near|opposite)\b|گلی|مکان|سڑک|بلاک|محلہ|روڈ/iu.test(value));
}
