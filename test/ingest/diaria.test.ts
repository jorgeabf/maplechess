import { env, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiTournament } from '../../src/ingest/info64/api'
import {
	DAILY_MAX_NIGHTS,
	DAILY_STATE_KEY,
	isWeeklyNight,
	listingUpdate,
	loadDailyState,
	missingTournaments,
	nextDailyState,
	saveDailyState,
	searchSince,
	selectChanged,
	selectMissing,
	selectOpenBroadcasts,
	type DailyContext,
	type DailyNight,
	type DailyState,
	type OpenBroadcastTournament,
	type StoredListing
} from '../../src/ingest/info64/diaria'
import type { TournamentPlayer } from '../../src/ingest/info64/parse'
import { Info64SyncWorkflow, type Info64SyncParams } from '../../src/ingest/info64/sync'
import { replaceParticipations, upsertTournament } from '../../src/ingest/repo'
import { healthKey, type HealthRun } from '../../src/lib/salud'
import { apiRow, gamesJson, listJson, mockInfo64, playersJson, roundJson, type RowInput } from './info64-falsa'

// La diaria de info64 por su API (info64/diaria.ts, syncDaily), con datos inventados.

const t = (key: string, extra: Partial<ApiTournament> = {}): ApiTournament => ({
	key,
	type: key.startsWith('team/') ? 'team' : 'individual',
	name: key,
	startDate: '2026-12-01',
	endDate: '2026-12-06',
	city: 'Ninguna Parte',
	timeControl: '90+30',
	lastUpdate: '2026-12-07T20:00:00Z',
	broadcasts: [],
	rounds: [],
	roundCount: null,
	related: [],
	...extra
})
const ctx = (excluded: string[] = []): DailyContext => ({ excluded: new Set(excluded), today: '2026-12-08' })
const night = (extra: Partial<DailyNight> = {}): DailyNight => ({ ok: [], skipped: [], failed: [], general: false, ...extra })

describe('desde cuándo y qué noche', () => {
	it('la primera noche, lo de las últimas 26 horas; luego, lo apuntado', () => {
		const now = new Date('2026-12-08T00:05:00.123Z')
		expect(searchSince({ desde: null, fallos: {} }, now)).toBe('2026-12-06T22:05:00Z')
		expect(searchSince({ desde: '2026-12-07T19:00:00Z', fallos: {} }, now)).toBe('2026-12-07T19:00:00Z')
	})

	it('la lista entera, la noche del lunes (UTC, la de la diaria)', () => {
		expect(isWeeklyNight(new Date('2026-12-07T00:00:00Z'))).toBe(true)
		expect(isWeeklyNight(new Date('2026-12-08T00:00:00Z'))).toBe(false)
	})
})

