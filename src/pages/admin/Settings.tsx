import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdCheckCircle, MdErrorOutline, MdRefresh, MdSave, MdPlayCircle, MdSync, MdAutorenew, MdRestartAlt, MdPsychology, MdDraw, MdDescription, MdQuestionAnswer, MdTimer, MdSmartToy, MdBusiness, MdInbox, MdMarkEmailRead, MdPeople, MdMonitorHeart, MdHistory } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader, Modal, PageHead, Segmented, Switch } from '../../components/ui';
import { SideNav, SideNavLayout, lastPage } from '../../components/SideNav';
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
type Tab = { v: string; l: string; min: Role; icon: ReactNode; hint: string; about: string; keywords?: string; related?: [string, string][] };
/** Two sections: what shapes the replies, and how the system runs. Skills & Knowledge and Documents are in Master data. */
const SECTIONS: { v: 'replies' | 'system'; l: string; d: string; tabs: Tab[] }[] = [
	{ v: 'replies', l: 'Replies', d: 'How replies are written and when they are due', tabs: [
		{ v: 'replies', l: 'Signature and links', min: 'manager', icon: <MdDraw />, hint: 'Signature, logo, ordering links', keywords: 'drafts drafting hindi english amazon website footer', about: 'How every reply ends: the signature in English and Hindi, the logo, the branch details and the ordering links.', related: [['Skills & Knowledge', '/admin/master?sub=kb'], ['Documents', '/admin/master?sub=documents']] },
		{ v: 'questions', l: 'Questions', min: 'analyst', icon: <MdQuestionAnswer />, hint: 'Open questions, standing answers', keywords: 'pending completeness answers yellow', about: 'What replies are still waiting for, answered once for every email, and the standing answers in use.', related: [['Emails with open questions', '/emails?tab=open_questions']] },
		{ v: 'targets', l: 'Reply targets', min: 'analyst', icon: <MdTimer />, hint: 'How fast each kind is due', keywords: 'sla criticality critical high medium low days', about: 'The starting level of each tab and how many working days a reply may wait before it becomes High or Critical.' },
		{ v: 'ai', l: 'AI', min: 'admin', icon: <MdSmartToy />, hint: 'Claude models and key', keywords: 'claude haiku sonnet api key model', about: 'The Claude models for reading and for writing, the API key and the analysis queue.', related: [['Email actions', '/admin/settings?tab=actions']] },
	] },
	{ v: 'system', l: 'System', d: 'How Gita Mail runs', tabs: [
		{ v: 'actions', l: 'Email actions', min: 'analyst', icon: <MdPlayCircle />, hint: 'Read, analyse, re-analyse, learn, delete', keywords: 'sync reanalyse re-analyse delete start again restart learn documents queue processing', about: 'Everything you can run on the email in one place: read mail now, analyse what is waiting, re-analyse recent email, learn from sent replies, make the documents, start again, or delete emails.', related: [['System status', '/admin/settings?tab=status'], ['Mailboxes', '/admin/settings?tab=mailboxes']] },
		{ v: 'general', l: 'Organisation', min: 'manager', icon: <MdBusiness />, hint: 'Name, domains, data protection', keywords: 'redact privacy retention sla newsletters history', about: 'The organisation, your staff email domains, reading and analysis, and data protection.' },
		{ v: 'mailboxes', l: 'Mailboxes', min: 'analyst', icon: <MdInbox />, hint: 'Gmail and Outlook', keywords: 'connect google outlook microsoft', about: 'The mailboxes Gita Mail reads, and their connection.' },
		{ v: 'mail', l: 'Reading mail', min: 'analyst', icon: <MdMarkEmailRead />, hint: 'Sync window, Kalyan year', keywords: 'sync interval days kalyan columns', about: 'How far back and how often mail is read, and the Kalyan year and columns kept.' },
		{ v: 'users', l: 'Users and access', min: 'manager', icon: <MdPeople />, hint: 'Who can sign in', keywords: 'roles admin manager analyst viewer password', about: 'Who can sign in and what each person can see and change.' },
		{ v: 'status', l: 'System status', min: 'analyst', icon: <MdMonitorHeart />, hint: 'Is everything working', keywords: 'health ai usage tokens schedule', about: 'Whether the AI, mailboxes, sending and alerts are working, and the AI used this month.', related: [['Email actions', '/admin/settings?tab=actions']] },
		{ v: 'audit', l: 'Audit log', min: 'admin', icon: <MdHistory />, hint: 'Who changed what', keywords: 'history changes', about: 'Every change, with who made it and when.' },
	] },
];
// old tab names → where they are now
const MOVED: Record<string, string> = { emails: 'targets', autosend: 'replies' };
// pages now in Master data
const TO_MASTER: Record<string, string> = { kb: 'kb', reasons: 'kb', documents: 'documents', master: 'books', addresses: 'locations' };

