import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TournamentPlayer } from '../../src/ingest/info64/parse'
import { refreshTotals, replaceParticipations, upsertTournament } from '../../src/ingest/repo'
import {
	countTournamentsByName,
	getProvinceRecent,
	getProvinceYear,
	getProvinceYears,
	getTournament,
	getTournamentGroup,
	getTournamentParticipants,
	groupLabels,
	isIndexableTournament,
	LATEST_WITH_GAMES_SQL,
	latestTournamentsWithGames,
	searchPairedTournaments,
	searchTournaments,
	tournamentFacts,
	tournamentSummary,
	type TournamentFilters
} from '../../src/lib/db/tournaments'

const db = env.DB

const player = (startRank: number, name: string, fideId: number | null): TournamentPlayer => ({
	startRank,
	team: null,
	title: null,
	name,
	fed: 'ESP',
	rating: null,
	fideId
})

const tournament = (
	key: string,
	startDate = '2026-10-17',
	endDate = '2026-10-18',
	type: 'individual' | 'team' = 'individual',
	city: string | null = null
) =>
	upsertTournament(db, {
		source: 'info64',
		key,
		type,
		name: key,
		city,
		startDate,
		endDate,
		timeControl: null,
		url: `https://info64.org/${key}`,
		syncedAt: '2026-10-18T00:00:00.000Z'
	})

beforeEach(async () => {
	await db.batch([
		db.prepare('DELETE FROM games'),
		db.prepare('DELETE FROM participations'),
		db.prepare('DELETE FROM tournaments'),
		db.prepare('DELETE FROM players'),
		db.prepare('DELETE FROM site_totals')
	])
})

describe('participantes', () => {

	it('marca quién tiene dossier: partidas con cualquier color y de cualquier torneo, y no poder ser menor', async () => {
		const id = await tournament('open-de-prueba')
		const other = await tournament('otro-torneo')
		await replaceParticipations(db, id, [
			player(1, 'Blancas, Ana', 9000001),
			player(2, 'Negras, Berta', 9000002),
			player(3, 'Sin Partidas, Carla', 9000003),
			player(4, 'Sin Fide, Diana', null),
			player(5, 'Menor Inventada, Eva', 9000005)
		])
		// En la lista FIDE, la 1 nació en 2007 (adulta en 2026), la 5 en 2008
		// (puede ser menor) y la 2 no tiene año: como una adulta.
		const born: [number, number | null][] = [
			[9000001, 2007],
			[9000002, null],
			[9000005, 2008]
		]
		// Dos partidas en otro torneo: la 1 (blancas) contra la 2 (negras) y la 5 contra la 1.
		const games: [number, number][] = [
			[9000001, 9000002],
			[9000005, 9000001]
		]
		await db.batch([
			...born.map(([fideId, year]) =>
				db.prepare("INSERT INTO players (fide_id, name, birth_year, seen_at) VALUES (?1, 'Inventado, Alguien', ?2, '')").bind(fideId, year)
			),
			...games.map(([white, black], i) =>
				db
					.prepare(
						`INSERT INTO games (tournament_id, round, board, date, white_name, black_name, white_fide_id, black_fide_id,
							result, ply_count, pgn, seen_at)
						VALUES (?1, 1, ?2, '2026-09-25', 'Blancas', 'Negras', ?3, ?4, '1-0', 40, '', '2026-09-25')`
					)
					.bind(other, i + 1, white, black)
			)
		])

		const participants = await getTournamentParticipants(db, id, 2026)
		expect(participants.map((p) => [p.name, p.hasDossier])).toEqual([
			['Blancas, Ana', 1],
			['Negras, Berta', 1],
			['Sin Partidas, Carla', 0],
			['Sin Fide, Diana', 0],
			['Menor Inventada, Eva', 0]
		])
		// En 2027, la nacida en 2008 ya no puede ser menor.
		expect((await getTournamentParticipants(db, id, 2027)).at(-1)?.hasDossier).toBe(1)
	})
})

