/**
 * What Claude reads out of every email for Gita Press, as structured JSON: the tab it belongs in (category and
 * sub-tag), the language, how sure it is, the books with quantities, the reader's name and place, order, tracking
 * and Kalyan numbers, the attachments mentioned, the documents worth attaching, and its reasoning.
 *
 * The category comes straight from Claude. The definitions below are the rules it follows; corrections made by
 * staff in the Needs review tab are added to the prompt as examples, so the same mistake is not repeated.
 * Prices and availability are never taken from Claude: they are looked up in code from the book list and stock.
 */
import { q } from '../db';

export const GITA_CATEGORIES = ['order_status', 'order_issues', 'kalyan', 'bulk_order', 'retail_order', 'international', 'vendor', 'others', 'no_reply'] as const;
export type GitaCategory = (typeof GITA_CATEGORIES)[number];

export const GITA_SUBTAGS: Record<string, string[]> = {
	order_issues: ['not_received', 'damaged_wrong', 'payment_refund', 'cancellation', 'others'],
	kalyan: ['membership_status', 'delivery_status', 'new_request', 'others'],
	retail_order: ['free_books'],
};

/** Bump to have Claude read every unanswered email again (they stay visible meanwhile). */
export const ANALYSIS_VERSION = 2;

/** The rules for each category, in the words staff can edit later (Master data → Skills & Knowledge). */
export const CATEGORY_DEFINITIONS = `Categories (pick exactly one):
- order_status: the reader asks where an order they already placed is, when it will be dispatched or arrive, or for its tracking number or status. Not a new order, even if the word "order" appears. Not damage or non-receipt after the expected time (that is order_issues).
- order_issues: a problem with an order already placed. sub_tag not_received (not delivered after the expected time), damaged_wrong (damaged, torn, wrong book, wrong language, missing pages), payment_refund (money deducted but no order, refund asked, double payment), cancellation (wants to cancel), others.
- kalyan: anything about Kalyan magazine or Kalyan-Kalpataru. sub_tag membership_status (subscription status, renewal, expiry, fees), delivery_status (an issue not received, dispatch, registered post), new_request (wants to subscribe), others.
- bulk_order: the reader explicitly asks to BUY books in quantity, for distribution, an event, a temple, a school, a shop or resale, e.g. "50 copies of Sundarkand", "we need 500 Gitas for a yagya", a bookseller or distributor asking for stock or trade terms. There must be an explicit request to purchase books in bulk. Never bulk_order for: banks, insurance, software, printing, paper, advertising, marketing, account-opening or any other business offering ITS OWN services or products to Gita Press (that is vendor); order tracking or status questions (order_status); a single reader buying a few books (retail_order).
- retail_order: a reader wants to buy one or a few books, asks a price, asks whether a book is available, or how to order. sub_tag free_books when they ask for books free of charge (for distribution, a library, a temple, prisoners, students and so on).
- international: the reader is outside India and wants to buy books, asks about shipping abroad, or has an order sent abroad.
- vendor: a business or person offering, pitching or selling something TO Gita Press, or proposing a partnership: banks (account opening, loans, payment gateways, corporate salary accounts), insurance, software, printing machines, paper, ink, advertising, SEO, exhibitions, recruitment agencies, logistics companies offering their services. They are not customers. Not for reply unless staff decide otherwise.
- others: a genuine reader or well-wisher whose email fits none of the above (suggestions on content or printing, spiritual questions, seva, job applications, feedback, address enquiries).
- no_reply: automated notifications, newsletters, delivery receipts, internal staff threads, spam, out-of-office replies; nothing to answer.

needs_review: true when you are not sure (confidence below 0.7), when two categories fit equally, when the email asks for several unrelated things, or when it looks like a bulk order but you are not certain the reader wants to buy. review_reason: one short sentence a person can read in the list.

books: every book the reader names, with the quantity they asked for. Quantities are written in many ways: "50 copies of Sundarkand", "Sundarkand – 100 nos", "Gita x 20", "२० प्रति", "दो पुस्तकें", "a dozen". qty_stated false and qty 1 when no quantity is given. Use the code when they give one (e.g. "code 6", "1388"). Never add books they did not ask for. Never give prices or stock: those come from Gita Press records.

language: hi when the reader wrote mainly in Hindi (Devanagari or Hindi in Roman letters), en for English, mixed when it is truly half and half.`;

export interface GitaAnalysis {
	category: GitaCategory;
	sub_tag: string;
	language: 'hi' | 'en' | 'mixed';
	confidence: number;
	needs_review: boolean;
	review_reason: string;
	books: { title: string; code: string; qty: number; qty_stated: boolean }[];
	customer: { name: string; city: string; state: string; pin: string; country: string };
	order_numbers: string[];
	tracking_numbers: string[];
	kalyan_numbers: string[];
	attachments_referenced: string[];
	suggested_documents: string[];
	reasoning: string;
}