/** Old addresses (/admin/mailboxes …) open the matching tab, keeping any message in the address. */
export function SettingsRedirect({ tab, sub }: { tab: string; sub?: string }) {
	const loc = useLocation();
	const sp = new URLSearchParams(loc.search);
	sp.set('tab', tab);
	if (sub) sp.set('sub', sub);
	return <Navigate to={`/admin/settings?${sp.toString()}`} replace />;
}

/** Settings in two sections, Replies and System, as a menu beside the page. */
export default function Settings() {
	const { can } = useAuth();
	const [sp, setSp] = useSearchParams();
	const nav = useNavigate();
	const badges = useQuery({ queryKey: ['nav-badges'], queryFn: () => api('/nav/badges'), refetchInterval: 60_000 }).data;
	const askedRaw = sp.get('tab') || '';
	// Skills & Knowledge, Documents and the master data have their own page now (Master data)
	if (TO_MASTER[askedRaw]) return <Navigate to={`/admin/master?sub=${askedRaw === 'master' ? sp.get('sub') || 'books' : TO_MASTER[askedRaw]}`} replace />;
	const sections = SECTIONS.map((x) => ({ ...x, tabs: x.tabs.filter((t) => can(t.min)) })).filter((x) => x.tabs.length);
	const all = sections.flatMap((x) => x.tabs);
	const asked = MOVED[askedRaw] || askedRaw || lastPage.get('settings');
	const cur = all.find((t) => t.v === asked) || all[0];
	if (!cur) return null;
	const tab = cur.v;
	const badge = (v: string) => (v === 'questions' && badges?.openQuestions ? badges.openQuestions : v === 'mailboxes' && badges?.mailboxErrors ? <span title="Mailboxes with errors">{badges.mailboxErrors} !</span> : null);
	const go = (v: string) => { if (v.startsWith('_')) { nav(`/admin/master?sub=${v.slice(1)}`); return; } lastPage.set('settings', v); setSp({ tab: v }, { replace: true }); };
	return (
		<>
			<PageHead kw="Settings" sub="Replies: how replies are written and when they are due. System: how Gita Mail runs. Skills & Knowledge, Documents, books, prices, sets, postage, branches and bank details are in Master data." />
			<SideNavLayout
				nav={<SideNav label="Settings" value={tab} onChange={go}
					groups={[...sections.map((x) => ({ title: x.l, hint: x.d, items: x.tabs.map(({ v, l, icon, hint, keywords }) => ({ v, l, icon, hint, keywords, badge: badge(v) })) })),
						{ title: 'Moved to Master data', hint: 'Open them there', items: [
							{ v: '_kb', l: 'Skills & Knowledge', icon: <MdPsychology />, hint: 'Master data → Skills & Knowledge', keywords: 'skills knowledge learning claude', badge: badges?.kbProposals ? badges.kbProposals : null },
							{ v: '_documents', l: 'Documents', icon: <MdDescription />, hint: 'Master data → Documents', keywords: 'pdf attach' },
						] }]}
				/>}
				title={cur.l} hint={cur.about}
				related={cur.related?.length ? <>See also {cur.related.map(([l, to], i) => <span key={to}>{i ? ' · ' : ''}<Link to={to}>{l}</Link></span>)}</> : null}>
				<div className="settings-tab">
					{tab === 'general' && <OrgSettings part="general" />}
					{tab === 'replies' && <OrgSettings part="replies" />}
					{tab === 'ai' && <AiSettings />}
					{tab === 'targets' && <EmailRules part="targets" />}
					{tab === 'mail' && <EmailRules part="mail" />}
					{tab === 'questions' && <PendingQuestions />}
					{tab === 'mailboxes' && <Mailboxes />}
					{tab === 'users' && <Users />}
					{tab === 'actions' && <EmailActions />}
					{tab === 'status' && <SystemStatus />}
					{tab === 'audit' && <Audit />}
				</div>
			</SideNavLayout>
		</>
	);
}

