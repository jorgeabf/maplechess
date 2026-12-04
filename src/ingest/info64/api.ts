// Lectura de la API de info64 (/api/3/, docs/decisiones.md#api-de-info64).
//
// Da lo mismo que sus páginas (comprobado de madrugada del 28-nov al 4-dic-2026)
// con muchas menos peticiones. Sólo se leen los campos que se usan: de cada
// torneo, ni los árbitros ni el texto libre; de cada jugador, ni la fecha de
// nacimiento, ni el sexo, ni el club (origin), ni `info` ni el ID nacional, aunque
// vengan llenos; de los equipos, ni el correo ni el capitán. Lo que no se lee no
// puede guardarse ni registrarse.
import { plausibleFideId, plausibleRating } from '../../lib/chess/rating'
import { validDate } from '../../lib/dates'
import type { RelatedTournament } from '../../lib/db/tournaments'
import {
	clean,
	findLichessBroadcasts,
	PageFormatError,
	type Pairing,
	type PairedPlayer,
	type RoundPage,
	type StandingRow,
	type StandingsPage,
	type TournamentPlayer,
	type TournamentType
} from './parse'

export const INFO64_URL = 'https://info64.org'
const API_URL = `${INFO64_URL}/api/3`

/** La API también se pide en inglés y en JSON, no la vista navegable de Django. */
export const API_HEADERS: RequestInit = { headers: { Accept: 'application/json' } }

/**
 * Páginas de la lista de torneos que se piden como mucho: hay unas 31 de 500.
 * Llegar al tope sin acabarla (la API da menos por página o se dispara su total)
 * es un fallo, no una lista a medias.
 */
export const API_MAX_PAGES = 100

/** Torneos por página de la lista (/tournaments): unas 31 páginas. */
const API_PAGE = 500

/**
 * Jugadores o equipos por página de /players y /teams. Admiten page_size
 * (medido el 4-dic-2026: 277 jugadores en una, 213 KB); sin él, van de 10 en 10.
 */
export const API_PAGE_SIZE = 1000

/** Un torneo de la lista de la API (/api/3/tournaments o /api/3/search). */
export interface ApiTournament {
	/** Como en el calendario: "slug" o "team/slug". */
	key: string
	type: TournamentType
	name: string
	startDate: string | null
	endDate: string | null
	city: string | null
	timeControl: string | null
	/** Cuándo cambió por última vez, cualquier cosa (UTC, ISO 8601); null si no lo da. */
	lastUpdate: string | null
	/** Retransmisiones de lichess de `metadata`: la de las partidas en vivo y la URL adicional. */
	broadcasts: string[]
	/** Rondas del calendario, en orden. */
	rounds: ApiRound[]
	/** Los torneos del grupo, el propio incluido, en el orden del organizador; vacío sin grupo. */
	related: RelatedTournament[]
}

export interface ApiRound {
	round: number
	date: string | null
	/** Hora local de España, 'YYYY-MM-DD HH:MM'; null sin fecha o sin una hora que se entienda. */
	startsAt: string | null
}

type Row = Record<string, unknown>

/** Lanza si el texto no es JSON con la forma que se espera: reintentar no lo arregla. */
function parseJson(text: string, what: string): Row {
	try {
		const body = JSON.parse(text)
		if (body && typeof body === 'object' && !Array.isArray(body)) return body as Row
	} catch {
		// Cae al error de abajo.
	}
	throw new PageFormatError(`info64: ${what} de la API no es JSON`)
}

function results(body: Row, what: string): Row[] {
	if (!Array.isArray(body.results)) throw new PageFormatError(`info64: ${what} de la API no trae results`)
	return body.results.filter((r): r is Row => Boolean(r) && typeof r === 'object')
}

function text(value: unknown): string {
	return typeof value === 'string' ? clean(value) : ''
}

function textOrNull(value: unknown): string | null {
	return text(value) || null
}

/** Entero positivo de un número o un texto («2476»); null si no lo es. */
function toInt(value: unknown): number | null {
	const n = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseInt(value.trim(), 10) : NaN
	return Number.isSafeInteger(n) && n > 0 ? n : null
}

