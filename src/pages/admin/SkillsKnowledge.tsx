/**
 * Settings → Skills & Knowledge. Skills tell Claude how to do something (sort emails, write replies, answer order
 * problems …), with "applies when". Knowledge is what Gita Press knows (policies, branches, payment, shipping,
 * Kalyan, links, corrections). Pre-filled from the rules that were in the code; entries linked to Master data and
 * Settings are read-only here and always current. Switch on/off, edit (every change is a version you can restore),
 * and Enhance with Claude (a proposed change shown as a diff, approved or rejected by a person).
 */
import { useState } from 'react';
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
					<b>{e.name}</b>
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