describe('nextDailyState', () => {
	const since = '2026-12-06T22:05:00Z'
	const searchedAt = '2026-12-08T00:05:00.000Z'

	it('pasa al last_update más reciente de lo encontrado, al segundo y hacia abajo', () => {
		const rows = [t('a', { lastUpdate: '2026-12-07T20:00:00.987654Z' }), t('b', { lastUpdate: '2026-12-07T21:23:31+01:00' })]
		expect(nextDailyState({ desde: null, fallos: {} }, since, searchedAt, rows, night({ ok: ['a', 'b'] }))).toEqual({
			desde: '2026-12-07T20:23:31Z',
			fallos: {}
		})
	})

	it('sin nada nuevo se queda; y nunca pasa de unos minutos antes de la búsqueda', () => {
		expect(nextDailyState({ desde: since, fallos: {} }, since, searchedAt, [], night()).desde).toBe(since)
		const late = [t('a', { lastUpdate: '2026-12-08T00:04:00Z' })]
		expect(nextDailyState({ desde: since, fallos: {} }, since, searchedAt, late, night({ ok: ['a'] })).desde).toBe(
			'2026-12-07T23:55:00Z'
		)
	})

	it(`uno que falla lo retiene ${DAILY_MAX_NIGHTS} noches y luego ya no; leído bien, sale`, () => {
		const rows = [t('roto', { lastUpdate: '2026-12-07T10:00:00Z' }), t('sano', { lastUpdate: '2026-12-07T20:00:00Z' })]
		let state: DailyState = { desde: since, fallos: {} }
		for (let n = 1; n <= DAILY_MAX_NIGHTS; n++) {
			const pinned = n < DAILY_MAX_NIGHTS
			state = nextDailyState(state, since, searchedAt, rows, night({ ok: ['sano'], failed: ['roto'] }))
			expect(state.fallos).toEqual({ roto: { noches: n, lastUpdate: '2026-12-07T10:00:00Z' } })
			expect(state.desde).toBe(pinned ? '2026-12-07T10:00:00Z' : '2026-12-07T20:00:00Z')
		}
		state = nextDailyState(state, since, searchedAt, rows, night({ ok: ['sano', 'roto'] }))
		expect(state).toEqual({ desde: '2026-12-07T20:00:00Z', fallos: {} })
	})

	it('sólo retienen los de esta noche: uno que ya no sale o ya no se leería, no', () => {
		const state = { desde: since, fallos: { olvidado: { noches: 1, lastUpdate: '2026-12-07T01:00:00Z' } } }
		const rows = [t('sano', { lastUpdate: '2026-12-07T20:00:00Z' })]
		expect(nextDailyState(state, since, searchedAt, rows, night({ ok: ['sano'] }))).toEqual({
			desde: '2026-12-07T20:00:00Z',
			fallos: {}
		})
	})

	it('agotadas sus noches, empieza de cero sólo si ha vuelto a cambiar', () => {
		const old = '2026-12-07T10:00:00Z'
		const state = { desde: since, fallos: { roto: { noches: DAILY_MAX_NIGHTS, lastUpdate: old } } }
		const failed = night({ ok: ['sano'], failed: ['roto'] })
		const sano = t('sano', { lastUpdate: '2026-12-07T20:00:00Z' })
		// Sale porque otro retenía `desde`, sin cambiar: no lo retiene él.
		expect(nextDailyState(state, since, searchedAt, [t('roto', { lastUpdate: old }), sano], failed)).toEqual({
			desde: '2026-12-07T20:00:00Z',
			fallos: { roto: { noches: DAILY_MAX_NIGHTS + 1, lastUpdate: old } }
		})
		// Ha vuelto a cambiar y falla: otra vez una noche, y retiene.
		const changed = t('roto', { lastUpdate: '2026-12-07T15:00:00Z' })
		expect(nextDailyState(state, since, searchedAt, [changed, sano], failed)).toEqual({
			desde: '2026-12-07T15:00:00Z',
			fallos: { roto: { noches: 1, lastUpdate: '2026-12-07T15:00:00Z' } }
		})
	})

	it('una noche en que falla todo no cuenta en las de cada uno', () => {
		const rows = [t('roto', { lastUpdate: '2026-12-07T10:00:00Z' })]
		const state = nextDailyState(
			{ desde: since, fallos: { roto: { noches: 2, lastUpdate: null } } },
			since,
			searchedAt,
			rows,
			night({ failed: ['roto'], general: true })
		)
		expect(state.fallos.roto.noches).toBe(2)
		expect(state.desde).toBe('2026-12-07T10:00:00Z')
	})

	it('se guarda y se lee en sync_state', async () => {
		await saveDailyState(env.DB, { desde: since, fallos: { x: { noches: 1, lastUpdate: null } } })
		expect(await loadDailyState(env.DB)).toEqual({ desde: since, fallos: { x: { noches: 1, lastUpdate: null } } })
		await env.DB.prepare('DELETE FROM sync_state WHERE key = ?1').bind(DAILY_STATE_KEY).run()
		expect(await loadDailyState(env.DB)).toEqual({ desde: null, fallos: {} })
	})
})

