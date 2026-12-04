// Ensayo de la API de info64 (`{"api":"ensayo"}`, docs/decisiones.md#api-de-info64):
// antes de pasar la ingesta a la API, compara lo que daría con lo guardado y con
// lo que dan hoy las páginas, sin escribir nada. Aquí, lo que se lee de cada lado
// y las comparaciones; los pasos del Workflow, en sync.ts (rehearseApi).
//
// Ni la salida ni lo que guarda cada paso llevan el nombre ni el FIDE ID de un
// jugador: pasan a una huella con la sal de la instancia (print). Y de un torneo
// de menores no queda más que la marca. La salida sólo lleva recuentos y, de
// ejemplo, claves de torneo y números iniciales.
import { eventHeaders, parseGames } from '../../lib/chess/pgn'
import type { RelatedTournament } from '../../lib/db/tournaments'
import { fetchText, HttpError } from '../http'
import { parseBroadcastUrl } from '../lichess/api'
import { isListedMinors, isMinorsTournament } from '../menores'
import { isListedCopy } from '../repetidos'
import {
	API_HEADERS,
	apiGamesUrl,
	apiParticipantsUrl,
	apiRoundsUrl,
	apiRoundUrl,
	INFO64_URL,
	lastPlayedRound,
	parseApiGames,
	parseApiPlayers,
	parseApiRound,
	parseApiRounds,
	parseApiTeams,
	type ApiTournament
} from './api'
import {
	ownLabel,
	PageFormatError,
	parseGamesPage,
	parseRoundPage,
	parseStandingsPage,
	parseTeamListing,
	parseTournamentPage,
	relatedGroup,
	type Pairing,
	type RoundPage,
	type StandingsPage,
	type TournamentPage,
	type TournamentPlayer
} from './parse'

const SOURCE = 'info64'

/** Torneos de la muestra si no se dice otra cosa, y el tope. */
export const REHEARSAL_SAMPLE = 30
export const REHEARSAL_MAX_SAMPLE = 100
/** Ejemplos que se guardan de cada diferencia. */
const EXAMPLES = 5

/** Cuántas veces sale una diferencia y unos ejemplos (clave del torneo y, si hace falta, «#número inicial»). */
export type Diffs = Record<string, { n: number; ejemplos: string[] }>

export interface ApiRehearsal {
	/** La lista entera de la API frente a lo guardado. */
	lista: {
		/** Torneos en la API. */
		api: number
		/** Torneos de info64 guardados. */
		guardados: number
		/** Los que están en los dos sitios. */
		comparados: number
		/** En la API, de los que la ingesta leería, y sin guardar. */
		faltan: number
		/** Si la lista no se pudo leer entera, por qué. */
		fallo: string | null
		diferencias: Diffs
	}
	/** Una muestra de los cambiados hace menos, leídos por la API y por las páginas. */
	muestra: {
		torneos: number
		leidos: number
		fallidos: string[]
		/** De menores por su página o por su rótulo: no se leen más que la página. */
		omitidos: string[]
		/** Lo que se ha visto de lo que podía fallar. */
		titulados: number
		homonimos: number
		conRetransmision: number
		conGrupo: number
		rondasComparadas: number
		emparejamientosComparados: number
		diferencias: Diffs
	}
	/** Por qué se paró antes de acabar: al salir de la franja o tras varios fallos seguidos. */
	parada: 'franja' | 'fallos' | null
}

export function emptyRehearsal(): ApiRehearsal {
	return {
		lista: { api: 0, guardados: 0, comparados: 0, faltan: 0, fallo: null, diferencias: {} },
		muestra: {
			torneos: 0,
			leidos: 0,
			fallidos: [],
			omitidos: [],
			titulados: 0,
			homonimos: 0,
			conRetransmision: 0,
			conGrupo: 0,
			rondasComparadas: 0,
			emparejamientosComparados: 0,
			diferencias: {}
		},
		parada: null
	}
}

