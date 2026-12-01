/**
 * The reading pane: questions at the top, the facts found, the reply to be sent, then every email in the trail
 * (newest first, the one being answered marked), with attachments
 * draft with found facts in green and missing ones in yellow. Orders get the price table (editable). Additional
 * instructions and Recompose (Claude), Send (30-second undo) and Send later. Nothing is ever sent without a person
 * pressing Send.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAttachFile, MdAutoAwesome, MdCancel, MdClose, MdDownload, MdCheckCircle, MdEdit, MdOpenInNew, MdPictureAsPdf, MdRefresh, MdSchedule, MdSend, MdUndo, MdVisibility } from 'react-icons/md';
import { api } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { Loader, Modal } from './ui';
import { fmtDateTime, ago } from '../lib/format';
import { openFile, download, authFetch } from '../lib/files';
import { PriceTableEditor, PriceTableView } from './PriceTable';

const MARK = /\[\[\s*(ok|provide)\s*:\s?(.*?)\]\](?!\])/gis;
export const LEVEL_COLOR: Record<string, string> = { critical: '#DC2626', high: '#EA580C', medium: '#CA8A04', low: '#64748B' };
export const STATUS_LABEL: Record<string, string> = { ready: 'Ready to send', pending: 'Pending information', sent: 'Sent', queued: 'Sending…', not_for_reply: 'Not for reply' };
export const inr = (n?: number | null) => (n === null || n === undefined ? '–' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** The draft with found facts green and missing information yellow. */
export function Marked({ body, table, hindi }: { body: string; table?: any; hindi?: boolean }) {
	if (body.includes('{{PRICE_TABLE}}')) {
		const [a, ...rest] = body.split(/\n?\{\{PRICE_TABLE\}\}\n?/);
		return <div>{<Marked body={a} />}<PriceTableView table={table} hindi={hindi} />{<Marked body={rest.join('\n')} table={table} hindi={hindi} />}</div>;
	}
	const parts: ReactNode[] = [];
	let last = 0;
	let i = 0;
	for (const m of body.matchAll(MARK)) {
		parts.push(body.slice(last, m.index));
		parts.push(m[1].toLowerCase() === 'ok'
			? <mark key={i++} className="fact-ok" title="Filled in from Gita Mail's data">{m[2]}</mark>
			: <mark key={i++} className="fact-missing" title="Answer the question at the top">{m[2]}</mark>);
		last = (m.index || 0) + m[0].length;
	}
	parts.push(body.slice(last));
	return <div className="draft-marked">{parts}</div>;
}

export function LevelTag({ level }: { level?: string | null }) {
	if (!level) return null;
	return <span className="level-tag" style={{ '--lv': LEVEL_COLOR[level] || '#64748B' } as any}>{level[0].toUpperCase() + level.slice(1)}</span>;
}
export function StatusTag({ s }: { s?: string | null }) {
	if (!s) return null;
	return <span className={`status-tag s-${s}`}>{STATUS_LABEL[s] || s}</span>;
}
export function Completeness({ v }: { v?: number | null }) {
	if (v === null || v === undefined) return <span className="faint xs">–</span>;
	const tone = v >= 100 ? 'var(--green)' : v >= 50 ? 'var(--amber)' : 'var(--red)';
	return <span className="comp"><span className="comp-bar"><span style={{ width: `${v}%`, background: tone }} /></span><span className="xs">{v}%</span></span>;
}

