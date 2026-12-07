import { env, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	apiGamesUrl,
	apiParticipantsUrl,
	apiRoundUrl,
	apiSearchUrl,
	apiStartsAt,
	apiTournamentsUrl,
	apiTournamentUrl,
	fetchPlayedRound,
	parseApiGames,
	parseApiPlayers,
	parseApiRound,
	parseApiTeams,
	parseApiTournament,
	parseApiTournaments,
	roundsToCheck,
	type ApiTournament
} from '../../src/ingest/info64/api'
import {
	compareList,
	groupDiff,
	pickSample,
	sameBroadcast,
	sampleSize,
	type ApiRehearsal,
	type RehearsalContext
} from '../../src/ingest/info64/ensayo'
import { PageFormatError } from '../../src/ingest/info64/parse'
import { Info64SyncWorkflow, rehearsalInstanceId, type Info64SyncParams } from '../../src/ingest/info64/sync'
import { upsertTournament } from '../../src/ingest/repo'

// La API de info64 (api.ts) y su ensayo (ensayo.ts), con datos inventados. Cada
// jugador trae, como la API, campos que no se leen (fecha de nacimiento, sexo,
// club, `info`, ID nacional): no pueden aparecer en lo que sale.
const SECRETS = [
	'2011-05-05',
	'Club Secreto',
	'S16',
	'ID-NACIONAL-SECRETO',
	'secreto@ejemplo.org',
	'Capitán Secreto',
	'Árbitro Secreto'
]
const expectNoSecrets = (value: unknown) => {
	const json = JSON.stringify(value)
	for (const secret of SECRETS) expect(json).not.toContain(secret)
}

interface P {
	rank: number
	title?: string
	name: string
	fed?: string
	rating?: number
	fideId?: number
}

const apiPlayer = (p: P, board?: number) => ({
	slug: 'jugador-inventado',
	url: 'https://info64.org/api/3/vega/x/players/1/',
	...(board === undefined ? { startrank: p.rank } : { boardnumber: board, startrank: 50 + board }),
	sex: 'F',
	birthdate: '2011-05-05',
	title: p.title ?? '  ',
	name: p.name,
	federation: p.fed ?? '',
	fiderat: p.rating ?? 0,
	fideratid: p.fideId ? String(p.fideId) : '',
	fideratk: 20,
	natrat1: 0,
	natrat1id: 'ID-NACIONAL-SECRETO',
	natrat1k: 40,
	origin: 'Club Secreto',
	info: 'S16',
	fidevar: '0.00'
})

describe('parseApiTournaments', () => {
	const row = {
		slug: 'open-inventado-2026',
		name: 'Open  Inventado &amp; Cía',
		city: 'Ninguna Parte',
		federation: 'ESP',
		startdate: '2026-11-28',
		enddate: '2026-12-06',
		chiefarbiter: 'Árbitro Secreto',
		last_update: '2026-12-03T20:23:31Z',
		tournament_status_text: 'Playing',
		team_tournament: false,
		metadata: {
			url: 'https://lichess.org/broadcast/otro-inventado/IJKLmnop',
			livegames: 'https://lichess.org/broadcast/open-inventado/abcdEFGH',
			fideid: null,
			rateofplay: '90 min + 30 s',
			calendar: [
				{ number: 2, date: '2026-11-29', time: '1000' },
				{ number: 1, date: '2026-11-28', time: '17:00' },
				{ number: 3, date: null, time: null }
			]
		},
		groups: [
			{
				name: 'Grupo B',
				order: 2,
				slug: 'liga-inventada',
				tournament_type: 'orion',
				url: 'https://info64.org/team/liga-inventada'
			},
			{
				name: 'Grupo  A',
				order: 1,
				slug: 'open-inventado-2026',
				tournament_type: 'vega',
				url: 'https://info64.org/open-inventado-2026'
			}
		]
	}

	it('lee lo que se guarda del torneo y nada del árbitro', () => {
		const { tournaments } = parseApiTournaments(JSON.stringify({ count: 1, results: [row] }))
		expect(tournaments).toEqual([
			{
				key: 'open-inventado-2026',
				type: 'individual',
				name: 'Open Inventado & Cía',
				startDate: '2026-11-28',
				endDate: '2026-12-06',
				city: 'Ninguna Parte',
				timeControl: '90 min + 30 s',
				lastUpdate: '2026-12-03T20:23:31Z',
				broadcasts: [
					'https://lichess.org/broadcast/open-inventado/abcdEFGH',
					'https://lichess.org/broadcast/otro-inventado/IJKLmnop'
				],
				rounds: [
					{ round: 1, date: '2026-11-28', startsAt: '2026-11-28 17:00' },
					{ round: 2, date: '2026-11-29', startsAt: '2026-11-29 10:00' },
					{ round: 3, date: null, startsAt: null }
				],
				roundCount: 3,
				related: [
					{ key: 'open-inventado-2026', label: 'Grupo A' },
					{ key: 'team/liga-inventada', label: 'Grupo B' }
				]
			}
		])
		expectNoSecrets(tournaments)
	})

	it('el ritmo y las rondas, en metadata o arriba (el detalle, según su esquema)', () => {
		const top = { ...row, rateofplay: '25 min', numberofrounds: 9, metadata: { ...row.metadata, rateofplay: '' } }
		const [t] = parseApiTournaments(JSON.stringify({ count: 1, results: [top] })).tournaments
		expect(t).toMatchObject({ timeControl: '25 min', roundCount: 9 })
	})

	it('sin metadata ni grupo, vacíos', () => {
		const bare = { slug: 'raro', name: 'Raro', startdate: '2026-11-01', team_tournament: true }
		expect(parseApiTournaments(JSON.stringify({ count: 1, results: [bare] })).tournaments[0]).toMatchObject({
			key: 'team/raro',
			type: 'team',
			broadcasts: [],
			rounds: [],
			roundCount: null,
			related: []
		})
	})

	it('una fila sin slug válido se salta, pero cuenta: la página siguiente empieza tras ella', () => {
		const odd = { slug: '../fuera', name: 'Slug raro', startdate: '2026-09-01', team_tournament: false }
		expect(parseApiTournaments(JSON.stringify({ count: 2, results: [row, odd] }))).toMatchObject({
			rows: 2,
			tournaments: [{ key: 'open-inventado-2026' }]
		})
	})

	it('una fecha imposible queda vacía', () => {
		const odd = { count: 1, results: [{ slug: 'raro', name: 'Raro', startdate: '2026-13-01', team_tournament: false }] }
		expect(parseApiTournaments(JSON.stringify(odd)).tournaments[0].startDate).toBeNull()
	})

	it('una respuesta sin la forma de la API es un PageFormatError', () => {
		expect(() => parseApiTournaments('<html>Not Found</html>')).toThrow(PageFormatError)
		expect(() => parseApiTournaments(JSON.stringify({ detail: 'Not found.' }))).toThrow(PageFormatError)
	})

	it('si hay otra página (la búsqueda)', () => {
		const page = { count: 11, next: 'https://info64.org/api/3/search?page=2', results: [row] }
		expect(parseApiTournaments(JSON.stringify(page))).toMatchObject({ count: 11, rows: 1, next: true })
		expect(parseApiTournaments(JSON.stringify({ ...page, next: null })).next).toBe(false)
	})
})

