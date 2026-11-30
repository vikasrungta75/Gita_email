/**
 * The skills and knowledge given to Claude with every call (Settings → Skills & Knowledge). Filled in by the
 * knowledge base; until it has entries, nothing is added.
 */
export interface KnowledgeContext { purpose: 'analysis' | 'compose' | 'enhance'; group?: string | null; subTags?: string[]; text?: string }

type Provider = (orgId: number, ctx: KnowledgeContext) => Promise<string>;
let provider: Provider = async () => '';
export function setKnowledgeProvider(p: Provider) { provider = p; }
export async function knowledgeForPrompt(orgId: number, ctx: KnowledgeContext): Promise<string> {
	try { return (await provider(orgId, ctx)).trim(); } catch (e: any) { console.error('[kb]', e.message); return ''; }
}