/** Cifra con decimales de un texto («6.5», «25.50») o un número; null si no lo es. */
function toNumber(value: unknown): number | null {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null
	if (typeof value !== 'string' || value.trim() === '') return null
	const n = Number(value.trim())
	return Number.isFinite(n) ? n : null
}

const SLUG = /^[-a-zA-Z0-9_]+$/

/**
 * La hora del calendario es texto libre del organizador («9:00», «1000»): se
 * entiende con dos cifras de minutos tras la hora, con o sin separador, y
 * quizá los segundos («16:30:00»).
 */
export function apiStartsAt(date: unknown, time: unknown): string | null {
	const day = validDate(typeof date === 'string' ? date : null)
	const match = typeof time === 'string' ? /^(\d{1,2})\D?(\d{2})(?::\d{2})?$/.exec(time.trim()) : null
	if (!day || !match) return null
	const [hours, minutes] = [Number(match[1]), Number(match[2])]
	if (hours > 23 || minutes > 59) return null
	return `${day} ${String(hours).padStart(2, '0')}:${match[2]}`
}

function calendar(value: unknown): ApiRound[] {
	if (!Array.isArray(value)) return []
	return value
		.flatMap((r: Row): ApiRound[] => {
			const round = toInt(r?.number)
			if (!round) return []
			const date = validDate(typeof r.date === 'string' ? r.date : null)
			return [{ round, date, startsAt: apiStartsAt(r.date, r.time) }]
		})
		.sort((a, b) => a.round - b.round)
}

/** Los torneos del grupo, sin repetir, con la clave como la de la ingesta («team/slug» los de equipos). */
function groups(value: unknown): RelatedTournament[] {
	if (!Array.isArray(value)) return []
	const items = value
		.filter((g: Row) => typeof g?.slug === 'string' && SLUG.test(g.slug))
		.sort((a: Row, b: Row) => (toNumber(a.order) ?? 0) - (toNumber(b.order) ?? 0))
	const byKey = new Map<string, RelatedTournament>()
	for (const g of items) {
		const key = g.tournament_type === 'orion' ? `team/${g.slug}` : String(g.slug)
		if (!byKey.has(key)) byKey.set(key, { key, label: text(g.name) })
	}
	return [...byKey.values()]
}

/**
 * Una página de la lista de torneos (/tournaments, /search): el total, cuántas
 * filas trae (la siguiente empieza donde acaba ésta) y sus torneos. Una fila sin
 * slug válido se salta; una respuesta sin la forma de la API es un PageFormatError.
 */
export function parseApiTournaments(json: string): { count: number; rows: number; tournaments: ApiTournament[] } {
	const body = parseJson(json, 'la lista')
	if (!Number.isInteger(body.count)) throw new PageFormatError('info64: la lista de la API no trae count')
	const rows = results(body, 'la lista')
	const tournaments = rows.flatMap((row): ApiTournament[] => {
		const slug = row.slug
		if (typeof slug !== 'string' || !SLUG.test(slug)) return []
		const team = row.team_tournament === true
		const metadata = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Row
		return [
			{
				key: team ? `team/${slug}` : slug,
				type: team ? 'team' : 'individual',
				name: text(row.name) || slug,
				startDate: validDate(typeof row.startdate === 'string' ? row.startdate : null),
				endDate: validDate(typeof row.enddate === 'string' ? row.enddate : null),
				city: textOrNull(row.city),
				// Arriba o en metadata: cada lista lo da en un sitio, y a veces sólo en uno.
				timeControl: textOrNull(row.rateofplay) ?? textOrNull(metadata.rateofplay),
				lastUpdate: typeof row.last_update === 'string' ? row.last_update : null,
				broadcasts: findLichessBroadcasts(`${text(metadata.livegames)} ${text(metadata.url)}`),
				rounds: calendar(metadata.calendar),
				related: groups(row.groups)
			}
		]
	})
	return { count: body.count as number, rows: rows.length, tournaments }
}

/** Una página de la lista de torneos, ordenada por last_update, de la más reciente a la más antigua. */
export function apiTournamentsUrl(offset: number): string {
	return `${API_URL}/tournaments?limit=${API_PAGE}&offset=${offset}`
}