describe('parseApiTournament', () => {
	const detail = {
		slug: 'liga-inventada',
		name: 'Liga Inventada',
		city: 'Ninguna Parte',
		startdate: '2026-10-03',
		enddate: '2026-12-12',
		chiefarbiter: 'Árbitro Secreto',
		rateofplay: '90 min + 30 s',
		numberofrounds: 9,
		last_update: '2026-12-03T21:23:31+01:00'
	}

	it('el detalle, como una fila de la lista: el tipo, por la ruta', () => {
		const t = parseApiTournament(JSON.stringify(detail), 'team/liga-inventada')
		expect(t).toEqual({
			key: 'team/liga-inventada',
			type: 'team',
			name: 'Liga Inventada',
			startDate: '2026-10-03',
			endDate: '2026-12-12',
			city: 'Ninguna Parte',
			timeControl: '90 min + 30 s',
			lastUpdate: '2026-12-03T21:23:31+01:00',
			broadcasts: [],
			rounds: [],
			roundCount: 9,
			related: []
		})
		expectNoSecrets(t)
	})

	it('si no es el torneo pedido, o no tiene su forma, PageFormatError', () => {
		expect(() => parseApiTournament(JSON.stringify(detail), 'otro')).toThrow(PageFormatError)
		expect(() => parseApiTournament(JSON.stringify(detail), 'liga-inventada')).not.toThrow()
		expect(() => parseApiTournament(JSON.stringify({ detail: 'Not found.' }), 'x')).toThrow(PageFormatError)
	})
})

describe('apiStartsAt', () => {
	it('entiende las horas que escriben los organizadores', () => {
		expect(apiStartsAt('2026-12-05', '9:00')).toBe('2026-12-05 09:00')
		expect(apiStartsAt('2026-12-05', '1000')).toBe('2026-12-05 10:00')
		expect(apiStartsAt('2026-12-05', '16.30')).toBe('2026-12-05 16:30')
		expect(apiStartsAt('2026-12-05', '16:30:00')).toBe('2026-12-05 16:30')
	})

	it('sin fecha o sin una hora que se entienda, null', () => {
		expect(apiStartsAt(null, '10:00')).toBeNull()
		expect(apiStartsAt('2026-12-05', null)).toBeNull()
		expect(apiStartsAt('2026-12-05', '10:30h por la tarde')).toBeNull()
		expect(apiStartsAt('2026-12-05', '25:00')).toBeNull()
	})
})

describe('las URL de la API', () => {
	it('individuales por vega y por equipos por orion', () => {
		expect(apiParticipantsUrl('open-inventado')).toBe(
			'https://info64.org/api/3/vega/open-inventado/players/?page_size=1000&page=1'
		)
		expect(apiParticipantsUrl('team/liga-inventada', 2)).toBe(
			'https://info64.org/api/3/orion/liga-inventada/teams/?page_size=1000&page=2'
		)
		expect(apiGamesUrl('team/liga-inventada')).toBe('https://info64.org/api/3/orion/liga-inventada/games/')
		expect(apiRoundUrl('open-inventado', 3)).toBe('https://info64.org/api/3/vega/open-inventado/rounds/3/')
		expect(apiTournamentUrl('team/liga-inventada')).toBe('https://info64.org/api/3/orion/liga-inventada/')
		expect(apiTournamentsUrl(1000)).toBe('https://info64.org/api/3/tournaments?limit=500&offset=1000')
		expect(apiSearchUrl('2026-12-06T23:10:05Z', 2)).toBe(
			'https://info64.org/api/3/search?last_update=2026-12-06T23%3A10%3A05Z&page=2'
		)
	})
})

