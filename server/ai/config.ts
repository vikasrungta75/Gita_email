/**
 * The AI chosen in Settings → AI: Claude (Anthropic) or the rules engine only, the Claude model for analysis
 * (reading and sorting emails) and the model for writing replies, and the API key entered there (encrypted with
 * ENCRYPTION_KEY; never sent back to the browser). What is set here takes priority over .env; anything left
 * empty falls back to .env (ANTHROPIC_API_KEY, ANTHROPIC_MODEL, ANTHROPIC_DRAFT_MODEL).
 *
 * The choice is held in memory (llm.ts reads it on every call) and reloaded every minute, so a change made in
 * Settings applies at once without a restart.
 */
import { one, q } from '../db';
import { encrypt, decrypt } from '../crypto';

export type ChosenProvider = 'env' | 'anthropic' | 'heuristic';
export interface AiConfig { provider: ChosenProvider; anthropicModel: string; draftModel: string; anthropicKey: string; analyseAll: boolean; updatedAt?: string; updatedBy?: string }
export const DEFAULT_ANALYSIS_MODEL = 'claude-haiku-5-5';
export const DEFAULT_DRAFT_MODEL = 'claude-sonnet-5-5';

export const MODELS = {
	anthropic: [
		{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', note: 'fastest, lowest cost: recommended for reading and sorting emails' },
		{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', note: 'better writing: recommended for replies' },
		{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', note: 'most capable, highest cost' },
	],
};

const EMPTY: AiConfig = { provider: 'env', anthropicModel: '', draftModel: '', anthropicKey: '', analyseAll: true };
let current: AiConfig = { ...EMPTY };
let loadedAt = 0;

/** The in-memory choice (llm.ts). */
export const aiConfig = (): AiConfig => current;

const KEY = 'ai';
async function row(): Promise<any> {
	return (await one<any>('select value from app_settings where key=$1', [KEY]).catch(() => null))?.value || {};
}

export async function loadAiConfig(force = false): Promise<AiConfig> {
	if (!force && Date.now() - loadedAt < 60_000) return current;
	const v = await row();
	const dec = (s?: string) => { if (!s) return ''; try { return decrypt(s); } catch { return ''; } };
	current = {
		// Gemini is no longer offered: an installation that chose it falls back to .env (Claude when ANTHROPIC_API_KEY is set)
		provider: (['env', 'anthropic', 'heuristic'] as const).includes(v.provider) ? v.provider : 'env',
		anthropicModel: String(v.anthropicModel || ''),
		draftModel: String(v.draftModel || ''),
		anthropicKey: dec(v.anthropicKey),
		// every email goes to the AI, automated notifications too, unless switched off
		analyseAll: v.analyseAll !== false,
		updatedAt: v.updatedAt,
		updatedBy: v.updatedBy,
	};
	loadedAt = Date.now();
	return current;
}

/** Keys: a new value replaces the saved one, '' keeps it, null removes it. */
export async function saveAiConfig(input: { provider?: string; anthropicModel?: string; draftModel?: string; anthropicKey?: string | null; analyseAll?: boolean }, by: string): Promise<AiConfig> {
	const v = await row();
	const next: any = { ...v };
	if (input.provider !== undefined) {
		if (!['env', 'anthropic', 'heuristic'].includes(input.provider)) throw new Error('Unknown AI provider');
		next.provider = input.provider;
	}
	const model = (m: unknown) => { const s = String(m ?? '').trim(); if (s && !/^[a-z0-9][a-z0-9._:/-]{1,80}$/i.test(s)) throw new Error(`"${s}" is not a model name`); return s; };
	if (input.analyseAll !== undefined) next.analyseAll = !!input.analyseAll;
	if (input.anthropicModel !== undefined) next.anthropicModel = model(input.anthropicModel);
	if (input.draftModel !== undefined) next.draftModel = model(input.draftModel);
	delete next.geminiModel; delete next.geminiKey;
	for (const k of ['anthropicKey'] as const) {
		const val = input[k];
		if (val === null) delete next[k];
		else if (typeof val === 'string' && val.trim()) {
			const key = val.trim();
			if (key.length < 20 || /\s/.test(key)) throw new Error('That does not look like an API key: paste it with no spaces or quotes');
			next[k] = encrypt(key);
		}
	}
	next.updatedAt = new Date().toISOString();
	next.updatedBy = by;
	await q('insert into app_settings (key, value, updated_at) values ($1, $2, now()) on conflict (key) do update set value = excluded.value, updated_at = now()', [KEY, JSON.stringify(next)]);
	return loadAiConfig(true);
}

/** What the Settings page shows: never the keys themselves, only where each comes from and its last four characters. */
export function describeAiConfig(c: AiConfig) {
	const key = (saved: string, env: string | undefined) => (saved ? { set: true, source: 'settings', hint: `…${saved.slice(-4)}` } : env ? { set: true, source: 'env', hint: `…${env.slice(-4)}` } : { set: false, source: null, hint: '' });
	return {
		provider: c.provider,
		anthropicModel: c.anthropicModel,
		draftModel: c.draftModel,
		analyseAll: c.analyseAll,
		keys: { anthropic: key(c.anthropicKey, process.env.ANTHROPIC_API_KEY) },
		env: { provider: process.env.AI_PROVIDER || '', anthropicModel: process.env.ANTHROPIC_MODEL || '', draftModel: process.env.ANTHROPIC_DRAFT_MODEL || '' },
		defaults: { analysis: DEFAULT_ANALYSIS_MODEL, draft: DEFAULT_DRAFT_MODEL },
		updatedAt: c.updatedAt || null,
		updatedBy: c.updatedBy || null,
		models: MODELS,
	};
}

/** Checks a key and model with Claude (no email content is sent). */
export async function testAi(model: string, key: string): Promise<{ ok: boolean; message: string }> {
	if (!key) return { ok: false, message: 'No API key: enter one, or set ANTHROPIC_API_KEY in .env' };
	try {
		const res = await fetch(`${(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '')}/v1/models/${encodeURIComponent(model)}`, {
			headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', ...(process.env.ANTHROPIC_WORKSPACE_ID ? { 'anthropic-workspace-id': process.env.ANTHROPIC_WORKSPACE_ID } : {}) },
			signal: AbortSignal.timeout(15000),
		});
		if (res.ok) return { ok: true, message: `Claude accepted the key; ${model} is available` };
		if (res.status === 401 || res.status === 403) return { ok: false, message: 'Claude rejected the key (401/403). Create a new key at console.anthropic.com' };
		if (res.status === 404) return { ok: false, message: `Claude has no model "${model}". Choose one from the list` };
		return { ok: false, message: `Claude answered ${res.status}` };
	} catch (e: any) {
		return { ok: false, message: `Could not reach Anthropic: ${e.message}` };
	}
}