/** «vega/slug» o «orion/slug»: individuales y por equipos van por rutas distintas. */
function apiBase(key: string): string {
	return key.startsWith('team/') ? `orion/${encodeURIComponent(key.slice(5))}` : `vega/${encodeURIComponent(key)}`
}

/** Jugadores (individuales) o equipos con su plantilla, con la clasificación: una página. */
export function apiParticipantsUrl(key: string, page = 1): string {
	const list = key.startsWith('team/') ? 'teams' : 'players'
	return `${API_URL}/${apiBase(key)}/${list}/?page_size=${API_PAGE_SIZE}&page=${page}`
}

/** El PGN de todas las partidas del torneo. */
export function apiGamesUrl(key: string): string {
	return `${API_URL}/${apiBase(key)}/games/`
}

/** Una ronda, con sus emparejamientos. */
export function apiRoundUrl(key: string, round: number): string {
	return `${API_URL}/${apiBase(key)}/rounds/${round}/`
}

/** Las rondas, con sus emparejamientos y resultados, de 10 en 10. */
export function apiRoundsUrl(key: string, page = 1): string {
	return `${API_URL}/${apiBase(key)}/rounds/?page=${page}`
}

/** Jugadores y clasificación de una página de /players o /teams. `next`, si hay otra página. */
export interface ApiParticipants {
	next: boolean
	players: TournamentPlayer[]
	/** Sin `round` ni `rounds`: la API no dice tras qué ronda va (ver lastPlayedRound). */
	standings: StandingsPage
}

/** Los campos de jugador que se guardan, como los de las páginas. */
function player(row: Row, startRank: number | null, team: string | null): TournamentPlayer | null {
	const name = text(row.name)
	if (!name || !startRank) return null
	return {
		startRank,
		team,
		title: text(row.title) || null,
		name,
		fed: text(row.federation) || null,
		rating: plausibleRating(toInt(row.fiderat)),
		fideId: plausibleFideId(toInt(row.fideratid))
	}
}

/** Códigos de los desempates en su orden y su valor en cada fila, por el código. */
function tiebreaks(row: Row): { code: string; value: number | null }[] {
	if (!Array.isArray(row.tiebreaks)) return []
	return row.tiebreaks
		.filter((t: Row) => typeof t?.name === 'string' && t.name.trim())
		.sort((a: Row, b: Row) => (toNumber(a.order) ?? 0) - (toNumber(b.order) ?? 0))
		.map((t: Row) => ({ code: clean(t.name as string), value: toNumber(t.value) }))
}

interface StandingInput {
	row: Row
	startRank: number | null
	name: string
	rating: number | null
}

function standingsOf(rows: StandingInput[]): StandingsPage {
	// De la primera fila que los traiga: un retirado puede venir sin ninguno.
	const first = rows.map(({ row }) => tiebreaks(row)).find((t) => t.length > 0) ?? []
	const codes = first.map((t) => t.code)
	const standings = rows.flatMap(({ row, startRank, name, rating }, i): StandingRow[] => {
		if (!name || !startRank) return []
		const values = new Map(tiebreaks(row).map((t) => [t.code, t.value]))
		return [
			{
				pos: toInt(row.finalranking) ?? i + 1,
				startRank,
				name,
				points: toNumber(row.points) ?? 0,
				tiebreaks: codes.map((code) => values.get(code) ?? null),
				rating
			}
		]
	})
	return { round: null, rounds: null, tiebreaks: codes, rows: standings.sort((a, b) => a.pos - b.pos) }
}

/**
 * Una página de /players (torneo individual): el ranking inicial y la
 * clasificación, que la API da en cada jugador (`finalranking`, `points`,
 * `tiebreaks`). Va al día a mitad de torneo.
 */
export function parseApiPlayers(json: string): ApiParticipants {
	const body = parseJson(json, 'la lista de jugadores')
	const rows = results(body, 'la lista de jugadores')
	const players = rows.flatMap((row) => player(row, toInt(row.startrank), null) ?? [])
	const standings = standingsOf(
		rows.map((row) => ({
			row,
			startRank: toInt(row.startrank),
			name: text(row.name),
			rating: plausibleRating(toInt(row.fiderat))
		}))
	)
	return { next: Boolean(body.next), players, standings }
}

