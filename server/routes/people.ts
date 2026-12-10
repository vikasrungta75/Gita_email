/**
 * Customer database (one row per email address), its dashboard, and Marketing: groups of people with a proposed
 * message for each, the audience list (with the message filled in per person) and a log of campaigns.
 * Gita Mail never sends marketing email itself: the audience is downloaded or copied into the mail tool of choice.
 */
import { HttpError, type Router } from '../http';
import { requireRole } from '../auth';
import { audit } from '../audit';
import { q } from '../db';
import { writeXlsx } from '../xlsx';
import { EXPORT_HEADER, SEGMENTS, ensurePeople, exportRow, listPeople, listSegments, peopleDashboard, personDetail, refreshPeople, savePersonMarketing, segmentAudience, type PeopleFilter } from '../crm/people';

const FILTER_KEYS: (keyof PeopleFilter)[] = ['q', 'kind', 'international', 'ordersMin', 'ordersMax', 'unfulfilled', 'query', 'issue', 'openIssue', 'lifecycle', 'tier', 'language', 'state', 'city', 'country', 'source', 'hasPhone', 'dnc', 'tag', 'lastOrderFrom', 'lastOrderTo', 'spendMin', 'bulk', 'segment', 'kalyanType', 'renewal'];
const stamp = () => new Date().toISOString().slice(0, 10);
const csv = (header: string[], rows: unknown[][], name: string) => {
	const cell = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
	return new Response(`﻿${[header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n')}`, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` } });
};
const xlsx = (bytes: Uint8Array, name: string) => new Response(bytes as any, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${name}"` } });

