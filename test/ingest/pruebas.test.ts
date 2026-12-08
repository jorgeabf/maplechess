import { env, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Info64SyncWorkflow, type Info64SyncParams } from '../../src/ingest/info64/sync'
import { isTestTournament } from '../../src/ingest/pruebas'
import { replaceParticipations, upsertTournament } from '../../src/ingest/repo'
import { applyTestTournaments } from '../../src/ingest/reprocess'
import { apiRow, gamesJson, listJson, mockInfo64, playersJson } from './info64-falsa'

// Torneos de prueba de info64 (pruebas.ts): no se guardan. Datos inventados.
const db = env.DB

const count = async (sql: string, ...params: unknown[]) =>
	(await db
		.prepare(sql)
		.bind(...params)
		.first<{ n: number }>())!.n

const players = [1, 2].map((startRank) => ({
	startRank,
	team: null,
	title: null,
	name: `Prueba Inventada, Jugador ${startRank}`,
	fed: 'ESP',
	rating: 1500 + startRank,
	fideId: 930600 + startRank
}))

const store = (source: string, key: string, name: string, city = 'Ninguna Parte') =>
	upsertTournament(db, {
		source,
		key,
		type: 'individual',
		name,
		city,
		startDate: '2026-12-05',
		endDate: '2026-12-05',
		timeControl: null,
		url: `https://info64.org/${key}`,
		syncedAt: '2026-12-08T00:02:00.000Z',
		related: null
	})

beforeEach(async () => {
	await db.batch(
		['games', 'participations', 'standings', 'pairings', 'tournaments', 'site_totals', 'sync_state'].map((t) =>
			db.prepare(`DELETE FROM ${t}`)
		)
	)
})

describe('isTestTournament', () => {
	it('el nombre que pone Vega por defecto y «test», enteros', () => {
		for (const name of ['myTournament', 'MyTournament', 'myTournament_2', 'test', ' TEST ']) {
			expect(isTestTournament(name)).toBe(true)
		}
	})

	it('no un torneo que sólo lo lleva dentro, ni «prueba»', () => {
		for (const name of ['myTournament 2026', 'Open Test', 'Test de nivel', 'testing', 'Torneo de prueba', 'Prueba']) {
			expect(isTestTournament(name)).toBe(false)
		}
	})
})

describe('applyTestTournaments', () => {
	it('borra los de prueba de info64 con lo suyo, y nada más', async () => {
		const test = await store('info64', 'mytournament-1-1', 'myTournament', 'myTown')
		await replaceParticipations(db, test, players)
		// La ciudad por defecto no basta: la dejan también torneos de verdad.
		await store('info64', 'open-inventado', 'Open Inventado', 'myTown')
		await store('fca', 'archivo/test', 'test')
		expect(await applyTestTournaments(db)).toEqual({ deleted: 1 })
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(2)
		expect(await count('SELECT count(*) AS n FROM participations')).toBe(0)
		expect(await applyTestTournaments(db)).toEqual({ deleted: 0 })
	})
})

describe('la pasada de info64', () => {
	let steps: string[] = []
	const step = {
		do: async (name: string, ...rest: unknown[]) => {
			steps.push(name)
			return JSON.parse(JSON.stringify((await (rest.at(-1) as () => Promise<unknown>)()) ?? null))
		},
		sleep: async () => {}
	} as unknown as WorkflowStep
	const run = (payload: Info64SyncParams) =>
		(Object.assign(Object.create(Info64SyncWorkflow.prototype), { env }) as Info64SyncWorkflow).run(
			{ payload } as WorkflowEvent<Info64SyncParams>,
			step
		)
	let routes: Record<string, unknown> = {}
	let requested: string[] = []
	const event = (round: number, key: string, name: string, start: string) => ({
		id: `${key}-${round}`,
		title: `R.${round} - ${name} (myTown)`,
		url: `/${key}/`,
		start,
		className: ''
	})

	beforeEach(() => {
		routes = {
			'/api/3/search': listJson([
				apiRow({ key: 'mytournament-1-1', name: 'myTournament', city: 'myTown', start: '2026-12-05' }),
				apiRow({ key: 'open-inventado', name: 'Open Inventado', city: 'myTown', start: '2026-12-05' })
			]),
			'/api/3/vega/mytournament-1-1/': apiRow({ key: 'mytournament-1-1', name: 'myTournament', start: '2026-12-05' }),
			'/api/3/vega/open-inventado/players/': playersJson(players),
			'/api/3/vega/open-inventado/games/': gamesJson(''),
			'/events.json': []
		}
		;({ requested } = mockInfo64(routes))
		steps = []
		// A la 01:05 de Madrid: dentro de la franja.
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T00:05:00Z') })
	})

	afterEach(() => {
		vi.restoreAllMocks()
		vi.useRealTimers()
	})

	it('la diaria no lee ni guarda los de prueba: ni siquiera lo intenta', async () => {
		await run({ from: '', to: '', diaria: true })
		expect(steps).toContain('torneo open-inventado')
		expect(steps.some((name) => name.includes('mytournament'))).toBe(false)
		expect(requested.some((r) => r.includes('mytournament'))).toBe(false)
		const keys = await db.prepare('SELECT source_key AS key FROM tournaments').all<{ key: string }>()
		expect(keys.results.map((r) => r.key)).toEqual(['open-inventado'])
	})

	it('con keys, por su nombre en el detalle: no pide nada más ni lo guarda', async () => {
		await run({ from: '', to: '', keys: ['mytournament-1-1'] })
		expect(requested).toEqual(['/api/3/vega/mytournament-1-1/'])
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(0)
	})

	it('los emparejamientos no piden la ronda de uno de prueba', async () => {
		routes['/events.json'] = [event(2, 'mytournament-1-1', 'myTournament', '2026-12-09T17:00:00')]
		await run({ from: '', to: '', pairings: 'only' })
		expect(requested).toEqual([expect.stringMatching(/^\/events\.json\?/)])
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(0)
	})

	it('en las cargas por el calendario, tampoco si sólo lo dice su página', async () => {
		routes['/events.json'] = [event(1, 'mytournament-2', 'Open Inventado', '2026-12-05T17:00:00')]
		routes['/mytournament-2'] = '<h1>myTournament</h1>'
		await run({ from: '2026-12-01', to: '2026-12-08' })
		expect(requested).toContain('/mytournament-2')
		expect(requested).not.toContain('/mytournament-2/games')
		expect(await count('SELECT count(*) AS n FROM tournaments')).toBe(0)
	})

	it('las pasadas de sólo la clasificación no leen uno de prueba aún guardado', async () => {
		await store('info64', 'mytournament-3', 'myTournament', 'myTown')
		await run({ from: '2026-12-01', to: '2026-12-08', standings: 'only' })
		expect(requested).toEqual([])
	})
})
