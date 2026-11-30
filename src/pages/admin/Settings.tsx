import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdCheckCircle, MdErrorOutline, MdRefresh, MdSave } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader, Modal, PageHead, Segmented, Switch } from '../../components/ui';
import { EmailRules, PendingQuestions, DeleteEmailsCard } from './EmailSettings';
import Mailboxes from './Mailboxes';
import Users from './Users';
import Processing from './Processing';
import Audit from './Audit';
import AiSettings from './AiSettings';
import Documents from './Documents';
import SkillsKnowledge from './SkillsKnowledge';
import { COLORS, ago } from '../../lib/format';

const Status = ({ ok, label, detail }: { ok: boolean; label: string; detail?: string }) => (
	<div className="row-between mb-8">
		<span className="row">{ok ? <MdCheckCircle style={{ color: COLORS.green }} /> : <MdErrorOutline style={{ color: COLORS.amber }} />} {label}</span>
		<span className="small faint">{detail}</span>
	</div>
);

/** Run the AI over threads from the last N days again, e.g. after changing the model, templates or reference data. */
function ReanalyseCard() {
	const toast = useToast();
	const qc = useQueryClient();
	const [days, setDays] = useState(7);
	const [confirm, setConfirm] = useState(false);
	const safe = Math.max(1, Math.min(365, Math.floor(days) || 1));
	const preview = useQuery({ queryKey: ['reanalyse-preview', safe], queryFn: () => api(`/system/reanalyse?days=${safe}`) });
	const run = useMutation({
		mutationFn: () => api('/system/reanalyse', { body: { days: safe } }),
		onSuccess: (r: any) => {
			setConfirm(false);
			qc.invalidateQueries();
			toast(r.remaining ? `${r.done} threads re-analysed, ${r.remaining} more are queued and continue in the background` : `${r.done} threads re-analysed`);
		},
		onError: (e: any) => toast(e.message, 'error'),
	});
	const p = preview.data;
	const nf = (v: number) => (v || 0).toLocaleString('en-IN');
	return (
		<Card title="Re-analyse email" accent={COLORS.teal}
			sub="Runs the AI again over conversations with any email in the last few days, using the current model, templates and reference data. Sent mail is included: each conversation is read with your replies. Nothing is deleted, and drafts you have edited are kept.">
			<div className="row wrap" style={{ gap: 12 }}>
				<span className="small">Conversations with mail in the last</span>
				<input className="input" type="number" min={1} max={365} style={{ width: 90 }} value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Days" />
				<span className="small">days</span>
				{[1, 7, 30, 90].map((d) => <button key={d} className={`btn sm${safe === d ? ' primary' : ''}`} onClick={() => setDays(d)}>{d === 1 ? '24 h' : `${d} d`}</button>)}
			</div>
			<div className="small mt-16">
				{preview.isLoading ? 'Counting…' : p ? <><b>{nf(p.threads)}</b> conversations, {nf(p.emails)} emails, of which <b>{nf(p.sent)}</b> sent by your team.</> : null}
			</div>
			{p && (p.provider === 'heuristic' || p.paused) && (
				<div className="small mt-8" style={{ color: COLORS.amber }}>{p.paused ? 'AI is paused right now, so results would use the rules engine until it resumes.' : 'No AI key is set, so only the rules engine would run.'}</div>
			)}
			<button className="btn primary mt-16" disabled={!p?.threads || run.isPending} onClick={() => setConfirm(true)}><MdRefresh /> {run.isPending ? 'Analysing…' : 'Re-analyse'}</button>
			{confirm && p && (
				<Modal title="Re-analyse recent email?" onClose={() => setConfirm(false)}
					footer={<><button className="btn" onClick={() => setConfirm(false)}>Cancel</button><button className="btn primary" onClick={() => run.mutate()} disabled={run.isPending}>{run.isPending ? 'Working' : `Yes, ${nf(p.threads)} conversations`}</button></>}>
					<p className="small">{nf(p.threads)} conversations with mail in the last {safe} days will be analysed again with {p.model}. The first batch finishes now; the rest continue in the background (progress is under Analysis queue below). This uses AI credit.</p>
				</Modal>
			)}
		</Card>
	);
}