export function registerPeople(r: Router) {
	r.get('/api/people', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const orgId = ctx.user!.orgId;
		await ensurePeople(orgId);
		const f: PeopleFilter = Object.fromEntries(FILTER_KEYS.map((k) => [k, String(ctx.query.get(k) || '').slice(0, 120)]).filter(([, v]) => v));
		const format = ctx.query.get('format');
		const opts = { sort: ctx.query.get('sort') || undefined, dir: ctx.query.get('dir') || undefined, limit: format ? 100000 : Number(ctx.query.get('limit')) || 50, offset: format ? 0 : Number(ctx.query.get('offset')) || 0 };
		const res = await listPeople(orgId, f, opts);
		if (format === 'csv' || format === 'xlsx') {
			await audit(ctx, 'people.exported', 'organisation', orgId, { rows: res.rows.length, filter: f, format });
			const rows = res.rows.map(exportRow);
			return format === 'csv' ? csv(EXPORT_HEADER, rows, `gitamail-customer-database-${stamp()}.csv`)
				: xlsx(writeXlsx([{ name: 'Customers', header: EXPORT_HEADER, rows }]), `gitamail-customer-database-${stamp()}.xlsx`);
		}
		return res;
	});
	r.post('/api/people/refresh', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const res = await refreshPeople(ctx.user!.orgId);
		await audit(ctx, 'people.refreshed', 'organisation', ctx.user!.orgId, res);
		return res;
	});
	r.get('/api/people/dashboard', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		await ensurePeople(ctx.user!.orgId);
		return peopleDashboard(ctx.user!.orgId);
	});
	r.get('/api/people/tags', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		return (await q<any>(`select t as tag, count(*)::int n from customer_marketing, unnest(tags) t where org_id=$1 group by 1 order by 2 desc`, [ctx.user!.orgId]));
	});
	r.get('/api/people/:email', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const p = await personDetail(ctx.user!.orgId, decodeURIComponent(ctx.params.email));
		if (!p) throw new HttpError(404, 'No customer with this email address');
		return p;
	});
	r.patch('/api/people/:email', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const email = decodeURIComponent(ctx.params.email);
		const res = await savePersonMarketing(ctx.user!.orgId, ctx.user!.id, email, ctx.body || {});
		await audit(ctx, 'people.updated', 'customer', email, res);
		return res;
	});

	// ── Marketing ──
	r.get('/api/marketing/segments', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		await ensurePeople(ctx.user!.orgId);
		return listSegments(ctx.user!.orgId);
	});
	r.put('/api/marketing/segments/:key', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const key = ctx.params.key;
		if (!SEGMENTS.some((s) => s.key === key)) throw new HttpError(404, 'Unknown group');
		const b = ctx.body || {};
		if (b.reset) await q('delete from marketing_segment_texts where org_id=$1 and segment=$2', [ctx.user!.orgId, key]);
		else {
			const t = (v: unknown, n: number) => String(v ?? '').slice(0, n);
			await q(`insert into marketing_segment_texts (org_id, segment, subject, body, subject_hi, body_hi, updated_by) values ($1,$2,$3,$4,$5,$6,$7)
			         on conflict (org_id, segment) do update set subject=excluded.subject, body=excluded.body, subject_hi=excluded.subject_hi, body_hi=excluded.body_hi, updated_at=now(), updated_by=excluded.updated_by`,
				[ctx.user!.orgId, key, t(b.subject, 200), t(b.body, 8000), t(b.subject_hi, 200), t(b.body_hi, 8000), ctx.user!.id]);
		}
		await audit(ctx, 'marketing.message_saved', 'organisation', key, { reset: !!b.reset });
		return (await listSegments(ctx.user!.orgId)).find((s) => s.key === key);
	});
	r.get('/api/marketing/segments/:key/audience', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		const a = await segmentAudience(ctx.user!.orgId, ctx.params.key, { includeDnc: ctx.query.get('dnc') === 'include' });
		if (!a) throw new HttpError(404, 'Unknown group');
		const format = ctx.query.get('format');
		if (format === 'csv' || format === 'xlsx') {
			await audit(ctx, 'marketing.audience_exported', 'organisation', ctx.params.key, { rows: a.rows.length, format });
			const header = ['Email', 'Name', 'Phone', 'City', 'State', 'PIN', 'Country', 'Language', 'Orders', 'Spend (₹)', 'Last order', 'Kalyan numbers', 'Kalyan renewal', 'Subject', 'Message'];
			const rows = a.rows.map((x) => [x.email, x.name, x.phone, x.city, x.state, x.pin, x.country, x.use_hindi ? 'Hindi' : 'English', x.orders_count, x.orders_spend, x.last_order ? new Date(x.last_order).toISOString().slice(0, 10) : '',
				(x.kalyan_custnos || []).join(' '), x.kalyan_renewal ? new Date(x.kalyan_renewal).toISOString().slice(0, 10) : '', x.mail_subject, x.mail_body]);
			return format === 'csv' ? csv(header, rows, `gitamail-${ctx.params.key}-${stamp()}.csv`) : xlsx(writeXlsx([{ name: 'Audience', header, rows }]), `gitamail-${ctx.params.key}-${stamp()}.xlsx`);
		}
		const limit = Math.min(Number(ctx.query.get('limit')) || 50, 500);
		return { total: a.rows.length, hindi: a.rows.filter((x) => x.use_hindi).length, rows: a.rows.slice(0, limit), emails: ctx.query.get('emails') ? a.rows.map((x) => x.email) : undefined };
	});
	r.get('/api/marketing/campaigns', async (ctx) => {
		requireRole(ctx.user, 'analyst');
		return q<any>(`select c.id, c.segment, c.name, c.subject, c.audience, c.status, c.notes, c.created_at, u.full_name as created_by
		                 from marketing_campaigns c left join users u on u.id=c.created_by where c.org_id=$1 order by c.created_at desc limit 200`, [ctx.user!.orgId]);
	});
	/** Records a campaign: the group, the message and the people it went to (a snapshot of the addresses). */
	r.post('/api/marketing/campaigns', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const b = ctx.body || {};
		const a = await segmentAudience(ctx.user!.orgId, String(b.segment || ''));
		if (!a) throw new HttpError(404, 'Unknown group');
		const name = String(b.name || `${a.segment.name} — ${stamp()}`).slice(0, 200);
		const row = await q<any>(`insert into marketing_campaigns (org_id, segment, name, subject, body, audience, emails, status, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
			[ctx.user!.orgId, a.segment.key, name, a.subject, a.body, a.rows.length, a.rows.map((x) => x.email), ['planned', 'exported', 'sent'].includes(b.status) ? b.status : 'exported', String(b.notes || '').slice(0, 1000), ctx.user!.id]);
		await audit(ctx, 'marketing.campaign_recorded', 'organisation', a.segment.key, { id: row[0].id, audience: a.rows.length });
		return { id: row[0].id, audience: a.rows.length };
	});
	r.patch('/api/marketing/campaigns/:id', async (ctx) => {
		requireRole(ctx.user, 'manager');
		const b = ctx.body || {};
		await q(`update marketing_campaigns set status=coalesce($3, status), notes=coalesce($4, notes) where id=$1 and org_id=$2`,
			[Number(ctx.params.id), ctx.user!.orgId, ['planned', 'exported', 'sent'].includes(b.status) ? b.status : null, b.notes === undefined ? null : String(b.notes).slice(0, 1000)]);
		return { success: true };
	});
}