describe('parseApiPlayers', () => {
	const results = [
		{
			...apiPlayer({ rank: 2, name: 'Ficticia, Una', fed: 'FRA', rating: 999, fideId: 12 }),
			points: '1.0',
			finalranking: 2,
			tiebreaks: [
				{ order: 2, name: 'SB', value: '0.50' },
				{ order: 1, name: 'BH', value: '3.5' }
			]
		},
		{
			...apiPlayer({ rank: 1, title: 'FM', name: 'Irreal,  Supuesto', fed: 'ESP', rating: 2210, fideId: 930001 }),
			points: '2.0',
			finalranking: 1,
			tiebreaks: [
				{ order: 1, name: 'BH', value: '4' },
				{ order: 2, name: 'SB', value: '' }
			]
		},
		{ ...apiPlayer({ rank: 0, name: 'Sin número' }), points: '0.0', finalranking: 3, tiebreaks: [] }
	]

	it('el ranking inicial y la clasificación, con lo que se guarda y nada más', () => {
		const page = { count: 3, next: 'https://info64.org/...&page=2', results }
		const { next, players, standings } = parseApiPlayers(JSON.stringify(page))
		expect(next).toBe(true)
		expect(players).toEqual([
			// El ELO y el FIDE ID inverosímiles, vacíos, como en las páginas.
			{ startRank: 2, team: null, title: null, name: 'Ficticia, Una', fed: 'FRA', rating: null, fideId: null },
			{ startRank: 1, team: null, title: 'FM', name: 'Irreal, Supuesto', fed: 'ESP', rating: 2210, fideId: 930001 }
		])
		expect(standings).toEqual({
			round: null,
			rounds: null,
			tiebreaks: ['BH', 'SB'],
			rows: [
				{ pos: 1, startRank: 1, name: 'Irreal, Supuesto', points: 2, tiebreaks: [4, null], rating: 2210 },
				{ pos: 2, startRank: 2, name: 'Ficticia, Una', points: 1, tiebreaks: [3.5, 0.5], rating: null }
			]
		})
		expectNoSecrets({ players, standings })
	})

	it('una respuesta sin la forma de la API es un PageFormatError', () => {
		expect(() => parseApiPlayers('<html>Not Found</html>')).toThrow(PageFormatError)
		expect(() => parseApiPlayers(JSON.stringify({ detail: 'Not found.' }))).toThrow(PageFormatError)
	})
})

describe('parseApiTeams', () => {
	it('las plantillas con el tablero de cada uno y la clasificación de equipos con su ELO medio', () => {
		const team = {
			startrank: 2,
			name: 'Club Inventado',
			origin: 'Club Secreto',
			region: '',
			federation: 'ESP',
			email: 'secreto@ejemplo.org',
			captain: 'Capitán Secreto',
			rating_r: '1800.0000',
			rating: 1800,
			rating_zero: 0,
			points: '3.0',
			finalranking: 1,
			tiebreaks: [{ order: 1, name: 'GP', value: '5.5' }],
			points_per_round: { '1': '2.0' },
			players: [
				apiPlayer({ rank: 0, name: 'Irreal, Supuesto', rating: 1900 }, 1),
				apiPlayer({ rank: 0, name: 'Ficticia, Una' }, 2)
			]
		}
		const { players, standings } = parseApiTeams(JSON.stringify({ count: 1, next: null, results: [team] }))
		expect(players).toEqual([
			{ startRank: 1, team: 'Club Inventado', title: null, name: 'Irreal, Supuesto', fed: null, rating: 1900, fideId: null },
			{ startRank: 2, team: 'Club Inventado', title: null, name: 'Ficticia, Una', fed: null, rating: null, fideId: null }
		])
		expect(standings.rows).toEqual([
			{ pos: 1, startRank: 2, name: 'Club Inventado', points: 3, tiebreaks: [5.5], rating: 1800 }
		])
		expectNoSecrets({ players, standings })
	})
})

const PGN = [
	'[Event "Open Inventado"]',
	'[White "Inventado Pérez, Otro"]',
	'[Black "Ficticia, Una"]',
	'[Result "½-½"]',
	'',
	'1. e4 e5 ½-½',
	''
].join('\n')
const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))

describe('parseApiGames', () => {
	it('el PGN, de base64 y en UTF-8', () => {
		const games = { slug: 'x', last_update: '2026-12-03T20:23:31Z', pgn_base64: base64(PGN) }
		expect(parseApiGames(JSON.stringify(games))).toBe(PGN)
	})

	it('sin partidas, null', () => {
		expect(parseApiGames(JSON.stringify({ slug: 'x', pgn_base64: '' }))).toBeNull()
		expect(parseApiGames(JSON.stringify({ slug: 'x', pgn_base64: null }))).toBeNull()
	})

	it('sin el campo o con otra cosa, PageFormatError', () => {
		expect(() => parseApiGames(JSON.stringify({ detail: 'Not found.' }))).toThrow(PageFormatError)
		expect(() => parseApiGames(JSON.stringify({ pgn_base64: '¿?' }))).toThrow(PageFormatError)
	})
})

