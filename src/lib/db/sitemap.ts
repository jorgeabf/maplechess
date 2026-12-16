// Consultas del sitemap (lib/sitemap.ts). Medido en la D1 remota el 22-oct-2026
// con 98.047 jugadores, 12.528 torneos y 132.438 partidas: el índice lee 3
// filas y los trozos, unas 335.000 en total (CLAUDE.md, «D1 cobra por filas recorridas»).
import { addDays, isoDate, madridYear } from '../dates'
import { PROVINCE_MIN_TOURNAMENTS, provinceByCode, provinceHref } from '../provincias'
import { RECENT_DAYS, SITEMAP_SIZE, type RecentKind, type SitemapKind, type SitemapPage } from '../sitemap'
import { hasGamesSql } from './games'
import { minorsBornSince } from './players'
import { indexableTournamentSql } from './tournaments'

export interface SitemapCounts {
	/** Trozos de cada tipo. */
	parts: Record<SitemapKind, number>
	/** Cuándo se recalcularon los totales (ISO 8601), tras una pasada que guarda torneos o partidas; null antes de la primera. */
	updated: string | null
}

/**
 * Trozos de cada tipo y fecha de los recientes, para el índice. Las partidas y
 * los torneos van por rangos de id, así que basta su `max(id)`: SQLite lo saca
 * de la clave primaria en una fila (con `min` en la misma consulta, recorre la
 * tabla). Los jugadores van por posición: basta el total de site_totals, y la
 * fecha está en la misma fila (refreshTotals).
 */
export async function sitemapCounts(db: D1Database, size = SITEMAP_SIZE): Promise<SitemapCounts> {
	const [games, tournaments, players] = await db.batch<{ n: number | null; updated?: string }>([
		db.prepare('SELECT max(id) AS n FROM games'),
		db.prepare('SELECT max(id) AS n FROM tournaments'),
		db.prepare('SELECT players AS n, updated_at AS updated FROM site_totals WHERE id = 1')
	])
	const parts = (result: D1Result<{ n: number | null }>) => Math.ceil((result.results[0]?.n ?? 0) / size)
	return {
		parts: { jugadores: parts(players), torneos: parts(tournaments), partidas: parts(games) },
		updated: players.results[0]?.updated || null
	}
}

/**
 * Cuándo cambió el torneo `alias`, si se sabe: la última lectura de los de info64,
 * que desde la diaria por la API (7-dic-2026) sólo relee los cambiados. La pasada
 * de lichess relee los suyos cada día hasta que acaban, hayan cambiado o no.
 */
const changedSql = (alias: string) => `CASE WHEN ${alias}.source = 'info64' THEN ${alias}.synced_at END AS changed`

/** Las páginas de unas filas: la ruta del tipo y, si la consulta la trae, el día de su fecha. */
const toPages = (kind: SitemapKind, rows: { id: number; changed?: string | null }[]): SitemapPage[] =>
	rows.map((row) => ({ path: `/${kind}/${row.id}`, lastmod: row.changed?.slice(0, 10) }))

/**
 * Trozo n (desde 1) de un tipo: sus páginas que se indexan. Sólo los torneos
 * llevan fecha (changedSql). La de las partidas (seen_at) no vale: se reescriben
 * todas las del torneo aunque sólo haya una nueva.
 * - Torneos: los del rango de id ((n - 1) · size, n · size] con partidas o al
 *   menos dos jugadores (torneos/[id].astro no indexa los demás). Lee una fila
 *   por id del rango y, en los torneos sin partidas, hasta dos de la clave de
 *   participations: el 24-oct-2026, 23.365 filas por 8.803 torneos, 7.322 sin
 *   partidas (antes del filtro, 8.803).
 * - Partidas: las del rango con jugadas (partidas/[id].astro no indexa las
 *   demás). Lee una fila por id del rango (unas 49.000 por trozo): ply_count
 *   está en la misma fila.
 * - Jugadores: los FIDE ID son dispersos (de 100.234 a 652.009.386, en
 *   bloques), así que van por posición, de `size` en `size`, y sólo las fichas
 *   con torneos o partidas que no pueden ser de un menor en `year`
 *   (mayBeMinor), el criterio del noindex de la ficha. Lee las filas que
 *   salta OFFSET más una por ficha que entra: el segundo trozo, unas 120.000.
 *   Un EXISTS que no encuentra nada no suma, y el año va en la misma fila.
 */
