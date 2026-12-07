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
import { fetchText, HttpError } from '../http'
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

/** Un torneo de la lista de la API (/api/3/tournaments o /api/3/search) o de su detalle. */
export interface ApiTournament {
	/** Como en el calendario: "slug" o "team/slug". */
	key: string
	type: TournamentType
	name: string
	startDate: string | null
	endDate: string | null
	city: string | null
	timeControl: string | null
	/** Cuándo cambió por última vez, cualquier cosa (ISO 8601: la lista, en UTC); null si no lo da. */
	lastUpdate: string | null
	/** Retransmisiones de lichess de `metadata`: la de las partidas en vivo y la URL adicional. */
	broadcasts: string[]
	/** Rondas del calendario, en orden. */
	rounds: ApiRound[]
	/** Rondas del torneo: `numberofrounds` o, si no viene, la última del calendario; null sin ninguno. */
	roundCount: number | null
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
 * Un torneo de la lista o del detalle; null sin un slug válido. `team`, si se sabe
 * por la ruta (el detalle va por vega u orion); si no, por `team_tournament`.
 */
function apiTournament(row: Row, team = row.team_tournament === true): ApiTournament | null {
	const slug = row.slug
	if (typeof slug !== 'string' || !SLUG.test(slug)) return null
	const metadata = (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Row
	const rounds = calendar(metadata.calendar)
	return {
		key: team ? `team/${slug}` : slug,
		type: team ? 'team' : 'individual',
		name: text(row.name) || slug,
		startDate: validDate(typeof row.startdate === 'string' ? row.startdate : null),
		endDate: validDate(typeof row.enddate === 'string' ? row.enddate : null),
		city: textOrNull(row.city),
		// La lista ya sólo lo trae en metadata (vacío en casi todos los de equipos);
		// el detalle, según su esquema, también arriba.
		timeControl: textOrNull(row.rateofplay) ?? textOrNull(metadata.rateofplay),
		lastUpdate: typeof row.last_update === 'string' ? row.last_update : null,
		broadcasts: findLichessBroadcasts(`${text(metadata.livegames)} ${text(metadata.url)}`),
		rounds,
		roundCount: toInt(row.numberofrounds) ?? rounds.at(-1)?.round ?? null,
		related: groups(row.groups)
	}
}

/**
 * Una página de la lista de torneos (/tournaments, /search): el total, cuántas
 * filas trae (en /tournaments, la siguiente empieza donde acaba ésta), si hay
 * otra (`next`, en /search) y sus torneos. Una fila sin slug válido se salta;
 * una respuesta sin la forma de la API es un PageFormatError.
 */
export function parseApiTournaments(json: string): {
	count: number
	rows: number
	next: boolean
	tournaments: ApiTournament[]
} {
	const body = parseJson(json, 'la lista')
	if (!Number.isInteger(body.count)) throw new PageFormatError('info64: la lista de la API no trae count')
	const rows = results(body, 'la lista')
	const tournaments = rows.flatMap((row) => apiTournament(row) ?? [])
	return { count: body.count as number, rows: rows.length, next: Boolean(body.next), tournaments }
}

/**
 * El detalle de un torneo (/vega/{slug}/, /orion/{slug}/), con la forma de una
 * fila de la lista. Lo que no traiga queda vacío, y upsertTournament conserva lo
 * guardado. Un PageFormatError si no es el torneo pedido.
 */
export function parseApiTournament(json: string, key: string): ApiTournament {
	const team = key.startsWith('team/')
	const tournament = apiTournament(parseJson(json, 'el torneo'), team)
	if (tournament?.key !== key) throw new PageFormatError(`info64: el detalle de la API no es el de ${key}`)
	return tournament
}

/** Una página de la lista de torneos, ordenada por last_update, de la más reciente a la más antigua. */
export function apiTournamentsUrl(offset: number): string {
	return `${API_URL}/tournaments?limit=${API_PAGE}&offset=${offset}`
}

/**
 * Una página de los torneos cambiados en `since` o después (ISO 8601), de 10 en
 * 10 y en el orden de la lista.
 */
export function apiSearchUrl(since: string, page: number): string {
	return `${API_URL}/search?last_update=${encodeURIComponent(since)}&page=${page}`
}

/** El detalle de un torneo. */
export function apiTournamentUrl(key: string): string {
	return `${API_URL}/${apiBase(key)}/`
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

/**
 * Una ronda, con sus emparejamientos y resultados. (La lista /rounds/ sólo da el
 * número, la fecha y la hora de cada una: comprobado el 7-dic-2026.)
 */
export function apiRoundUrl(key: string, round: number): string {
	return `${API_URL}/${apiBase(key)}/rounds/${round}/`
}

/** Jugadores y clasificación de una página de /players o /teams. `next`, si hay otra página. */
export interface ApiParticipants {
	next: boolean
	players: TournamentPlayer[]
	/** Sin `round` ni `rounds`: la API no dice tras qué ronda va (ver roundsToCheck). */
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

/** Una ronda de la API: la de la página y si ya tiene algún resultado. */
export interface ApiRoundPage extends RoundPage {
	/**
	 * Algún resultado en una partida entre dos jugadores. Un descanso trae el
	 * suyo antes de jugarse, y sin resultado van tres espacios.
	 */
	played: boolean
}

/**
 * /rounds/{n}: los emparejamientos de una ronda (ninguno si aún no está
 * emparejada). Los descansos y los jugadores sin emparejar no tienen negras y
 * no cuentan, como en la página.
 */
export function parseApiRound(json: string): ApiRoundPage {
	const body = parseJson(json, 'la ronda')
	const round = toInt(body.number)
	if (!round || !Array.isArray(body.pairings)) {
		throw new PageFormatError('info64: la ronda de la API no trae number y pairings')
	}
	let played = false
	const pairings = (body.pairings as Row[]).flatMap((p): Pairing[] => {
		const board = toInt(p?.board)
		const white = pairedPlayer(p?.white)
		const black = pairedPlayer(p?.black)
		if (black && typeof p.result === 'string' && p.result.trim() !== '') played = true
		return board && white && black ? [{ board, white, black }] : []
	})
	return { round, startsAt: apiStartsAt(body.date, body.time), pairings, played }
}

/**
 * Las rondas que se miran, en orden, para saber tras cuál va la clasificación
 * (fetchPlayedRound): hacia atrás desde la última con fecha de hoy o anterior y,
 * si ninguna tiene fecha, desde la última. Ninguna si aún no ha empezado. La API
 * no lo dice, y `points_per_round` no sirve: suma por adelantado los descansos
 * pedidos (el 4-dic-2026 daba 9 y 8 donde la página decía 7). La regla acertó en
 * 12 torneos de 12 el 7-dic-2026, con 1,8 peticiones de media.
 */
export function roundsToCheck(t: Pick<ApiTournament, 'rounds' | 'roundCount'>, today: string): number[] {
	const dated = t.rounds.filter((r) => r.date !== null)
	const last =
		dated.length > 0
			? Math.max(0, ...dated.filter((r) => (r.date as string) <= today).map((r) => r.round))
			: (t.roundCount ?? 0)
	return Array.from({ length: last }, (_, i) => last - i)
}

/** Pausa entre dos peticiones de un mismo paso: info64 pide como mucho una por segundo. */
export const pause = () => new Promise((resolve) => setTimeout(resolve, 1000))

/**
 * Páginas de /players o /teams que se piden como mucho: con API_PAGE_SIZE casi
 * siempre basta una. Si la API no hiciera caso de `page`, sin tope se pedirían
 * hasta que venciera el paso.
 */
const MAX_PAGES = 20

/** Jugadores o equipos y la clasificación, página a página, con una pausa entre dos. */
export async function fetchApiParticipants(
	key: string
): Promise<{ players: TournamentPlayer[]; standings: StandingsPage }> {
	const parse = key.startsWith('team/') ? parseApiTeams : parseApiPlayers
	const players: TournamentPlayer[] = []
	const standings: StandingsPage = { round: null, rounds: null, tiebreaks: [], rows: [] }
	for (let page = 1; ; page++) {
		if (page > MAX_PAGES) {
			throw new PageFormatError(`info64: la lista de participantes de la API no acaba en ${MAX_PAGES} páginas`)
		}
		if (page > 1) await pause()
		const part = parse(await fetchText(apiParticipantsUrl(key, page), API_HEADERS))
		players.push(...part.players)
		standings.rows.push(...part.standings.rows)
		if (standings.tiebreaks.length === 0) standings.tiebreaks = part.standings.tiebreaks
		if (!part.next) break
	}
	// Cada página viene ordenada por su cuenta.
	standings.rows.sort((a, b) => a.pos - b.pos)
	return { players, standings }
}

/**
 * La primera de `rounds` (roundsToCheck) con algún resultado, una petición cada
 * vez y con una pausa entre dos; null si ninguna. Una ronda que la API no tiene
 * (404) cuenta como no jugada.
 */
export async function fetchPlayedRound(key: string, rounds: number[]): Promise<number | null> {
	for (const [i, round] of rounds.entries()) {
		if (i > 0) await pause()
		try {
			if (parseApiRound(await fetchText(apiRoundUrl(key, round), API_HEADERS)).played) return round
		} catch (error) {
			if (!(error instanceof HttpError && error.status === 404)) throw error
		}
	}
	return null
}

/**
 * El detalle de un torneo, para leerlo como uno de la lista: con keys, o uno que
 * juega pronto y aún no está guardado.
 */
export async function fetchApiTournament(key: string): Promise<ApiTournament> {
	return parseApiTournament(await fetchText(apiTournamentUrl(key), API_HEADERS), key)
}