describe('searchTournaments', () => {
	const TODAY = '2026-10-20'
	const search = async (filters: Partial<TournamentFilters>) => {
		const result = await searchTournaments(
			db,
			{ q: '', when: 'started', withGames: false, from: '', to: '', type: null, page: 1, ...filters },
			TODAY
		)
		return { names: result.rows.map((t) => t.name), total: result.total, upcoming: result.upcoming }
	}

	beforeEach(async () => {
		const past = await tournament('Open Pasado', '2026-09-01', '2026-09-03')
		await tournament('Liga Hoy', TODAY, '2026-11-30', 'team')
		await tournament('Open Lejano', '2027-03-01', '2027-03-02')
		await tournament('Open Futuro', '2026-11-01', '2026-11-03')
		await db.prepare('UPDATE tournaments SET games_count = 5 WHERE id = ?1').bind(past).run()
		await refreshTotals(db)
	})

	it('por defecto, los que empiezan hoy o antes, del más reciente al más antiguo', async () => {
		// Sin filtros, el total son los totales guardados menos los próximos.
		expect(await search({})).toEqual({ names: ['Liga Hoy', 'Open Pasado'], total: 2, upcoming: 2 })
	})

	it('los próximos, del más cercano al más lejano', async () => {
		expect(await search({ when: 'upcoming' })).toEqual({ names: ['Open Futuro', 'Open Lejano'], total: 2, upcoming: 2 })
	})

	it('los filtros cuentan en las dos pestañas', async () => {
		expect(await search({ q: 'open' })).toEqual({ names: ['Open Pasado'], total: 1, upcoming: 2 })
		expect(await search({ q: 'lejano', when: 'upcoming' })).toEqual({ names: ['Open Lejano'], total: 1, upcoming: 1 })
		expect(await search({ to: '2026-11-15' })).toEqual({ names: ['Liga Hoy', 'Open Pasado'], total: 2, upcoming: 1 })
	})

	it('«Sólo con partidas» no cambia la cuenta de los próximos', async () => {
		expect(await search({ withGames: true })).toEqual({ names: ['Open Pasado'], total: 1, upcoming: 2 })
	})

	it('con una búsqueda, cada torneo de la página con sus jugadores y en orden', async () => {
		const [pasado] = (await db.prepare("SELECT id FROM tournaments WHERE name = 'Open Pasado'").all<{ id: number }>()).results
		const otro = await tournament('Open Antiguo', '2026-06-01', '2026-06-02')
		await replaceParticipations(db, pasado.id, [player(1, 'Uno Inventado, A', null), player(2, 'Dos Inventado, B', null)])
		await replaceParticipations(db, otro, [player(1, 'Tres Inventado, C', null)])
		const result = await searchTournaments(
			db,
			{ q: 'open', when: 'started', withGames: false, from: '', to: '', type: null, page: 1 },
			TODAY
		)
		expect(result.rows.map((t) => [t.name, t.players])).toEqual([
			['Open Pasado', 2],
			['Open Antiguo', 1]
		])
	})

	it('la modalidad filtra las dos pestañas', async () => {
		expect(await search({ type: 'team' })).toEqual({ names: ['Liga Hoy'], total: 1, upcoming: 0 })
		expect(await search({ type: 'individual' })).toEqual({ names: ['Open Pasado'], total: 1, upcoming: 2 })
		expect(await search({ type: 'individual', when: 'upcoming' })).toEqual({
			names: ['Open Futuro', 'Open Lejano'],
			total: 2,
			upcoming: 2
		})
		expect(await search({ type: 'team', when: 'upcoming' })).toEqual({ names: [], total: 0, upcoming: 0 })
	})
})