describe('parseApiRound y la ronda de la clasificación', () => {
	const pairing = (board: number, white: number, black: number | null, result: string) => ({
		white: { ...apiPlayer({ rank: white, name: `Jugador ${white}`, rating: 2000 + white }), points: '1.0' },
		black: black === null ? null : { ...apiPlayer({ rank: black, title: 'IM', name: `Jugador ${black}` }), points: '1.0' },
		board,
		result,
		fidevar_white: '0.00',
		fidevar_black: '0.00'
	})

	it('los emparejamientos, sin los descansos', () => {
		const round = {
			number: 3,
			date: '2026-12-05',
			time: '1000',
			pairings: [pairing(1, 4, 7, '   '), pairing(2, 9, null, '+  ')]
		}
		expect(parseApiRound(JSON.stringify(round))).toEqual({
			round: 3,
			startsAt: '2026-12-05 10:00',
			pairings: [
				{
					board: 1,
					white: { startRank: 4, name: 'Jugador 4', rating: 2004 },
					black: { startRank: 7, name: 'Jugador 7', rating: null }
				}
			],
			// Emparejada y sin jugar: el descanso ya trae su punto.
			played: false
		})
		expect(() => parseApiRound(JSON.stringify({ detail: 'Not found.' }))).toThrow(PageFormatError)
	})

	it('jugada, con un resultado entre dos jugadores, también por incomparecencia', () => {
		const round = (result: string) => JSON.stringify({ number: 1, pairings: [pairing(1, 1, 2, result)] })
		expect(parseApiRound(round('½-½')).played).toBe(true)
		expect(parseApiRound(round('+--')).played).toBe(true)
		expect(parseApiRound(round('   ')).played).toBe(false)
	})

	const cal = (...dates: (string | null)[]) => dates.map((date, i) => ({ round: i + 1, date, startsAt: null }))

	it('se mira hacia atrás desde la última ronda con fecha de hoy o anterior', () => {
		const rounds = cal('2026-11-28', '2026-11-29', '2026-12-05', '2026-12-06')
		expect(roundsToCheck({ rounds, roundCount: 4 }, '2026-12-05')).toEqual([3, 2, 1])
		expect(roundsToCheck({ rounds, roundCount: 4 }, '2026-12-31')).toEqual([4, 3, 2, 1])
		// Aún sin empezar: ninguna.
		expect(roundsToCheck({ rounds, roundCount: 4 }, '2026-11-27')).toEqual([])
	})

	it('sin fechas, desde la última', () => {
		expect(roundsToCheck({ rounds: cal(null, null, null), roundCount: 3 }, '2026-12-05')).toEqual([3, 2, 1])
		expect(roundsToCheck({ rounds: [], roundCount: 2 }, '2026-12-05')).toEqual([2, 1])
		expect(roundsToCheck({ rounds: [], roundCount: null }, '2026-12-05')).toEqual([])
	})

	describe('fetchPlayedRound', () => {
		let requested: string[] = []
		const mock = (rounds: Record<number, string | number>) => {
			requested = []
			vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
				const url = new Request(input, init).url
				requested.push(new URL(url).pathname)
				const n = Number(/\/rounds\/(\d+)\/$/.exec(url)?.[1])
				const body = rounds[n]
				if (typeof body === 'number') return new Response('', { status: body })
				return body === undefined ? new Response('', { status: 404 }) : new Response(body)
			})
		}
		const round = (n: number, result: string) => JSON.stringify({ number: n, pairings: [pairing(1, 1, 2, result)] })

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['setTimeout'] })
		})

		afterEach(() => {
			vi.restoreAllMocks()
			vi.useRealTimers()
		})

		it('la primera con resultado, una petición cada vez', async () => {
			mock({ 3: round(3, '   '), 2: round(2, '1-0'), 1: round(1, '0-1') })
			const played = fetchPlayedRound('open-inventado', [3, 2, 1])
			await vi.runAllTimersAsync()
			expect(await played).toBe(2)
			expect(requested).toEqual(['/api/3/vega/open-inventado/rounds/3/', '/api/3/vega/open-inventado/rounds/2/'])
		})

		it('una ronda que la API no tiene cuenta como no jugada; ninguna jugada, null', async () => {
			mock({ 1: round(1, '   ') })
			const played = fetchPlayedRound('open-inventado', [2, 1])
			await vi.runAllTimersAsync()
			expect(await played).toBeNull()
		})

		it('otro error falla', async () => {
			mock({ 2: 500 })
			await expect(fetchPlayedRound('open-inventado', [2, 1])).rejects.toThrow(/500/)
		})
	})
})

describe('el ensayo: comparaciones', () => {
	const t = (key: string, extra: Partial<ApiTournament> = {}): ApiTournament => ({
		key,
		type: key.startsWith('team/') ? 'team' : 'individual',
		name: key,
		startDate: '2026-11-01',
		endDate: '2026-11-02',
		city: 'Ninguna',
		timeControl: '90+30',
		lastUpdate: null,
		broadcasts: [],
		rounds: [],
		roundCount: null,
		related: [],
		...extra
	})
	const stored = (key: string, extra: object = {}) => ({
		key,
		name: key,
		city: 'Ninguna',
		startDate: '2026-11-01',
		endDate: '2026-11-02',
		timeControl: '90+30',
		related: null,
		gamesSource: null,
		gamesSourceUrl: null,
		linked: 0,
		...extra
	})
	const ctx = (excluded: string[] = []): RehearsalContext => ({
		excluded: new Set(excluded),
		today: '2026-12-04'
	})
	const BROADCAST = 'https://lichess.org/broadcast/x/abcdEFGH'

	it('cada campo distinto, los grupos que sólo ve la API y los que faltan', () => {
		const group = [
			{ key: 'a', label: 'A' },
			{ key: 'b', label: 'B' }
		]
		const result = compareList(
			[
				t('a', { related: group }),
				t('b', { city: null, broadcasts: [] }),
				t('nuevo'),
				t('futuro', { startDate: '2099-01-01' }),
				t('excluido'),
				t('viejo', { startDate: '2013-12-31' }),
				t('sub10', { name: 'Campeonato Sub 10 Inventado' }),
				// De menores sólo por el rótulo de su pestaña, como lo ve la ingesta.
				t('navidad', { related: [{ key: 'navidad', label: 'Sub 12' }, { key: 'otro', label: 'Absoluto' }] }),
				t('enlazada'),
				t('otra-url', { broadcasts: ['https://lichess.org/broadcast/y/zzzzZZZZ'] }),
				t('ronda', { broadcasts: ['https://lichess.org/broadcast/x/ronda-1/qqqqQQQQ'] }),
				// Ya visto en otra página de la lista: no cuenta dos veces.
				t('visto', { city: 'Otra' })
			],
			[
				stored('a'),
				stored('b', { gamesSource: 'lichess', gamesSourceUrl: BROADCAST }),
				stored('enlazada', { gamesSource: 'lichess', gamesSourceUrl: BROADCAST, linked: 1 }),
				stored('otra-url', { gamesSource: 'lichess', gamesSourceUrl: BROADCAST }),
				stored('ronda', { gamesSource: 'lichess', gamesSourceUrl: BROADCAST }),
				stored('visto')
			],
			ctx(['excluido']),
			new Set(['visto'])
		)
		expect(result.comparados).toBe(5)
		expect(result.faltan).toBe(1)
		expect(result.diferencias).toEqual({
			'grupo: sólo en la API': { n: 1, ejemplos: ['a'] },
			ciudad: { n: 1, ejemplos: ['b'] },
			'retransmisión: la API no trae ninguna': { n: 1, ejemplos: ['b'] },
			'falta en la ingesta': { n: 1, ejemplos: ['nuevo'] },
			'retransmisión: enlazada por la pasada de lichess': { n: 1, ejemplos: ['enlazada'] },
			'retransmisión: otra URL': { n: 1, ejemplos: ['otra-url'] }
		})
	})

	it('la misma retransmisión, por la URL, por el id o por el torneo en la URL', () => {
		expect(sameBroadcast(BROADCAST, `${BROADCAST}/?x=1`)).toBe(true)
		expect(sameBroadcast(BROADCAST, 'https://lichess.org/broadcast/otro-nombre/abcdEFGH')).toBe(true)
		expect(sameBroadcast(BROADCAST, 'https://lichess.org/broadcast/x/ronda-1/qqqqQQQQ')).toBe(true)
		expect(sameBroadcast(BROADCAST, 'https://lichess.org/broadcast/y/ronda-1/qqqqQQQQ')).toBe(false)
		expect(sameBroadcast(BROADCAST, 'https://lichess.org/broadcast/x/zzzzZZZZ')).toBe(false)
		// Los id de lichess distinguen mayúsculas.
		expect(sameBroadcast(BROADCAST, 'https://lichess.org/broadcast/x/abcdefgh')).toBe(false)
	})

	it('los grupos, por qué difieren', () => {
		const g = (...labels: string[]) => labels.map((label, i) => ({ key: `k${i}`, label }))
		expect(groupDiff(g('A', 'B'), g('A', 'B'))).toBeNull()
		expect(groupDiff(g('A', 'B'), null)).toBe('grupo: sólo en la ingesta')
		expect(groupDiff(g('A', 'B'), g('A', 'C'))).toBe('grupo: rótulos distintos')
		expect(groupDiff(g('A', 'B'), g('A', 'B', 'C'))).toBe('grupo: otros torneos')
	})

	it('la muestra: los que se leerían, con retransmisiones y equipos', () => {
		const list = [
			t('i1'),
			t('i2'),
			t('i3', { broadcasts: ['https://lichess.org/broadcast/x/abcdEFGH'] }),
			t('team/e1'),
			t('i4'),
			t('team/e2'),
			t('sub10', { name: 'Campeonato Sub 10 Inventado' }),
			t('navidad', { related: [{ key: 'navidad', label: 'Sub 12' }, { key: 'otro', label: 'Absoluto' }] }),
			t('descartado')
		]
		expect(pickSample(list, ctx(['descartado']), 3).map((s) => s.key)).toEqual(['i1', 'i3', 'team/e1'])
		expect(pickSample(list, ctx(['descartado']), 30).map((s) => s.key)).toEqual([
			'i1',
			'i2',
			'i3',
			'team/e1',
			'i4',
			'team/e2'
		])
	})

	it('el tamaño de la muestra, entre 1 y 100', () => {
		expect(sampleSize(undefined)).toBe(30)
		expect(sampleSize(5.7)).toBe(5)
		expect(sampleSize(0)).toBe(1)
		expect(sampleSize(1000)).toBe(100)
		expect(sampleSize('10')).toBe(10)
		expect(sampleSize('diez')).toBe(30)
	})
})