export default function EmailPane({ id, meta, onClose }: { id: number; meta: any; onClose?: () => void }) {
	const { can } = useAuth();
	const toast = useToast();
	const qc = useQueryClient();
	const { data, isLoading, refetch, error } = useQuery({ queryKey: ['email', id], queryFn: () => api(`/emails/${id}`), retry: false, refetchInterval: (q: any) => (q.state.data?.draft?.status === 'queued' ? 3000 : false) });
	const refresh = () => { qc.invalidateQueries({ queryKey: ['email', id] }); qc.invalidateQueries({ queryKey: ['emails'] }); qc.invalidateQueries({ queryKey: ['emails-meta'] }); };
	const err = (e: any) => toast(e.message, 'error');
	const [answers, setAnswers] = useState<Record<string, { value: string; standing: boolean }>>({});
	useEffect(() => { setAnswers({}); setInstructions(null); }, [id]);
	const [edit, setEdit] = useState<string | null>(null);
	const [instructions, setInstructions] = useState<string | null>(null);
	const [later, setLater] = useState(false);
	const [asSent, setAsSent] = useState(false);
	const [narrowTab, setNarrowTab] = useState<'reply' | 'email'>('reply');
	const [laterAt, setLaterAt] = useState('');
	const editor = useRef<HTMLTextAreaElement>(null);

	const answer = useMutation({ mutationFn: () => api(`/emails/${id}/answers`, { body: { answers: Object.entries(answers).filter(([, a]) => a.value.trim()).map(([key, a]) => ({ key, ...a })) } }), onSuccess: (r: any) => { setAnswers({}); refresh(); toast(r.standing ? `Saved, and kept as a standing answer for every email that asks (${r.standing})` : 'Answer added to the reply'); }, onError: err });
	const tag = useMutation({ mutationFn: (body: any) => api(`/emails/${id}`, { method: 'PATCH', body }), onSuccess: refresh, onError: err });
	const recheck = useMutation({ mutationFn: () => api(`/emails/${id}/refresh`, { body: {} }), onSuccess: () => { refresh(); toast('Facts looked up again'); }, onError: err });
	const saveText = useMutation({ mutationFn: (body: string) => api(`/drafts/${data.draft.id}`, { method: 'PUT', body: { body } }), onSuccess: () => { setEdit(null); refresh(); toast('Reply saved'); }, onError: err });
	const recompose = useMutation({
		mutationFn: () => api(`/emails/${id}/recompose`, { body: { instructions: instructions ?? data?.draft?.instructions ?? '' } }),
		onSuccess: (r: any) => { refresh(); toast(r.ok ? 'Reply recomposed by Claude' : `Reply rebuilt from the records. ${r.problems?.[0] || ''}`, r.ok ? 'ok' : 'error'); },
		onError: err,
	});
	const send = useMutation({
		mutationFn: (sendAt?: string) => api(`/emails/${id}/send`, { body: { sendAt: sendAt || null } }),
		onSuccess: (r: any) => { refresh(); setLater(false); toast(r.undoSeconds ? `Sending in ${r.undoSeconds} seconds. Undo is on the email.` : `Will be sent on ${fmtDateTime(r.sendAt)}`); },
		onError: err,
	});
	const undo = useMutation({ mutationFn: () => api(`/emails/${id}/send/cancel`, { body: {} }), onSuccess: () => { refresh(); toast('Not sent. The reply is back as a draft.'); }, onError: err });

	// countdown for the undo window
	const [now, setNow] = useState(Date.now());
	useEffect(() => { if (data?.draft?.status !== 'queued') return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [data?.draft?.status]);

	const c = data?.conversation;
	const groups: any[] = meta?.groups || [];
	const group = groups.find((g) => g.key === c?.primary_group);
	const questions: any[] = c?.open_questions || [];
	const facts: any[] = c?.facts || [];
	const draft = data?.draft;
	const missing = useMemo(() => (draft?.body || '').match(/\[\[\s*provide\s*:/gi)?.length || 0, [draft?.body]);
	if (error) return <div className="detail"><div className="detail-head">{onClose && <button className="btn icon detail-close" aria-label="Close and go back to the list" onClick={onClose}><MdClose /></button>}<div className="grow small">{(error as any).message}</div></div></div>;
	if (isLoading || !c) return <div className="detail"><Loader /></div>;
	const inbound = data.emails.filter((e: any) => e.direction === 'inbound');
	const secs = draft?.send_at ? Math.max(0, Math.round((new Date(draft.send_at).getTime() - now) / 1000)) : 0;
	const analyst = can('analyst');

	return (
		<div className="detail">
			<div className="detail-head">
				{onClose && <button className="btn icon detail-close" aria-label="Close and go back to the list" title="Close (Esc)" onClick={onClose}><MdClose /></button>}
				<div className="grow" style={{ minWidth: 0 }}>
					<h2 className="pane-subject truncate">{c.subject || '(no subject)'}</h2>
					<div className="xs faint truncate">{inbound.at(-1)?.from_name} &lt;{inbound.at(-1)?.from_address}&gt; · to {data.mailboxes.join(', ')} · {fmtDateTime(c.last_inbound_at)}</div>
				</div>
				<div className="segmented detail-tabs" role="tablist">
					<button className={narrowTab === 'reply' ? 'on' : ''} onClick={() => setNarrowTab('reply')}>Reply</button>
					<button className={narrowTab === 'email' ? 'on' : ''} onClick={() => setNarrowTab('email')}>Original email ({data.emails.length})</button>
				</div>
			</div>
			<div className={`detail-cols show-${narrowTab}`}>
			<div className="detail-col detail-reply" aria-label="Reply">
			<div className="pane-tags">
				<select className="input sm" disabled={!analyst} value={c.primary_group || ''} onChange={(e) => tag.mutate({ primary_group: e.target.value, sub_tags: [] })} aria-label="Group">
					{groups.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
				</select>
				{group?.subTags?.length > 0 && <select className="input sm" disabled={!analyst} value={c.sub_tags?.[0] || ''} onChange={(e) => tag.mutate({ primary_group: c.primary_group, sub_tags: e.target.value ? [e.target.value] : [] })} aria-label="Sub-tag">
					{c.primary_group === 'retail_order' && <option value="">No sub-tag</option>}
					{group.subTags.map((t: string) => <option key={t} value={t}>{meta.subTags[t] || t}</option>)}
				</select>}
				<select className="input sm" disabled={!analyst} value={c.criticality || ''} onChange={(e) => tag.mutate({ criticality: e.target.value })} aria-label="Criticality" style={{ color: LEVEL_COLOR[c.criticality] }}>
					{(meta?.levels || []).map((l: any) => <option key={l.key} value={l.key}>{l.label}</option>)}
				</select>
				<StatusTag s={c.reply_status} />
				<Completeness v={c.completeness} />
				{c.group_locked && <span className="xs faint" title="Set by a person; Gita Mail will not change it">set by hand</span>}
				<span className="grow" />
				<button className="btn ghost sm" disabled={!analyst} onClick={() => tag.mutate({ not_for_reply: !c.not_for_reply })}>{c.not_for_reply ? 'Needs a reply' : 'Not for reply'}</button>
				<button className="btn ghost icon sm" title="Look up the facts again" aria-label="Look up the facts again" onClick={() => recheck.mutate()}><MdRefresh /></button>
			</div>
			<ClaudeReading c={c} groups={groups} subTags={meta?.subTags || {}} analyst={analyst} onReviewed={() => tag.mutate({ reviewed: true })} />

			{/* 1. questions at the top */}
			{questions.length > 0 && !c.not_for_reply && (
				<div className="questions">
					<div className="q-head"><b>{questions.length} question{questions.length > 1 ? 's' : ''} to complete this reply</b><span className="xs faint">An answer fills the yellow item. Tick "for all emails" to keep it as a standing answer.</span></div>
					{questions.map((q2) => {
						const a = answers[q2.key] || { value: '', standing: false };
						return (
							<div key={q2.key} className="q-row">
								<label className="small" htmlFor={`q-${q2.key}`}>{q2.text}{q2.needsUpload && <span className="xs faint"> · or upload: {q2.needsUpload}</span>}</label>
								<div className="row gap-8">
									<input id={`q-${q2.key}`} className="input sm grow" value={a.value} disabled={!analyst} placeholder={q2.kind === 'lookup' ? 'Type it to look it up' : 'Answer'}
										onChange={(e) => setAnswers({ ...answers, [q2.key]: { ...a, value: e.target.value } })}
										onKeyDown={(e) => { if (e.key === 'Enter' && a.value.trim()) answer.mutate(); }} />
									{q2.kind !== 'lookup' && <label className="xs nowrap row gap-4" title="Keep this answer and use it on every email with the same question"><input type="checkbox" checked={a.standing} onChange={(e) => setAnswers({ ...answers, [q2.key]: { ...a, standing: e.target.checked } })} /> for all emails</label>}
								</div>
							</div>
						);
					})}
					{analyst && <button className="btn sm primary" disabled={answer.isPending || !Object.values(answers).some((a) => a.value.trim())} onClick={() => answer.mutate()}><MdCheckCircle /> {answer.isPending ? 'Saving…' : 'Add answers to the reply'}</button>}
				</div>
			)}

			{/* facts found and missing */}
			{facts.length > 0 && (
				<div className="facts-list">
					{facts.map((f) => (
						<span key={f.key} className={`fact-chip ${f.value !== null ? 'ok' : 'missing'}`} title={f.value !== null ? `${f.value}\n(from ${f.source})` : 'Not found: see the questions above'}>
							{f.value !== null ? '✓' : '?'} {f.label}
						</span>
					))}
				</div>
			)}

			{/* orders: the price table (bulk orders also have their stage) */}
			{data.prices && ['retail_order', 'bulk_order', 'international'].includes(c.primary_group) && !c.not_for_reply && (
				<PriceTableEditor emailId={id} table={data.prices} canEdit={analyst && draft?.status !== 'sent' && draft?.status !== 'queued'}
					header={c.primary_group === 'bulk_order' && data.bulk ? <BulkStage bulk={data.bulk} stages={meta?.stages || []} onDone={refresh} /> : null} />
			)}

			{/* 3. the reply */}
			{c.not_for_reply ? <div className="small faint pane-note">This email is marked "Not for reply". Select "Needs a reply" above if it does need one.</div>
				: !draft ? <div className="small faint pane-note">No reply draft yet. It appears once the email has been analysed{c.reply_status === 'sent' ? '; this email has already been answered' : ''}.</div>
					: (
						<div className="reply">
							<div className="row-between">
								<div className="small"><b>Reply</b> <span className="faint">to {(draft.to_addresses || []).join(', ')}{draft.cc_addresses?.length ? ` · cc ${draft.cc_addresses.join(', ')}` : ''} · from {draft.send_from || 'the mailbox it came to'}</span></div>
								<div className="row gap-4">
								</div>
							</div>
							{draft.status === 'sent' ? <div className="small mt-8"><MdCheckCircle style={{ color: 'var(--green)' }} /> Sent {ago(draft.sent_at)}{draft.sent_by_name ? ` by ${draft.sent_by_name}` : ''}.</div> : null}
							{draft.last_error && draft.status === 'draft' && <div className="small mt-8" style={{ color: 'var(--red)' }}>Last attempt to send failed: {draft.last_error}</div>}
							{edit !== null ? (
								<>
									<textarea ref={editor} className="input mt-8 reply-edit" rows={18} value={edit} onChange={(e) => setEdit(e.target.value)} />
									<div className="xs faint">[[ok: …]] is shown green and [[provide: …]] yellow. Keep a yellow item as it is if you have not answered it yet. {'{{PRICE_TABLE}}'} is replaced by the price table when sent.</div>
									<div className="row gap-8 mt-8"><button className="btn primary sm" disabled={saveText.isPending} onClick={() => saveText.mutate(edit)}>Save</button><button className="btn sm" onClick={() => setEdit(null)}>Cancel</button></div>
								</>
							) : <Marked body={draft.body} table={data.prices} hindi={c.reader_language === 'hi'} />}
							{draft.compose_error && draft.status === 'draft' && <div className="xs mt-8" style={{ color: 'var(--amber)' }}>{draft.compose_error}. The reply built from the records is shown.</div>}
							{draft.needs_compose && draft.status === 'draft' && <div className="xs mt-8 faint">Claude is composing this reply; the version built from the records is shown meanwhile.</div>}
							{draft.status === 'queued' ? (
								<div className="send-bar queued">
									<MdSchedule /> {secs > 60 ? `Will be sent on ${fmtDateTime(draft.send_at)}` : secs > 0 ? `Sending in ${secs} seconds` : 'Sending…'}
									<button className="btn sm" disabled={undo.isPending} onClick={() => undo.mutate()}><MdUndo /> {secs > 60 ? 'Cancel send later' : 'Undo'}</button>
								</div>
							) : draft.status !== 'sent' && analyst && edit === null && (
								<>
								<AttachDocs emailId={id} chosen={(draft.attachments || []).filter((a: any) => a.kind === 'document')} suggested={data.suggestedDocs || []} onDone={refresh} />
								<div className="field mt-12 instructions">
									<label htmlFor={`instr-${id}`}>Additional instructions or content for the reply</label>
									<textarea id={`instr-${id}`} className="input" rows={3} placeholder="e.g. Mention that the Delhi branch is closed on Sunday. Offer to send the books by registered post."
										value={instructions ?? draft.instructions ?? ''} onChange={(e) => setInstructions(e.target.value)} />
									<div className="row gap-8 mt-4">
										<button className="btn" disabled={recompose.isPending} onClick={() => (!draft.edited || confirm('Recompose replaces the edits you made to the reply. Continue?')) && recompose.mutate()}><MdAutoAwesome /> {recompose.isPending ? 'Recomposing…' : 'Recompose'}</button>
										<span className="xs faint">Claude writes the reply again from the records, the price table and these instructions. The instructions stay here.</span>
									</div>
								</div>
								<div className="send-bar">
									<button className="btn primary" disabled={!!missing || send.isPending} title={missing ? `Answer the ${missing} yellow item(s) first` : 'Sends after 30 seconds (you can undo)'} onClick={() => send.mutate(undefined)}><MdSend /> Send</button>
									<button className="btn" disabled={!!missing} onClick={() => setLater(!later)}><MdSchedule /> Send later</button>
									<button className="btn ghost" onClick={() => setEdit(draft.body)}><MdEdit /> Edit text</button>
									<button className="btn ghost" onClick={() => setAsSent(true)} title="The email as the reader will see it, with the signature and the Gita Press logo"><MdVisibility /> Preview as sent</button>
									{missing > 0 && <span className="xs" style={{ color: 'var(--amber)' }}>{missing} yellow item{missing > 1 ? 's' : ''} left</span>}
								</div>
								</>
							)}
							{later && (
								<div className="row gap-8 mt-8">
									<input type="datetime-local" className="input sm" value={laterAt} onChange={(e) => setLaterAt(e.target.value)} aria-label="Send on" />
									<button className="btn sm primary" disabled={!laterAt || send.isPending} onClick={() => send.mutate(new Date(laterAt).toISOString())}>Schedule</button>
								</div>
							)}
						</div>
					)}

			</div>
			{/* right: the original email and the whole thread, read-only */}
			<div className="detail-col detail-thread" aria-label="Original email and thread">
				<MailTrail emails={data.emails} orderId={data.prices && ['retail_order', 'bulk_order', 'international'].includes(c.primary_group) && analyst ? id : undefined} onErr={err} />
			</div>
			</div>

			{asSent && draft && <SentPreview draftId={draft.id} onClose={() => setAsSent(false)} />}
			<button hidden onClick={() => refetch()} />
		</div>
	);
}

function ReadCodes({ emailId, idx, conversationId }: { emailId: number; idx: number; conversationId: number }) {
	const toast = useToast();
	const qc = useQueryClient();
	const read = useMutation({
		mutationFn: () => api(`/emails/attachment/${emailId}/${idx}/read`, { body: {} }),
		onSuccess: async (r: any) => {
			toast(r.note, r.items.length ? 'ok' : 'error');
			if (r.items.length) { await api(`/emails/${conversationId}/price-items`, { method: 'PUT', body: { items: r.items.map((x: any) => ({ code: x.code, qty: x.qty || 1 })) } }); qc.invalidateQueries({ queryKey: ['email', conversationId] }); }
		},
		onError: (e: any) => toast(e.message, 'error'),
	});
	return <button className="btn ghost sm" disabled={read.isPending} onClick={() => read.mutate()} title="Read book codes and quantities into the price table">{read.isPending ? 'Reading…' : 'Read codes into the price table'}</button>;
}

/** The stage of a bulk order (Bulk orders tab). */
function BulkStage({ bulk, stages, onDone }: { bulk: any; stages: any[]; onDone: () => void }) {
	const toast = useToast();
	const stage = useMutation({ mutationFn: (st: string) => api(`/bulk/${bulk.id}`, { method: 'PATCH', body: { stage: st } }), onSuccess: onDone, onError: (e: any) => toast(e.message, 'error') });
	return (
		<select className="input sm" value={bulk.stage} onChange={(e) => stage.mutate(e.target.value)} aria-label="Bulk order stage">
			{stages.map((st: any) => <option key={st.key} value={st.key}>{st.label}</option>)}
		</select>
	);
}

/** The reply as the reader will see it: the HTML email with the signature block and the Gita Press logo. */
function SentPreview({ draftId, onClose }: { draftId: number; onClose: () => void }) {
	const { data, isLoading, error } = useQuery({ queryKey: ['draft-preview', draftId], queryFn: () => api(`/drafts/${draftId}/preview`), gcTime: 0 });
	return (
		<Modal wide title="Preview as sent" onClose={onClose}>
			<div className="xs faint mb-8">Yellow items are shown as they are; answer them before sending.</div>
			<div className="email-preview">{isLoading ? <Loader /> : error ? <div className="small" style={{ color: 'var(--red)' }}>{(error as any).message}</div> : <div dangerouslySetInnerHTML={{ __html: data.html }} />}</div>
		</Modal>
	);
}

/** Every email in the thread, newest first, each shown as it was sent (sanitised HTML in a sandboxed frame), with its
 * attachments. The email being answered is marked. */
function MailTrail({ emails, orderId, onErr }: { emails: any[]; orderId?: number; onErr: (e: any) => void }) {
	const list = [...emails].reverse();
	const answering = list.find((e) => e.direction === 'inbound')?.id;
	return (
		<div className="pane-thread">
			<div className="trail-head"><b>Mail trail</b> <span className="xs faint">{list.length} email{list.length === 1 ? '' : 's'}, newest first</span></div>
			{list.map((e) => <TrailMessage key={e.id} e={e} answering={e.id === answering} orderId={orderId} onErr={onErr} />)}
		</div>
	);
}

const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileKind = (mime: string, name: string) => (/pdf/i.test(mime) ? 'PDF' : /^image\//i.test(mime) ? 'Image' : /sheet|excel|csv/i.test(`${mime} ${name}`) ? 'Spreadsheet' : /word|document/i.test(mime) ? 'Document' : (name.split('.').pop() || 'File').toUpperCase());

function TrailMessage({ e, answering, orderId, onErr }: { e: any; answering: boolean; orderId?: number; onErr: (e: any) => void }) {
	const [images, setImages] = useState(false);
	const [quotes, setQuotes] = useState(false);
	const [preview, setPreview] = useState<any>(null);
	const fromApp = !!e.from_app;
	const view = useQuery({ queryKey: ['email-view', e.id, images], queryFn: () => api(`/emails/message/${e.id}/view${images ? '?images=1' : ''}`), enabled: !fromApp, staleTime: 10 * 60_000 });
	const who = e.direction === 'inbound' ? (e.from_name || e.from_address) : e.direction === 'internal' ? `${e.from_name || e.from_address} (internal)` : fromApp ? e.from_name : `Gita Press (${e.from_address})`;
	const atts: any[] = (view.data?.attachments || (e.attachments || []).map((a: any, i: number) => ({ ...a, idx: i }))).filter((a: any) => !a.inline);
	return (
		<div className={`pane-msg ${e.direction} ${answering ? 'answering' : ''}`}>
			<div className="row-between gap-8">
				<div className="xs faint">
					<b>{who}</b>{e.direction === 'inbound' && e.from_name ? ` <${e.from_address}>` : ''} · {fmtDateTime(e.sent_at)}{e.mailbox ? ` · ${e.mailbox}` : ''}
					{(e.to_addresses || []).length > 0 && <div>to {(e.to_addresses || []).join(', ')}{(e.cc_addresses || []).length ? ` · cc ${e.cc_addresses.join(', ')}` : ''}</div>}
				</div>
				<div className="row gap-4 nowrap">
					{answering && <span className="badge on">Replying to this</span>}
					{e.direction === 'outbound' && <span className="badge">{fromApp ? 'Sent from Gita Mail' : 'Reply sent'}</span>}
				</div>
			</div>
			{fromApp ? <div className="msg-body">{e.body_text}</div>
				: view.isLoading ? <Loader small />
					: view.error ? <div className="msg-body">{e.body_clean || e.body_text}</div>
						: <EmailFrame doc={view.data.doc} quotes={quotes} onQuotes={setQuotes} title={`Email from ${who}`} />}
			{view.data?.blockedImages > 0 && !images && <button className="btn ghost sm" onClick={() => setImages(true)}>Show {view.data.blockedImages} image{view.data.blockedImages > 1 ? 's' : ''} from the web (may tell the sender you opened it)</button>}
			{atts.length > 0 && (
				<div className="att-chips">
					{atts.map((a: any) => (
						<span key={a.idx} className="att-chip" title={a.filename}>
							<button className="att-open" onClick={() => setPreview(a)}><MdAttachFile /> <span className="truncate">{a.filename}</span> <span className="xs faint nowrap">{fileKind(a.mimeType, a.filename)} · {fmtSize(a.size || 0)}</span></button>
							{orderId && /sheet|excel|csv|pdf/i.test(`${a.mimeType} ${a.filename}`) && <ReadCodes emailId={e.id} idx={a.idx} conversationId={orderId} />}
						</span>
					))}
				</div>
			)}
			{preview && <AttachmentPreview emailId={e.id} a={preview} onClose={() => setPreview(null)} onErr={onErr} />}
		</div>
	);
}

/** One email in a sandboxed frame (no scripts; its CSS stays inside), as tall as its content. */
function EmailFrame({ doc, quotes, onQuotes, title }: { doc: string; quotes: boolean; onQuotes: (v: boolean) => void; title: string }) {
	const ref = useRef<HTMLIFrameElement>(null);
	const [h, setH] = useState(120);
	const [hasQuotes, setHasQuotes] = useState(false);
	const fit = () => { const d = ref.current?.contentDocument; if (d?.body) setH(Math.min(20000, Math.max(40, d.documentElement.scrollHeight))); };
	useEffect(() => {
		const d = ref.current?.contentDocument;
		if (!d?.body) return;
		d.body.classList.toggle('hide-quotes', !quotes);
		fit();
	}, [quotes, doc]);
	return (
		<>
			<iframe ref={ref} className="email-frame" title={title} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={doc} style={{ height: h }}
				onLoad={() => {
					const d = ref.current?.contentDocument;
					if (!d?.body) return;
					const q = d.querySelector('.gmail_quote, blockquote[type="cite"], .gmail_extra, #divRplyFwdMsg, .yahoo_quoted');
					setHasQuotes(!!q);
					d.body.classList.toggle('hide-quotes', !quotes);
					fit();
					d.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit));
					try { new ResizeObserver(fit).observe(d.body); } catch { /* older browsers: the load handlers are enough */ }
				}} />
			{hasQuotes && <button className="btn ghost sm" onClick={() => onQuotes(!quotes)}>{quotes ? 'Hide quoted text' : 'Show quoted text'}</button>}
		</>
	);
}

/** Opens an attachment: PDFs and images are shown here; anything else downloads. */
function AttachmentPreview({ emailId, a, onClose, onErr }: { emailId: number; a: any; onClose: () => void; onErr: (e: any) => void }) {
	const canShow = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf)$/i.test(a.mimeType || '');
	const [url, setUrl] = useState<string | null>(null);
	useEffect(() => {
		let u: string | null = null;
		if (!canShow) { download(`/emails/attachment/${emailId}/${a.idx}?download=1`, a.filename).catch(onErr).finally(onClose); return; }
		authFetch(`/emails/attachment/${emailId}/${a.idx}`).then(async (r) => {
			if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `Could not open the file (${r.status})`);
			u = URL.createObjectURL(new Blob([await r.arrayBuffer()], { type: a.mimeType }));
			setUrl(u);
		}).catch((e) => { onErr(e); onClose(); });
		return () => { if (u) URL.revokeObjectURL(u); };
	}, [emailId, a.idx]); // eslint-disable-line react-hooks/exhaustive-deps
	if (!canShow) return null;
	return (
		<Modal wide title={a.filename} onClose={onClose} footer={<><button className="btn" onClick={() => download(`/emails/attachment/${emailId}/${a.idx}?download=1`, a.filename).catch(onErr)}><MdDownload /> Download</button><button className="btn primary" onClick={onClose}>Close</button></>}>
			{!url ? <Loader /> : /pdf/i.test(a.mimeType) ? <iframe className="att-pdf" title={a.filename} src={url} /> : <img className="att-img" src={url} alt={a.filename} />}
		</Modal>
	);
}

/** What Claude read: the category, how sure it is and why. Uncertain emails are in Needs review until a person checks them. */
function ClaudeReading({ c, groups, subTags, analyst, onReviewed }: { c: any; groups: any[]; subTags: Record<string, string>; analyst: boolean; onReviewed: () => void }) {
	const [open, setOpen] = useState(false);
	const g = c.ai_extract;
	if (!g) return null;
	const label = g.category === 'no_reply' ? 'Not for reply' : groups.find((x) => x.key === g.category)?.label || g.category;
	const pct = Math.round((g.confidence ?? 0) * 100);
	return (
		<div className={`claude-reading ${c.needs_review ? 'review' : ''}`}>
			<div className="row gap-8 wrap small">
				{c.needs_review ? <b className="review-flag">Needs review</b> : null}
				<span>Claude: <b>{label}</b>{g.sub_tag ? ` · ${subTags[g.sub_tag] || g.sub_tag}` : ''} · {pct}% sure · {g.language === 'hi' ? 'Hindi' : g.language === 'mixed' ? 'Hindi and English' : 'English'}</span>
				<button className="btn ghost sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Hide why' : 'Why?'}</button>
				<span className="grow" />
				{c.needs_review && analyst && <button className="btn sm" onClick={onReviewed}>Claude is right</button>}
			</div>
			{c.needs_review && c.review_reason && <div className="small mt-4">{c.review_reason}{analyst ? ' To correct it, choose the right tab above; Gita Mail keeps the correction as an example for similar emails.' : ''}</div>}
			{open && <div className="xs muted mt-4">{g.reasoning || 'No reasoning given.'}</div>}
		</div>
	);
}

/** Standard documents (Master data → Documents) attached to this reply: a checklist, the chosen ones as removable chips,
 * and Claude's suggestions, which are added only when someone clicks them. */
function AttachDocs({ emailId, chosen, suggested, onDone }: { emailId: number; chosen: any[]; suggested: { id: number; name: string }[]; onDone: () => void }) {
	const toast = useToast();
	const [open, setOpen] = useState(false);
	const docs = useQuery({ queryKey: ['documents'], queryFn: () => api('/documents'), enabled: open || suggested.length > 0 });
	const ids = chosen.map((a) => Number(a.id));
	const save = useMutation({ mutationFn: (next: number[]) => api(`/emails/${emailId}/attachments`, { method: 'PUT', body: { documentIds: next } }), onSuccess: onDone, onError: (e: any) => toast(e.message, 'error') });
	const toggle = (id: number) => save.mutate(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
	const offer = suggested.filter((s) => !ids.includes(s.id));
	return (
		<div className="attach-docs mt-12">
			<div className="row gap-8 wrap">
				<div className="attach-menu">
					<button className="btn sm" onClick={() => setOpen(!open)} aria-expanded={open}><MdAttachFile /> Attach documents</button>
					{open && (
						<div className="attach-pop" role="listbox" aria-multiselectable="true">
							{!docs.data ? <Loader small /> : docs.data.map((d: any) => (
								<label key={d.id} className={`attach-opt ${d.has_file ? '' : 'disabled'}`} title={d.has_file ? d.filename : 'No PDF yet: upload one in Master data → Documents'}>
									<input type="checkbox" disabled={!d.has_file || save.isPending} checked={ids.includes(Number(d.id))} onChange={() => toggle(Number(d.id))} /> {d.name}{!d.has_file && <span className="xs faint"> · no PDF yet</span>}
								</label>
							))}
							<div className="xs faint" style={{ padding: '6px 8px' }}>Manage in Master data → Documents</div>
						</div>
					)}
				</div>
				{chosen.map((a) => (
					<span key={a.id} className="doc-chip"><MdPictureAsPdf /> {a.name}<button className="btn ghost icon sm" onClick={() => toggle(Number(a.id))} aria-label={`Remove ${a.name}`}><MdClose /></button></span>
				))}
				{offer.length > 0 && <span className="xs faint">Claude suggests:</span>}
				{offer.map((s) => <button key={s.id} className="btn ghost sm suggest-doc" onClick={() => toggle(s.id)} title="Attach this document">+ {s.name}</button>)}
			</div>
		</div>
	);
}