export async function sitemapPages(
	db: D1Database,
	kind: SitemapKind,
	n: number,
	size = SITEMAP_SIZE,
	year = madridYear(new Date())
): Promise<SitemapPage[]> {
	const from = (n - 1) * size
	const statement =
		kind === 'jugadores'
			? db
					.prepare(
						`SELECT p.fide_id AS id FROM (SELECT fide_id, birth_year FROM players ORDER BY fide_id LIMIT ?1 OFFSET ?2) p
						WHERE (p.birth_year IS NULL OR p.birth_year < ?3)
							AND (EXISTS (SELECT 1 FROM participations pa WHERE pa.fide_id = p.fide_id) OR ${hasGamesSql('p.fide_id')})`
					)
					.bind(size, from, minorsBornSince(year))
			: db
					.prepare(
						kind === 'partidas'
							? 'SELECT id FROM games WHERE id > ?1 AND id <= ?2 AND ply_count > 0'
							: `SELECT t.id, ${changedSql('t')} FROM tournaments t WHERE t.id > ?1 AND t.id <= ?2 AND ${indexableTournamentSql('t')}`
					)
					.bind(from, from + size)
	const { results } = await statement.all<{ id: number; changed?: string | null }>()
	return toPages(kind, results)
}

/**
 * Lo reciente de un tipo: los torneos que acabaron hace RECENT_DAYS días o
 * menos, siguen o están por jugar, y las partidas de esos torneos, con el mismo
 * criterio que los demás trozos. Van por tournaments_end_date, de atrás adelante:
 * si pasaran del tope, se caerían los más antiguos. Con CROSS JOIN, el
 * planificador empieza por los torneos y no recorre las partidas. El
 * 16-dic-2026, en remoto, 632 torneos (1.687 filas) y 4.649 partidas (5.417).
 */
export async function recentPages(
	db: D1Database,
	kind: RecentKind,
	today = isoDate(new Date()),
	size = SITEMAP_SIZE
): Promise<SitemapPage[]> {
	const { results } = await db
		.prepare(
			kind === 'torneos'
				? `SELECT t.id, ${changedSql('t')} FROM tournaments t
					WHERE t.end_date >= ?1 AND ${indexableTournamentSql('t')} ORDER BY t.end_date DESC LIMIT ?2`
				: `SELECT g.id FROM tournaments t CROSS JOIN games g ON g.tournament_id = t.id
					WHERE t.end_date >= ?1 AND g.ply_count > 0 ORDER BY t.end_date DESC LIMIT ?2`
		)
		.bind(addDays(today, -RECENT_DAYS), size)
		.all<{ id: number; changed?: string | null }>()
	return toPages(kind, results)
}

/**
 * Las páginas de los torneos por provincia que se indexan (PROVINCE_MIN_TOURNAMENTS):
 * la de cada provincia y, detrás, las de sus años. Recorre entero el índice
 * tournaments_provincia_start_date: 19.972 filas el 16-dic-2026, en remoto.
 */
export async function provincePages(db: D1Database): Promise<SitemapPage[]> {
	const { results } = await db
		.prepare(
			`SELECT provincia AS code, substr(start_date, 1, 4) AS year, count(*) AS n FROM tournaments
			WHERE provincia IS NOT NULL AND start_date IS NOT NULL GROUP BY code, year ORDER BY code, year DESC`
		)
		.all<{ code: string; year: string; n: number }>()
	return [...Map.groupBy(results, (row) => row.code)].flatMap(([code, years]) => {
		const province = provinceByCode(code)
		if (!province || years.reduce((sum, y) => sum + y.n, 0) < PROVINCE_MIN_TOURNAMENTS) return []
		return [
			{ path: provinceHref(province) },
			...years.filter((y) => y.n >= PROVINCE_MIN_TOURNAMENTS).map((y) => ({ path: provinceHref(province, y.year) }))
		]
	})
}