describe('selectChanged', () => {
	it('los empezados desde 2014, sin excluidos, de menores, de prueba ni de las listas a mano, una vez cada uno', () => {
		const rows = [
			t('abierto'),
			t('futuro', { startDate: '2026-12-20' }),
			t('sin-fecha', { startDate: null }),
			t('antiguo', { startDate: '2013-12-31' }),
			t('excluido'),
			t('edades', { name: 'Campeonato por Edades de Ninguna Parte S08' }),
			// De menores sólo por el rótulo de su pestaña.
			t('navidad', {
				related: [
					{ key: 'navidad', label: 'Sub 12' },
					{ key: 'otro', label: 'Absoluto' }
				]
			}),
			t('torneo-infantil-de-navarres'),
			// De prueba: el nombre que pone Vega por defecto.
			t('mytournament-1-1', { name: 'myTournament' }),
			t('abierto', { name: 'Repetido en otra página' })
		]
		expect(selectChanged(rows, ctx(['excluido'])).map((r) => [r.key, r.name])).toEqual([['abierto', 'abierto']])
	})
})

describe('la lista semanal', () => {
	const stored = (key: string, extra: Partial<StoredListing> = {}): StoredListing => ({
		key,
		name: key,
		city: 'Ninguna Parte',
		startDate: '2026-12-01',
		endDate: '2026-12-06',
		timeControl: '90+30',
		related: null,
		...extra
	})
	const group = [
		{ key: 'a', label: 'Grupo A' },
		{ key: 'b', label: 'Grupo B' }
	]

	it('refresca lo que cambia: nombre, ciudad, fechas, ritmo o grupo', () => {
		const at = '2026-12-07T00:30:00.000Z'
		expect(listingUpdate(t('a'), stored('a'), at)).toBeNull()
		expect(listingUpdate(t('a', { name: 'Nuevo' }), stored('a'), at)).toMatchObject({ key: 'a', name: 'Nuevo', syncedAt: at })
		expect(listingUpdate(t('a', { endDate: '2026-12-07' }), stored('a'), at)).not.toBeNull()
		expect(listingUpdate(t('a', { related: group }), stored('a'), at)).toMatchObject({ related: group })
		expect(listingUpdate(t('a', { related: group }), stored('a', { related: JSON.stringify(group) }), at)).toBeNull()
	})

	it('lo que la lista no trae no cuenta: upsertTournament conserva lo guardado', () => {
		const at = '2026-12-07T00:30:00.000Z'
		const bare = t('a', { city: null, startDate: null, endDate: null, timeControl: null })
		expect(listingUpdate(bare, stored('a'), at)).toBeNull()
		// Un grupo que no se guardaría (sin el propio, o de uno solo) tampoco.
		expect(listingUpdate(t('a', { related: [{ key: 'a', label: 'Solo' }] }), stored('a'), at)).toBeNull()
	})

	it('los que faltan: no guardados, que se leerían y no leídos esta noche; los más recientes primero', () => {
		const rows = [t('guardado'), t('nuevo'), t('leido'), t('futuro', { startDate: '2026-12-20' })]
		const missing = missingTournaments(rows, new Set(['guardado']), new Set(['leido']), ctx())
		expect(missing.map((r) => r.key)).toEqual(['nuevo'])
		const many = [t('b', { startDate: '2025-01-01' }), t('c', { startDate: '2026-01-01' }), t('a', { startDate: '2026-01-01' })]
		expect(selectMissing([...many, many[0]], 2).map((r) => r.key)).toEqual(['a', 'c'])
	})
})

