/**
 * A page's own menu, beside its content: a few named groups, each a short list of items with an icon and a one-line
 * hint. Used where a row of tabs would be too long (Settings, Master data). On a narrow screen it becomes one
 * scrolling row of chips above the content.
 */
import type { ReactNode } from 'react';

export interface SideNavItem<T extends string> { v: T; l: string; icon?: ReactNode; hint?: string; badge?: ReactNode }
export interface SideNavGroup<T extends string> { title: string; hint?: string; items: SideNavItem<T>[] }

export function SideNav<T extends string>({ groups, value, onChange, label }: { groups: SideNavGroup<T>[]; value: T; onChange: (v: T) => void; label: string }) {
	return (
		<nav className="side-nav" aria-label={label}>
			{groups.map((g) => (
				<div key={g.title} className="side-nav-group">
					<div className="side-nav-title">{g.title}{g.hint ? <span>{g.hint}</span> : null}</div>
					{g.items.map((it) => (
						<button key={it.v} type="button" className={`side-nav-item ${it.v === value ? 'on' : ''}`} aria-current={it.v === value ? 'page' : undefined} onClick={() => onChange(it.v)}>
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

/** The menu on the left, the chosen page on the right, with its title and what it is for. */
export function SideNavLayout({ nav, title, hint, actions, children }: { nav: ReactNode; title?: ReactNode; hint?: ReactNode; actions?: ReactNode; children: ReactNode }) {
	return (
		<div className="side-layout">
			{nav}
			<section className="side-content">
				{(title || actions) && (
					<header className="side-content-head">
						<div>{title && <h2>{title}</h2>}{hint && <p>{hint}</p>}</div>
						{actions && <div className="row gap-8 wrap">{actions}</div>}
					</header>
				)}
				{children}
			</section>
		</div>
	);
}