describe('searchPairedTournaments', () => {
	const TODAY = '2026-10-20'
	const NOW = '2026-10-20 12:00'
	const filters: TournamentFilters = { q: '', when: 'paired', withGames: false, from: '', to: '', type: null, page: 1 }
	/** Una ronda emparejada del torneo, con tantas mesas. */
	const pair = (id: number, round: number, startsAt: string, boards: number) =>
		db.batch(
			Array.from({ length: boards }, (_, i) =>
				db
					.prepare(
						`INSERT INTO pairings (tournament_id, round, board, starts_at, white_rank, white_name, black_rank, black_name)
						VALUES (?1, ?2, ?3, ?4, ?3, 'Blancas, Una', ?3 + 50, 'Negras, Otra')`
					)
					.bind(id, round, i + 1, startsAt)
			)
		)

	beforeEach(async () => {
		await db.prepare('DELETE FROM pairings').run()
	})

	const names = async (changes: Partial<TournamentFilters>, now = NOW) =>
		(await searchPairedTournaments(db, { ...filters, ...changes }, TODAY, now)).rows.map((t) => t.name)

	/** Dos torneos largos con ronda emparejada (Gijón el 22 y Bilbao el 24), uno con la ronda empezada, uno sin ronda y uno próximo. */
	async function load(): Promise<{ bilbao: number; gijon: number }> {
		const bilbao = await tournament('Absoluto de Bizkaia', '2026-10-17', '2026-11-28', 'individual', 'Bilbao')
		const gijon = await tournament('Asturias Primera', '2026-10-04', '2026-11-29', 'individual', 'Gijon')
		const started = await tournament('Ronda Empezada', '2026-10-17', '2026-10-25')
		await tournament('Sin Emparejar', '2026-10-17', '2026-10-25')
		await tournament('Open Futuro', '2026-11-01', '2026-11-03')
		await pair(bilbao, 2, '2026-10-24 16:00', 3)
		await pair(gijon, 5, '2026-10-22 17:00', 2)
		await pair(started, 4, '2026-10-20 10:00', 1)
		return { bilbao, gijon }
	}

	it('los que tienen emparejada una ronda sin empezar, la más cercana primero', async () => {
		const { bilbao, gijon } = await load()
		const all = await searchPairedTournaments(db, filters, TODAY, NOW)
		const round = (id: number, name: string, city: string, n: number, startsAt: string, boards: number) => ({
			id,
			slug: name,
			name,
			city,
			round: n,
			startsAt,
			boards
		})
		expect(all.rows).toEqual([
			round(gijon, 'Asturias Primera', 'Gijon', 5, '2026-10-22 17:00', 2),
			round(bilbao, 'Absoluto de Bizkaia', 'Bilbao', 2, '2026-10-24 16:00', 3)
		])
		// El recuento de «Próximos» sigue saliendo: es el rótulo de su pestaña.
		expect(all).toMatchObject({ total: 2, page: 1, pages: 1, upcoming: 1 })
		// Empezada la ronda de Gijón, sólo queda la de Bilbao.
		expect(await names({}, '2026-10-22 17:00')).toEqual(['Absoluto de Bizkaia'])
	})

	it('el nombre, el lugar y la modalidad filtran como en las otras pestañas', async () => {
		await load()
		const byCity = await searchPairedTournaments(db, { ...filters, q: 'gijon' }, TODAY, NOW)
		expect(byCity.rows.map((t) => t.name)).toEqual(['Asturias Primera'])
		expect(byCity).toMatchObject({ total: 1, upcoming: 0 })
		// Una provincia: por el sitio del torneo, con sus parámetros antes que la hora.
		expect(await names({ q: 'asturias' })).toEqual(['Asturias Primera'])
		expect(await names({ q: 'bizkaia' })).toEqual(['Absoluto de Bizkaia'])
		expect(await names({ type: 'individual' })).toEqual(['Asturias Primera', 'Absoluto de Bizkaia'])
		// Sólo se leen los emparejamientos de los torneos individuales.
		expect(await names({ type: 'team' })).toEqual([])
	})

	it('«Desde» y «Hasta» miran el día de la ronda, no las fechas del torneo', async () => {
		await load()
		// Los dos torneos duran hasta finales de noviembre: por sus fechas saldrían siempre.
		expect(await names({ from: '2026-10-23' })).toEqual(['Absoluto de Bizkaia'])
		expect(await names({ to: '2026-10-22' })).toEqual(['Asturias Primera'])
		expect(await names({ to: '2026-10-21' })).toEqual([])
		expect(await names({ from: '2026-10-22', to: '2026-10-24' })).toEqual(['Asturias Primera', 'Absoluto de Bizkaia'])
		// Con un sitio y las dos fechas: varios parámetros antes y después de la hora.
		expect(await names({ q: 'asturias', from: '2026-10-22', to: '2026-10-22' })).toEqual(['Asturias Primera'])
		expect(await names({ q: 'asturias', from: '2026-10-23' })).toEqual([])
		// Los próximos de la otra pestaña se siguen contando por las fechas del torneo.
		const later = await searchPairedTournaments(db, { ...filters, from: '2026-11-02' }, TODAY, NOW)
		expect(later).toMatchObject({ rows: [], total: 0, upcoming: 1 })
	})

	it('de 50 en 50, en el mismo orden', async () => {
		for (let i = 1; i <= 52; i++) {
			const n = String(i).padStart(2, '0')
			await pair(await tournament(`Torneo ${n}`), 1, `2026-10-21 10:${n}`, 1)
		}
		const first = await searchPairedTournaments(db, filters, TODAY, NOW)
		expect(first).toMatchObject({ total: 52, page: 1, pages: 2 })
		expect(first.rows).toHaveLength(50)
		expect([first.rows[0].name, first.rows[49].name]).toEqual(['Torneo 01', 'Torneo 50'])
		expect(await names({ page: 2 })).toEqual(['Torneo 51', 'Torneo 52'])
		expect(await names({ page: 3 })).toEqual([])
	})
})

