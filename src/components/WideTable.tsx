/**
 * A table wider than the screen, with a small slider above it to move across the columns (and arrows to step), so
 * the far columns can be reached without scrolling to the bottom of a long list. The slider shows only when the
 * table does not fit.
 */
import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { MdChevronLeft, MdChevronRight } from 'react-icons/md';

export function WideTable({ children, style, className = '' }: { children: ReactNode; style?: CSSProperties; className?: string }) {
	const [el, setEl] = useState<HTMLDivElement | null>(null);
	const [max, setMax] = useState(0);
	const [x, setX] = useState(0);
	const update = useCallback(() => { if (el) { setMax(Math.max(0, el.scrollWidth - el.clientWidth)); setX(el.scrollLeft); } }, [el]);
	useEffect(() => {
		if (!el) return;
		update();
		el.addEventListener('scroll', update, { passive: true });
		const ro = new ResizeObserver(update);
		ro.observe(el);
		if (el.firstElementChild) ro.observe(el.firstElementChild);
		return () => { el.removeEventListener('scroll', update); ro.disconnect(); };
	}, [el, update]);
	const move = (to: number) => { if (el) el.scrollTo({ left: Math.max(0, Math.min(max, to)), behavior: 'smooth' }); };
	const step = el ? Math.round(el.clientWidth * 0.6) : 300;
	return (
		<>
			{max > 8 && (
				<div className="wide-slider" role="group" aria-label="Move across the columns">
					<span className="xs faint">Columns</span>
					<button type="button" className="btn ghost icon sm" aria-label="Show columns to the left" disabled={x <= 0} onClick={() => move(x - step)}><MdChevronLeft /></button>
					<input type="range" min={0} max={max} value={Math.round(x)} onChange={(e) => { if (el) el.scrollLeft = Number(e.target.value); }} aria-label="Move across the columns" />
					<button type="button" className="btn ghost icon sm" aria-label="Show columns to the right" disabled={x >= max - 1} onClick={() => move(x + step)}><MdChevronRight /></button>
					<span className="xs faint nowrap">{max ? Math.round((100 * x) / max) : 0}%</span>
				</div>
			)}
			<div ref={setEl} className={`table-wrap ${className}`} style={style}>{children}</div>
		</>
	);
}
