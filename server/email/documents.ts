/**
 * Standard documents staff can attach to a reply: Payment information, Branch details, Discount structure, Book
 * list with prices, and any other PDF uploaded in Master data → Documents. Stored in the database (so the desktop and
 * the cloud server need no shared folder). Claude may suggest one for a reply; staff choose what is attached.
 */
import { one, q } from '../db';
import { HttpError } from '../http';

export const STANDARD_DOCUMENTS = [
	{ key: 'payment', name: 'Payment information', description: 'Bank account, UPI and how to pay' },
	{ key: 'branches', name: 'Branch details', description: 'Addresses and phone numbers of the Gita Press branches' },
	{ key: 'discount', name: 'Discount structure', description: 'Discounts on bulk orders and postage charges' },
	{ key: 'booklist', name: 'Book list with prices', description: 'The Suchi: every book with its code and price' },
];
const MAX = 10 * 1024 * 1024;

/** The four standard documents exist as named entries, ready for a PDF to be uploaded. */
export async function ensureStandardDocuments(orgId: number) {
	for (const d of STANDARD_DOCUMENTS) {
		await q(`insert into documents (org_id, key, name, description) values ($1,$2,$3,$4) on conflict (org_id, key) where key is not null do nothing`, [orgId, d.key, d.name, d.description]);
	}
}

export async function listDocuments(orgId: number) {
	await ensureStandardDocuments(orgId);
	return q<any>(`select id, key, name, description, filename, mime, size, (data is not null) as has_file, active, updated_at, updated_by, generated, generated_at from documents where org_id=$1 order by key is null, id`, [orgId]);
}

/** Names of the documents that can be attached now (for Claude's suggestions). */
export async function attachableNames(orgId: number): Promise<string[]> {
	return (await q<any>('select name from documents where org_id=$1 and active and data is not null order by id', [orgId]).catch(() => [])).map((r) => r.name);
}

const checkFile = (fileName: string, type: string, bytes: Uint8Array) => {
	if (!bytes.length) throw new HttpError(400, 'The file is empty');
	if (bytes.length > MAX) throw new HttpError(413, 'A document can be at most 10 MB');
	const isPdf = Buffer.from(bytes.subarray(0, 5)).toString() === '%PDF-';
	if (!isPdf) throw new HttpError(400, 'Upload a PDF file');
	return { filename: fileName.replace(/[\\/\r\n"]/g, '_').slice(0, 160) || 'document.pdf', mime: 'application/pdf', size: bytes.length, type };
};

export async function saveDocument(orgId: number, by: string, id: number | null, b: { name?: string; description?: string; fileName?: string; type?: string; bytes?: Uint8Array | null; active?: boolean }) {
	const name = b.name !== undefined ? String(b.name).trim().slice(0, 120) : undefined;
	if (name !== undefined && !name) throw new HttpError(400, 'Give the document a name');
	const f = b.bytes ? checkFile(String(b.fileName || 'document.pdf'), String(b.type || ''), b.bytes) : null;
	if (id === null) {
		if (!name) throw new HttpError(400, 'Give the document a name');
		if (!f) throw new HttpError(400, 'Choose a PDF to upload');
		const r = await one<any>(`insert into documents (org_id, name, description, filename, mime, size, data, updated_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
			[orgId, name, b.description ? String(b.description).slice(0, 300) : null, f.filename, f.mime, f.size, Buffer.from(b.bytes!), by]);
		return r!.id as number;
	}
	const cur = await one<any>('select id from documents where id=$1 and org_id=$2', [id, orgId]);
	if (!cur) throw new HttpError(404, 'Document not found');
	await q(`update documents set name=coalesce($3,name), description=coalesce($4,description), active=coalesce($5,active),
	           filename=coalesce($6,filename), mime=coalesce($7,mime), size=coalesce($8,size), data=coalesce($9,data), generated = generated and $9::bytea is null, updated_at=now(), updated_by=$10 where id=$1 and org_id=$2`,
		[id, orgId, name ?? null, b.description !== undefined ? String(b.description).slice(0, 300) : null, b.active ?? null, f?.filename ?? null, f?.mime ?? null, f?.size ?? null, f ? Buffer.from(b.bytes!) : null, by]);
	return id;
}

export async function deleteDocument(orgId: number, id: number) {
	const d = await one<any>('select key from documents where id=$1 and org_id=$2', [id, orgId]);
	if (!d) throw new HttpError(404, 'Document not found');
	// a standard document keeps its name and loses its file; any other document is removed
	if (d.key) await q('update documents set data=null, filename=null, mime=null, size=null, generated=false, updated_at=now() where id=$1', [id]);
	else await q('delete from documents where id=$1', [id]);
	// drafts no longer attach it
	await q(`update reply_drafts set attachments = coalesce((select jsonb_agg(a) from jsonb_array_elements(attachments) a where not (a->>'kind' = 'document' and (a->>'id')::bigint = $2)), '[]'::jsonb)
	         where org_id=$1 and status in ('draft','queued') and attachments @> $3::jsonb`, [orgId, id, JSON.stringify([{ kind: 'document', id }])]);
}

/** The documents chosen for a draft, checked against the organisation. */
export async function chooseDocuments(orgId: number, ids: number[]) {
	const clean = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))].slice(0, 10);
	if (!clean.length) return [];
	const rows = await q<any>('select id, name, filename, size from documents where org_id=$1 and id = any($2::bigint[]) and data is not null and active', [orgId, clean]);
	if (rows.length !== clean.length) throw new HttpError(400, 'A chosen document has no file yet, or was removed');
	return clean.map((id) => rows.find((r) => Number(r.id) === id)).map((r) => ({ kind: 'document', id: Number(r.id), name: r.name, filename: r.filename, size: r.size }));
}

/** The files to attach when a reply is sent. */
export async function documentFiles(orgId: number, attachments: any[]) {
	const ids = (attachments || []).filter((a) => a?.kind === 'document').map((a) => Number(a.id));
	if (!ids.length) return [];
	const rows = await q<any>('select id, filename, mime, data from documents where org_id=$1 and id = any($2::bigint[]) and data is not null', [orgId, ids]);
	if (rows.length !== ids.length) throw new HttpError(400, 'A document chosen for this reply was removed or has no file. Choose the attachments again.');
	return rows.map((r) => ({ contentType: r.mime || 'application/pdf', base64: Buffer.from(r.data).toString('base64'), filename: r.filename || 'document.pdf' }));
}

/** Claude's suggestions (document names) → the documents that exist and have a file. */
export async function suggestedDocuments(orgId: number, names: string[]) {
	if (!names?.length) return [];
	const rows = await q<any>('select id, name from documents where org_id=$1 and active and data is not null', [orgId]);
	const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, ' ').trim();
	return rows.filter((r) => names.some((n) => norm(n) === norm(r.name) || norm(r.name).includes(norm(n)) || norm(n).includes(norm(r.name)))).map((r) => ({ id: Number(r.id), name: r.name }));
}