describe('latestTournamentsWithGames', () => {
	it('sólo los jugados en España con partidas, del más reciente al más antiguo', async () => {
		const madrid = await tournament('Open de Otoño', '2026-10-10', '2026-10-12', 'individual', 'Madrid')
		const riga = await tournament('Rapid Memorial', '2026-10-17', '2026-10-18', 'individual', 'Riga (LAT)')
		const gijon = await tournament('Torneo de Fiestas', '2026-10-01', '2026-10-03', 'individual', 'Gijon')
		await tournament('Sin Partidas', '2026-10-18', '2026-10-19', 'individual', 'Bilbao')
		await db.prepare('UPDATE tournaments SET games_count = 5 WHERE id IN (?1, ?2, ?3)').bind(madrid, riga, gijon).run()

		expect((await latestTournamentsWithGames(db)).map((t) => t.name)).toEqual(['Open de Otoño', 'Torneo de Fiestas'])
		expect((await latestTournamentsWithGames(db, 1)).map((t) => t.name)).toEqual(['Open de Otoño'])
	})

	it('recorre el índice de la fecha, sin ordenar ni ir por el de la comunidad', async () => {
		const { results } = await db.prepare(`EXPLAIN QUERY PLAN ${LATEST_WITH_GAMES_SQL}`).bind(8).all<{ detail: string }>()
		const plan = results.map((r) => r.detail).join(' | ')
		expect(plan).toContain('tournaments_start_date')
		expect(plan).not.toContain('tournaments_comunidad_start_date')
		expect(plan).not.toContain('TEMP B-TREE')
	})
})

describe('searchTournaments por sitio', () => {
	const search = async (q: string) => {
		const result = await searchTournaments(
			db,
			{ q, when: 'started', withGames: false, from: '', to: '', type: null, page: 1 },
			'2026-10-20'
		)
		return result.rows.map((t) => t.name).sort()
	}
	const at = (name: string, city: string | null) => tournament(name, '2026-10-17', '2026-10-18', 'individual', city)

	beforeEach(async () => {
		// Sin ciudad: el sitio lo dice el nombre.
		await at('Cto Individual Preferente Alavesa 2026', null)
		await at('Arabako Txapelketa 2026', null)
		await at('Cto de Castilla y León 2026', null)
		await at('Cto Castellano-Leonés Sub-12 2026', null)
		// Con ciudad: manda ella.
		await at('Open Inventado 2026', 'Vitoria-Gasteiz')
		await at('Memorial Gallego 2026', 'Gijón')
		await at('Torneo de Navidad 2026', 'Ferrol')
		await at('Open de Lugo 2026', 'Lugo')
		await at('Open Ciudad de Segovia 2026', 'Segovia')
		await at('Open Internacional de Castilla y León 2026', 'Segovia')
	})

	it('una provincia: los torneos que se juegan en ella, por su ciudad o, si no la dice, por su nombre', async () => {
		const alava = ['Arabako Txapelketa 2026', 'Cto Individual Preferente Alavesa 2026', 'Open Inventado 2026']
		expect(await search('alava')).toEqual(alava)
		expect(await search('alavesa 2026')).toEqual(alava)
	})

	it('una comunidad, con todas sus provincias', async () => {
		expect(await search('galicia')).toEqual(['Open de Lugo 2026', 'Torneo de Navidad 2026'])
		expect(await search('castilla y leon')).toEqual([
			'Cto Castellano-Leonés Sub-12 2026',
			'Cto de Castilla y León 2026',
			'Open Ciudad de Segovia 2026',
			'Open Internacional de Castilla y León 2026'
		])
	})

	it('la palabra escrita encuentra el nombre, aunque el torneo se juegue en otro sitio', async () => {
		expect(await search('memorial gallego')).toEqual(['Memorial Gallego 2026'])
		// «león» es la provincia; el open de Castilla y León se juega en Segovia, pero lo dice el nombre.
		expect(await search('leon')).toEqual([
			'Cto Castellano-Leonés Sub-12 2026',
			'Cto de Castilla y León 2026',
			'Open Internacional de Castilla y León 2026'
		])
	})

	it('las demás palabras, en el nombre o en la ciudad', async () => {
		expect(await search('gijon')).toEqual(['Memorial Gallego 2026'])
		expect(await search('navidad ferrol')).toEqual(['Torneo de Navidad 2026'])
		expect(await search('open segovia')).toEqual(['Open Ciudad de Segovia 2026', 'Open Internacional de Castilla y León 2026'])
	})
})