/** One place for everything you can run on the email. */
function EmailActions() {
	const { can } = useAuth();
	const toast = useToast();
	const qc = useQueryClient();
	const done = (msg: (r: any) => string) => ({ onSuccess: (r: any) => { qc.invalidateQueries(); toast(msg(r)); }, onError: (e: any) => toast(e.message, 'error') });
	const sync = useMutation({ mutationFn: () => api('/emails/sync', { body: {} }), ...done(() => 'Reading mail now. New emails appear in a few minutes.') });
	const waiting = useMutation({ mutationFn: () => api('/settings/ai/reanalyse', { body: {} }), ...done((r) => `${r.queued} threads queued for Claude; they are analysed in the background`) });
	const learn = useMutation({ mutationFn: () => api('/kb/learning/run', { body: { days: 30 } }), ...done(() => 'Learning from the replies sent in the last month. What is learned shows in Skills & Knowledge.') });
	const docs = useMutation({ mutationFn: () => api('/documents/generate', { body: {} }), ...done(() => 'The documents are being made again from Master data.') });
	const Action = ({ icon, title, text, button, run, pending, min, to }: { icon: ReactNode; title: string; text: string; button: string; run?: () => void; pending?: boolean; min: Role; to?: string }) => (
		<div className={`action-tile ${can(min) ? '' : 'locked'}`}>
			<div className="action-icon">{icon}</div>
			<div className="action-body"><b>{title}</b><p>{text}</p></div>
			{to ? <button className="btn sm" onClick={() => document.getElementById(to.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{button}</button>
				: <button className="btn sm primary" disabled={!can(min) || pending} title={can(min) ? '' : `Needs the ${min} role`} onClick={run}>{pending ? 'Working…' : button}</button>}
		</div>
	);
	return (
		<div className="col gap-16">
			<Card title="Run now" accent={COLORS.saffron} sub="Each runs in the background; you can keep working. Nothing is ever sent to a reader by these actions.">
				<div className="action-grid">
					<Action icon={<MdSync />} title="Read mail now" text="Fetch new email from every connected mailbox." button="Read mail" run={() => sync.mutate()} pending={sync.isPending} min="manager" />
					<Action icon={<MdAutorenew />} title="Analyse the waiting emails" text="Send emails not yet analysed by Claude to Claude now." button="Analyse now" run={() => waiting.mutate()} pending={waiting.isPending} min="admin" />
					<Action icon={<MdPsychology />} title="Learn from sent replies" text="Improve Skills & Knowledge from the replies sent in the last month." button="Learn now" run={() => learn.mutate()} pending={learn.isPending} min="manager" />
					<Action icon={<MdDescription />} title="Make the documents" text="Make the four standard PDFs again from Master data." button="Make all" run={() => docs.mutate()} pending={docs.isPending} min="manager" />
					<Action icon={<MdRefresh />} title="Re-analyse recent email" text="Run Claude again over the last few days of email." button="Choose days" to="#reanalyse" min="admin" />
					<Action icon={<MdRestartAlt />} title="Start again or delete" text="Learn, delete emails from Gita Mail and read them again afresh." button="Open" to="#delete-emails" min="admin" />
				</div>
			</Card>
			{can('admin') && <div id="reanalyse"><ReanalyseCard /></div>}
			<Processing />
			{can('admin') && <div id="delete-emails"><DeleteEmailsCard /></div>}
		</div>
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
	const discard = () => { if (s.data) { setForm({ name: s.data.name, internalDomains: s.data.internalDomains.join(', '), ...s.data.settings }); setDirty(false); } };
	return { form, set, save, dirty, discard };
}

/** Appears at the bottom of the screen while there are unsaved changes. */
function SaveBar({ dirty, save, admin, onDiscard }: { dirty: boolean; save: any; admin: boolean; onDiscard: () => void }) {
	if (!admin) return <div className="small faint mb-16">Only admins can change these settings.</div>;
	if (!dirty) return null;
	return (
		<div className="save-bar" role="region" aria-label="Unsaved changes">
			<span className="small"><b>Unsaved changes</b> on this page</span>
			<span className="row gap-8"><button className="btn ghost" onClick={onDiscard} disabled={save.isPending}>Discard</button>
				<button className="btn primary" onClick={() => save.mutate()} disabled={save.isPending}><MdSave /> {save.isPending ? 'Saving…' : 'Save settings'}</button></span>
		</div>
	);
}

function OrgSettings({ part }: { part: 'general' | 'replies' }) {
	const { can } = useAuth();
	const admin = can('admin');
	const { form, set, save, dirty, discard } = useOrgForm();
	if (!form) return <Loader />;
	const wrap = (children: ReactNode) => <>{children}<SaveBar dirty={dirty} save={save} admin={admin} onDiscard={discard} /></>;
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
				<Card title="Reading and analysis" accent={COLORS.saffron}>
					<div className="col gap-16">
						<div className="field"><label>History read when a mailbox is first connected</label>
							<select className="input" disabled={!admin} value={form.defaultBackfillDays || 90} onChange={(e) => set({ defaultBackfillDays: Number(e.target.value) })}>
								<option value={30}>30 days</option><option value={90}>90 days (recommended)</option><option value={180}>180 days</option><option value={365}>365 days</option>
							</select></div>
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
			<Card title="Drafting replies" accent={COLORS.amber}
				sub="A complete reply is drafted for every email waiting on an answer. It stays in Gita Mail until someone presses Send.">
				<Switch checked={form.autoDrafts} onChange={(v) => admin && set({ autoDrafts: v })} label="Draft a reply for every email that needs one" />
				<div className="xs faint mt-8">Facts and instructions for replies are kept in <a href="/admin/master?sub=kb">Skills & Knowledge</a>; prices, stock, sets, postage, branches and bank details come from <a href="/admin/master">Master data</a>.</div>
			</Card>
			<SignatureCard form={form} set={set} admin={admin} />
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