/**
 * Una página de /teams (torneo por equipos): las plantillas, con el tablero de
 * cada jugador en su equipo como en /listing, y la clasificación de equipos con
 * su ELO medio.
 */
export function parseApiTeams(json: string): ApiParticipants {
	const body = parseJson(json, 'la lista de equipos')
	const rows = results(body, 'la lista de equipos')
	const players = rows.flatMap((team) => {
		const name = text(team.name) || null
		const roster = Array.isArray(team.players) ? (team.players as Row[]) : []
		return roster.flatMap((row) => player(row, toInt(row.boardnumber), name) ?? [])
	})
	const standings = standingsOf(
		rows.map((row) => ({
			row,
			startRank: toInt(row.startrank),
			name: text(row.name),
			rating: plausibleRating(toInt(row.rating))
		}))
	)
	return { next: Boolean(body.next), players, standings }
}

/**
 * /games: el PGN de todas las partidas, en base64; null si el torneo no tiene.
 * Es el mismo texto que el de la página de partidas.
 */
export function parseApiGames(json: string): string | null {
	const body = parseJson(json, 'el PGN')
	if (!('pgn_base64' in body)) throw new PageFormatError('info64: el PGN de la API no trae pgn_base64')
	const encoded = typeof body.pgn_base64 === 'string' ? body.pgn_base64.trim() : ''
	if (!encoded) return null
	let bytes: Uint8Array
	try {
		bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
	} catch {
		throw new PageFormatError('info64: el PGN de la API no es base64')
	}
	const pgn = new TextDecoder().decode(bytes)
	return pgn.trim() ? pgn : null
}

function pairedPlayer(value: unknown): PairedPlayer | null {
	if (!value || typeof value !== 'object') return null
	const row = value as Row
	const startRank = toInt(row.startrank)
	const name = text(row.name)
	return startRank && name ? { startRank, name, rating: plausibleRating(toInt(row.fiderat)) } : null
}

/**
 * /rounds/{n}: los emparejamientos de una ronda (ninguno si aún no está
 * emparejada). Los descansos y los jugadores sin emparejar no tienen negras y
 * no cuentan, como en la página.
 */
export function parseApiRound(json: string): RoundPage {
	const body = parseJson(json, 'la ronda')
	const round = toInt(body.number)
	if (!round || !Array.isArray(body.pairings)) {
		throw new PageFormatError('info64: la ronda de la API no trae number y pairings')
	}
	const pairings = (body.pairings as Row[]).flatMap((p): Pairing[] => {
		const board = toInt(p?.board)
		const white = pairedPlayer(p?.white)
		const black = pairedPlayer(p?.black)
		return board && white && black ? [{ board, white, black }] : []
	})
	return { round, startsAt: apiStartsAt(body.date, body.time), pairings }
}

/**
 * Una página de /rounds: cada ronda y si tiene algún resultado en una partida
 * con dos jugadores (un descanso trae el suyo antes de jugarse). `next`, si hay
 * otra página.
 */
export function parseApiRounds(json: string): { next: boolean; rounds: { round: number; played: boolean }[] } {
	const body = parseJson(json, 'la lista de rondas')
	const rounds = results(body, 'la lista de rondas').flatMap((r) => {
		const round = toInt(r.number)
		if (!round) return []
		const pairings = Array.isArray(r.pairings) ? (r.pairings as Row[]) : []
		const played = pairings.some(
			(p) => pairedPlayer(p?.black) !== null && typeof p.result === 'string' && p.result.trim() !== ''
		)
		return [{ round, played }]
	})
	return { next: Boolean(body.next), rounds }
}

/**
 * Tras qué ronda va la clasificación: la última con algún resultado. La API no
 * lo dice, y `points_per_round` no sirve: suma por adelantado los descansos
 * pedidos (el 4-dic-2026 daba 9 y 8 donde la página decía 7). Null sin ninguna.
 */
export function lastPlayedRound(rounds: { round: number; played: boolean }[]): number | null {
	const played = rounds.filter((r) => r.played).map((r) => r.round)
	return played.length > 0 ? Math.max(...played) : null
}
