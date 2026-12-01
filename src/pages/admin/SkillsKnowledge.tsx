/**
 * Master data → Skills & Knowledge. Skills tell Claude how to do something (sort emails, write replies, answer order
 * problems …), with "applies when". Knowledge is what Gita Press knows (policies, branches, payment, shipping,
 * Kalyan, links, corrections). Pre-filled from the rules that were in the code; entries linked to Master data and
 * Settings are read-only here and always current. Switch on/off, edit (every change is a version you can restore),
 * and Enhance with Claude (a proposed change shown as a diff, approved or rejected by a person).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAdd, MdAutoAwesome, MdDelete, MdEdit, MdHistory, MdLink } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader, Modal, Switch } from '../../components/ui';
import { COLORS, ago, fmtDateTime } from '../../lib/format';

const CAT_LABEL: Record<string, string> = { policies: 'Policies', branches: 'Branches', payment: 'Payment', shipping: 'Shipping', kalyan: 'Kalyan', links: 'Links', corrections: 'Corrections', other: 'Other' };
const PURPOSE_LABEL: Record<string, string> = { analysis: 'reading emails', compose: 'writing replies' };

export default function SkillsKnowledge() {
	const toast = useToast();
	const qc = useQueryClient();
	const { can } = useAuth();
	const edit = can('manager');
	const { data, isLoading } = useQuery({ queryKey: ['kb'], queryFn: () => api('/kb') });
	const [editing, setEditing] = useState<any>(null);
	const [history, setHistory] = useState<any>(null);
	const [enhance, setEnhance] = useState<any>(null);
	const refresh = () => qc.invalidateQueries({ queryKey: ['kb'] });
	const toggle = useMutation({ mutationFn: (e: any) => api(`/kb/${e.id}`, { method: 'PUT', body: { active: !e.active } }), onSuccess: refresh, onError: (e: any) => toast(e.message, 'error') });
	const del = useMutation({ mutationFn: (id: number) => api(`/kb/${id}`, { method: 'DELETE' }), onSuccess: () => { refresh(); toast('Deleted'); }, onError: (e: any) => toast(e.message, 'error') });
	if (isLoading || !data) return <Loader />;
	const skills = data.entries.filter((e: any) => e.kind === 'skill');
	const know = data.entries.filter((e: any) => e.kind === 'knowledge');
	const groupLabel = (k: string) => data.groups.find((g: any) => g.key === k)?.label || k;
	const row = (e: any) => (
		<div key={e.id} className={`kb-entry ${e.active ? '' : 'off'}`}>
			<div className="row-between gap-8">
				<div className="grow" style={{ minWidth: 0 }}>
					<b>{e.name}</b>{e.source === 'learned' && <span className="badge learned" title="Learned from the replies Gita Press sent">Learned</span>}
					<div className="xs faint">
						{e.kind === 'skill' ? <>Applies when: {e.applies_when || 'always'}</> : CAT_LABEL[e.category] || e.category}
						{e.groups?.length ? <> · tabs: {e.groups.map(groupLabel).join(', ')}</> : null}
						{' · used for '}{(e.purposes || []).map((p: string) => PURPOSE_LABEL[p] || p).join(' and ')}
						{e.live ? <> · <MdLink /> linked to {e.liveSource} (read-only, always current)</> : <> · changed {ago(e.updated_at)}{e.updated_by ? ` by ${e.updated_by}` : ''}</>}
					</div>
				</div>
				<Switch checked={e.active} onChange={() => edit && toggle.mutate(e)} label={e.active ? 'On' : 'Off'} />
			</div>
			<details className="mt-4"><summary className="xs">Show the text</summary><pre className="kb-body">{e.body || '–'}</pre></details>
			{edit && (
				<div className="row gap-4 mt-4">
					{!e.live && <button className="btn ghost sm" onClick={() => setEditing({ ...e })}><MdEdit /> Edit</button>}
					{!e.live && <button className="btn ghost sm" onClick={() => setEnhance({ entry: e, request: '', result: null })}><MdAutoAwesome /> Enhance with Claude</button>}
					{!e.live && <button className="btn ghost sm" onClick={() => setHistory(e)}><MdHistory /> Versions ({e.versions})</button>}
					{e.source === 'user' && <button className="btn ghost sm" onClick={() => confirm(`Delete "${e.name}"?`) && del.mutate(e.id)}><MdDelete /> Delete</button>}
				</div>
			)}
		</div>
	);
	const cats = [...new Set(know.map((e: any) => e.category || 'other'))] as string[];
	return (
		<div className="col gap-16">
			<Learning edit={edit} onChanged={refresh} />
			<Card title="Skills" accent={COLORS.purple}
				sub="Instructions Claude follows: how to sort emails into tabs and how to write each kind of reply. The fixed rules (exact free-books wording, no quotations, no stock counts, prices only from the book list) are also checked in the code, so a skill can change how replies read but cannot switch those off."
				actions={edit && <button className="btn sm" onClick={() => setEditing({ kind: 'skill', name: '', applies_when: '', groups: [], purposes: ['compose'], body: '' })}><MdAdd /> New skill</button>}>
				<div className="col gap-8">{skills.map(row)}</div>
			</Card>
			<Card title="Knowledge" accent={COLORS.teal}
				sub="What Gita Press knows, given to Claude with every email it reads or reply it writes. Entries linked to Master data and Settings show the current values; change them there."
				actions={edit && <button className="btn sm" onClick={() => setEditing({ kind: 'knowledge', category: 'policies', name: '', groups: [], purposes: ['compose'], body: '' })}><MdAdd /> New knowledge</button>}>
				{cats.map((c) => <div key={c} className="mb-16"><div className="small mb-8"><b>{CAT_LABEL[c] || c}</b></div><div className="col gap-8">{know.filter((e: any) => (e.category || 'other') === c).map(row)}</div></div>)}
			</Card>
			{editing && <EditEntry entry={editing} groups={data.groups} categories={data.categories} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
			{history && <Versions entry={history} onClose={() => setHistory(null)} onDone={() => { setHistory(null); refresh(); }} />}
			{enhance && <Enhance state={enhance} setState={setEnhance} onDone={() => { setEnhance(null); refresh(); }} />}
		</div>
	);
}

function EditEntry({ entry, groups, categories, onClose, onDone }: { entry: any; groups: any[]; categories: string[]; onClose: () => void; onDone: () => void }) {
	const toast = useToast();
	const [e, setE] = useState<any>(entry);
	const [note, setNote] = useState('');
	const save = useMutation({
		mutationFn: () => e.id
			? api(`/kb/${e.id}`, { method: 'PUT', body: { name: e.name, applies_when: e.applies_when, groups: e.groups, purposes: e.purposes, category: e.category, body: e.body, note: note || undefined } })
			: api('/kb', { body: e }),
		onSuccess: () => { toast(e.id ? 'Saved as a new version' : 'Added'); onDone(); }, onError: (x: any) => toast(x.message, 'error'),
	});
	const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
	return (
		<Modal wide title={e.id ? `Edit: ${entry.name}` : e.kind === 'skill' ? 'New skill' : 'New knowledge'} onClose={onClose}
			footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!e.name?.trim() || !e.body?.trim() || save.isPending} onClick={() => save.mutate()}>Save</button></>}>
			<div className="col gap-12">
				<div className="field"><label>Name</label><input className="input" value={e.name} onChange={(x) => setE({ ...e, name: x.target.value })} /></div>
				{e.kind === 'skill'
					? <div className="field"><label>Applies when</label><input className="input" placeholder="e.g. A reader asks for a book in another language" value={e.applies_when || ''} onChange={(x) => setE({ ...e, applies_when: x.target.value })} /></div>
					: <div className="field"><label>Category</label><select className="input" value={e.category || 'other'} onChange={(x) => setE({ ...e, category: x.target.value })}>{categories.filter((c) => c !== 'corrections').map((c) => <option key={c} value={c}>{CAT_LABEL[c] || c}</option>)}</select></div>}
				<div className="field"><label>Used for</label>
					<div className="row gap-12">{['analysis', 'compose'].map((p) => <label key={p} className="row gap-4 small"><input type="checkbox" checked={(e.purposes || []).includes(p)} onChange={() => setE({ ...e, purposes: flip(e.purposes || [], p) })} /> {PURPOSE_LABEL[p]}</label>)}</div></div>
				<div className="field"><label>Only for these tabs (none ticked: every email)</label>
					<div className="chips">{groups.map((g) => <button key={g.key} type="button" className={`chip ${(e.groups || []).includes(g.key) ? 'on' : ''}`} onClick={() => setE({ ...e, groups: flip(e.groups || [], g.key) })}>{g.label}</button>)}</div></div>
				<div className="field"><label>Text (markdown)</label><textarea className="input mono" rows={14} value={e.body || ''} onChange={(x) => setE({ ...e, body: x.target.value })} /></div>
				{e.id && <div className="field"><label>What changed (optional, shown in Versions)</label><input className="input" value={note} onChange={(x) => setNote(x.target.value)} /></div>}
			</div>
		</Modal>
	);
}

function Versions({ entry, onClose, onDone }: { entry: any; onClose: () => void; onDone: () => void }) {
	const toast = useToast();
	const { data } = useQuery({ queryKey: ['kb-versions', entry.id], queryFn: () => api(`/kb/${entry.id}/versions`) });
	const [open, setOpen] = useState<number | null>(null);
	const restore = useMutation({ mutationFn: (v: number) => api(`/kb/${entry.id}/restore`, { body: { version: v } }), onSuccess: (r: any) => { toast(`Restored as version ${r.version}`); onDone(); }, onError: (e: any) => toast(e.message, 'error') });
	return (
		<Modal wide title={`Versions: ${entry.name}`} onClose={onClose}>
			{!data ? <Loader /> : (
				<div className="col gap-8">
					{data.map((v: any, i: number) => (
						<div key={v.version} className="kb-entry">
							<div className="row-between gap-8">
								<span className="small"><b>Version {v.version}</b>{i === 0 ? ' (current)' : ''} · {fmtDateTime(v.changed_at)} · {v.changed_by || '–'}{v.note ? ` · ${v.note}` : ''}{v.active === false ? ' · off' : ''}</span>
								<span className="row gap-4"><button className="btn ghost sm" onClick={() => setOpen(open === v.version ? null : v.version)}>{open === v.version ? 'Hide' : 'Show'}</button>
									{i > 0 && <button className="btn sm" disabled={restore.isPending} onClick={() => restore.mutate(v.version)}>Restore</button>}</span>
							</div>
							{open === v.version && <pre className="kb-body mt-4">{v.body}</pre>}
						</div>
					))}
				</div>
			)}
		</Modal>
	);
}

function Enhance({ state, setState, onDone }: { state: any; setState: (s: any) => void; onDone: () => void }) {
	const toast = useToast();
	const e = state.entry;
	const propose = useMutation({ mutationFn: () => api(`/kb/${e.id}/enhance`, { body: { request: state.request } }), onSuccess: (r: any) => setState({ ...state, result: r }), onError: (x: any) => toast(x.message, 'error') });
	const approve = useMutation({ mutationFn: () => api(`/kb/${e.id}`, { method: 'PUT', body: { body: state.result.after, note: `Enhanced with Claude${state.request ? `: ${state.request.slice(0, 120)}` : ''}` } }), onSuccess: () => { toast('Approved and saved as a new version'); onDone(); }, onError: (x: any) => toast(x.message, 'error') });
	const r = state.result;
	return (
		<Modal wide title={`Enhance with Claude: ${e.name}`} onClose={() => setState(null)}
			footer={r ? <><button className="btn" onClick={() => setState(null)}>Reject</button><button className="btn primary" disabled={approve.isPending} onClick={() => approve.mutate()}>Approve</button></> : undefined}>
			{!r ? (
				<div className="col gap-12">
					<div className="field"><label>What should change? (optional)</label><input className="input" placeholder="e.g. Add how to answer readers asking for Bengali editions" value={state.request} onChange={(x) => setState({ ...state, request: x.target.value })} /></div>
					<div><button className="btn primary" disabled={propose.isPending} onClick={() => propose.mutate()}><MdAutoAwesome /> {propose.isPending ? 'Claude is writing…' : 'Propose a change'}</button></div>
					<div className="xs faint">Nothing changes until you approve. The proposal is shown line by line: removed in red, added in green.</div>
				</div>
			) : (
				<div className="col gap-8">
					{r.warnings?.map((w: string) => <div key={w} className="small" style={{ color: 'var(--amber)' }}>{w}</div>)}
					<pre className="kb-diff">{r.diff.map((d: any, i: number) => <div key={i} className={`d-${d.type}`}>{d.type === 'add' ? '+ ' : d.type === 'del' ? '− ' : '  '}{d.text || ' '}</div>)}</pre>
				</div>
			)}
		</Modal>
	);
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PERIODS = [{ d: 7, l: 'the last week' }, { d: 30, l: 'the last month' }, { d: 90, l: 'the last 3 months' }, { d: 365, l: 'the last year' }, { d: 3650, l: 'all sent replies' }];

/** Learning from the replies Gita Press sent: the weekly schedule, Learn now, past runs and changes waiting for approval. */
function Learning({ edit, onChanged }: { edit: boolean; onChanged: () => void }) {
	const toast = useToast();
	const qc = useQueryClient();
	const [days, setDays] = useState(30);
	const { data } = useQuery({ queryKey: ['kb-learning'], queryFn: () => api('/kb/learning'), refetchInterval: (q) => ((q.state.data as any)?.running ? 4000 : false) });
	const wasRunning = useState<boolean>(false);
	// when a run finishes, show the new entries
	useEffect(() => { if (data && wasRunning[0] && !data.running) { wasRunning[1](false); onChanged(); } }, [data?.running]); // eslint-disable-line react-hooks/exhaustive-deps
	const refresh = () => { qc.invalidateQueries({ queryKey: ['kb-learning'] }); onChanged(); };
	const save = useMutation({ mutationFn: (b: any) => api('/kb/learning', { method: 'PUT', body: b }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['kb-learning'] }); toast('Saved'); }, onError: (e: any) => toast(e.message, 'error') });
	const run = useMutation({ mutationFn: () => api('/kb/learning/run', { body: { days } }), onSuccess: () => { wasRunning[1](true); qc.invalidateQueries({ queryKey: ['kb-learning'] }); toast('Learning started: it takes a few minutes'); }, onError: (e: any) => toast(e.message, 'error') });
	const decide = useMutation({ mutationFn: ({ id, approve }: { id: number; approve: boolean }) => api(`/kb/proposals/${id}`, { body: { approve } }), onSuccess: refresh, onError: (e: any) => toast(e.message, 'error') });
	if (!data) return <Card title="Learning from sent replies"><Loader /></Card>;
	const st = data.settings;
	return (
		<Card title="Learning from sent replies" accent={COLORS.amber}
			sub={`Claude reads the replies Gita Press sent — from Gita Mail or typed in Gmail — next to the emails they answered, and the changes staff made to drafts before sending, and improves the skills and knowledge so the next replies are better. ${data.sent.total} sent replies so far, ${data.sent.week} in the last week. Personal details (names, addresses, phone and order numbers) and prices are never learned.`}>
			{!data.claude && <div className="small mb-8" style={{ color: 'var(--amber)' }}>Learning needs Claude: add its key in Settings → AI.</div>}
			<div className="row gap-16 wrap">
				<Switch checked={st.enabled} onChange={(v) => edit && save.mutate({ enabled: v })} label="Every week" />
				<label className="small row gap-4">on <select className="input sm" style={{ width: 'auto' }} disabled={!edit} value={st.weekday} onChange={(e) => save.mutate({ weekday: Number(e.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>
				<label className="small row gap-4">at <select className="input sm" style={{ width: 'auto' }} disabled={!edit} value={st.hour} onChange={(e) => save.mutate({ hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</select> India time, over the past week</label>
				<Switch checked={st.autoApply} onChange={(v) => edit && save.mutate({ autoApply: v })} label="Apply what is learned at once (otherwise each change waits for approval)" />
			</div>
			<div className="xs faint mt-4">Learned entries are marked Learned and can be switched off, edited or restored like any other. Changes to entries Gita Mail pre-filled or someone edited always wait for approval below.{st.lastWeeklyAt ? ` Last weekly run: ${fmtDateTime(st.lastWeeklyAt)}.` : ' The first weekly run looks back further, so it starts from the replies already sent.'}</div>
			{edit && (
				<div className="row gap-8 mt-12">
					<span className="small nowrap">Learn now from</span>
					<select className="input sm" style={{ width: 'auto' }} value={days} onChange={(e) => setDays(Number(e.target.value))}>{PERIODS.map((p) => <option key={p.d} value={p.d}>{p.l}</option>)}</select>
					<button className="btn sm primary" disabled={!data.claude || data.running || run.isPending} onClick={() => run.mutate()}><MdAutoAwesome /> {data.running ? 'Learning…' : 'Learn now'}</button>
				</div>
			)}
			{data.proposals.length > 0 && (
				<div className="mt-16">
					<div className="small mb-8"><b>Waiting for approval ({data.proposals.length})</b></div>
					<div className="col gap-8">
						{data.proposals.map((p: any) => (
							<div key={p.id} className="kb-entry">
								<div className="row-between gap-8"><span className="small"><b>{p.current_name || p.name}</b> <span className="xs faint">{p.entry_id ? 'change to an existing entry' : 'new entry'} · {ago(p.created_at)}</span></span>
									{edit && <span className="row gap-4"><button className="btn sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: p.id, approve: false })}>Reject</button><button className="btn sm primary" disabled={decide.isPending} onClick={() => decide.mutate({ id: p.id, approve: true })}>Approve</button></span>}</div>
								{p.why && <div className="xs muted mt-4">{p.why}</div>}
								<details className="mt-4"><summary className="xs">Show the change</summary><pre className="kb-diff">{p.diff.map((d: any, i: number) => <div key={i} className={`d-${d.type}`}>{d.type === 'add' ? '+ ' : d.type === 'del' ? '− ' : '  '}{d.text || ' '}</div>)}</pre></details>
							</div>
						))}
					</div>
				</div>
			)}
			{data.runs.length > 0 && (
				<div className="mt-16">
					<div className="small mb-8"><b>Runs</b></div>
					<div className="table-wrap"><table className="table">
						<thead><tr><th>When</th><th>How</th><th>Period</th><th>Result</th></tr></thead>
						<tbody>{data.runs.map((r: any) => (
							<tr key={r.id}>
								<td className="xs nowrap">{fmtDateTime(r.started_at)}</td>
								<td className="xs">{r.trigger === 'weekly' ? 'Weekly' : r.trigger === 'restart' ? 'Before starting again' : `Now (${r.started_by})`}</td>
								<td className="xs nowrap">{r.period_from ? `${String(r.period_from).slice(0, 10)} – ${String(r.period_to).slice(0, 10)}` : ''}</td>
								<td className="xs" style={{ color: r.status === 'failed' ? 'var(--red)' : undefined }}>{r.status === 'running' ? 'Running…' : r.summary}</td>
							</tr>
						))}</tbody>
					</table></div>
				</div>
			)}
		</Card>
	);
}