/** Tamaño de la muestra pedido (número o texto con un número), dentro de sus límites. */
export function sampleSize(value: unknown): number {
	const n = typeof value === 'number' || typeof value === 'string' ? Math.trunc(Number(value)) : NaN
	return Number.isFinite(n) ? Math.min(Math.max(n, 1), REHEARSAL_MAX_SAMPLE) : REHEARSAL_SAMPLE
}

export function addDiff(diffs: Diffs, field: string, example: string): void {
	const entry = (diffs[field] ??= { n: 0, ejemplos: [] })
	entry.n++
	if (entry.ejemplos.length < EXAMPLES) entry.ejemplos.push(example)
}

export function mergeDiffs(into: Diffs, from: Diffs): void {
	for (const [field, { n, ejemplos }] of Object.entries(from)) {
		const entry = (into[field] ??= { n: 0, ejemplos: [] })
		entry.n += n
		entry.ejemplos.push(...ejemplos.slice(0, EXAMPLES - entry.ejemplos.length))
	}
}

/** Lo que decide qué torneos leería la ingesta. */
export interface RehearsalContext {
	/** Los excluidos (torneos_sensibles) y los ya descartados por su página (sin_calendario). */
	excluded: Set<string>
	today: string
	/** El primer día de la carga inicial (UNCALENDARED_FROM). */
	from: string
}

/**
 * Uno que la ingesta leería: empezado desde la carga inicial, ni excluido ni de
 * las listas a mano, ni de menores por su nombre o por el rótulo de su pestaña.
 */
function readable(t: ApiTournament, { excluded, today, from }: RehearsalContext): boolean {
	const start = t.startDate
	if (!start || start < from || start > today) return false
	if (excluded.has(t.key) || isListedMinors(SOURCE, t.key) || isListedCopy(t.key)) return false
	return !isMinorsTournament(t.name, start) && !isMinorsTournament(ownLabel(t.related, t.key), start)
}

/** Lo que se compara de un torneo guardado de info64. */
export interface StoredTournament {
	key: string
	name: string
	city: string | null
	startDate: string | null
	endDate: string | null
	timeControl: string | null
	related: string | null
	gamesSource: string | null
	gamesSourceUrl: string | null
	/** 1 si la retransmisión de sus partidas la enlazó la pasada de lichess, no info64. */
	linked: number
}

/** Los guardados de info64 con esas claves. */
export async function loadStoredTournaments(db: D1Database, keys: string[]): Promise<StoredTournament[]> {
	if (keys.length === 0) return []
	const { results } = await db
		.prepare(
			`SELECT t.source_key AS key, t.name, t.city, t.start_date AS startDate, t.end_date AS endDate,
				t.time_control AS timeControl, t.related, t.games_source AS gamesSource, t.games_source_url AS gamesSourceUrl,
				CASE WHEN t.games_source = 'lichess' THEN EXISTS (
					SELECT 1 FROM lichess_tours AS l
					WHERE l.tournament_id = t.id AND l.status = 'enlazado' AND l.url = t.games_source_url
				) ELSE 0 END AS linked
			FROM json_each(?1) AS k CROSS JOIN tournaments AS t ON t.source = ?2 AND t.source_key = k.value`
		)
		.bind(JSON.stringify(keys), SOURCE)
		.all<StoredTournament>()
	return results
}

export async function countStoredTournaments(db: D1Database): Promise<number> {
	const query = db.prepare('SELECT count(*) AS n FROM tournaments WHERE source = ?1').bind(SOURCE)
	return (await query.first<number>('n')) ?? 0
}

/** Compara dos grupos guardables (relatedGroup): null si son iguales. */
export function groupDiff(stored: RelatedTournament[] | null, api: RelatedTournament[] | null): string | null {
	if (JSON.stringify(stored) === JSON.stringify(api)) return null
	if (!stored) return 'grupo: sólo en la API'
	if (!api) return 'grupo: sólo en la ingesta'
	const keys = (g: RelatedTournament[]) => g.map((r) => r.key).join()
	return keys(stored) === keys(api) ? 'grupo: rótulos distintos' : 'grupo: otros torneos'
}

