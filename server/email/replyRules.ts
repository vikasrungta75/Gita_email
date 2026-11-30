/**
 * Fixed rules for every reply, applied in code and given to Claude:
 *  - the reply is entirely in Hindi when the reader wrote in Hindi, otherwise in English;
 *  - a request for free books gets the exact wording below;
 *  - no "formal quotation" wording: prices go in the price table in the email itself;
 *  - availability is "Available" or "Currently unavailable", never a stock count;
 *  - every purchase reply carries the website and Amazon links kept in Settings → Reply drafts.
 */
export const FREE_BOOKS_EN = 'Gita Press does not have a policy of providing books free of charge for distribution. Our books are available at very affordable prices.';
export const FREE_BOOKS_HI = 'गीता प्रेस की निःशुल्क वितरण हेतु पुस्तकें उपलब्ध कराने की नीति नहीं है। हमारी पुस्तकें अत्यंत सुलभ मूल्य पर उपलब्ध हैं।';

export const DEFAULT_WEBSITE = 'https://www.gitapress.org';

/** The ordering links from Settings → Reply drafts (the website defaults to gitapress.org; Amazon has no default). */
export function purchaseLinks(settings: Record<string, any>): { website: string; amazon: string } {
	const l = settings?.purchaseLinks || {};
	return { website: String(l.website ?? DEFAULT_WEBSITE).trim(), amazon: String(l.amazon || '').trim() };
}

/** Words that must not appear in a reply (quotation wording). */
export const QUOTATION_WORDS = /\b(formal\s+)?quotation\b|\bquote\s*(no\.?|number)\b|कोटेशन|उद्धरण\s*पत्र/i;
/** A stock count in a reply: "120 copies available", "स्टॉक में 50". */
export const STOCK_COUNT = /\b\d[\d,]*\s*(copies|copy|nos|pcs)\s*(are\s*)?(available|in stock|left)\b|\bin stock\s*:?\s*\d|स्टॉक\s*में\s*\d|\d[\d,]*\s*प्रतियाँ\s*उपलब्ध/i;

export const REPLY_RULES = `Rules for every reply:
- Write the whole reply in the reader's language: entirely in Hindi (Devanagari) when the reader wrote in Hindi, otherwise entirely in English. Do not mix languages.
- If the reader asks for books free of charge, include this sentence exactly as written (English): "${FREE_BOOKS_EN}" or (Hindi): "${FREE_BOOKS_HI}"
- Never use the words "quotation", "formal quotation" or "quote number". Prices are given in the price table inside the email.
- Never state stock counts or numbers of copies in stock. Say only "Available" or "Currently unavailable" (Hindi: "उपलब्ध" / "अभी उपलब्ध नहीं").
- Never invent or change a price, total, discount, postage, date, order number, tracking number, link or bank detail. Use only the facts given.
- Keep the line ${'{{PRICE_TABLE}}'} exactly where it is, on its own line: it is replaced by the price table.
- Keep every [[provide: …]] item exactly as written: they are questions staff must answer before sending.
- Keep every [[ok: …]] value exactly as written, including the [[ok: and ]] markers.
- Keep the greeting and the signature block as they are.`;