type Role = 'viewer' | 'analyst' | 'manager' | 'admin';
/** Two sections: what shapes the replies, and how the system runs. */
const SECTIONS: { v: 'replies' | 'system'; l: string; d: string; tabs: { v: string; l: string; min: Role }[] }[] = [
	{ v: 'replies', l: 'Replies', d: 'What Claude knows and follows, what goes into each reply, and how fast replies are due', tabs: [
		{ v: 'kb', l: 'Skills & Knowledge', min: 'analyst' },
		{ v: 'replies', l: 'Signature and links', min: 'manager' },
		{ v: 'documents', l: 'Documents', min: 'analyst' },
		{ v: 'questions', l: 'Questions and standing answers', min: 'analyst' },
		{ v: 'targets', l: 'Reply targets', min: 'analyst' },
		{ v: 'ai', l: 'AI', min: 'admin' },
	] },
	{ v: 'system', l: 'System', d: 'Organisation, mailboxes, users, status and the audit log', tabs: [
		{ v: 'general', l: 'Organisation', min: 'manager' },
		{ v: 'mailboxes', l: 'Mailboxes', min: 'analyst' },
		{ v: 'mail', l: 'Reading mail', min: 'analyst' },
		{ v: 'users', l: 'Users and access', min: 'manager' },
		{ v: 'status', l: 'Status and start again', min: 'analyst' },
		{ v: 'audit', l: 'Audit log', min: 'admin' },
	] },
];
// old tab names → where they are now
const MOVED: Record<string, string> = { emails: 'targets', reasons: 'kb', autosend: 'replies' };

/** Old addresses (/admin/mailboxes …) open the matching tab, keeping any message in the address. */
export function SettingsRedirect({ tab, sub }: { tab: string; sub?: string }) {
	const loc = useLocation();
	const sp = new URLSearchParams(loc.search);
	sp.set('tab', tab);
	if (sub) sp.set('sub', sub);
	return <Navigate to={`/admin/settings?${sp.toString()}`} replace />;
}

/** Settings in two sections, Replies and System, each with a few tabs. */
export default function Settings() {
	const { can } = useAuth();
	const [sp, setSp] = useSearchParams();
	// master data has its own page now (Admin → Master data)
	if (['master', 'addresses'].includes(sp.get('tab') || '')) return <Navigate to={`/admin/master?sub=${sp.get('tab') === 'addresses' ? 'locations' : sp.get('sub') || 'books'}`} replace />;
	const sections = SECTIONS.map((x) => ({ ...x, tabs: x.tabs.filter((t) => can(t.min)) })).filter((x) => x.tabs.length);
	const asked = MOVED[sp.get('tab') || ''] || sp.get('tab');
	const section = sections.find((x) => x.tabs.some((t) => t.v === asked)) || sections.find((x) => x.v === sp.get('section')) || sections[0];
	const tab = section?.tabs.find((t) => t.v === asked)?.v || section?.tabs[0]?.v;
	if (!section) return null;
	return (
		<>
			<PageHead kw="Settings" sub="Replies: what Claude knows and follows and what goes into each reply. System: organisation, mailboxes, users and status. Master data (books, prices, sets, postage, branches, bank) has its own page." />
			<div className="settings-sections mb-16" role="tablist" aria-label="Settings sections">
				{sections.map((x) => (
					<button key={x.v} role="tab" aria-selected={x.v === section.v} className={`settings-section ${x.v === section.v ? 'on' : ''}`} onClick={() => setSp({ tab: x.tabs[0].v }, { replace: true })}>
						<b>{x.l}</b><span>{x.d}</span>
					</button>
				))}
			</div>
			<div className="mb-16" style={{ overflowX: 'auto' }}>
				<Segmented value={tab} options={section.tabs.map(({ v, l }) => ({ v, l }))} onChange={(v) => setSp({ tab: v }, { replace: true })} />
			</div>
			<div className="settings-tab">
				{tab === 'general' && <OrgSettings part="general" />}
				{tab === 'replies' && <OrgSettings part="replies" />}
				{tab === 'documents' && <Documents />}
				{tab === 'ai' && <AiSettings />}
				{tab === 'kb' && <SkillsKnowledge />}
				{tab === 'targets' && <EmailRules part="targets" />}
				{tab === 'mail' && <EmailRules part="mail" />}
				{tab === 'questions' && <PendingQuestions />}
				{tab === 'mailboxes' && <Mailboxes />}
				{tab === 'users' && <Users />}
				{tab === 'status' && <><SystemStatus /><Processing />{can('admin') && <DeleteEmailsCard />}</>}
				{tab === 'audit' && <Audit />}
			</div>
		</>
	);
}

