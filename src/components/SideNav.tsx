/**
 * A page's own menu, beside its content: a few named groups, each a short list of items with an icon, a one-line
 * hint and, where something is waiting, a count. A search box finds an item by its name, hint or other words
 * (e.g. "bank", "delete", "postage"). Used where a row of tabs would be too long (Settings, Master data). On a
 * narrow screen it becomes one scrolling row of chips above the content.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { MdClose, MdSearch } from 'react-icons/md';

export interface SideNavItem<T extends string> { v: T; l: string; icon?: ReactNode; hint?: string; badge?: ReactNode; keywords?: string }
export interface SideNavGroup<T extends string> { title: string; hint?: string; items: SideNavItem<T>[] }

export function SideNav<T extends string>({ groups, value, onChange, label, search = true }: { groups: SideNavGroup<T>[]; value: T; onChange: (v: T) => void; label: string; search?: boolean }) {
	const [find, setFind] = useState('');
	const shown = useMemo(() => {
		const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
		if (!words.length) return groups;
		return groups.map((g) => ({ ...g, items: g.items.filter((it) => { const hay = `${it.l} ${it.hint || ''} ${it.keywords || ''} ${g.title}`.toLowerCase(); return words.every((w) => hay.includes(w)); }) })).filter((g) => g.items.length);
	}, [find, groups]);
	const first = shown[0]?.items[0];
	return (
		<nav className="side-nav" aria-label={label}>
			{search && (
				<div className="side-nav-find">
					<MdSearch aria-hidden />
					<input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find in ${label.toLowerCase()}`} aria-label={`Find in ${label}`}
						type="search" role="searchbox" name="sidenav-find" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other"
						onKeyDown={(e) => { if (e.key === 'Enter' && first) { onChange(first.v); setFind(''); } if (e.key === 'Escape') setFind(''); }} />
					{find && <button type="button" aria-label="Clear" onClick={() => setFind('')}><MdClose /></button>}
				</div>
			)}
			{!shown.length && <div className="xs faint" style={{ padding: '4px 10px' }}>Nothing matches “{find}”.</div>}
			{shown.map((g) => (
				<div key={g.title} className="side-nav-group">
					<div className="side-nav-title">{g.title}{g.hint ? <span>{g.hint}</span> : null}</div>
					{g.items.map((it) => (
						<button key={it.v} type="button" className={`side-nav-item ${it.v === value ? 'on' : ''}`} aria-current={it.v === value ? 'page' : undefined} onClick={() => { onChange(it.v); setFind(''); }}>
							{it.icon ? <span className="side-nav-icon">{it.icon}</span> : null}
							<span className="side-nav-text"><b>{it.l}</b>{it.hint ? <small>{it.hint}</small> : null}</span>
							{it.badge ? <span className="side-nav-badge">{it.badge}</span> : null}
						</button>
					))}
				</div>
			))}
		</nav>
	);
}

/** The menu on the left, the chosen page on the right, with its title, what it is for, and related pages. */
export function SideNavLayout({ nav, title, hint, actions, related, children }: { nav: ReactNode; title?: ReactNode; hint?: ReactNode; actions?: ReactNode; related?: ReactNode; children: ReactNode }) {
	return (
		<div className="side-layout">
			{nav}
			<section className="side-content">
				{(title || actions) && (
					<header className="side-content-head">
						<div>{title && <h2>{title}</h2>}{hint && <p>{hint}</p>}{related && <div className="side-related">{related}</div>}</div>
						{actions && <div className="row gap-8 wrap">{actions}</div>}
					</header>
				)}
				{children}
			</section>
		</div>
	);
}

/** The last page opened in a menu, so coming back opens it again. */
export const lastPage = {
	get: (menu: string) => { try { return localStorage.getItem(`gm.menu.${menu}`) || ''; } catch { return ''; } },
	set: (menu: string, v: string) => { try { localStorage.setItem(`gm.menu.${menu}`, v); } catch { /* private mode */ } },
};
