// Una API de info64 de mentira para los tests de la diaria (info64/diaria.ts y
// syncDaily), con la forma que leen los parsers de api.ts y datos inventados.
import { vi } from 'vitest'
import type { TournamentPlayer } from '../../src/ingest/info64/parse'

export const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)))

export interface RowInput {
	key: string
	name: string
	start: string | null
	end?: string | null
	city?: string
	rateofplay?: string
	lastUpdate?: string
	livegames?: string | null
	calendar?: { number: number; date: string | null; time: string | null }[]
	groups?: { slug: string; name: string; order: number; tournament_type: 'vega' | 'orion' }[]
}

/** Un torneo de la lista, de la búsqueda o del detalle, con un árbitro que no debe leerse. */
export function apiRow(t: RowInput): object {
	return {
		slug: t.key.replace(/^team\//, ''),
		name: t.name,
		city: t.city ?? 'Ninguna Parte',
		federation: 'ESP',
		startdate: t.start,
		enddate: t.end === undefined ? t.start : t.end,
		chiefarbiter: 'Árbitro Secreto',
		last_update: t.lastUpdate ?? '2026-12-07T20:00:00Z',
		team_tournament: t.key.startsWith('team/'),
		metadata: {
			url: null,
			livegames: t.livegames ?? null,
			fideid: null,
			rateofplay: t.rateofplay ?? '',
			calendar: t.calendar ?? []
		},
		groups: t.groups ?? []
	}
}

/** Una página de la lista o de la búsqueda. */
export function listJson(rows: object[], count = rows.length, next: string | null = null): object {
	return { count, next, previous: null, results: rows }
}

/** Un jugador como lo da la API, con los campos que no deben leerse. */
export function apiPlayer(p: TournamentPlayer, extra: object = {}): object {
	return {
		startrank: p.startRank,
		title: p.title ?? '  ',
		name: p.name,
		federation: p.fed ?? '',
		fiderat: p.rating ?? 0,
		fideratid: p.fideId ? String(p.fideId) : '',
		birthdate: '2011-05-05',
		sex: 'F',
		origin: 'Club Secreto',
		info: 'S16',
		natrat1id: 'ID-NACIONAL-SECRETO',
		...extra
	}
}

/** /players: el ranking inicial y, si se dan puntos, la clasificación (por el orden de `points`). */
export function playersJson(players: TournamentPlayer[], points: number[] = []): object {
	const order = players
		.map((p, i) => ({ p, pts: points[i] ?? 0 }))
		.sort((a, b) => b.pts - a.pts || a.p.startRank - b.p.startRank)
	const results = players.map((p, i) =>
		apiPlayer(p, {
			points: (points[i] ?? 0).toFixed(1),
			finalranking: order.findIndex((o) => o.p === p) + 1,
			tiebreaks: [{ order: 1, name: 'BH', value: String(points[i] ?? 0) }]
		})
	)
	return { count: results.length, next: null, results }
}

/** /rounds/{n}/: los emparejamientos, con su resultado ('   ' sin jugar). */
export function roundJson(n: number, date: string | null, pairings: [TournamentPlayer, TournamentPlayer, string][]): object {
	return {
		number: n,
		date,
		time: '17:00',
		pairings: pairings.map(([white, black, result], i) => ({
			white: apiPlayer(white),
			black: apiPlayer(black),
			board: i + 1,
			result
		}))
	}
}

/** /games/: el PGN en base64; vacío sin partidas. */
export function gamesJson(pgn: string): object {
	return { slug: 'x', last_update: '2026-12-07T20:00:00Z', pgn_base64: pgn ? base64(pgn) : '' }
}

/**
 * fetch de mentira: a info64.org responde por la ruta con su consulta o, si no
 * está, sólo por la ruta (la búsqueda, por ejemplo); a otro servidor, por la URL
 * entera sin la consulta («https://lichess.org/api/…»). Un número es un estado
 * HTTP; un texto, el cuerpo tal cual; lo demás, en JSON; sin ruta, 404. Apunta
 * cada petición: a info64, la ruta y la consulta; a otro, la URL entera.
 */
export function mockInfo64(routes: Record<string, unknown>): { requested: string[]; requests: Request[] } {
	const requested: string[] = []
	const requests: Request[] = []
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input, init)
		const url = new URL(request.url)
		const info64 = url.host === 'info64.org'
		requests.push(request)
		requested.push(info64 ? url.pathname + url.search : url.href)
		const body = info64 ? (routes[url.pathname + url.search] ?? routes[url.pathname]) : routes[url.origin + url.pathname]
		if (body === undefined) return new Response('no encontrado', { status: 404 })
		if (typeof body === 'number') return new Response('', { status: body })
		return new Response(typeof body === 'string' ? body : JSON.stringify(body))
	})
	return { requested, requests }
}
