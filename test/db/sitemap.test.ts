import type { APIContext } from 'astro'
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { provincePages, recentPages, sitemapCounts, sitemapPages } from '../../src/lib/db/sitemap'
import { GET } from '../../src/pages/sitemap/[parte].xml'

const db = env.DB
// Trozos de 3 en vez de 50.000: así bastan unas pocas filas para cruzar sus límites.
const SIZE = 3
// El fin de cada torneo. Con «hoy» el 16-dic-2026, el 1 acabó hace 90 días justos y el 5 sigue.
const ENDS: Record<number, string | null> = { 1: '2026-09-17', 2: '2026-12-01', 4: null, 5: '2027-05-01' }

beforeAll(async () => {
	const seen = '2026-10-22T00:00:00.000Z'
	const game = (id: number, plies: number, white: number | null, black: number | null) =>
		db
			.prepare(
				`INSERT INTO games (id, tournament_id, round, board, white_name, black_name, white_fide_id, black_fide_id,
					result, ply_count, pgn, seen_at)
				VALUES (?1, 1, 1, ?1, 'Blancas', 'Negras', ?3, ?4, '1-0', ?2, '', ?5)`
			)
			.bind(id, plies, white, black, seen)
	await db.batch([
		db.prepare('DELETE FROM games'),
		db.prepare('DELETE FROM participations'),
		db.prepare('DELETE FROM tournaments'),
		db.prepare('DELETE FROM players'),
		db.prepare('DELETE FROM site_totals'),
		// Torneos 1, 2, 4 y 5: el 4 abre el segundo trozo. El 1 tiene dos
		// participantes; el 2, uno; el 4, ninguno, y el 5, partidas sin la lista.
		...[1, 2, 4, 5].map((id) =>
			db
				.prepare(
					"INSERT INTO tournaments (id, source, source_key, name, type, url, games_count, end_date, synced_at) VALUES (?1, ?5, ?1, 'Torneo', 'individual', '', ?2, ?3, ?4)"
				)
				.bind(id, id === 5 ? 3 : 0, ENDS[id], '2026-10-18T01:31:19.563Z', id === 5 ? 'lichess' : 'info64')
		),
		db.prepare(
			"INSERT INTO participations (tournament_id, start_rank, name, name_norm) VALUES (2, 1, 'Supuesto Irreal, Otro', 'supuesto irreal otro')"
		),
		// Siete jugadores; con torneos, el 200 y el 500; con una partida con
		// blancas, el 300, y con negras, el 700. El 200 nació en 2008: en 2026
		// puede ser menor y su ficha no se indexa. El 500, en 2007.
		...[100, 200, 300, 400, 500, 600, 700].map((id) =>
			db
				.prepare("INSERT INTO players (fide_id, name, birth_year, seen_at) VALUES (?1, 'Supuesto Irreal, Otro', ?2, ?3)")
				.bind(id, id === 200 ? 2008 : id === 500 ? 2007 : null, seen)
		),
		...[200, 500].map((id, i) =>
			db
				.prepare(
					"INSERT INTO participations (tournament_id, start_rank, name, name_norm, fide_id) VALUES (1, ?1, 'Supuesto Irreal, Otro', 'supuesto irreal otro', ?2)"
				)
				.bind(i + 1, id)
		),
		// La 2 no tiene jugadas.
		game(1, 40, null, null),
		game(2, 0, null, null),
		game(3, 51, 300, null),
		game(4, 12, null, null),
		game(7, 80, null, 700),
		db.prepare("INSERT INTO site_totals (id, players, games, tournaments, updated_at) VALUES (1, 7, 5, 3, '2026-12-16T00:04:23.645Z')")
	])
})

describe('sitemapCounts', () => {
	it('trozos de partidas y torneos por su id más alto, y de jugadores por su total', async () => {
		expect((await sitemapCounts(db, SIZE)).parts).toEqual({ jugadores: 3, torneos: 2, partidas: 3 })
	})

	it('la fecha de la última pasada que guardó algo', async () => {
		expect((await sitemapCounts(db, SIZE)).updated).toBe('2026-12-16T00:04:23.645Z')
	})
})

/** Los id de unas páginas, en orden: `/torneos/12` es 12. */
const sortedIds = (pages: { path: string }[]) => pages.map((p) => Number(p.path.split('/')[2])).sort((a, b) => a - b)

