/**
 * Master data → Sets, prices and postage: what replies use from the Gita Press operations playbook.
 * Sets and combos (one line in the price table, available when every book is), the price change log (the latest
 * dated price wins), book weights and the India Post air parcel tariff (postage abroad, with GST). Each can be
 * replaced by uploading its workbook.
 */
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdCalculate, MdUpload } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader } from '../../components/ui';
import { COLORS, fmtDate } from '../../lib/format';
import { fileToBase64 } from '../../lib/purposes';

const inr = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

function UploadButton({ path, label, onDone }: { path: string; label: string; onDone: (r: any) => void }) {
	const toast = useToast();
	const ref = useRef<HTMLInputElement>(null);
	const up = useMutation({
		mutationFn: async (f: File) => api(path, { body: { fileName: f.name, type: f.type, data: await fileToBase64(f) } }),
		onSuccess: onDone, onError: (e: any) => toast(e.message, 'error'),
	});
	return (
		<>
			<input ref={ref} type="file" accept=".xlsx,.xlsm,.csv" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) up.mutate(f); e.target.value = ''; }} />
			<button className="btn sm" disabled={up.isPending} onClick={() => ref.current?.click()}><MdUpload /> {up.isPending ? 'Reading…' : label}</button>
		</>
	);
}

export default function OpsData() {
	const toast = useToast();
	const qc = useQueryClient();
	const { can } = useAuth();
	const manager = can('manager');
	const { data, isLoading } = useQuery({ queryKey: ['master-ops'], queryFn: () => api('/master/ops') });
	const done = (msg: string) => () => { qc.invalidateQueries({ queryKey: ['master-ops'] }); toast(msg); };
	const [setFilter, setSetFilter] = useState('');
	const [calc, setCalc] = useState({ country: 'United States of America', grams: '1000' });
	const countries = useQuery({ queryKey: ['master-ops-countries'], queryFn: () => api('/master/ops/countries') });
	const postage = useQuery({
		queryKey: ['postage', calc.country, calc.grams], enabled: !!calc.country && Number(calc.grams) > 0,
		queryFn: () => api(`/master/ops/postage?country=${encodeURIComponent(calc.country)}&grams=${Number(calc.grams)}`), retry: false,
	});
	const [weight, setWeight] = useState({ code: '', g: '' });
	const saveWeight = useMutation({ mutationFn: () => api(`/master/ops/weights/${encodeURIComponent(weight.code)}`, { method: 'PUT', body: { weight: weight.g } }), onSuccess: () => { setWeight({ code: '', g: '' }); done('Weight saved')(); }, onError: (e: any) => toast(e.message, 'error') });
	if (isLoading || !data) return <Loader />;
	const sets = data.sets.filter((s: any) => !setFilter || `${s.code} ${s.title_en} ${s.title_hi} ${s.codes.join(' ')}`.toLowerCase().includes(setFilter.toLowerCase()));
	return (
		<div className="col gap-16">
			<Card title="Sets and combos" accent={COLORS.saffron}
				sub="A set (CB003 = 26 + 27), a combo of different books or a pack of copies (CB048 = 3 × 787) is one line in a reply's price table, at its own price or the sum of its books, with the books named. It is available when every book is in stock at Gorakhpur, or stock is held under the set code itself."
				actions={manager && <UploadButton path="/master/ops/sets/upload" label="Upload the combo list" onDone={(r) => done(`${r.sets} sets loaded`)()} />}>
				<div className="row gap-8 mb-8"><input className="input sm" style={{ maxWidth: 320 }} placeholder="Find a set by code, title or book code" value={setFilter} onChange={(e) => setSetFilter(e.target.value)} /><span className="xs faint">{data.sets.filter((s: any) => s.source === 'combo').length} from the combo list, {data.sets.filter((s: any) => s.source !== 'combo').length} from the Suchi</span></div>
				<div className="table-wrap" style={{ maxHeight: 360 }}><table className="table">
					<thead><tr><th>Code</th><th>Set</th><th>Kind</th><th>Books</th><th className="num">Copies</th></tr></thead>
					<tbody>{sets.map((s: any) => (
						<tr key={s.code}><td className="mono small">{s.code}</td><td className="small">{s.title_en || '–'}{s.title_hi ? <div className="xs faint">{s.title_hi}</div> : null}</td><td className="xs">{s.kind || (s.source === 'combo' ? '' : 'From the Suchi')}</td><td className="xs mono">{s.codes.join(', ')}</td><td className="num small">{s.copies > 1 ? `× ${s.copies}` : ''}</td></tr>
					))}</tbody>
				</table></div>
			</Card>

			<Card title="Price change log" accent={COLORS.maroon}
				sub="When a book's price changes, the latest dated row here is the price replies use; then the Suchi, then the price list, then the Gorakhpur stock rate."
				actions={manager && <UploadButton path="/master/ops/price-changes/upload" label="Upload the price change log" onDone={(r) => done(`${r.rows} price changes read`)()} />}>
				<div className="small mb-8">{data.priceChanges.rows} changes for {data.priceChanges.codes} books; latest {data.priceChanges.latest ? fmtDate(data.priceChanges.latest) : '–'}.</div>
				<div className="table-wrap" style={{ maxHeight: 300 }}><table className="table">
					<thead><tr><th>Date</th><th>Code</th><th>Book</th><th className="num">Before</th><th className="num">Now</th></tr></thead>
					<tbody>{data.priceChanges.recent.map((r: any) => <tr key={`${r.code}-${r.date}`}><td className="xs nowrap">{fmtDate(r.date)}</td><td className="mono small">{r.code}</td><td className="small">{r.name}</td><td className="num small">{inr(r.prev)}</td><td className="num small"><b>{inr(r.cur)}</b></td></tr>)}</tbody>
				</table></div>
			</Card>

			<div className="grid g-2" style={{ gap: 16 }}>
				<Card title="Book weights" accent={COLORS.teal}
					sub={`Used for postage abroad. ${data.weights.known} of ${data.weights.books} books have a weight; when a book in a reply has none, staff are asked for the parcel weight.`}
					actions={manager && <UploadButton path="/master/ops/weights/upload" label="Upload weights" onDone={(r) => done(`${r.books} weights saved`)()} />}>
					<div className="row gap-8 mb-8">
						<input className="input sm" style={{ width: 110 }} placeholder="Code" value={weight.code} onChange={(e) => setWeight({ ...weight, code: e.target.value })} aria-label="Book code" />
						<input className="input sm" style={{ width: 130 }} type="number" placeholder="Weight (g)" value={weight.g} onChange={(e) => setWeight({ ...weight, g: e.target.value })} aria-label="Weight in grams" />
						<button className="btn sm" disabled={!weight.code || !weight.g || saveWeight.isPending} onClick={() => saveWeight.mutate()}>Save</button>
					</div>
					<div className="xs faint mb-8">A sheet with a code column and a weight column (grams, or kg in the heading) can be uploaded.</div>
					<div className="table-wrap" style={{ maxHeight: 240 }}><table className="table"><thead><tr><th>Code</th><th>Book</th><th className="num">Weight</th></tr></thead>
						<tbody>{data.weights.list.map((w: any) => <tr key={w.code}><td className="mono small">{w.code}</td><td className="small">{w.name}</td><td className="num small">{w.weight_g} g</td></tr>)}</tbody></table></div>
				</Card>
				<Card title="India Post postage abroad" accent={COLORS.navy}
					sub={`Air parcel tariff for ${data.tariff.countries} countries (per 250 g, before GST), from the India Post website and Post Office Regulations 2024. ${data.abroad.gstPct}% GST is added; packing ${data.abroad.packingGrams} g (change both under Freight charges).`}
					actions={manager && <UploadButton path="/master/ops/tariff/upload" label="Upload the tariff" onDone={(r) => done(`${r.countries} countries loaded`)()} />}>
					<div className="small mb-8"><MdCalculate /> <b>Postage calculator</b></div>
					<div className="row gap-8 wrap">
						<select className="input sm" style={{ width: 'auto', maxWidth: 260 }} value={calc.country} onChange={(e) => setCalc({ ...calc, country: e.target.value })} aria-label="Country">
							{(countries.data || []).map((c: any) => <option key={c.country} value={c.country}>{c.country}</option>)}
						</select>
						<input className="input sm" type="number" style={{ width: 120 }} value={calc.grams} onChange={(e) => setCalc({ ...calc, grams: e.target.value })} aria-label="Weight in grams" /> <span className="small">g</span>
					</div>
					{postage.data && (
						<div className="postage-result mt-12">
							<div className="xs faint">India Post air parcel to {postage.data.country}, {Number(postage.data.grams).toLocaleString('en-IN')} g{postage.data.parcels > 1 ? ` in ${postage.data.parcels} parcels` : ''}</div>
							<div className="row gap-16 mt-4"><span className="small">Postage {inr(postage.data.net)}</span><span className="small">GST {inr(postage.data.gst)}</span><b>Total {inr(postage.data.total)}</b></div>
						</div>
					)}
					{postage.error && <div className="xs mt-8" style={{ color: 'var(--red)' }}>{(postage.error as any).message}</div>}
				</Card>
			</div>
		</div>
	);
}
