/**
 * Settings → AI (admins): Claude reads and sorts every email (a fast model) and writes the replies (a stronger
 * model). The rules engine is used only if chosen. The API key is saved encrypted and never shown again (only its
 * last four characters), and can be checked with Anthropic before you rely on it. ANTHROPIC_API_KEY in .env works too.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAutorenew, MdCheckCircle, MdErrorOutline, MdSave, MdWifiTethering } from 'react-icons/md';
import { api } from '../../api/client';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader, Switch } from '../../components/ui';
import { COLORS, fmtDateTime } from '../../lib/format';

const PROVIDERS = [
	{ v: 'anthropic', l: 'Claude (Anthropic)', d: 'Reads and sorts every email, and writes the replies in Hindi or English.' },
	{ v: 'env', l: 'As in the .env file', d: 'Use ANTHROPIC_API_KEY, ANTHROPIC_MODEL and ANTHROPIC_DRAFT_MODEL from .env.' },
	{ v: 'heuristic', l: 'Rules only (no AI)', d: 'Only if you choose it: built-in rules sort email instead of Claude. Less accurate; replies are not written by Claude.' },
];
const NAME: Record<string, string> = { anthropic: 'Claude', heuristic: 'Rules only', azure: 'Azure OpenAI', openai: 'OpenAI' };
type M = { id: string; label: string; note: string };

function ModelPick({ label, hint, value, models, onChange }: { label: string; hint: string; value: string; models: M[]; onChange: (v: string) => void }) {
	const custom = !models.some((m) => m.id === value);
	return (
		<div className="field"><label>{label}</label>
			<select className="input" value={custom ? '__other' : value} onChange={(e) => onChange(e.target.value === '__other' ? '' : e.target.value)}>
				{models.map((m) => <option key={m.id} value={m.id}>{m.label}: {m.note}</option>)}
				<option value="__other">Another model…</option>
			</select>
			{custom && <input className="input mt-8" placeholder="e.g. claude-sonnet-5-5" value={value} onChange={(e) => onChange(e.target.value.trim())} aria-label={`${label}: model name`} />}
			<span className="hint">{hint}</span>
		</div>
	);
}

export default function AiSettings() {
	const toast = useToast();
	const qc = useQueryClient();
	const { data, isLoading } = useQuery({ queryKey: ['settings-ai'], queryFn: () => api('/settings/ai') });
	const [f, setF] = useState<any>(null);
	const [key, setKey] = useState('');
	const [test, setTest] = useState<{ ok: boolean; message: string } | 'testing' | null>(null);
	useEffect(() => {
		if (data) setF({ analyseAll: data.analyseAll !== false, provider: data.provider,
			anthropicModel: data.anthropicModel || data.env.anthropicModel || data.defaults.analysis, draftModel: data.draftModel || data.env.draftModel || data.defaults.draft });
	}, [data]);
	const save = useMutation({
		mutationFn: (extra: Record<string, unknown> = {}) => api('/settings/ai', { method: 'PUT', body: { ...f, anthropicKey: key || undefined, ...extra } }),
		onSuccess: (r: any) => { qc.setQueryData(['settings-ai'], r); qc.invalidateQueries({ queryKey: ['system-status'] }); setKey(''); toast(`AI settings saved: ${r.effective.provider === 'heuristic' ? (r.effective.rules ? 'Rules only' : 'no AI yet, emails wait') : `${NAME[r.effective.provider] || r.effective.provider} · ${r.effective.model} / ${r.effective.draftModel}`}`); },
		onError: (e: any) => toast(e.message, 'error'),
	});
	const runTest = async () => {
		setTest('testing');
		try { setTest(await api('/settings/ai/test', { body: { model: f.anthropicModel, key: key || undefined } })); }
		catch (e: any) { setTest({ ok: false, message: e.message }); }
	};
	if (isLoading || !data || !f) return <Loader />;
	const eff = data.effective;
	const k = data.keys.anthropic;
	const missingKey = f.provider === 'anthropic' && !k.set && !key;
	const models = data.models.anthropic as M[];
	return (
		<div className="col gap-16">
			<Card title="AI used by Gita Mail" accent={COLORS.purple}
				sub="Claude reads every new email, sorts it into a tab and writes the reply. Changes apply at once, no restart needed. Nothing is ever sent automatically."
				actions={<button className="btn primary" disabled={save.isPending || missingKey} title={missingKey ? 'Enter the Claude API key first' : undefined} onClick={() => save.mutate({})}><MdSave /> Save</button>}>
				<div className="small mb-16">Now using: <b>{eff.provider === 'heuristic' ? (eff.rules ? 'Rules only (chosen)' : 'No AI yet: every email waits for Claude') : NAME[eff.provider] || eff.provider}</b>
					{eff.provider !== 'heuristic' && <> · reading <span className="mono">{eff.model}</span> · replies <span className="mono">{eff.draftModel}</span></>}
					{data.updatedAt && <span className="faint"> · changed {fmtDateTime(data.updatedAt)}{data.updatedBy ? ` by ${data.updatedBy}` : ''}</span>}</div>
				<div className="grid g-3" style={{ gap: 10 }}>
					{PROVIDERS.map((p) => (
						<label key={p.v} className={`choice ${f.provider === p.v ? 'on' : ''}`}>
							<input type="radio" name="ai-provider" checked={f.provider === p.v} onChange={() => setF({ ...f, provider: p.v })} />
							<span><b>{p.l}</b><br /><span className="xs faint">{p.d}</span>
								{p.v === 'env' && <><br /><span className="xs faint">.env now says: {data.env.provider || 'not set'}{data.env.anthropicModel ? ` · ${data.env.anthropicModel}` : ''}</span></>}</span>
						</label>
					))}
				</div>
				{missingKey && <div className="small mt-8" style={{ color: 'var(--amber)' }}>Enter the Claude API key below before saving.</div>}
				<div className="mt-16"><Switch checked={f.analyseAll} onChange={(v) => setF({ ...f, analyseAll: v })} label="Read every email with Claude, automated notifications (newsletters, payment and delivery messages) too" /></div>
			</Card>
			<Coverage />
			<Card title="Claude (Anthropic)" accent={COLORS.amber} style={{ opacity: f.provider === 'heuristic' ? 0.7 : 1 }}
				sub={<>Key from <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a> → API keys. Or set ANTHROPIC_API_KEY in .env on the desktop or the cloud server.</>}>
				<div className="grid g-2">
					<ModelPick label="Model for reading and sorting emails" hint="Runs on every email: category, language, books and quantities, numbers. Haiku is fast and low cost." value={f.anthropicModel} models={models} onChange={(v) => setF({ ...f, anthropicModel: v })} />
					<ModelPick label="Model for writing replies" hint="Used when a reply is written or recomposed. Sonnet writes better Hindi and English." value={f.draftModel} models={models} onChange={(v) => setF({ ...f, draftModel: v })} />
				</div>
				<div className="field mt-8"><label>API key</label>
					<input className="input mono" type="password" autoComplete="off" placeholder={k.set ? `Saved (${k.source === 'env' ? 'from .env' : 'in Settings'}, ending ${k.hint}). Type a new key to replace it` : 'Paste the key'} value={key} onChange={(e) => setKey(e.target.value.trim())} />
					<span className="hint">Stored encrypted on this server and never shown again. {k.source === 'settings' && <button className="btn ghost sm" style={{ padding: 0, height: 'auto' }} onClick={() => save.mutate({ anthropicKey: null })}>Remove the saved key</button>}</span>
				</div>
				<div className="row gap-8">
					<button className="btn sm" onClick={runTest} disabled={test === 'testing'}><MdWifiTethering /> {test === 'testing' ? 'Testing…' : 'Test the key and model'}</button>
					{test && test !== 'testing' && <span className="small row gap-4" style={{ color: test.ok ? 'var(--green)' : 'var(--red)' }}>{test.ok ? <MdCheckCircle /> : <MdErrorOutline />} {test.message}</span>}
				</div>
			</Card>
		</div>
	);
}

/** How many threads the AI and the rules engine analysed; threads the rules engine analysed are analysed again by the AI. */
function Coverage() {
	const toast = useToast();
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: ['ai-coverage'], queryFn: () => api('/settings/ai/coverage'), refetchInterval: 15_000 });
	const go = useMutation({ mutationFn: () => api('/settings/ai/reanalyse', { body: {} }), onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['ai-coverage'] }); toast(`${r.queued} threads queued for the AI; they are analysed in the background, newest and those awaiting a reply first`); }, onError: (e: any) => toast(e.message, 'error') });
	if (!data) return null;
	const total = data.total;
	const pct = total ? Math.round((100 * data.by_ai) / total) : 0;
	return (
		<Card title="Analysis by AI" accent={COLORS.teal}
			sub={data.rules ? "The rules engine is chosen, so email is analysed by the rules. Choose Claude above to analyse with the AI." : "Email is analysed only by the AI, and an email is shown in Emails only after the AI has analysed it. The rules engine is used only if you choose Rules only. Replies someone has edited and groups set by hand are kept."}
			actions={<button className="btn sm" disabled={go.isPending || !data.aiOn || data.rules || !data.waiting_for_ai} onClick={() => go.mutate()}><MdAutorenew /> {go.isPending ? 'Queuing…' : 'Analyse the waiting emails now'}</button>}>
			<div className="row gap-16 wrap small">
				<span><b>{total.toLocaleString('en-IN')}</b> threads</span>
				<span style={{ color: 'var(--green)' }}><b>{data.by_ai.toLocaleString('en-IN')}</b> by the AI ({pct}%)</span>
				{data.by_rules > 0 && <span style={{ color: 'var(--amber)' }}><b>{data.by_rules.toLocaleString('en-IN')}</b> by the rules engine</span>}
				<span><b>{data.waiting_for_ai.toLocaleString('en-IN')}</b> waiting for the AI</span>
			</div>
			<div className="progress mt-8" aria-label={`${pct}% analysed by AI`}><div style={{ width: `${pct}%` }} /></div>
			<div className="xs faint mt-8">
				{data.rules ? 'Rules only is chosen.' : !data.aiOn ? 'No AI is set up, so every email waits: choose Claude above and save its key.'
					: data.paused ? 'The AI is paused (a quota or key problem); analysis continues by itself once it is available again.'
						: data.waiting_for_ai ? `${data.waiting_for_ai.toLocaleString('en-IN')} waiting for the AI${data.retry_later ? `, ${data.retry_later.toLocaleString('en-IN')} of them tried in the last 30 minutes and retried later` : ''}. They are worked through in the background, newest and those awaiting a reply first.`
							: 'Every thread has been analysed by the AI.'}
				{!data.analyseAll && data.by_rules > data.waiting_for_ai ? ` Automated notifications stay with the rules engine (switched off above).` : ''}
			</div>
		</Card>
	);
}