describe('searchTournaments: primero los que nombran el sitio', () => {
	const search = async (q: string, upcoming = false) => {
		const result = await searchTournaments(
			db,
			{ q, when: upcoming ? 'upcoming' : 'started', withGames: false, from: '', to: '', type: null, page: 1 },
			'2026-10-20'
		)
		return result.rows.map((t) => t.name)
	}
	const at = (name: string, date: string, city: string) => tournament(name, date, date, 'individual', city)

	it('con un sitio, los que lo nombran por cualquiera de sus nombres o gentilicios, aunque sean más viejos', async () => {
		await at('Torneo de Otoño 2026', '2026-10-01', 'Ferrol')
		await at('Campeonato Gallego Veterano 2019', '2019-05-01', 'Lugo')
		await at('Open de Vigo 2025', '2025-06-01', 'Vigo')
		// El gentilicio sólo ordena: no cuela un torneo de otro sitio.
		await at('Memorial Gallego 2026', '2026-09-01', 'Gijón')
		expect(await search('galicia')).toEqual(['Campeonato Gallego Veterano 2019', 'Torneo de Otoño 2026', 'Open de Vigo 2025'])
	})

	it('también en los próximos, antes que el más cercano', async () => {
		await at('Torneo de Invierno 2026', '2026-11-01', 'Ferrol')
		await at('Campionato Galego Rápido 2027', '2027-01-10', 'Vigo')
		expect(await search('galicia', true)).toEqual(['Campionato Galego Rápido 2027', 'Torneo de Invierno 2026'])
	})

	it('con dos sitios, antes el que nombra los dos', async () => {
		await at('Torneo Galicia de Oviedo 2026', '2026-06-01', 'Oviedo')
		await at('Encuentro Asturias Galicia 2020', '2020-06-01', 'Oviedo')
		expect(await search('asturias galicia')).toEqual(['Encuentro Asturias Galicia 2020', 'Torneo Galicia de Oviedo 2026'])
	})

	it('sin sitios, el orden de siempre', async () => {
		await at('Open Galicia 2019', '2019-03-01', 'Lugo')
		await at('Open de Primavera 2026', '2026-04-01', 'Madrid')
		expect(await search('open')).toEqual(['Open de Primavera 2026', 'Open Galicia 2019'])
	})
})

describe('searchTournaments: equivalencias en inglés', () => {
	const search = async (q: string) => {
		const result = await searchTournaments(
			db,
			{ q, when: 'started', withGames: false, from: '', to: '', type: null, page: 1 },
			'2026-10-20'
		)
		return result.rows.map((t) => t.name).sort()
	}

	beforeEach(async () => {
		await tournament('41st European Chess Club Cup 2026')
		await tournament('Campeonato Europeo de Veteranos 2026')
		await tournament('FIDE World Championship 2026')
		await tournament('Copa Galicia 2026', '2026-10-17', '2026-10-18', 'individual', 'Lugo')
		await tournament('Open de Otoño 2026', '2026-10-17', '2026-10-18', 'individual', 'Lugo')
	})

	it('cada palabra, también por su equivalente en inglés', async () => {
		expect(await search('europeo')).toEqual(['41st European Chess Club Cup 2026', 'Campeonato Europeo de Veteranos 2026'])
		expect(await search('mundial')).toEqual(['FIDE World Championship 2026'])
		expect(await search('copa')).toEqual(['41st European Chess Club Cup 2026', 'Copa Galicia 2026'])
	})

	it('las demás palabras y los sitios siguen siendo obligatorios', async () => {
		expect(await search('copa europea')).toEqual(['41st European Chess Club Cup 2026'])
		expect(await search('campeonato europeo')).toEqual(['Campeonato Europeo de Veteranos 2026'])
		expect(await search('copa lugo')).toEqual(['Copa Galicia 2026'])
	})
})

