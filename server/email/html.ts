/**
 * The original email, shown faithfully but safely. HTML is sanitised on the server (no scripts, styles that can run
 * code, forms, frames or event handlers), remote images are blocked (they are often tracking pixels) unless asked for,
 * inline images (cid:) are embedded, and links open in a new tab. The page shows it in a sandboxed frame with no
 * scripts, so its CSS cannot reach the app.
 */
import sanitizeHtml from 'sanitize-html';

const TAGS = ['a', 'abbr', 'b', 'bdi', 'bdo', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em',
	'figcaption', 'figure', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strike',
	'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul', 'wbr', 'style'];
const CELL = ['align', 'valign', 'width', 'height', 'bgcolor', 'colspan', 'rowspan', 'nowrap', 'style', 'class', 'dir', 'lang'];

export interface SafeHtml { html: string; blockedImages: number }

/** Sanitises an email's HTML. `inline` maps a cid to a data: URL; remote images are dropped unless allowed. */
export function sanitizeEmailHtml(raw: string, opts: { inline?: Record<string, string>; remoteImages?: boolean } = {}): SafeHtml {
	let blocked = 0;
	const html = sanitizeHtml(raw, {
		allowedTags: TAGS,
		allowedAttributes: {
			'*': ['style', 'class', 'dir', 'lang', 'title', 'align'],
			a: ['href', 'name', 'target', 'rel', 'style', 'class'],
			img: ['src', 'alt', 'width', 'height', 'style', 'class', 'border'],
			font: ['color', 'face', 'size', 'style'],
			table: ['border', 'cellpadding', 'cellspacing', 'width', 'bgcolor', 'align', 'style', 'class', 'dir'],
			td: CELL, th: CELL, tr: ['align', 'valign', 'bgcolor', 'style', 'class'], col: ['span', 'width', 'style'], colgroup: ['span', 'width', 'style'],
			ol: ['start', 'type', 'style'], li: ['value', 'style'],
		},
		allowedSchemes: ['http', 'https', 'mailto', 'tel', 'cid', 'data'],
		allowedSchemesByTag: { img: ['cid', 'data', 'http', 'https'], a: ['http', 'https', 'mailto', 'tel'] },
		allowedSchemesAppliedToAttributes: ['href', 'src'],
		allowProtocolRelative: false,
		// <style> blocks are kept only as text inside the sandboxed frame; scripts, frames, forms and objects are removed with their content
		nonTextTags: ['script', 'textarea', 'option', 'noscript', 'title', 'head', 'iframe', 'object', 'embed', 'form', 'select', 'button', 'svg', 'math'],
		allowVulnerableTags: true,
		transformTags: {
			a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
			img: (tagName, attribs) => {
				const src = attribs.src || '';
				if (/^cid:/i.test(src)) {
					const data = opts.inline?.[src.slice(4).replace(/[<>]/g, '').trim()];
					return data ? { tagName, attribs: { ...attribs, src: data } } : { tagName: 'span', attribs: { class: 'gm-missing-image' }, text: `[image${attribs.alt ? `: ${attribs.alt}` : ''}]` };
				}
				if (/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) return { tagName, attribs };
				if (/^https?:/i.test(src) && opts.remoteImages) return { tagName, attribs };
				blocked++;
				const tiny = (Number(attribs.width) || 99) <= 2 || (Number(attribs.height) || 99) <= 2;
				return tiny ? { tagName: 'span', attribs: {} } : { tagName: 'span', attribs: { class: 'gm-blocked-image' }, text: `[image${attribs.alt ? `: ${attribs.alt}` : ''}]` };
			},
		},
	});
	// CSS that could load remote content (url(), @import, expressions) is removed
	const css = html.replace(/@import[^;]*;?/gi, '').replace(/url\s*\(\s*(['"]?)(?!data:)[^)]*\1\s*\)/gi, 'none').replace(/expression\s*\(/gi, '(');
	return { html: css, blockedImages: blocked };
}

/** A plain-text email shown as HTML: escaped, line breaks kept, links clickable, quoted lines dimmed. */
export function plainToHtml(text: string): string {
	const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
	return `<div style="white-space:pre-wrap">${text.split(/\r?\n/).map((l) => {
		const h = esc(l).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
		return /^\s*&gt;/.test(h) ? `<span style="color:#64748b">${h}</span>` : h;
	}).join('\n')}</div>`;
}

/** The page put in the sandboxed frame: the email, with a readable default style that the email's own CSS can override. */
export function frameDocument(body: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
html,body{margin:0;padding:0;background:#fff;color:#1e293b;font:14px/1.55 Arial,'Noto Sans','Noto Sans Devanagari','Mangal',sans-serif;word-wrap:break-word;overflow-wrap:anywhere}
body{padding:2px 4px}table{border-collapse:collapse;max-width:100%}td,th{vertical-align:top}img{max-width:100%;height:auto}
blockquote{margin:0 0 0 8px;padding-left:10px;border-left:3px solid #e2e8f0;color:#475569}pre{white-space:pre-wrap}
body.hide-quotes .gmail_quote,body.hide-quotes blockquote[type=cite],body.hide-quotes .gmail_extra,body.hide-quotes #divRplyFwdMsg,body.hide-quotes #divRplyFwdMsg~*,body.hide-quotes .yahoo_quoted{display:none!important}
.gm-blocked-image,.gm-missing-image{display:inline-block;padding:1px 6px;border:1px dashed #cbd5e1;border-radius:4px;color:#64748b;font-size:11px}
</style></head><body>${body}</body></html>`;
}