export const GITA_SCHEMA = {
	type: 'object',
	description: 'Gita Press classification and extraction. Follow the category rules in the instructions exactly.',
	properties: {
		category: { type: 'string', enum: [...GITA_CATEGORIES] },
		sub_tag: { type: 'string', description: 'For order_issues, kalyan or retail_order (free_books) only; otherwise empty.' },
		language: { type: 'string', enum: ['hi', 'en', 'mixed'] },
		confidence: { type: 'number', description: '0 to 1: how sure you are of the category.' },
		needs_review: { type: 'boolean' },
		review_reason: { type: 'string', description: 'Why a person should check the category; empty when needs_review is false.' },
		books: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					title: { type: 'string', description: 'The book as the reader wrote it (Hindi or English).' },
					code: { type: 'string', description: 'Gita Press book code if the reader gave one, else empty.' },
					qty: { type: 'integer', description: 'Copies asked for; 1 when none stated.' },
					qty_stated: { type: 'boolean', description: 'false when the reader gave no quantity.' },
				},
				required: ['title', 'code', 'qty', 'qty_stated'],
			},
		},
		customer: {
			type: 'object',
			properties: { name: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, pin: { type: 'string' }, country: { type: 'string' } },
			required: ['name', 'city', 'state', 'pin', 'country'],
		},
		order_numbers: { type: 'array', items: { type: 'string' } },
		tracking_numbers: { type: 'array', items: { type: 'string' } },
		kalyan_numbers: { type: 'array', items: { type: 'string' }, description: 'Kalyan customer or subscriber numbers.' },
		attachments_referenced: { type: 'array', items: { type: 'string' }, description: 'Files the reader says they attached or refers to.' },
		suggested_documents: { type: 'array', items: { type: 'string' }, description: 'Standard documents worth attaching to the reply, by name from the list given (may be empty).' },
		reasoning: { type: 'string', description: 'Two or three sentences: why this category, and anything unusual.' },
	},
	required: ['category', 'sub_tag', 'language', 'confidence', 'needs_review', 'review_reason', 'books', 'customer', 'order_numbers', 'tracking_numbers', 'kalyan_numbers', 'attachments_referenced', 'suggested_documents', 'reasoning'],
} as const;

const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const strs = (v: unknown, n = 10) => (Array.isArray(v) ? v.map((x) => str(x, 80)).filter(Boolean).slice(0, n) : []);

/** Checks Claude's output; anything unexpected becomes a safe value and sends the email to Needs review. */
export function coerceGita(raw: any): GitaAnalysis | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const known = (GITA_CATEGORIES as readonly string[]).includes(raw.category);
	const category = (known ? raw.category : 'others') as GitaCategory;
	const subs = GITA_SUBTAGS[category] || [];
	let sub = str(raw.sub_tag, 40);
	if (!subs.includes(sub)) sub = category === 'order_issues' || category === 'kalyan' ? 'others' : '';
	const conf = Number(raw.confidence);
	const confidence = Number.isFinite(conf) ? Math.max(0, Math.min(1, conf > 1 ? conf / 100 : conf)) : 0.5;
	const needs = !known || !!raw.needs_review || confidence < 0.6;
	const books = (Array.isArray(raw.books) ? raw.books : []).filter((b: any) => b && (str(b.title) || str(b.code))).slice(0, 40).map((b: any) => {
		const n = Math.round(Number(b.qty));
		const stated = !!b.qty_stated && Number.isFinite(n) && n > 0;
		return { title: str(b.title, 160), code: str(b.code, 20), qty: stated ? Math.min(n, 100000) : 1, qty_stated: stated };
	});
	const c = raw.customer && typeof raw.customer === 'object' ? raw.customer : {};
	return {
		category, sub_tag: sub,
		language: (['hi', 'en', 'mixed'] as const).includes(raw.language) ? raw.language : 'en',
		confidence, needs_review: needs,
		review_reason: needs ? (str(raw.review_reason, 300) || (!known ? 'Claude did not give a known category' : `Claude is ${Math.round(confidence * 100)}% sure`)) : '',
		books,
		customer: { name: str(c.name, 120), city: str(c.city, 80), state: str(c.state, 80), pin: str(c.pin, 10).replace(/\D/g, ''), country: str(c.country, 60) },
		order_numbers: strs(raw.order_numbers), tracking_numbers: strs(raw.tracking_numbers), kalyan_numbers: strs(raw.kalyan_numbers),
		attachments_referenced: strs(raw.attachments_referenced), suggested_documents: strs(raw.suggested_documents),
		reasoning: str(raw.reasoning, 800),
	};
}

/** The latest corrections staff made, as examples for the prompt. */
export async function correctionExamples(orgId: number, limit = 12): Promise<string> {
	const rows = await q<any>(
		`select subject, snippet, from_category, to_category, to_sub_tag, note from classification_corrections where org_id=$1 and active order by created_at desc limit $2`, [orgId, limit]).catch(() => []);
	if (!rows.length) return '';
	return `Corrections made by Gita Press staff (follow them for similar emails):\n${rows.map((r: any) =>
		`- "${String(r.subject || '').slice(0, 100)}" — ${String(r.snippet || '').replace(/\s+/g, ' ').slice(0, 220)} → ${r.to_category}${r.to_sub_tag ? `/${r.to_sub_tag}` : ''} (not ${r.from_category})${r.note ? `. ${r.note}` : ''}`).join('\n')}`;
}

/** Category → the tab (primary group) and sub-tags in Emails, and whether a reply is needed. */
export function groupFor(g: GitaAnalysis): { group: string; subTags: string[]; notForReply: boolean } {
	switch (g.category) {
		case 'no_reply': return { group: 'others', subTags: [], notForReply: true };
		case 'vendor': return { group: 'vendor', subTags: [], notForReply: true };
		default: return { group: g.category, subTags: g.sub_tag ? [g.sub_tag] : [], notForReply: false };
	}
}