function useOrgForm() {
	const toast = useToast();
	const qc = useQueryClient();
	const s = useQuery({ queryKey: ['settings'], queryFn: () => api('/settings') });
	const [form, setForm] = useState<any>(null);
	const [dirty, setDirty] = useState(false);
	useEffect(() => {
		if (s.data) { setForm({ name: s.data.name, internalDomains: s.data.internalDomains.join(', '), ...s.data.settings }); setDirty(false); }
	}, [s.data]);
	const save = useMutation({
		mutationFn: () => api('/settings', {
			method: 'PATCH',
			body: {
				name: form.name,
				internalDomains: form.internalDomains.split(',').map((d: string) => d.trim()).filter(Boolean),
				settings: { slaHours: form.slaHours, piiRedaction: form.piiRedaction, retentionDays: form.retentionDays, analysisWindowDays: form.analysisWindowDays, ignoreAutomated: form.ignoreAutomated, autoDrafts: form.autoDrafts, replyKnowledge: form.replyKnowledge, replySignature: form.replySignature, replySignatureHi: form.replySignatureHi, replyLogo: form.replyLogo, defaultBackfillDays: form.defaultBackfillDays, replyFooter: form.replyFooter, purchaseLinks: form.purchaseLinks },
			},
		}),
		onSuccess: () => { qc.invalidateQueries(); toast('Settings saved'); setDirty(false); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	const set = (patch: any) => { setForm({ ...form, ...patch }); setDirty(true); };
	return { form, set, save, dirty };
}

function SaveBar({ dirty, save, admin }: { dirty: boolean; save: any; admin: boolean }) {
	if (!admin) return <div className="small faint mb-16">Only admins can change these settings.</div>;
	return (
		<div className="row mb-16" style={{ justifyContent: 'flex-end', gap: 12 }}>
			{dirty && <span className="small" style={{ color: COLORS.amber }}>Unsaved changes</span>}
			<button className="btn primary" onClick={() => save.mutate()} disabled={save.isPending || !dirty}><MdSave /> Save settings</button>
		</div>
	);
}

function OrgSettings({ part }: { part: 'general' | 'replies' }) {
	const { can } = useAuth();
	const admin = can('admin');
	const { form, set, save, dirty } = useOrgForm();
	if (!form) return <Loader />;
	const wrap = (children: ReactNode) => <><SaveBar dirty={dirty} save={save} admin={admin} />{children}</>;
	if (part === 'general') return wrap(
		<div className="grid g-2">
			<div className="col gap-16">
				<Card title="Organisation" accent={COLORS.navy}>
					<div className="col gap-16">
						<div className="field"><label>Organisation name</label><input className="input" disabled={!admin} value={form.name} onChange={(e) => set({ name: e.target.value })} /></div>
						<div className="field"><label>Internal email domains</label><input className="input" disabled={!admin} value={form.internalDomains} onChange={(e) => set({ internalDomains: e.target.value })} />
							<span className="hint">Senders on these domains are treated as your staff, so their emails count as replies, not customer messages.</span></div>
					</div>
				</Card>
				<Card title="Analysis and health" accent={COLORS.saffron}>
					<div className="col gap-16">
						<div className="grid g-2">
							<div className="field"><label>Reply SLA (hours)</label><input className="input" type="number" disabled={!admin} value={form.slaHours} onChange={(e) => set({ slaHours: Number(e.target.value) })} /></div>
							<div className="field"><label>Health window (days)</label><input className="input" type="number" disabled={!admin} value={form.analysisWindowDays} onChange={(e) => set({ analysisWindowDays: Number(e.target.value) })} /></div>
						</div>
						<Switch checked={form.ignoreAutomated} onChange={(v) => admin && set({ ignoreAutomated: v })} label="Skip newsletters and automated email entirely (by default they are stored, categorised and never sent to AI)" />
					</div>
				</Card>
			</div>
			<div className="col gap-16">
				<Card title="Data protection" accent={COLORS.maroon} sub="How the system is secured is described in Help → Security and privacy.">
					<div className="col gap-16">
						<Switch checked={form.piiRedaction} onChange={(v) => admin && set({ piiRedaction: v })} label="Redact card, bank, ID and password details before AI analysis" />
						<div className="field"><label>Retain email bodies for (days)</label><input className="input" type="number" disabled={!admin} value={form.retentionDays} onChange={(e) => set({ retentionDays: Number(e.target.value) })} />
							<span className="hint">After this period the email text is erased; summaries, ratings and metrics are kept. Stock uploads, customer records and reasons for contacting are never erased.</span></div>
					</div>
				</Card>
			</div>
		</div>,
	);
	return wrap(
		<div className="col gap-16">
			<Card title={<h2><span className="kw">Reply</span> drafts</h2>} accent={COLORS.amber}
				sub="A complete reply is drafted for every email waiting on an answer. It stays in Gita Mail until someone presses Send.">
				<div className="col gap-16">
					<Switch checked={form.autoDrafts} onChange={(v) => admin && set({ autoDrafts: v })} label="Draft a reply for every email that needs one" />
					<div className="field"><label>Reference information for replies</label>
						<textarea className="input" rows={7} disabled={!admin} value={form.replyKnowledge || ''} onChange={(e) => set({ replyKnowledge: e.target.value })}
							placeholder={'Facts the AI may use instead of leaving a yellow placeholder, for example:\nVPP orders are dispatched within 3 to 5 working days.\nKalyan annual subscription: Rs 300, starts from the January issue.'} />
						<span className="hint">Stock and prices come from the Tally uploads (Inventory) and addresses from the Addresses tab, so they need not be typed here. Default replies and FAQs are in <a href="/help#templates">Help and templates</a>.</span></div>
					<div className="grid g-2">
						<div className="field"><label>History read when a mailbox is first connected (days)</label>
							<select className="input" disabled={!admin} value={form.defaultBackfillDays || 90} onChange={(e) => set({ defaultBackfillDays: Number(e.target.value) })}>
								<option value={30}>30 days</option><option value={90}>90 days (recommended)</option><option value={180}>180 days</option><option value={365}>365 days</option>
							</select></div>
					</div>
				</div>
			</Card>
			<SignatureCard form={form} set={set} admin={admin} />
			{admin && <ReanalyseCard />}
		</div>,
	);
}

const DEFAULT_SIG = 'Regards,\nCustomer Service\nGita Press, Gorakhpur';
const DEFAULT_SIG_HI = 'सादर,\nग्राहक सेवा\nगीताप्रेस, गोरखपुर';

/** The signature in English and Hindi, the logo and the branch details, with a preview of a reply as it is sent. */
function SignatureCard({ form, set, admin }: { form: any; set: (p: any) => void; admin: boolean }) {
	const [hindi, setHindi] = useState(false);
	const body = { replySignature: form.replySignature || DEFAULT_SIG, replySignatureHi: form.replySignatureHi || DEFAULT_SIG_HI, replyLogo: form.replyLogo !== false, replyFooter: form.replyFooter !== false, hindi };
	const [debounced, setDebounced] = useState(body);
	const key = JSON.stringify(body);
	useEffect(() => { const t = setTimeout(() => setDebounced(JSON.parse(key)), 300); return () => clearTimeout(t); }, [key]);
	const preview = useQuery({ queryKey: ['signature-preview', debounced], queryFn: () => api('/settings/signature/preview', { body: debounced }), placeholderData: (p: any) => p });
	return (
		<Card title={<h2><span className="kw">Signature</span></h2>} accent={COLORS.teal}
			sub="Added at the end of every drafted reply: the English one for replies in English, the Hindi one for replies in Hindi. In the sent email the Gita Press logo sits beside it. Save the settings to apply it to new drafts; drafts already written keep their text.">
			<div className="grid g-2">
				<div className="col gap-12">
					<div className="field"><label>Signature (English)</label><textarea className="input" rows={4} disabled={!admin} value={form.replySignature ?? DEFAULT_SIG} onChange={(e) => set({ replySignature: e.target.value })} /></div>
					<div className="field"><label>Signature (Hindi)</label><textarea className="input" rows={4} disabled={!admin} value={form.replySignatureHi ?? DEFAULT_SIG_HI} onChange={(e) => set({ replySignatureHi: e.target.value })} /></div>
					<span className="xs faint">Start with the closing line (Regards, / सादर,); it stays in the text and the lines after it go beside the logo.</span>
					<Switch checked={form.replyLogo !== false} onChange={(v) => admin && set({ replyLogo: v })} label="Show the Gita Press logo beside the signature" />
					<Switch checked={form.replyFooter !== false} onChange={(v) => admin && set({ replyFooter: v })} label="Add the address, phone and email of the reader's branch (or the head office) and the website" />
					<span className="xs faint">Branch addresses are in <a href="/admin/master?sub=locations">Master data → Locations</a>.</span>
					<div className="field mt-8"><label>Website for ordering (in every purchase reply)</label><input className="input" disabled={!admin} placeholder="https://www.gitapress.org" value={form.purchaseLinks?.website ?? ''} onChange={(e) => set({ purchaseLinks: { ...(form.purchaseLinks || {}), website: e.target.value.trim() } })} /></div>
					<div className="field"><label>Amazon store link (in every purchase reply)</label><input className="input" disabled={!admin} placeholder="https://www.amazon.in/…" value={form.purchaseLinks?.amazon ?? ''} onChange={(e) => set({ purchaseLinks: { ...(form.purchaseLinks || {}), amazon: e.target.value.trim() } })} />
						<span className="hint">Replies about buying books end with these links. Leave Amazon empty to give only the website.</span></div>
				</div>
				<div className="col gap-8">
					<div className="row-between"><b className="small">Preview of a sent reply</b><Segmented value={hindi ? 'hi' : 'en'} options={[{ v: 'en', l: 'English' }, { v: 'hi', l: 'हिन्दी' }]} onChange={(v) => setHindi(v === 'hi')} /></div>
					<div className="email-preview">{preview.data ? <div dangerouslySetInnerHTML={{ __html: preview.data.html }} /> : <Loader small />}</div>
					<span className="xs faint">The head office is shown here; each reply uses the branch in the reader's city when there is one.</span>
				</div>
			</div>
		</Card>
	);
}

function SystemStatus() {
	const sys = useQuery({ queryKey: ['system-status'], queryFn: () => api('/system/status'), refetchInterval: 30_000 });
	const d = sys.data;
	return (
		<div className="grid g-2 mb-16">
			<Card title="System status" accent={COLORS.teal}>
				{!d ? <Loader /> : (
					<>
						<Status ok={d.ai.provider !== 'heuristic' || d.ai.rules} label="AI analysis" detail={d.ai.provider === 'heuristic' ? (d.ai.rules ? 'Rules only (chosen in Settings → AI)' : 'No AI set up: every email waits for the AI. Set up Claude in Settings → AI') : `${d.ai.provider} · ${d.ai.model}`} />
						<Status ok={d.mailer !== 'none'} label="Email delivery for alerts and reports" detail={d.mailer === 'none' ? 'Not configured' : d.mailer} />
						<Status ok={d.connectors.googleWorkspace} label="Google Workspace shared mailboxes" detail={d.connectors.googleWorkspace ? d.connectors.googleServiceAccount : 'Set GOOGLE_SERVICE_ACCOUNT_JSON'} />
						<Status ok={d.connectors.google} label="Sign in with Google and own Gmail" detail={d.connectors.google ? 'Enabled' : 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET'} />
						<Status ok={d.webhooks.teams || d.webhooks.slack} label="Teams or Slack alerts" detail={[d.webhooks.teams && 'Teams', d.webhooks.slack && 'Slack'].filter(Boolean).join(', ') || 'Not configured'} />
						<Status ok={d.gmailSend} label="Send replies through Gmail" detail={d.gmailSend ? 'Enabled: replies go out only when someone presses Send' : 'Off (GMAIL_SEND_ENABLED=false)'} />
						{d.progress?.ai_paused_until && new Date(d.progress.ai_paused_until) > new Date() && (
							<Status ok={false} label="AI paused: quota reached" detail={`Resumes ${new Date(d.progress.ai_paused_until).toLocaleString()}`} />
						)}
						{d.progress?.ai_last_error && <Status ok={false} label="Last AI error" detail={`${d.progress.ai_last_error}${d.progress.ai_last_error_at ? ` (${new Date(d.progress.ai_last_error_at).toLocaleString()})` : ''}`} />}
						<Status ok={d.mailboxes.errors === 0} label="Mailboxes" detail={`${d.mailboxes.total} connected · ${d.mailboxes.errors} with errors`} />
						<Status ok={d.pendingAnalysis < 50} label="Analysis queue" detail={`${d.pendingAnalysis} conversations waiting`} />
						<div className="small faint mt-16">Last worker run {ago(d.lastWorkerRun)} · last mailbox sync {ago(d.mailboxes.last_synced)}</div>
					</>
				)}
			</Card>
			<Card title="AI usage this month" accent={COLORS.amber}>
				{d && (
					<div className="grid g-3">
						<div><div className="faint small">Calls</div><b style={{ fontSize: 20 }}>{d.aiUsageThisMonth.calls}</b></div>
						<div><div className="faint small">Input tokens</div><b style={{ fontSize: 20 }}>{d.aiUsageThisMonth.input_tokens.toLocaleString()}</b></div>
						<div><div className="faint small">Output tokens</div><b style={{ fontSize: 20 }}>{d.aiUsageThisMonth.output_tokens.toLocaleString()}</b></div>
					</div>
				)}
			</Card>
		</div>
	);
}

/** When the figures (customer links, order and Kalyan figures, tiers) are worked out: after every upload, and on this schedule. */
function AnalyticsSchedule() {
	const { can } = useAuth();
	const toast = useToast();
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ['analytics'], queryFn: () => api('/analytics'), refetchInterval: (q: any) => (q.state.data?.runs?.some((r: any) => ['running', 'queued'].includes(r.status)) ? 4000 : false) });
	const save = useMutation({ mutationFn: (body: any) => api('/analytics/schedule', { method: 'PUT', body }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['analytics'] }); toast('Schedule saved'); }, onError: (e: any) => toast(e.message, 'error') });
	const run = useMutation({ mutationFn: () => api('/analytics/run', { body: {} }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['analytics'] }); toast('Started'); }, onError: (e: any) => toast(e.message, 'error') });
	if (!data) return null;
	const last = data.runs?.[0];
	return (
		<Card title="Figures and customer links" accent={COLORS.teal} className="mb-16"
			sub="Links people across email, orders and Kalyan, works out order and Kalyan figures and customer tiers. Runs after every upload and on this schedule (India time). Free: no AI is used.">
			<div className="row wrap gap-16">
				<label className="small">How often <select className="input sm" disabled={!can('admin')} value={data.schedule.frequency} onChange={(e) => save.mutate({ ...data.schedule, frequency: e.target.value })}>
					{Object.entries(data.frequencies).map(([k, l]) => <option key={k} value={k}>{l as string}</option>)}</select></label>
				<label className="small">At <select className="input sm" disabled={!can('admin')} value={data.schedule.hourIst} onChange={(e) => save.mutate({ ...data.schedule, hourIst: Number(e.target.value) })}>
					{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select></label>
				{can('manager') && <button className="btn sm" disabled={run.isPending} onClick={() => run.mutate()}><MdRefresh /> Run now</button>}
			</div>
			<div className="small mt-8">{last ? <>Last run: {last.status === 'done' ? 'done' : last.status === 'failed' ? `failed (${last.error})` : last.status} {ago(last.finished_at || last.started_at || last.requested_at)}{last.trigger ? `, started by ${String(last.trigger).startsWith('upload') ? 'an upload' : last.trigger === 'schedule' ? 'the schedule' : last.trigger}` : ''}.</> : 'Not run yet.'} Next scheduled run: {data.next ? new Date(data.next).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : ''}.</div>
			{last?.steps && <div className="xs faint mt-4">{Object.entries(last.steps).map(([k, v]: [string, any]) => `${k} ${Math.round((v.ms || 0) / 100) / 10}s`).join(' · ')}</div>}
		</Card>
	);
}