/**
 * ¿Es la misma retransmisión? Por la URL, por su id si las dos son del mismo
 * tipo o, si una es del torneo y otra de una ronda, por el nombre del torneo en
 * la URL (/broadcast/{torneo}/…): saber de qué torneo es una ronda pide a lichess.
 */
export function sameBroadcast(a: string, b: string): boolean {
	// Sin pasar a minúsculas: los id de lichess las distinguen.
	const norm = (url: string) => url.replace(/[?#].*$/, '').replace(/\/+$/, '')
	if (norm(a) === norm(b)) return true
	const [ra, rb] = [parseBroadcastUrl(a), parseBroadcastUrl(b)]
	if (!ra || !rb) return false
	if (ra.kind === rb.kind) return ra.id === rb.id
	const slug = (url: string) => new URL(url).pathname.split('/').filter(Boolean)[1]
	return slug(a) === slug(b)
}

/**
 * Una página de la lista frente a lo guardado: los campos del torneo, el grupo y,
 * si sus partidas son de lichess, si la API trae esa retransmisión. Los de
 * `seen` ya salieron en una página anterior: la lista va por last_update y, si
 * uno cambia durante el ensayo, sube a la cabeza y los de detrás bajan un
 * puesto, así que el último de una página sale también en la siguiente. (El que
 * sube no se vuelve a leer: para el ensayo no importa.)
 */
export function compareList(
	tournaments: ApiTournament[],
	stored: StoredTournament[],
	ctx: RehearsalContext,
	seen: Set<string>
): { comparados: number; faltan: number; diferencias: Diffs } {
	const byKey = new Map(stored.map((s) => [s.key, s]))
	const diffs: Diffs = {}
	let comparados = 0
	let faltan = 0
	for (const t of tournaments) {
		if (seen.has(t.key)) continue
		const s = byKey.get(t.key)
		if (!s) {
			if (readable(t, ctx)) {
				faltan++
				addDiff(diffs, 'falta en la ingesta', t.key)
			}
			continue
		}
		comparados++
		const fields: [string, unknown, unknown][] = [
			['nombre', t.name, s.name],
			['ciudad', t.city, s.city],
			['inicio', t.startDate, s.startDate],
			['fin', t.endDate, s.endDate],
			['ritmo', t.timeControl, s.timeControl]
		]
		for (const [field, api, saved] of fields) if ((api ?? null) !== (saved ?? null)) addDiff(diffs, field, t.key)
		const saved = s.related ? (JSON.parse(s.related) as RelatedTournament[]) : null
		const group = groupDiff(saved, relatedGroup(t.related, t.key))
		if (group) addDiff(diffs, group, t.key)
		const url = s.gamesSource === 'lichess' ? s.gamesSourceUrl : null
		if (url && !t.broadcasts.some((b) => sameBroadcast(b, url))) {
			// La que enlazó la pasada de lichess no la cita info64: no es algo que falte en la API.
			const kind = s.linked
				? 'enlazada por la pasada de lichess'
				: t.broadcasts.length === 0
					? 'la API no trae ninguna'
					: 'otra URL'
			addDiff(diffs, `retransmisión: ${kind}`, t.key)
		}
	}
	return { comparados, faltan, diferencias: diffs }
}

/**
 * La muestra: de la primera página de la lista (la de los cambiados hace menos),
 * los que la ingesta leería, en su orden, hasta `size`: primero hasta un quinto
 * con retransmisión, luego hasta un tercio por equipos y luego individuales; si
 * no hay bastantes, más por equipos.
 */
export function pickSample(tournaments: ApiTournament[], ctx: RehearsalContext, size: number): ApiTournament[] {
	const candidates = tournaments.filter((t) => readable(t, ctx))
	const chosen = new Set<string>()
	const take = (list: ApiTournament[], limit: number) => {
		for (const t of list) {
			if (chosen.size >= size || limit <= 0) return
			if (chosen.has(t.key)) continue
			chosen.add(t.key)
			limit--
		}
	}
	const teams = candidates.filter((t) => t.type === 'team')
	take(
		candidates.filter((t) => t.broadcasts.length > 0),
		Math.ceil(size / 5)
	)
	take(teams, Math.ceil(size / 3) - [...chosen].filter((k) => k.startsWith('team/')).length)
	take(
		candidates.filter((t) => t.type === 'individual'),
		size
	)
	take(teams, size)
	return candidates.filter((t) => chosen.has(t.key))
}

/** Huella con la sal de la instancia: deja comparar sin guardar el dato. */
async function print(value: string, salt: string): Promise<string> {
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}\u0000${value}`))
	return [...new Uint8Array(hash).slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Un jugador, con el nombre y el FIDE ID en huella. */
export interface PlayerPrint {
	startRank: number
	team: string | null
	title: string | null
	fed: string | null
	rating: number | null
	name: string
	fideId: string | null
	/** Lleva el año de los homónimos («…, Nombre 2011»). */
	homonym: boolean
}

async function printPlayers(players: TournamentPlayer[], salt: string): Promise<PlayerPrint[]> {
	return Promise.all(
		players.map(async (p) => ({
			...p,
			name: await print(p.name, salt),
			fideId: p.fideId === null ? null : await print(String(p.fideId), salt),
			homonym: /\s\d{4}$/.test(p.name)
		}))
	)
}

/**
 * La clasificación sin nombres de jugadores: en los individuales no se guarda
 * (sale de los participantes); en los de equipos, el del club se queda.
 */
function withoutPlayerNames(standings: StandingsPage, team: boolean): StandingsPage {
	return team ? standings : { ...standings, rows: standings.rows.map((r) => ({ ...r, name: '' })) }
}

async function printRound(round: RoundPage, salt: string): Promise<RoundPage> {
	const side = async (p: Pairing['white']) => ({ ...p, name: await print(p.name, salt) })
	const pairings = await Promise.all(
		round.pairings.map(async (p) => ({ board: p.board, white: await side(p.white), black: await side(p.black) }))
	)
	return { ...round, pairings }
}

/**
 * El PGN, resumido: cabeceras [Event que empiezan línea, partidas que se leen,
 * caracteres que no eran UTF-8 y una huella del texto.
 */
export interface GamesDigest {
	headers: number
	games: number
	invalid: number
	sha: string | null
}

export async function gamesDigest(pgn: string | null): Promise<GamesDigest> {
	if (!pgn) return { headers: 0, games: 0, invalid: 0, sha: null }
	const text = pgn.replace(/\r\n?/g, '\n').trim()
	const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
	const sha = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
	return { headers: eventHeaders(pgn), games: parseGames(pgn).length, invalid: text.split('�').length - 1, sha }
}

/** Una página de info64 que puede no existir: null con un 404. */
async function fetchOptional(url: string, init?: RequestInit): Promise<string | null> {
	try {
		return await fetchText(url, init)
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return null
		throw error
	}
}

// Lo que se lee de cada lado, una petición cada vez (salvo las páginas de más de
// /players o /rounds, tras una pausa): sync.ts pone cada una en su paso y hace la pausa.

/**
 * La página del torneo: sus datos y su ranking inicial, aparte y en huella. Null
 * si es de menores por el nombre o el rótulo de su página (`start`, la fecha si
 * la página no la da): como la ingesta (syncTournament), no se guarda nada suyo.
 */
export async function readTournamentPage(
	key: string,
	salt: string,
	start: string | null
): Promise<{ tournament: Omit<TournamentPage, 'players'>; players: PlayerPrint[] } | null> {
	const { players, ...tournament } = await parseTournamentPage(await fetchText(`${INFO64_URL}/${key}`))
	const startDate = tournament.startDate ?? start
	const label = ownLabel(tournament.related, key)
	if (isMinorsTournament(tournament.name, startDate) || isMinorsTournament(label, startDate)) return null
	return { tournament, players: await printPlayers(players, salt) }
}

export async function readTeamListing(key: string, salt: string): Promise<PlayerPrint[]> {
	const html = await fetchOptional(`${INFO64_URL}/${key}/listing`)
	return printPlayers(html === null ? [] : await parseTeamListing(html), salt)
}

/** La clasificación de la página; null sin ella o sin la tabla. */
export async function readStandingsPage(key: string): Promise<StandingsPage | null> {
	const html = await fetchOptional(`${INFO64_URL}/${key}/standings`)
	const page = html === null ? null : await parseStandingsPage(html)
	return page && withoutPlayerNames(page, key.startsWith('team/'))
}

export async function readGamesPage(key: string): Promise<GamesDigest> {
	return gamesDigest(await parseGamesPage(await fetchText(`${INFO64_URL}/${key}/games`)))
}

/** Una ronda de la página; null sin ella o si no tiene la forma esperada (sin emparejar, no trae la tabla). */
export async function readRoundPage(key: string, round: number, salt: string): Promise<RoundPage | null> {
	const html = await fetchOptional(`${INFO64_URL}/${key}/${round}`)
	const page = html === null ? null : await parseRoundPage(html)
	return page && printRound(page, salt)
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 1000))

/**
 * Páginas de /players, /teams o /rounds que se piden como mucho: con
 * API_PAGE_SIZE casi siempre basta una. Si la API no hiciera caso de `page`,
 * sin tope se pedirían hasta que venciera el paso.
 */
const MAX_PAGES = 20

function pageLimit(page: number, what: string): void {
	if (page > MAX_PAGES) throw new PageFormatError(`info64: ${what} de la API no acaba en ${MAX_PAGES} páginas`)
}

/** Jugadores o equipos y la clasificación, página a página. */
export async function readApiParticipants(
	key: string,
	salt: string
): Promise<{ players: PlayerPrint[]; standings: StandingsPage }> {
	const team = key.startsWith('team/')
	const parse = team ? parseApiTeams : parseApiPlayers
	const players: TournamentPlayer[] = []
	const standings: StandingsPage = { round: null, rounds: null, tiebreaks: [], rows: [] }
	for (let page = 1; ; page++) {
		pageLimit(page, 'la lista de participantes')
		if (page > 1) await pause()
		const part = parse(await fetchText(apiParticipantsUrl(key, page), API_HEADERS))
		players.push(...part.players)
		standings.rows.push(...part.standings.rows)
		if (standings.tiebreaks.length === 0) standings.tiebreaks = part.standings.tiebreaks
		if (!part.next) break
	}
	// Cada página viene ordenada por su cuenta.
	standings.rows.sort((a, b) => a.pos - b.pos)
	return { players: await printPlayers(players, salt), standings: withoutPlayerNames(standings, team) }
}

export async function readApiGames(key: string): Promise<GamesDigest> {
	return gamesDigest(parseApiGames(await fetchText(apiGamesUrl(key), API_HEADERS)))
}

/** Tras qué ronda va la clasificación según las rondas de la API, página a página. */
export async function readApiPlayedRound(key: string): Promise<number | null> {
	const rounds: { round: number; played: boolean }[] = []
	for (let page = 1; ; page++) {
		pageLimit(page, 'la lista de rondas')
		if (page > 1) await pause()
		const part = parseApiRounds(await fetchText(apiRoundsUrl(key, page), API_HEADERS))
		rounds.push(...part.rounds)
		if (!part.next) return lastPlayedRound(rounds)
	}
}

/** Una ronda de la API; null sin ella. */
export async function readApiRound(key: string, round: number, salt: string): Promise<RoundPage | null> {
	const json = await fetchOptional(apiRoundUrl(key, round), API_HEADERS)
	return json === null ? null : printRound(parseApiRound(json), salt)
}

/** La ronda cuyos emparejamientos se comparan: la primera de hoy en adelante; si no hay, la última. */
export function roundToCompare(t: ApiTournament, today: string): number | null {
	const next = t.rounds.find((r) => r.date !== null && r.date >= today)
	return next?.round ?? t.rounds.at(-1)?.round ?? null
}

/** Lo leído de un torneo de la muestra por las páginas. */
export interface PageSide {
	tournament: Omit<TournamentPage, 'players'>
	/** El ranking inicial o, en los de equipos, las plantillas. */
	players: PlayerPrint[]
	standings: StandingsPage | null
	games: GamesDigest
	/** La ronda comparada, en los individuales con calendario. */
	round: RoundPage | null
}

/** Lo leído del mismo torneo por la API. */
export interface ApiSide {
	tournament: ApiTournament
	players: PlayerPrint[]
	standings: StandingsPage
	games: GamesDigest
	/** Tras qué ronda va la clasificación, en los individuales. */
	played: number | null
	round: RoundPage | null
}

const playerKey = (p: PlayerPrint) => `${p.team ?? ''}#${p.startRank}`

/**
 * Un torneo de la muestra: la página frente a la API, campo a campo. Suma a
 * `muestra` las diferencias y lo que se ha visto.
 */
export function compareSample(key: string, page: PageSide, api: ApiSide, muestra: ApiRehearsal['muestra']): void {
	const diffs = muestra.diferencias
	const t = api.tournament
	const at = (detail?: string | number) => (detail === undefined ? key : `${key}#${detail}`)
	// En los de equipos, el tablero con su equipo.
	const who = (p: PlayerPrint) => (p.team ? `${p.team}/${p.startRank}` : p.startRank)

	const fields: [string, unknown, unknown][] = [
		['torneo: nombre', page.tournament.name, t.name],
		['torneo: ciudad', page.tournament.city, t.city],
		['torneo: inicio', page.tournament.startDate, t.startDate],
		['torneo: fin', page.tournament.endDate, t.endDate],
		['torneo: ritmo', page.tournament.timeControl, t.timeControl]
	]
	for (const [field, a, b] of fields) if ((a ?? null) !== (b ?? null)) addDiff(diffs, field, at())
	const group = groupDiff(relatedGroup(page.tournament.related, key), relatedGroup(t.related, key))
	if (group) addDiff(diffs, group, at())
	if (t.related.length >= 2) muestra.conGrupo++

	const onPage = page.tournament.broadcasts
	if (onPage.length > 0 || t.broadcasts.length > 0) muestra.conRetransmision++
	const missing = (from: string[], other: string[]) => from.some((a) => !other.some((b) => sameBroadcast(a, b)))
	if (missing(onPage, t.broadcasts)) addDiff(diffs, 'retransmisión: sólo en la página', at())
	if (missing(t.broadcasts, onPage)) addDiff(diffs, 'retransmisión: sólo en la API', at())

	// Participantes, por el número inicial (en equipos, por el equipo y el tablero).
	const fromApi = new Map(api.players.map((p) => [playerKey(p), p]))
	for (const p of page.players) {
		if (p.title) muestra.titulados++
		if (p.homonym) muestra.homonimos++
		const q = fromApi.get(playerKey(p))
		fromApi.delete(playerKey(p))
		if (!q) {
			addDiff(diffs, 'participantes: falta en la API', at(who(p)))
			continue
		}
		for (const field of ['name', 'title', 'fed', 'rating', 'fideId'] as const) {
			if (p[field] !== q[field]) addDiff(diffs, `participantes: ${field}`, at(who(p)))
		}
	}
	for (const q of fromApi.values()) addDiff(diffs, 'participantes: sobra en la API', at(who(q)))

	compareStandings(page.standings, api, at, muestra)

	if (page.games.sha !== api.games.sha) addDiff(diffs, 'partidas: texto distinto', at())
	if (page.games.games !== api.games.games) addDiff(diffs, 'partidas: número distinto', at())
	if (page.games.headers !== api.games.headers) addDiff(diffs, 'partidas: cabeceras [Event distintas', at())
	if (api.games.invalid > page.games.invalid) addDiff(diffs, 'partidas: caracteres que no son UTF-8 en la API', at())

	if (page.round && api.round) comparePairings(page.round, api.round, at, muestra)
	// Sin emparejar, la página no tiene la tabla (null) y la API da la ronda vacía.
	else if ((page.round?.pairings.length ?? 0) + (api.round?.pairings.length ?? 0) > 0) {
		addDiff(diffs, 'emparejamientos: sólo en un lado', at())
	}
}

function compareStandings(
	page: StandingsPage | null,
	api: ApiSide,
	at: (detail?: string | number) => string,
	muestra: ApiRehearsal['muestra']
): void {
	const diffs = muestra.diferencias
	const rows = api.standings
	const team = api.tournament.type === 'team'
	if (!page) {
		if (rows.rows.some((r) => r.points > 0)) addDiff(diffs, 'clasificación: sólo en la API', at())
		return
	}
	if (page.tiebreaks.join() !== rows.tiebreaks.join()) addDiff(diffs, 'clasificación: desempates', at())
	const byRank = new Map(rows.rows.map((r) => [r.startRank, r]))
	for (const row of page.rows) {
		const r = byRank.get(row.startRank)
		if (!r) {
			addDiff(diffs, 'clasificación: falta en la API', at(row.startRank))
			continue
		}
		if (row.pos !== r.pos) addDiff(diffs, 'clasificación: puesto', at(row.startRank))
		if (row.points !== r.points) addDiff(diffs, 'clasificación: puntos', at(row.startRank))
		if (row.rating !== r.rating) addDiff(diffs, 'clasificación: ELO', at(row.startRank))
		if (row.name !== r.name) addDiff(diffs, 'clasificación: nombre del equipo', at(row.startRank))
		if (row.tiebreaks.some((v, i) => v !== (r.tiebreaks[i] ?? null))) {
			addDiff(diffs, 'clasificación: valor de desempate', at(row.startRank))
		}
	}
	if (page.rows.length !== rows.rows.length) addDiff(diffs, 'clasificación: filas', at())
	// Tras qué ronda va: sólo lo dice la página de los individuales.
	if (!team && page.round !== null) {
		muestra.rondasComparadas++
		if (page.round !== api.played) addDiff(diffs, 'clasificación: ronda', at(`${page.round}/${api.played}`))
	}
	if (page.rounds !== null && page.rounds !== api.tournament.rounds.length) {
		addDiff(diffs, 'clasificación: rondas del torneo', at())
	}
}

function comparePairings(
	page: RoundPage,
	api: RoundPage,
	at: (detail?: string | number) => string,
	muestra: ApiRehearsal['muestra']
): void {
	const diffs = muestra.diferencias
	muestra.emparejamientosComparados++
	if (page.round !== api.round) addDiff(diffs, 'emparejamientos: ronda', at())
	if (page.startsAt !== null && page.startsAt !== api.startsAt) addDiff(diffs, 'emparejamientos: hora', at())
	if (page.pairings.length !== api.pairings.length) addDiff(diffs, 'emparejamientos: mesas', at())
	const byBoard = new Map(api.pairings.map((p) => [p.board, p]))
	for (const p of page.pairings) {
		const q = byBoard.get(p.board)
		if (!q) {
			addDiff(diffs, 'emparejamientos: falta la mesa en la API', at(p.board))
			continue
		}
		for (const side of ['white', 'black'] as const) {
			for (const field of ['startRank', 'name', 'rating'] as const) {
				if (p[side][field] !== q[side][field]) addDiff(diffs, `emparejamientos: ${field}`, at(p.board))
			}
		}
	}
}