describe('sitemapPages', () => {
	const ids = async (kind: 'jugadores' | 'torneos' | 'partidas', n: number, year = 2026) =>
		sortedIds(await sitemapPages(db, kind, n, SIZE, year))

	it('los torneos de info64, con el día de su última lectura; los de lichess, que se releen sin cambios, sin fecha', async () => {
		expect(await sitemapPages(db, 'torneos', 1, SIZE)).toEqual([{ path: '/torneos/1', lastmod: '2026-10-18' }])
		expect(await sitemapPages(db, 'torneos', 2, SIZE)).toEqual([{ path: '/torneos/5', lastmod: undefined }])
	})

	it('las partidas y los jugadores, sin fecha', async () => {
		for (const kind of ['partidas', 'jugadores'] as const)
			for (const page of await sitemapPages(db, kind, 1, SIZE, 2026)) expect(page.lastmod, page.path).toBeUndefined()
	})

	it('partidas con jugadas, por rangos de id', async () => {
		expect(await ids('partidas', 1)).toEqual([1, 3])
		expect(await ids('partidas', 2)).toEqual([4])
		expect(await ids('partidas', 3)).toEqual([7])
		expect(await ids('partidas', 4)).toEqual([])
	})

	it('torneos con partidas o al menos dos jugadores, por rangos de id', async () => {
		expect(await ids('torneos', 1)).toEqual([1])
		expect(await ids('torneos', 2)).toEqual([5])
	})

	it('jugadores con torneos o partidas que no pueden ser menores, de tres en tres por posición', async () => {
		expect(await ids('jugadores', 1)).toEqual([300])
		expect(await ids('jugadores', 2)).toEqual([500])
		expect(await ids('jugadores', 3)).toEqual([700])
	})

	it('el nacido en 2008 entra en 2027, cuando ya no puede ser menor', async () => {
		expect(await ids('jugadores', 1, 2027)).toEqual([200, 300])
	})
})

describe('recentPages', () => {
	it('los torneos que acabaron hace 90 días o menos o que siguen, con su fecha y sin los que no se indexan', async () => {
		// El 2 acabó hace poco, pero sólo tiene un jugador; del 4 no se sabe el fin.
		const pages = await recentPages(db, 'torneos', '2026-12-16')
		expect(sortedIds(pages)).toEqual([1, 5])
		expect(pages.find((p) => p.path === '/torneos/1')?.lastmod).toBe('2026-10-18')
		expect(pages.find((p) => p.path === '/torneos/5')?.lastmod).toBeUndefined()
		expect(sortedIds(await recentPages(db, 'torneos', '2026-12-17'))).toEqual([5])
	})

	it('las partidas con jugadas de los torneos recientes, sin fecha', async () => {
		const pages = await recentPages(db, 'partidas', '2026-12-16')
		expect(sortedIds(pages)).toEqual([1, 3, 4, 7])
		expect(pages.every((p) => p.lastmod === undefined)).toBe(true)
		expect(await recentPages(db, 'partidas', '2026-12-17')).toEqual([])
	})

	it('si no caben en un trozo, se quedan los torneos que acaban más tarde', async () => {
		expect(await recentPages(db, 'partidas', '2026-12-16', SIZE)).toHaveLength(SIZE)
		expect(sortedIds(await recentPages(db, 'torneos', '2026-12-16', 1))).toEqual([5])
	})
})

describe('provincePages', () => {
	beforeAll(async () => {
		// Álava (01): 5 en 2025 y 1 en 2026. Asturias (33): 4, que no llegan. Albacete
		// (02): 3 y 2, que sólo llegan sumados. El 99 no es de ninguna provincia.
		const starts: [string | null, string | null][] = [
			...Array.from({ length: 5 }, (_, i): [string, string] => ['01', `2025-0${i + 1}-10`]),
			['01', '2026-03-01'],
			['01', null],
			...Array.from({ length: 4 }, (_, i): [string, string] => ['33', `2025-0${i + 1}-10`]),
			...Array.from({ length: 5 }, (_, i): [string, string] => ['02', `${i < 3 ? 2024 : 2025}-0${i + 1}-10`]),
			...Array.from({ length: 5 }, (_, i): [string, string] => ['99', `2025-0${i + 1}-10`]),
			[null, '2025-01-10']
		]
		await db.batch(
			starts.map(([province, start], i) =>
				db
					.prepare(
						`INSERT INTO tournaments (id, source, source_key, name, type, url, provincia, start_date)
						VALUES (?1, 'info64', 'prov-' || ?1, 'Torneo', 'individual', '', ?2, ?3)`
					)
					.bind(100 + i, province, start)
			)
		)
	})
	afterAll(() => db.prepare('DELETE FROM tournaments WHERE id >= 100').run())

	it('las provincias con 5 torneos o más entre todos sus años y, de ellas, los años con 5 o más', async () => {
		expect(await provincePages(db)).toEqual([
			{ path: '/torneos/provincia/alava' },
			{ path: '/torneos/provincia/alava/2025' },
			{ path: '/torneos/provincia/albacete' }
		])
	})
})

describe('GET /sitemap/{parte}.xml', () => {
	const status = async (parte: string) =>
		(await GET({ params: { parte }, site: new URL('https://maplechess.es') } as unknown as APIContext)).status

	it('las páginas fijas, los recientes y los trozos del índice', async () => {
		for (const part of ['paginas', 'provincias', 'torneos-recientes', 'partidas-recientes', 'torneos-1', 'partidas-1', 'jugadores-1'])
			expect(await status(part), part).toBe(200)
	})

	it('404 en lo que no está en el índice', async () => {
		for (const part of ['jugadores-recientes', 'recientes', 'torneos-2', 'partidas-9']) expect(await status(part), part).toBe(404)
	})
})