describe('selectOpenBroadcasts', () => {
	const open = (key: string, extra: Partial<OpenBroadcastTournament> = {}): OpenBroadcastTournament => ({
		id: 1,
		key,
		name: key,
		city: null,
		startDate: '2026-11-20',
		endDate: '2026-11-30',
		timeControl: null,
		gamesSourceUrl: 'https://lichess.org/broadcast/x/abcdEFGH',
		gamesCheckedAt: '2026-12-07T00:30:00.000Z',
		...extra
	})

	it('hasta 14 días tras el fin, sin los leídos esta noche ni los excluidos', () => {
		const list = [
			open('abierto'),
			open('cerrado', { endDate: '2026-11-01', gamesCheckedAt: '2026-11-20T00:30:00.000Z' }),
			open('sin-fin', { endDate: null }),
			open('leido'),
			open('excluido'),
			// De menores o de prueba por el nombre, aún guardados (sin reprocesar).
			open('sub-12', { name: 'Campeonato Sub 12 Inventado' }),
			open('mytournament-1', { name: 'myTournament' })
		]
		expect(selectOpenBroadcasts(list, new Set(['leido']), ctx(['excluido']), 14).map((o) => o.key)).toEqual([
			'abierto',
			'sin-fin'
		])
	})
})

// La diaria entera: los pasos de verdad (su salida pasa por JSON, como la guarda
// Workflows), contra la API de mentira y la D1 de los tests.
describe('INFO64_SYNC con diaria', () => {
	const db = env.DB
	const player = (startRank: number): TournamentPlayer => ({
		startRank,
		team: null,
		title: null,
		name: `Apellido${startRank} Inventado, Nombre`,
		fed: 'ESP',
		rating: 1800 + startRank,
		fideId: 930000 + startRank
	})
	const players = [player(1), player(2), player(3), player(4)]
	const game = (round: number, board: number, white: TournamentPlayer, black: TournamentPlayer) =>
		`[Event "Open Inventado"]\n[Round "${round}.${board}"]\n[White "${white.name}"]\n[Black "${black.name}"]\n` +
		'[Result "1-0"]\n\n1. e4 e5 2. Nf3 1-0\n'
	const PGN = [
		game(1, 1, players[0], players[3]),
		game(1, 2, players[1], players[2]),
		game(2, 1, players[0], players[1]),
		game(2, 2, players[2], players[3])
	].join('\n')
	const calendar = [
		{ number: 1, date: '2026-12-05', time: '17:00' },
		{ number: 2, date: '2026-12-06', time: '17:00' },
		{ number: 3, date: '2026-12-12', time: '17:00' }
	]
	const A = 'open-inventado'
	const T = 'team/liga-inventada'
	const rowA: RowInput = { key: A, name: 'Open Inventado', start: '2026-12-05', end: '2026-12-12', calendar }
	const rowT: RowInput = { key: T, name: 'Liga Inventada', start: '2026-10-03', end: '2027-03-01' }
	const changed = [
		rowA,
		rowT,
		// No se leen: de menores por el rótulo, sin empezar y excluido.
		{
			key: 'navidad-inventada',
			name: 'Torneo de Navidad Inventado',
			start: '2026-12-01',
			groups: [
				{ slug: 'navidad-inventada', name: 'Sub 12', order: 1, tournament_type: 'vega' as const },
				{ slug: 'navidad-absoluto', name: 'Absoluto', order: 2, tournament_type: 'vega' as const }
			]
		},
		{ key: 'futuro-inventado', name: 'Futuro Inventado', start: '2026-12-20' },
		{ key: 'excluido-inventado', name: 'Excluido Inventado', start: '2026-12-01' }
	]

	let routes: Record<string, unknown> = {}
	let requested: string[] = []
	let steps: string[] = []
	let closed = new Set<string>()
	const step = {
		do: async (name: string, ...rest: unknown[]) => {
			steps.push(name)
			if (closed.has(name)) return false
			return JSON.parse(JSON.stringify((await (rest.at(-1) as () => Promise<unknown>)()) ?? null))
		},
		sleep: async () => {}
	} as unknown as WorkflowStep
	const run = (params: Partial<Info64SyncParams> = { diaria: true }) =>
		(Object.assign(Object.create(Info64SyncWorkflow.prototype), { env }) as Info64SyncWorkflow).run(
			{ payload: { from: '', to: '', ...params } } as WorkflowEvent<Info64SyncParams>,
			step
		)
	const health = async (run: HealthRun) => {
		const row = await db.prepare('SELECT value FROM sync_state WHERE key = ?1').bind(healthKey(run)).first<{ value: string }>()
		return row ? JSON.parse(row.value) : null
	}
	const count = async (sql: string, ...params: unknown[]) =>
		(await db
			.prepare(sql)
			.bind(...params)
			.first<{ n: number }>())!.n
	const tournamentRow = (key: string) =>
		db
			.prepare('SELECT id, name, related, rounds, standings_round AS round, games_count AS games FROM tournaments WHERE source_key = ?1')
			.bind(key)
			.first<{ id: number; name: string; related: string | null; rounds: number; round: number; games: number }>()
	const store = (key: string, extra: Partial<Parameters<typeof upsertTournament>[1]> = {}) =>
		upsertTournament(db, {
			source: 'info64',
			key,
			type: key.startsWith('team/') ? 'team' : 'individual',
			name: key,
			city: 'Ninguna Parte',
			startDate: '2026-12-01',
			endDate: '2026-12-06',
			timeControl: '90+30',
			url: `https://info64.org/${key}`,
			syncedAt: '2026-12-01T00:30:00.000Z',
			related: null,
			...extra
		})

	beforeEach(async () => {
		await db.batch(
			['pairings', 'games', 'standings', 'participations', 'lichess_tours', 'tournaments', 'sync_state', 'torneos_sensibles'].map(
				(table) => db.prepare(`DELETE FROM ${table}`)
			)
		)
		await db
			.prepare(
				`INSERT INTO torneos_sensibles (source, source_key, nombre, excluido, creado)
				VALUES ('info64', 'excluido-inventado', 'Excluido', 1, '2026-12-01T00:00:00Z')`
			)
			.run()
		const team = (name: string, startRank: number, roster: TournamentPlayer[], points: string) => ({
			startrank: startRank,
			name,
			rating: 1850,
			points,
			finalranking: startRank,
			tiebreaks: [{ order: 1, name: 'GP', value: '3' }],
			email: 'secreto@ejemplo.org',
			captain: 'Capitán Secreto',
			players: roster.map((p, i) => ({ ...(playersJson([p]) as { results: object[] }).results[0], boardnumber: i + 1 }))
		})
		routes = {
			'/api/3/search': listJson(changed.map(apiRow)),
			[`/api/3/vega/${A}/players/`]: playersJson(players, [2, 1, 1, 0]),
			[`/api/3/vega/${A}/rounds/2/`]: roundJson(2, '2026-12-06', [
				[players[0], players[1], '1-0'],
				[players[2], players[3], '1-0']
			]),
			[`/api/3/vega/${A}/games/`]: gamesJson(PGN),
			'/api/3/orion/liga-inventada/teams/': {
				count: 2,
				next: null,
				results: [team('Club Inventado A', 1, players.slice(0, 2), '2.0'), team('Club Inventado B', 2, players.slice(2), '0.0')]
			},
			'/api/3/orion/liga-inventada/games/': gamesJson(''),
			'/events.json': []
		}
		;({ requested } = mockInfo64(routes))
		steps = []
		closed = new Set()
		// Un martes, a la 01:05 de Madrid: dentro de la franja y sin lista semanal.
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T00:05:00Z') })
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it('lee por la API los cambiados: participantes, clasificación con su ronda y partidas', async () => {
		await run()
		expect(requested[0]).toBe('/api/3/search?last_update=2026-12-06T22%3A05%3A00Z&page=1')
		// Nada de las páginas: sólo la API y el calendario de las próximas rondas.
		expect(requested.every((r) => r.startsWith('/api/3/') || r.startsWith('/events.json'))).toBe(true)
		expect(await count("SELECT count(*) AS n FROM tournaments WHERE source = 'info64'")).toBe(2)

		const a = await tournamentRow(A)
		expect(a).toMatchObject({ name: 'Open Inventado', rounds: 3, round: 2, games: 4 })
		expect(await count('SELECT count(*) AS n FROM participations WHERE tournament_id = ?1', a!.id)).toBe(4)
		expect(await count('SELECT count(*) AS n FROM standings WHERE tournament_id = ?1', a!.id)).toBe(4)
		expect(await count('SELECT count(*) AS n FROM games WHERE white_fide_id IS NOT NULL AND black_fide_id IS NOT NULL')).toBe(4)
		// La ronda, de la última con fecha de hoy o anterior: la 2, jugada; la 3 no se pide.
		expect(requested).not.toContain(`/api/3/vega/${A}/rounds/3/`)

		const team = await tournamentRow(T)
		expect(await count('SELECT count(*) AS n FROM participations WHERE tournament_id = ?1', team!.id)).toBe(4)
		expect(await count('SELECT count(*) AS n FROM standings WHERE tournament_id = ?1 AND name IS NOT NULL', team!.id)).toBe(2)
		// Su ritmo no lo trae la API: se queda sin él, sin inventarlo.
		expect(await db.prepare('SELECT time_control FROM tournaments WHERE id = ?1').bind(team!.id).first('time_control')).toBeNull()

		expect(await loadDailyState(db)).toEqual({ desde: '2026-12-07T20:00:00Z', fallos: {} })
		expect(await health('info64')).toMatchObject({ ok: 2, fallos: 0, avisos: 0 })
		expect(await health('lista')).toMatchObject({ ok: 1, fallos: 0 })
		expect(await health('emparejamientos')).toMatchObject({ ok: 0, fallos: 0 })
	})

	it('en su orden: los torneos, las partidas de lichess, los emparejamientos y la salud', async () => {
		await run()
		const at = (name: string) => steps.indexOf(name)
		expect(at('cambiados 1')).toBeLessThan(at(`torneo ${A}`))
		expect(at(`torneo ${A}`)).toBeLessThan(at(`clasificación ${A}`))
		expect(at(`clasificación ${A}`)).toBeLessThan(at(`partidas ${A}`))
		expect(at(`partidas ${T}`)).toBeLessThan(at('diaria apuntada'))
		expect(at('diaria apuntada')).toBeLessThan(at('abiertos con lichess'))
		expect(at('abiertos con lichess')).toBeLessThan(at('próximas rondas'))
		expect(steps.slice(-5)).toEqual(['salud emparejamientos', 'salud', 'salud lista', 'totales', 'ejemplo'])
		expect(steps).not.toContain('franja semanal')
		expect(new Set(steps).size).toBe(steps.length)
	})

	it('si falla la búsqueda no lee nada, `desde` se queda y la lista da la alarma', async () => {
		routes['/api/3/search'] = 500
		await run()
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(0)
		expect(await db.prepare('SELECT 1 FROM sync_state WHERE key = ?1').bind(DAILY_STATE_KEY).first()).toBeNull()
		expect(await health('lista')).toMatchObject({ ok: 0, fallos: 1 })
		expect(await health('info64')).toMatchObject({ ok: 0, fallos: 0 })
	})

	it('uno que falla retiene `desde` y sale otra vez la noche siguiente', async () => {
		routes['/api/3/search'] = listJson([apiRow({ ...rowA, lastUpdate: '2026-12-07T10:00:00Z' }), apiRow(rowT)])
		routes[`/api/3/vega/${A}/games/`] = 500
		await run()
		expect(await health('info64')).toMatchObject({ ok: 1, fallos: 1 })
		expect(new Set(steps).size).toBe(steps.length)
		expect(await loadDailyState(db)).toEqual({
			desde: '2026-12-07T10:00:00Z',
			fallos: { [A]: { noches: 1, lastUpdate: '2026-12-07T10:00:00Z' } }
		})
		routes[`/api/3/vega/${A}/games/`] = gamesJson(PGN)
		requested.length = 0
		steps = []
		await run()
		expect(requested[0]).toBe('/api/3/search?last_update=2026-12-07T10%3A00%3A00Z&page=1')
		expect((await tournamentRow(A))?.games).toBe(4)
		expect((await loadDailyState(db)).fallos).toEqual({})
	})

	it('fuera de la franja para, y los que quedan salen la noche siguiente y cuentan como fallidos', async () => {
		closed = new Set([`franja diaria ${T}`])
		await run()
		expect(steps).not.toContain(`torneo ${T}`)
		expect((await loadDailyState(db)).fallos).toEqual({ [T]: { noches: 1, lastUpdate: '2026-12-07T20:00:00Z' } })
		expect(await health('info64')).toMatchObject({ ok: 1, fallos: 1 })
	})

	it('una búsqueda que acaba antes de su total es un fallo: no lee nada y `desde` se queda', async () => {
		routes['/api/3/search'] = listJson(changed.map(apiRow), 25)
		await run()
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(0)
		expect(await db.prepare('SELECT 1 FROM sync_state WHERE key = ?1').bind(DAILY_STATE_KEY).first()).toBeNull()
		expect(await health('lista')).toMatchObject({ ok: 0, fallos: 1 })
	})

	it('si no se sabe tras qué ronda va, conserva la guardada', async () => {
		await run()
		expect((await tournamentRow(A))?.round).toBe(2)
		routes[`/api/3/vega/${A}/rounds/2/`] = 404
		await run()
		expect((await tournamentRow(A))?.round).toBe(2)
		expect(requested).toContain(`/api/3/vega/${A}/rounds/1/`)
	})

	it('los emparejamientos: cuáles, por el calendario; las mesas, por la API; uno sin guardar, por su detalle', async () => {
		const U = 'rapido-inventado'
		routes['/events.json'] = [
			{ id: '1', title: 'R.3 - Open Inventado (Ninguna Parte)', url: `/${A}/`, start: '2026-12-12T17:00:00', className: '' },
			{ id: '2', title: 'R.1 - Rápido Inventado (Ninguna Parte)', url: `/${U}/`, start: '2026-12-09T10:00:00', className: '' }
		]
		routes[`/api/3/vega/${A}/rounds/3/`] = roundJson(3, '2026-12-12', [
			[players[3], players[0], '   '],
			[players[1], players[2], '   ']
		])
		routes[`/api/3/vega/${U}/`] = apiRow({ key: U, name: 'Rápido Inventado', start: '2026-12-09' })
		routes[`/api/3/vega/${U}/players/`] = playersJson(players)
		routes[`/api/3/vega/${U}/rounds/1/`] = roundJson(1, '2026-12-09', [
			[players[0], players[2], '   '],
			[players[1], players[3], '   ']
		])
		await run()
		expect(requested).toContain(`/api/3/vega/${U}/`)
		expect(await count('SELECT count(*) AS n FROM pairings')).toBe(4)
		expect(await count('SELECT count(*) AS n FROM participations WHERE tournament_id = ?1', (await tournamentRow(U))!.id)).toBe(4)
		expect(await health('emparejamientos')).toMatchObject({ ok: 2, fallos: 0 })
	})

	const BROADCAST = 'https://lichess.org/broadcast/open-lichess/abcdEFGH'
	const fromLichess = async (id: number, checked: string | null = '2026-12-07T00:30:00.000Z') => {
		await db
			.prepare(`UPDATE tournaments SET games_source = 'lichess', games_source_url = ?2, games_checked_at = ?3 WHERE id = ?1`)
			.bind(id, BROADCAST, checked)
			.run()
	}

	it('relee en lichess, sin pedir nada a info64, los abiertos con las partidas de lichess', async () => {
		routes['/api/3/search'] = listJson([])
		routes['https://lichess.org/api/broadcast/abcdEFGH.pgn'] = PGN
		const open = await store('abierto-lichess')
		await replaceParticipations(db, open, players)
		await fromLichess(open)
		// Una liga larga, empezada hace más de dos meses: va por la fecha de fin.
		const league = await store('liga-lichess', { startDate: '2026-10-03', endDate: '2027-03-01' })
		await replaceParticipations(db, league, players)
		await fromLichess(league)
		await fromLichess(await store('cerrado-lichess', { endDate: '2026-11-02' }), '2026-11-20T00:30:00.000Z')
		await run()
		expect(steps).toContain('lichess abierto abierto-lichess')
		expect(steps).toContain('lichess abierto liga-lichess')
		expect(steps).not.toContain('lichess abierto cerrado-lichess')
		expect(await count('SELECT count(*) AS n FROM games WHERE tournament_id = ?1', open)).toBe(4)
		expect(requested.filter((r) => r.startsWith('/api/3/vega/'))).toEqual([])
		expect(await health('info64')).toMatchObject({ ok: 2, fallos: 0 })
	})

	it('un cambiado sin PGN en info64 sigue con la retransmisión de sus partidas, aunque la API no la cite', async () => {
		await fromLichess(await store(A, { startDate: '2026-12-05', endDate: '2026-12-12' }))
		routes[`/api/3/vega/${A}/games/`] = gamesJson('')
		routes['https://lichess.org/api/broadcast/abcdEFGH.pgn'] = PGN
		await run()
		expect(steps).toContain(`lichess ${A}`)
		expect(await tournamentRow(A)).toMatchObject({ games: 4 })
		expect(
			await db.prepare('SELECT games_source AS source, games_source_url AS url FROM tournaments WHERE source_key = ?1').bind(A).first()
		).toEqual({ source: 'lichess', url: BROADCAST })
	})

	it('la noche del lunes, la lista entera: refresca lo guardado y lee lo que falta', async () => {
		vi.setSystemTime(new Date('2026-12-07T00:05:00Z'))
		const S = 'grupo-inventado-a'
		const M = 'olvidado-inventado'
		const groups = [
			{ slug: S, name: 'Grupo A', order: 1, tournament_type: 'vega' as const },
			{ slug: 'grupo-inventado-b', name: 'Grupo B', order: 2, tournament_type: 'vega' as const }
		]
		await store(S, { name: 'Grupo Inventado A' })
		await store('excluido-inventado', { name: 'Excluido' })
		routes['/api/3/search'] = listJson([])
		routes['/api/3/tournaments'] = listJson([
			apiRow({ key: S, name: 'Grupo Inventado A', start: '2026-12-01', end: '2026-12-06', groups }),
			apiRow({ key: 'excluido-inventado', name: 'Excluido con otro nombre', start: '2026-12-01' }),
			apiRow({ key: M, name: 'Olvidado Inventado', start: '2026-11-01' })
		])
		routes[`/api/3/vega/${M}/players/`] = playersJson(players)
		routes[`/api/3/vega/${M}/games/`] = gamesJson('')
		await run()
		expect(requested).toContain('/api/3/tournaments?limit=500&offset=0')
		expect(JSON.parse((await tournamentRow(S))!.related!)).toEqual([
			{ key: S, label: 'Grupo A' },
			{ key: 'grupo-inventado-b', label: 'Grupo B' }
		])
		expect((await tournamentRow('excluido-inventado'))?.name).toBe('Excluido')
		expect(await count('SELECT count(*) AS n FROM participations WHERE tournament_id = ?1', (await tournamentRow(M))!.id)).toBe(4)
		// La búsqueda, la lista y el que faltaba.
		expect(await health('lista')).toMatchObject({ ok: 3, fallos: 0 })
		// Cada paso con su nombre: al reanudar, Workflows los distingue por él.
		expect(new Set(steps).size).toBe(steps.length)
	})

	it('con keys, por la API: el detalle y luego como uno de la diaria, sin escribir la salud', async () => {
		routes[`/api/3/vega/${A}/`] = apiRow(rowA)
		await run({ keys: [A] })
		expect(steps.slice(0, 4)).toEqual(['franja de info64', 'pendientes', `detalle ${A}`, `torneo ${A}`])
		expect((await tournamentRow(A))?.games).toBe(4)
		expect(await health('info64')).toBeNull()
	})
})
