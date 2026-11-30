/**
 * The stages of a bulk order in the Bulk orders tab. Prices go to the reader in the price table inside the reply
 * (server/email/prices.ts); there is no separate quotation document.
 */
export const STAGES = [
	{ key: 'received', label: 'Request received' },
	{ key: 'preparing', label: 'In preparation' },
	{ key: 'quote_sent', label: 'Prices sent' },
	{ key: 'confirmed', label: 'Confirmed' },
	{ key: 'paid', label: 'Payment received' },
	{ key: 'dispatched', label: 'Dispatched' },
	{ key: 'closed', label: 'Closed' },
];
export const STAGE_KEYS = STAGES.map((s) => s.key);