// El ensayo entero, con las páginas y la API de dos torneos inventados.
describe('INFO64_SYNC con api: ensayo', () => {
	const db = env.DB
	const A = 'open-inventado-a'
	const T = 'team/liga-inventada'
	const C = 'open-inventado-c'
	const PLAYERS: P[] = [
		{ rank: 1, title: 'FM', name: 'Irreal, Supuesto', fed: 'ESP', rating: 2210, fideId: 930001 },
		{ rank: 2, name: 'Inventado Pérez, Otro 2011', fed: 'ESP', rating: 1650, fideId: 930002 },
		{ rank: 3, name: 'Ficticia, Una', fed: 'FRA', rating: 1500 }
	]
	const STANDING = [
		{ pos: 1, rank: 1, pts: '1', bh: '1.5' },
		{ pos: 2, rank: 2, pts: '1', bh: '0.5' },
		{ pos: 3, rank: 3, pts: '0', bh: '1' }
	]
	const TEAMS = [
		{ rank: 1, pos: 2, name: 'Club Inventado A', rating: 1900, pts: '1', bh: '2', players: PLAYERS.slice(0, 2) },
		{ rank: 2, pos: 1, name: 'Club Inventado B', rating: 1500, pts: '3', bh: '1', players: PLAYERS.slice(2) }
	]
	const BROADCAST = 'https://lichess.org/broadcast/open-inventado/abcdEFGH'
	const GAMES = [
		'[Event "Open Inventado A"]',
		'[Round "1.1"]',
		'[White "Irreal, Supuesto"]',
		'[Black "Inventado Pérez, Otro 2011"]',
		'[Result "1-0"]',
		'',
		'1. e4 e5 2. Nf3 Nc6 1-0',
		''
	].join('\n')

	// Las páginas, con la forma que esperan los parsers de parse.ts.
	const td = (value: unknown, cls = '') => `<td${cls ? ` class="${cls}"` : ''}>${value ?? ''}</td>`
	const th = (...headers: string[]) => `<thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>`
	const cells = (p: P, rank = p.rank) =>
		td(rank, 'playerstartrank') +
		td(p.title, 'playertitle') +
		td(p.name, 'playername') +
		td(p.fed, 'playerfederation') +
		td(p.rating, 'playerfiderat') +
		td(p.fideId, 'playerfideratid')
	const tournamentHtml = (name: string, players: P[], broadcast = '') =>
		`<h1>${name}</h1><div id="dates">Ninguna Parte, from <span class="mommentdate">2026-11-28</span>` +
		' to <span class="mommentdate">2026-12-06</span></div>' +
		`<div class="rateofplay">90 min + 30 s</div><div id="extra-information">${broadcast}</div>` +
		`<table id="initial-ranking-table"><tbody>${players.map((p) => `<tr>${cells(p)}</tr>`).join('')}</tbody></table>`
	interface StandingHtml {
		pos: number
		rank: number
		name: string
		pts: string
		bh: string
		rating?: number
	}
	const standingsHtml = (key: string, round: number | null, rows: StandingHtml[], team: boolean) =>
		`<ul id="tournament-options-menu"><li><a href="/${key}/1">1</a></li><li><a href="/${key}/2">2</a></li></ul>` +
		`<div id="standings"><h2>${round ? `Standings after the round ${round}` : 'Standings'}</h2>` +
		'<table id="standings-table">' +
		th('Pos.', 'Ran.', 'Name', 'Pts.', 'BH', team ? 'Rating average' : 'FIDE') +
		'<tbody>' +
		rows
			.map(
				(r) =>
					'<tr>' +
					td(r.pos, 'playerstartrank') +
					td(r.rank, 'playerstartrank') +
					td(r.name, 'playername') +
					td(r.pts, 'playerstartrank') +
					td(r.bh, 'playertiebreak') +
					td(r.rating) +
					'</tr>'
			)
			.join('') +
		'</tbody></table></div>'
	const pairingRow = (...cells: unknown[]) => `<tr>${cells.map((c) => td(c)).join('')}</tr>`
	const roundHtml =
		'<div id="round"><h2>Pairings of round 2 - <span class="mommentdate short">2026-12-05</span> - 17:00</h2></div>' +
		'<table id="pairing-table">' +
		th('Brd.', 'White', 'Ran.', 'FIDE', 'Res.', 'Black', 'Ran.', 'FIDE') +
		'<tbody>' +
		pairingRow(1, 'FM Irreal, Supuesto', 1, 2210, '', 'Ficticia, Una', 3, 1500) +
		pairingRow(2, 'Inventado Pérez, Otro 2011', 2, 1650, '+', '', '', '') +
		'</tbody></table>'

	const calendar = [
		{ number: 1, date: '2026-11-28', time: '17:00' },
		{ number: 2, date: '2026-12-05', time: '17:00' }
	]
	const listRow = (key: string, name: string, extra: object = {}) => ({
		slug: key.replace(/^team\//, ''),
		name,
		city: 'Ninguna Parte',
		federation: 'ESP',
		startdate: '2026-11-28',
		enddate: '2026-12-06',
		chiefarbiter: 'Árbitro Secreto',
		last_update: '2026-12-03T20:00:00Z',
		tournament_status_text: 'Playing',
		team_tournament: key.startsWith('team/'),
		metadata: { url: null, livegames: null, fideid: null, rateofplay: '90 min + 30 s', calendar },
		groups: [],
		...extra
	})
	const apiStanding = (s: { pos: number; pts: string; bh: string }) => ({
		points: s.pts,
		finalranking: s.pos,
		tiebreaks: [{ order: 1, name: 'BH', value: s.bh }],
		points_per_round: {}
	})
	const apiPairing = (board: number, white: P, black: P | null, result: string) => ({
		white: apiPlayer(white),
		black: black && apiPlayer(black),
		board,
		result
	})

	let routes: Record<string, string | number> = {}
	let requests: Request[] = []
	let steps: string[] = []
	let sleeps: string[] = []
	// Peticiones y pausas, en su orden, y lo que guarda cada paso.
	let events: string[] = []
	let outputs: Record<string, string> = {}
	let closed = new Set<string>()
	// Las salidas ya guardadas, como al reanudar una instancia: esos pasos no se repiten.
	let cache: Record<string, string> = {}

	const reset = (playersJson?: (results: object[]) => object[]) => {
		const players = PLAYERS.map((p, i) => ({ ...apiPlayer(p), ...apiStanding(STANDING[i]) }))
		routes = {
			'/api/3/tournaments?limit=500&offset=0': JSON.stringify({
				count: 4,
				next: null,
				results: [
					listRow(A, 'Open Inventado A', {
						metadata: { url: null, livegames: BROADCAST, fideid: null, rateofplay: '90 min + 30 s', calendar }
					}),
					listRow(T, 'Liga Inventada'),
					listRow(C, 'Open Inventado C'),
					listRow('campeonato-sub-10-inventado', 'Campeonato Sub 10 Inventado')
				]
			}),
			[`/${A}`]: tournamentHtml('Open Inventado A', PLAYERS, `Directo: ${BROADCAST}`),
			[`/${A}/standings`]: standingsHtml(
				A,
				1,
				STANDING.map((s, i) => ({ ...s, name: PLAYERS[i].name, rating: PLAYERS[i].rating })),
				false
			),
			[`/${A}/games`]: `<textarea id="pgnText">${GAMES}</textarea>`,
			[`/${A}/2`]: roundHtml,
			[`/api/3/vega/${A}/players/?page_size=1000&page=1`]: JSON.stringify({
				count: 3,
				next: null,
				results: playersJson ? playersJson(players) : players
			}),
			[`/api/3/vega/${A}/games/`]: JSON.stringify({ slug: A, last_update: '2026-12-03T20:00:00Z', pgn_base64: base64(GAMES) }),
			// La ronda de la clasificación: hacia atrás desde la última con fecha de hoy o anterior.
			[`/api/3/vega/${A}/rounds/1/`]: JSON.stringify({
				...calendar[0],
				pairings: [apiPairing(1, PLAYERS[0], PLAYERS[1], '1-0')]
			}),
			[`/api/3/vega/${A}/rounds/2/`]: JSON.stringify({
				...calendar[1],
				pairings: [apiPairing(1, PLAYERS[0], PLAYERS[2], '   '), apiPairing(2, PLAYERS[1], null, '+  ')]
			}),
			[`/${T}`]: tournamentHtml('Liga Inventada', []),
			[`/${T}/listing`]: TEAMS.map(
				(team, i) =>
					`<table id="team-ranking-${i}"><caption>${team.name}</caption><tbody>` +
					team.players.map((p, b) => `<tr>${cells(p, b + 1)}</tr>`).join('') +
					'</tbody></table>'
			).join(''),
			[`/${T}/standings`]: standingsHtml(
				T,
				null,
				TEAMS.map((t) => ({ ...t, name: t.name })),
				true
			),
			[`/${T}/games`]: '<div class="well">There are no games.</div>',
			[`/api/3/orion/liga-inventada/teams/?page_size=1000&page=1`]: JSON.stringify({
				count: 2,
				next: null,
				results: TEAMS.map((team) => ({
					startrank: team.rank,
					name: team.name,
					origin: 'Club Secreto',
					email: 'secreto@ejemplo.org',
					captain: 'Capitán Secreto',
					rating: team.rating,
					...apiStanding(team),
					players: team.players.map((p, b) => apiPlayer(p, b + 1))
				}))
			}),
			[`/api/3/orion/liga-inventada/games/`]: JSON.stringify({ slug: 'liga-inventada', pgn_base64: '' })
		}
	}

	const step = {
		do: async (name: string, ...rest: unknown[]) => {
			steps.push(name)
			if (closed.has(name)) return false
			if (name in cache) return JSON.parse(cache[name])
			const output = JSON.stringify((await (rest.at(-1) as () => Promise<unknown>)()) ?? null)
			outputs[name] = output
			return JSON.parse(output)
		},
		sleep: async (name: string, duration: unknown) => {
			sleeps.push(name)
			events.push('pausa')
			if (typeof duration === 'number') vi.setSystemTime(Date.now() + duration)
		}
	} as unknown as WorkflowStep

	const envWith = (status: string) => ({
		DB: db,
		INFO64_SYNC: {
			get: async (id: string) => {
				if (!id.startsWith('info64-diario-')) throw new Error('instance.not_found')
				return { status: async () => ({ status }) }
			}
		}
	})
	const run = (params: Partial<Info64SyncParams> = {}, status = 'complete') =>
		(Object.assign(Object.create(Info64SyncWorkflow.prototype), { env: envWith(status) }) as Info64SyncWorkflow).run(
			{ payload: { from: '', to: '', api: 'ensayo', muestra: 2, ...params } } as WorkflowEvent<Info64SyncParams>,
			step
		) as Promise<ApiRehearsal>

	const snapshot = async () => {
		const tables = ['tournaments', 'participations', 'standings', 'games', 'pairings', 'sync_state', 'torneos_sensibles']
		return Promise.all(
			tables.map((t) =>
				db
					.prepare(`SELECT * FROM ${t}`)
					.all()
					.then((r) => r.results.map((row) => JSON.stringify(row)).sort())
			)
		)
	}

	beforeEach(async () => {
		await db.batch(['tournaments', 'sync_state', 'torneos_sensibles'].map((t) => db.prepare(`DELETE FROM ${t}`)))
		const store = (key: string, name: string) =>
			upsertTournament(db, {
				source: 'info64',
				key,
				type: key.startsWith('team/') ? 'team' : 'individual',
				name,
				city: 'Ninguna Parte',
				startDate: '2026-11-28',
				endDate: '2026-12-06',
				timeControl: '90 min + 30 s',
				url: `https://info64.org/${key}`,
				syncedAt: '2026-12-03T00:10:00.000Z',
				related: null
			})
		await store(A, 'Open Inventado A')
		await store(T, 'Liga Inventada (vieja)')
		reset()
		requests = []
		steps = []
		sleeps = []
		events = []
		outputs = {}
		closed = new Set()
		cache = {}
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const request = new Request(input, init)
			requests.push(request)
			events.push('petición')
			const url = new URL(request.url)
			const body = routes[url.pathname + url.search]
			if (typeof body === 'number') return new Response('', { status: body })
			return body === undefined ? new Response('no encontrado', { status: 404 }) : new Response(body)
		})
		// Tras la diaria y dentro de la franja: las 02:00 de Madrid.
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-04T01:00:00Z') })
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it('compara la lista con lo guardado y la muestra con las páginas, sin escribir nada', async () => {
		const before = await snapshot()
		const report = await run()
		expect(await snapshot()).toEqual(before)

		expect(report.lista).toEqual({
			api: 4,
			guardados: 2,
			comparados: 2,
			faltan: 1,
			fallo: null,
			diferencias: {
				nombre: { n: 1, ejemplos: [T] },
				'falta en la ingesta': { n: 1, ejemplos: [C] }
			}
		})
		expect(report.muestra).toEqual({
			torneos: 2,
			leidos: 2,
			fallidos: [],
			omitidos: [],
			titulados: 2,
			homonimos: 2,
			conRetransmision: 1,
			conGrupo: 0,
			rondasComparadas: 1,
			emparejamientosComparados: 1,
			diferencias: {}
		})
		expect(report.parada).toBeNull()
		expectNoSecrets(report)
	})

	it('ni la salida ni lo que guarda cada paso llevan nombres ni FIDE ID de jugadores', async () => {
		const report = await run()
		const saved = [...Object.values(outputs), JSON.stringify(report)].join('\n')
		for (const p of PLAYERS) expect(saved).not.toContain(p.name)
		for (const p of PLAYERS) expect(saved).not.toContain(p.name.split(',')[0])
		// Los FIDE ID, en huella: nunca como número.
		expect(saved).toContain('"fideId":"')
		expect(saved).not.toMatch(/"fideId":\d/)
		expectNoSecrets(saved)
	})

	it('cada paso tiene su nombre, y al reanudar la instancia sale lo mismo sin pedir nada', async () => {
		const first = await run()
		expect(new Set(steps).size).toBe(steps.length)
		cache = { ...outputs }
		requests = []
		expect(await run()).toEqual(first)
		expect(requests).toHaveLength(0)
	})

	it('los participantes de la API, página a página, con su pausa', async () => {
		const players = JSON.parse(routes[`/api/3/vega/${A}/players/?page_size=1000&page=1`] as string).results
		routes[`/api/3/vega/${A}/players/?page_size=1000&page=1`] = JSON.stringify({
			count: 3,
			next: `https://info64.org/api/3/vega/${A}/players/?page=2&page_size=1000`,
			results: players.slice(1)
		})
		routes[`/api/3/vega/${A}/players/?page_size=1000&page=2`] = JSON.stringify({
			count: 3,
			next: null,
			results: players.slice(0, 1)
		})
		vi.useRealTimers()
		const started = Date.now()
		const { muestra } = await run()
		expect(Date.now() - started).toBeGreaterThanOrEqual(1000)
		expect(requests.some((r) => r.url.endsWith('&page=2'))).toBe(true)
		expect(muestra).toMatchObject({ leidos: 2, diferencias: {} })
	})

	it('pide como la ingesta: identificado, en JSON la API, y con una pausa tras cada petición', async () => {
		await run()
		expect(requests.every((r) => r.headers.get('User-Agent')?.startsWith('MapleChess/'))).toBe(true)
		const api = requests.filter((r) => new URL(r.url).pathname.startsWith('/api/'))
		expect(api.every((r) => r.headers.get('Accept') === 'application/json')).toBe(true)
		// La lista, 8 del individual y 6 del de equipos, cada una seguida de su pausa.
		expect(requests).toHaveLength(15)
		expect(events).toEqual(events.slice(0, 30).map((_, i) => (i % 2 === 0 ? 'petición' : 'pausa')))
		// Primero se asegura de que la diaria ha acabado.
		expect(steps.indexOf('diaria acabada ensayo 0')).toBeLessThan(steps.indexOf('ensayo lista 0'))
	})

	it('cuenta cada diferencia, con el torneo y el número inicial y sin nombres', async () => {
		reset((players) => players.map((p, i) => (i === 0 ? { ...p, fiderat: 2215, finalranking: 2 } : p)))
		const { muestra } = await run()
		expect(muestra.diferencias).toEqual({
			'participantes: rating': { n: 1, ejemplos: [`${A}#1`] },
			'clasificación: puesto': { n: 1, ejemplos: [`${A}#1`] },
			'clasificación: ELO': { n: 1, ejemplos: [`${A}#1`] }
		})
	})

	it('un torneo que falla no para los demás, y tras el fallo también hay pausa', async () => {
		routes[`/api/3/vega/${A}/games/`] = 500
		const { muestra } = await run()
		expect(muestra).toMatchObject({ fallidos: [A], leidos: 1, diferencias: {} })
		expect(steps.indexOf(`ensayo página ${T}`)).toBeGreaterThan(steps.indexOf(`ensayo api partidas ${A}`))
		expect(events.join(' ')).not.toContain('petición petición')
	})

	it('para tras 5 torneos fallidos seguidos', async () => {
		const keys = Array.from({ length: 7 }, (_, i) => `roto-${i}`)
		routes['/api/3/tournaments?limit=500&offset=0'] = JSON.stringify({
			count: 7,
			next: null,
			results: keys.map((key) => listRow(key, key))
		})
		const report = await run({ muestra: 7 })
		expect(report.muestra.fallidos).toEqual(keys.slice(0, 5))
		expect(report.parada).toBe('fallos')
	})

	it('la lista, página a página, sin contar dos veces el que sube de página', async () => {
		const rows = JSON.parse(routes['/api/3/tournaments?limit=500&offset=0'] as string).results
		routes['/api/3/tournaments?limit=500&offset=0'] = JSON.stringify({ count: 4, next: null, results: rows.slice(0, 2) })
		// La API da 2 por página y T vuelve a salir: ha cambiado mientras tanto.
		routes['/api/3/tournaments?limit=500&offset=2'] = JSON.stringify({ count: 4, next: null, results: [rows[1], rows[2]] })
		const { lista } = await run()
		expect(steps.filter((s) => s.startsWith('ensayo lista'))).toEqual(['ensayo lista 0', 'ensayo lista 2'])
		expect(lista).toMatchObject({ comparados: 2, faltan: 1, fallo: null })
		expect(lista.diferencias.nombre.n).toBe(1)
	})

	it('si falla la lista, lo dice y no hay muestra', async () => {
		routes['/api/3/tournaments?limit=500&offset=0'] = 500
		const report = await run()
		expect(report.lista.fallo).toMatch(/HTTP 500/)
		expect(report.lista.guardados).toBe(2)
		expect(report.muestra.torneos).toBe(0)
		expect(events).toEqual(['petición', 'pausa'])
	})

	it('una ronda que no existe no hace fallar el torneo', async () => {
		routes[`/${A}/2`] = 404
		routes[`/api/3/vega/${A}/rounds/2/`] = 404
		const { muestra } = await run()
		expect(muestra).toMatchObject({ leidos: 2, fallidos: [], emparejamientosComparados: 0, diferencias: {} })
	})

	it('uno de menores por su página no se lee más que la página', async () => {
		routes[`/${A}`] = tournamentHtml('Campeonato Sub 12 Inventado', PLAYERS)
		const { muestra } = await run()
		expect(muestra).toMatchObject({ omitidos: [A], leidos: 1, fallidos: [] })
		expect(requests.filter((r) => r.url.includes(A)).map((r) => new URL(r.url).pathname)).toEqual([`/${A}`])
		// Ni sus participantes quedan en el paso.
		expect(outputs[`ensayo página ${A}`]).toBe('null')
	})

	it('sin ver acabada la diaria no pide nada', async () => {
		await expect(run({}, 'running')).rejects.toThrow(/no se ve acabada/)
		expect(requests).toHaveLength(0)
	})

	it('fuera de la franja se para y lo dice', async () => {
		// La franja se cierra antes del segundo torneo.
		closed = new Set([`ensayo franja ${T}`])
		const report = await run()
		expect(report.parada).toBe('franja')
		expect(report.muestra.leidos).toBe(1)

		// Y antes de la lista: no pide nada.
		requests = []
		closed = new Set(['ensayo franja lista 0'])
		expect((await run()).parada).toBe('franja')
		expect(requests).toHaveLength(0)
	})
})

describe('rehearsalInstanceId', () => {
	it('un ensayo por noche: la de la madrugada en que pedirá', () => {
		expect(rehearsalInstanceId(new Date('2026-12-04T10:00:00Z'))).toBe('info64-ensayo-2026-12-05')
		expect(rehearsalInstanceId(new Date('2026-12-04T23:50:00Z'))).toBe('info64-ensayo-2026-12-05')
		expect(rehearsalInstanceId(new Date('2026-12-05T00:10:00Z'))).toBe('info64-ensayo-2026-12-05')
		expect(rehearsalInstanceId(new Date('2026-12-05T01:00:00Z'))).toBe('info64-ensayo-2026-12-05')
	})
})