describe('countTournamentsByName', () => {
	const today = '2026-10-20'
	const shown = async (q: string) =>
		(await searchTournaments(db, { q, when: 'started', withGames: false, from: '', to: '', type: null, page: 1 }, today)).total

	beforeEach(async () => {
		await tournament('Memorial Inventado Ficticio 2026', '2026-10-17', '2026-10-18', 'individual', 'Gijón')
		await tournament('Open de Lugo 2026', '2026-10-17', '2026-10-18', 'individual', 'Lugo')
		await tournament('Torneo de Navidad 2026', '2026-10-17', '2026-10-18', 'individual', 'Ferrol')
		await tournament('European Club Cup 2026', '2026-10-01', '2026-10-08')
		// Aún no ha empezado: /torneos lo enseña en «Próximos», no en su pestaña por defecto.
		await tournament('Memorial Inventado Ficticio 2027', '2027-03-01', '2027-03-02', 'individual', 'Gijón')
	})

	it('los empezados que enseña /torneos con ese texto, también por sitio y por equivalencia', async () => {
		expect(await countTournamentsByName(db, 'inventado', today)).toEqual({ total: 1, capped: false })
		expect(await countTournamentsByName(db, 'galicia', today)).toEqual({ total: 2, capped: false })
		expect(await countTournamentsByName(db, 'europeo', today)).toEqual({ total: 1, capped: false })
		expect(await countTournamentsByName(db, 'inexistente', today)).toEqual({ total: 0, capped: false })
		for (const q of ['inventado', 'galicia', 'europeo', 'inexistente']) {
			expect((await countTournamentsByName(db, q, today))?.total, q).toBe(await shown(q))
		}
	})

	it('sin palabras que buscar, null', async () => {
		expect(await countTournamentsByName(db, '-', today)).toBeNull()
	})
})

describe('isIndexableTournament', () => {
	it('con partidas o al menos dos jugadores, como el sitemap', () => {
		expect(isIndexableTournament(0, 0)).toBe(false)
		expect(isIndexableTournament(0, 1)).toBe(false)
		expect(isIndexableTournament(0, 2)).toBe(true)
		expect(isIndexableTournament(3, 0)).toBe(true)
	})
})

describe('getTournament', () => {
	it('getTournament da su sitio y sus rondas, que no leen los listados', async () => {
		const id = await tournament('cto-inventado-absoluto-2026')
		expect(await getTournament(db, id)).toMatchObject({ provincia: null, comunidad: null, rounds: null })
		await db
			.prepare("UPDATE tournaments SET provincia = '48', comunidad = '16', rounds = 9 WHERE id = ?1")
			.bind(id)
			.run()
		expect(await getTournament(db, id)).toMatchObject({ provincia: '48', comunidad: '16', rounds: 9 })
	})
})

describe('grupo del torneo', () => {
	const group = [
		{ key: 'cto-inventado-absoluto-2026', label: 'Campeonato Absoluto de Inventada 2026' },
		{ key: 'cto-inventado-primera-2026', label: 'Campeonato Primera de Inventada 2026' },
		{ key: 'cto-inventado-segunda-2026', label: 'Campeonato Segunda de Inventada 2026' },
		{ key: 'cto-inventado-tercera-2026', label: 'Campeonato Tercera de Inventada 2026' }
	]

	it('getTournament da su clave y el grupo guardado, o null', async () => {
		const id = await tournament('cto-inventado-absoluto-2026')
		expect(await getTournament(db, id)).toMatchObject({ source: 'info64', sourceKey: 'cto-inventado-absoluto-2026', related: null })
		await db.prepare('UPDATE tournaments SET related = ?1 WHERE id = ?2').bind(JSON.stringify(group), id).run()
		expect((await getTournament(db, id))?.related).toEqual(group)
	})

	it('las pestañas son los guardados, en el orden de la fuente, con el rótulo recortado o el nombre', async () => {
		// Guardados en otro orden; la segunda no está (aún no ha empezado, o es de menores).
		const tercera = await tournament('cto-inventado-tercera-2026')
		const absoluto = await tournament('cto-inventado-absoluto-2026')
		const primera = await tournament('cto-inventado-primera-2026')
		expect(await getTournamentGroup(db, 'info64', group)).toEqual([
			{ id: absoluto, label: 'Absoluto' },
			{ id: primera, label: 'Primera' },
			{ id: tercera, label: 'Tercera' }
		])
		// Sin rótulo, el nombre del torneo.
		const unlabelled = [{ ...group[0], label: '' }, group[1]]
		expect(await getTournamentGroup(db, 'info64', unlabelled)).toEqual([
			{ id: absoluto, label: 'cto-inventado-absoluto-2026' },
			{ id: primera, label: 'Campeonato Primera de Inventada 2026' }
		])
		// Sólo los de la misma fuente.
		expect(await getTournamentGroup(db, 'lichess', group)).toEqual([])
	})

	it('un rótulo que dice menores o parece sensible no se enseña: va el nombre', async () => {
		const absoluto = await tournament('cto-inventado-absoluto-2026')
		const navidad = await tournament('torneo-de-navidad-grupo-c')
		const otro = await tournament('torneo-de-navidad-grupo-d')
		const labelled = [
			{ key: 'cto-inventado-absoluto-2026', label: 'Absoluto' },
			{ key: 'torneo-de-navidad-grupo-c', label: 'Sub 12' },
			{ key: 'torneo-de-navidad-grupo-d', label: 'Ciegos' }
		]
		expect(await getTournamentGroup(db, 'info64', labelled)).toEqual([
			{ id: absoluto, label: 'Absoluto' },
			{ id: navidad, label: 'torneo-de-navidad-grupo-c' },
			{ id: otro, label: 'torneo-de-navidad-grupo-d' }
		])
	})
})

