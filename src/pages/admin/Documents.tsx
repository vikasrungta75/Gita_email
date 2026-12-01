/**
 * Master data → Documents: the standard PDFs staff can attach to a reply (Payment information, Branch details,
 * Discount structure, Book list with prices, and any others). Upload, replace, rename, view and delete.
 */
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MdAdd, MdAutorenew, MdDelete, MdEdit, MdUpload, MdVisibility } from 'react-icons/md';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { Card, Loader } from '../../components/ui';
import { COLORS, ago } from '../../lib/format';
import { fileToBase64 } from '../../lib/purposes';
import { openFile } from '../../lib/files';

const size = (n?: number | null) => (!n ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default function Documents() {
	const toast = useToast();
	const qc = useQueryClient();
	const { can } = useAuth();
	const edit = can('manager');
	const { data, isLoading } = useQuery({ queryKey: ['documents'], queryFn: () => api('/documents') });
	const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
	const [adding, setAdding] = useState<{ name: string; file: File | null } | null>(null);
	const fileFor = useRef<number | null>(null);
	const picker = useRef<HTMLInputElement>(null);
	const done = (msg: string) => { qc.invalidateQueries({ queryKey: ['documents'] }); toast(msg); };
	const err = (e: any) => toast(e.message, 'error');
	const upload = useMutation({
		mutationFn: async ({ id, file }: { id: number; file: File }) => api(`/documents/${id}`, { method: 'PUT', body: { fileName: file.name, type: file.type, data: await fileToBase64(file) } }),
		onSuccess: () => done('PDF uploaded'), onError: err,
	});
	const rename = useMutation({ mutationFn: ({ id, name }: { id: number; name: string }) => api(`/documents/${id}`, { method: 'PUT', body: { name } }), onSuccess: () => { setRenaming(null); done('Renamed'); }, onError: err });
	const remove = useMutation({ mutationFn: (id: number) => api(`/documents/${id}`, { method: 'DELETE' }), onSuccess: () => done('Removed'), onError: err });
	const make = useMutation({
		mutationFn: (key?: string) => api('/documents/generate', { body: key ? { key } : {} }),
		onSuccess: (r: any) => done(`${r.made.length === 1 ? 'Document' : `${r.made.length} documents`} made from Master data`), onError: err,
	});
	const add = useMutation({
		mutationFn: async () => api('/documents', { body: { name: adding!.name, fileName: adding!.file!.name, type: adding!.file!.type, data: await fileToBase64(adding!.file!) } }),
		onSuccess: () => { setAdding(null); done('Document added'); }, onError: err,
	});
	if (isLoading) return <Loader />;
	return (
		<Card title="Documents for replies" accent={COLORS.teal}
			sub="PDFs that can be attached to a reply with one click. Payment information, Branch details, Discount structure and Book list are made by Gita Mail from Master data in the Gita Press style, and kept current; upload your own PDF instead if you prefer. Choose them under the reply with Attach documents. Claude may suggest one; you decide what is attached. Stored in the database, so they work on the desktop and on the cloud server."
			actions={edit && <span className="row gap-8"><button className="btn sm" disabled={make.isPending} onClick={() => make.mutate(undefined)} title="Make Payment information, Branch details, Discount structure and Book list again from Master data"><MdAutorenew /> {make.isPending ? 'Making…' : 'Make all from Master data'}</button><button className="btn sm" onClick={() => setAdding({ name: '', file: null })}><MdAdd /> Add a document</button></span>}>
			<input ref={picker} type="file" accept="application/pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f && fileFor.current) upload.mutate({ id: fileFor.current, file: f }); e.target.value = ''; }} />
			<div className="table-wrap"><table className="table">
				<thead><tr><th>Document</th><th>File</th><th>Changed</th><th /></tr></thead>
				<tbody>
					{(data || []).map((d: any) => (
						<tr key={d.id}>
							<td className="small">
								{renaming && renaming.id === d.id
									? <span className="row gap-4"><input className="input sm" autoFocus value={renaming.name} onChange={(e) => setRenaming({ id: d.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && rename.mutate(renaming)} aria-label="New name" /><button className="btn sm primary" onClick={() => rename.mutate(renaming)}>Save</button><button className="btn sm" onClick={() => setRenaming(null)}>Cancel</button></span>
									: <><b>{d.name}</b>{d.description ? <div className="xs faint">{d.description}</div> : null}</>}
							</td>
							<td className="small">{d.has_file ? <>{d.filename} <span className="xs faint">{size(d.size)}</span>{d.generated ? <div className="xs faint">Made by Gita Mail from Master data; made again when the data changes</div> : d.key ? <div className="xs faint">Uploaded</div> : null}</> : <span style={{ color: 'var(--amber)' }}>No PDF yet: make it from Master data or upload one</span>}</td>
							<td className="xs faint nowrap">{d.has_file ? `${ago(d.updated_at)}${d.updated_by ? ` by ${d.updated_by}` : ''}` : ''}</td>
							<td className="nowrap">
								{d.has_file && <button className="btn ghost sm" onClick={() => openFile(`/documents/${d.id}/file`).catch(err)} title="View"><MdVisibility /></button>}
								{edit && <button className="btn ghost sm" disabled={upload.isPending} onClick={() => { fileFor.current = d.id; picker.current?.click(); }} title={d.has_file ? 'Replace the PDF' : 'Upload a PDF'}><MdUpload /> {d.has_file ? 'Replace' : 'Upload'}</button>}
								{edit && ['payment', 'branches', 'discount', 'booklist'].includes(d.key) && <button className="btn ghost sm" disabled={make.isPending} onClick={() => (!d.has_file || d.generated || confirm(`Replace the uploaded PDF of "${d.name}" with one made from Master data?`)) && make.mutate(d.key)} title="Make from Master data in the Gita Press style"><MdAutorenew /> Make</button>}
								{edit && <button className="btn ghost sm" onClick={() => setRenaming({ id: d.id, name: d.name })} title="Rename"><MdEdit /></button>}
								{edit && (d.has_file || !d.key) && <button className="btn ghost sm" onClick={() => confirm(d.key ? `Remove the PDF of "${d.name}"? The entry stays so a new PDF can be uploaded.` : `Delete "${d.name}"?`) && remove.mutate(d.id)} title="Delete" aria-label={`Delete ${d.name}`}><MdDelete /></button>}
							</td>
						</tr>
					))}
				</tbody>
			</table></div>
			{adding && (
				<div className="row gap-8 mt-12 wrap">
					<input className="input sm" placeholder="Name, e.g. Kalyan subscription form" value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} aria-label="Document name" />
					<input type="file" accept="application/pdf" onChange={(e) => setAdding({ ...adding, file: e.target.files?.[0] || null })} aria-label="PDF file" />
					<button className="btn sm primary" disabled={!adding.name.trim() || !adding.file || add.isPending} onClick={() => add.mutate()}>{add.isPending ? 'Uploading…' : 'Add'}</button>
					<button className="btn sm" onClick={() => setAdding(null)}>Cancel</button>
				</div>
			)}
		</Card>
	);
}