describe('groupLabels', () => {
	it('quita las palabras que comparten todos al principio y al final', () => {
		expect(groupLabels(['Campeonato Absoluto de Bizkaia 2026', 'Campeonato Primera de Bizkaia 2026'])).toEqual([
			'Absoluto',
			'Primera'
		])
		expect(groupLabels(['Open Sub2400', 'open Sub1800', 'Open Blitz'])).toEqual(['Sub2400', 'Sub1800', 'Blitz'])
	})

	it('deja los rótulos que no comparten nada, y el de uno solo', () => {
		expect(groupLabels(['Preferente', 'Segunda', 'Tercera'])).toEqual(['Preferente', 'Segunda', 'Tercera'])
		expect(groupLabels(['Grupo A', 'Grupo B', 'Final'])).toEqual(['Grupo A', 'Grupo B', 'Final'])
		expect(groupLabels(['Campeonato de Inventada 2026'])).toEqual(['Campeonato de Inventada 2026'])
	})

	it('quita el guion o el «de» que queda en el borde', () => {
		expect(groupLabels(['CE Absoluto', 'CE de Veteranos S50'])).toEqual(['Absoluto', 'Veteranos S50'])
		expect(groupLabels(['Open Inventado - Fase Final', 'Open Inventado Fase Previa'])).toEqual(['Fase Final', 'Fase Previa'])
		expect(groupLabels(['Liga Regional - Primera División', 'Liga Regional - Segunda División'])).toEqual([
			'Primera',
			'Segunda'
		])
	})

	it('recorta menos, primero por el principio, si a alguno no le queda una palabra que diga algo', () => {
		expect(groupLabels(['Grupo A', 'Grupo B'])).toEqual(['Grupo A', 'Grupo B'])
		expect(groupLabels(['Open A 2026', 'Open B 2026'])).toEqual(['Open A', 'Open B'])
		expect(groupLabels(['Torneo Sub 2000', 'Torneo Sub 1600'])).toEqual(['Sub 2000', 'Sub 1600'])
	})

	it('recorta menos si dos rótulos quedan iguales', () => {
		expect(groupLabels(['CE de Veteranos', 'CE Veteranos', 'CE Absoluto'])).toEqual([
			'CE de Veteranos',
			'CE Veteranos',
			'CE Absoluto'
		])
	})

	it('parte por el punto seguido de una palabra que empieza por mayúscula', () => {
		expect(groupLabels(['Torneo Inventado 2026.GrupoA', 'Torneo Inventado 2026.GrupoB'])).toEqual(['GrupoA', 'GrupoB'])
	})

	it('no parte el punto de un número, un ordinal o una fecha', () => {
		expect(groupLabels(['Open Sub 1.800', 'Open Sub 2.800'])).toEqual(['Sub 1.800', 'Sub 2.800'])
		expect(groupLabels(['Grupo 1.A', 'Grupo 2.A'])).toEqual(['Grupo 1.A', 'Grupo 2.A'])
		expect(groupLabels(['Jornada 15.03.2026', 'Jornada 22.03.2026'])).toEqual(['Jornada 15.03.2026', 'Jornada 22.03.2026'])
	})

	it('no cuenta el número romano de la edición como una palabra que diga algo', () => {
		expect(groupLabels(['IV Open Inventado de Ajedrez', 'III Open Inventado de Ajedrez', 'II Open Inventado de Ajedrez'])).toEqual([
			'IV Open',
			'III Open',
			'II Open'
		])
		expect(groupLabels(['Open Inventado CD', 'Open Inventado CM'])).toEqual(['CD', 'CM'])
	})

	it('devuelve sus palabras sólo al rótulo que se queda sin una que diga algo, primero por el principio', () => {
		expect(groupLabels(['Open 2026', 'Open 2026 - Rápido'])).toEqual(['Open 2026', 'Rápido'])
		expect(groupLabels(['Final X Circuito Inventado', 'Final B X Circuito Inventado'])).toEqual(['Final', 'Final B'])
	})
})

describe('los torneos de una provincia', () => {
	const TODAY = '2026-12-16'
	const inProvince = (key: string, start: string, city = 'Vitoria-Gasteiz') => tournament(key, start, start, 'individual', city)

	it('sus años, del más reciente al más antiguo, con cuántos tiene cada uno', async () => {
		await inProvince('reyes-2026', '2026-01-02')
		await inProvince('navidad-2026', '2026-12-28')
		await inProvince('open-2024', '2024-07-01')
		await inProvince('open-bilbao', '2025-07-01', 'Bilbao')
		expect(await getProvinceYears(db, '01')).toEqual([
			{ year: '2026', tournaments: 2 },
			{ year: '2024', tournaments: 1 }
		])
		expect(await getProvinceYears(db, '51')).toEqual([])
	})

	it('los próximos, el más cercano primero, y los ya empezados, el último primero, con sus jugadores', async () => {
		await inProvince('lejano', '2027-02-01')
		await inProvince('cercano', '2026-12-17')
		const today = await inProvince('hoy', TODAY)
		await inProvince('pasado', '2026-11-01')
		await inProvince('otra-provincia', '2026-11-02', 'Bilbao')
		await replaceParticipations(db, today, [player(1, 'Inventada, Ana', null), player(2, 'Supuesta, Berta', null)])
		const { upcoming, started } = await getProvinceRecent(db, '01', TODAY)
		expect(upcoming.map((t) => t.name)).toEqual(['cercano', 'lejano'])
		expect(started.map((t) => [t.name, t.players])).toEqual([
			['hoy', 2],
			['pasado', 0]
		])
	})

	it('de cada lista, 50 como mucho: los próximos más cercanos y los últimos empezados', async () => {
		const day = (i: number) => new Date(Date.UTC(2026, 11, 16 + i)).toISOString().slice(0, 10)
		for (let i = 1; i <= 51; i++) {
			await inProvince(`proximo-${i}`, day(i))
			await inProvince(`pasado-${i}`, day(-i))
		}
		const { upcoming, started } = await getProvinceRecent(db, '01', TODAY)
		expect([upcoming.length, upcoming[0].name, upcoming[49].name]).toEqual([50, 'proximo-1', 'proximo-50'])
		expect([started.length, started[0].name, started[49].name]).toEqual([50, 'pasado-1', 'pasado-50'])
	})

	it('todos los de un año, del 1 de enero al 31 de diciembre, también los que aún no han empezado', async () => {
		await inProvince('nochevieja-2025', '2025-12-31')
		await inProvince('ano-nuevo', '2026-01-01')
		await inProvince('nochevieja', '2026-12-31')
		await inProvince('ano-nuevo-2027', '2027-01-01')
		expect((await getProvinceYear(db, '01', '2026')).map((t) => t.name)).toEqual(['nochevieja', 'ano-nuevo'])
		expect(await getProvinceYear(db, '01', '2020')).toEqual([])
	})
})

describe('tournamentSummary', () => {
	const p = (title: string | null) => ({ title })

	it('cuenta los GM y los IM y da la media de los que tienen ELO', () => {
		const facts = tournamentFacts('4 jugadores', [p('GM'), p('IM'), p('IM'), p('FM')], [2600, 2401, null, 2200])
		expect(facts).toEqual({ size: '4 jugadores', titles: ['1 GM', '2 IM'], average: 2400 })
		expect(tournamentSummary(facts)).toBe('4 jugadores · 1 GM · 2 IM · ELO medio 2400')
	})

	it('sin titulados ni ELO, sólo el tamaño', () => {
		expect(tournamentSummary(tournamentFacts('52 equipos', [p(null), p('WGM')], [null]))).toBe('52 equipos')
	})
})
