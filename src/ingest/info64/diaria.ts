// La diaria de info64 por su API (docs/decisiones.md#la-diaria-por-la-api): qué
// torneos lee cada noche, desde cuándo pide los cambiados y qué refresca la lista
// entera una vez por semana. Aquí, lo que se decide sin pedir nada; los pasos del
// Workflow, en sync.ts (syncDaily).
//
// Cada noche se piden los torneos cambiados desde la anterior
// (/search?last_update=): `last_update` cambia con cualquier cosa, también al
// publicar resultados o partidas. Los que fallan retienen el `desde` hasta
// DAILY_MAX_NIGHTS noches, para volver a salir en la búsqueda siguiente. Una vez
// por semana, la lista entera refresca lo guardado (nombre, ciudad, fechas, ritmo
// y grupo) y busca los que la ingesta leería y no están guardados.
import { addDays, validDate } from '../../lib/dates'
import type { RelatedTournament } from '../../lib/db/tournaments'
import { isListedMinors, isMinorsTournament } from '../menores'
import { isTestTournament } from '../pruebas'
import { isListedCopy } from '../repetidos'
import { loadSyncState, saveSyncState, type TournamentInput } from '../repo'
import { INFO64_URL, type ApiTournament } from './api'
import { ownLabel, relatedGroup } from './parse'

const SOURCE = 'info64'

/** El primer día de la carga inicial: lo anterior no se lee. */
export const DAILY_FROM = '2014-01-01'

/**
 * Noches que un torneo que falla retiene el `desde` de la búsqueda; luego sólo
 * se lee si vuelve a cambiar, o con keys.
 */
export const DAILY_MAX_NIGHTS = 3

/** La primera noche, sin `desde` guardado: lo cambiado en las últimas 26 horas, como una diaria. */
export const FIRST_NIGHT_HOURS = 26

/** Día de la semana (UTC, el de la diaria: 1, el lunes) en que se lee la lista entera. */
export const WEEKLY_DAY = 1

/**
 * Los no guardados que la lista semanal lee como mucho, los más recientes
 * primero. El ensayo del 5-dic-2026 no encontró ninguno: es una red, no una carga.
 */
export const MISSING_PER_WEEK = 100

/**
 * Minutos antes de la búsqueda hasta los que puede llegar el `desde` siguiente: lo
 * que cambia mientras se lee puede quedar fuera de la búsqueda (va por páginas), y
 * el reloj de info64 puede no ir con el nuestro.
 */
export const SEARCH_MARGIN_MINUTES = 10

/** Páginas de la búsqueda que se piden como mucho (de 10 en 10): con más, falla y `desde` se queda. */
export const SEARCH_MAX_PAGES = 300

/** sync_state: lo que la diaria recuerda de una noche a otra. */
export const DAILY_STATE_KEY = 'info64_api'

export interface DailyState {
	/** `last_update` (ISO 8601) desde el que se piden los cambiados; null antes de la primera noche. */
	desde: string | null
	/**
	 * Los que no se han podido leer la última noche: cuántas noches seguidas y su
	 * `last_update`, que retiene `desde` mientras no pasen de DAILY_MAX_NIGHTS.
	 */
	fallos: Record<string, { noches: number; lastUpdate: string | null }>
}

export async function loadDailyState(db: D1Database): Promise<DailyState> {
	const state = JSON.parse((await loadSyncState(db, DAILY_STATE_KEY)) ?? '{}') as Partial<DailyState>
	return { desde: state.desde ?? null, fallos: state.fallos ?? {} }
}

export async function saveDailyState(db: D1Database, state: DailyState): Promise<void> {
	await saveSyncState(db, DAILY_STATE_KEY, JSON.stringify(state))
}

/** Milisegundos de un `last_update`; null si no se entiende. */
function updateTime(value: string | null): number | null {
	const time = value === null ? NaN : Date.parse(value)
	return Number.isNaN(time) ? null : time
}

/** Al segundo y hacia abajo: la búsqueda incluye el propio instante, y releer uno de más no cuesta. */
function isoSeconds(time: number): string {
	return new Date(Math.floor(time / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

/** Desde cuándo se piden esta noche los cambiados. */
export function searchSince(state: DailyState, now: Date): string {
	return state.desde ?? isoSeconds(now.getTime() - FIRST_NIGHT_HOURS * 3_600_000)
}

/** ¿Toca esta noche la lista entera? */
export function isWeeklyNight(now: Date): boolean {
	return now.getUTCDay() === WEEKLY_DAY
}

/** Lo que ha pasado esta noche con los cambiados. */
export interface DailyNight {
	ok: string[]
	/** De menores por el nombre o el rótulo: no se guardan, y no hay que volver a pedirlos. */
	skipped: string[]
	/** Los que han fallado o no se han podido pedir (fuera de la franja, tras varios fallos seguidos). */
	failed: string[]
	/**
	 * Han fallado todos sin leer ninguno bien: es info64 o la API, no esos torneos.
	 * Esa noche no cuenta en las de cada uno.
	 */
	general: boolean
}

/**
 * El estado tras una noche en que la búsqueda ha ido bien: `desde` pasa al
 * `last_update` más reciente de lo encontrado (sin nada, se queda), pero no a
 * después de SEARCH_MARGIN_MINUTES antes de la búsqueda (`searchedAt`), salvo que
 * lo retenga uno que ha fallado esta noche. Sólo se recuerdan éstos: uno que ya
 * no sale en la búsqueda o que ya no se leería (excluido, de menores o de prueba,
 * aplazado) no retiene nada, y uno que vuelve a cambiar tras agotar sus noches empieza de cero.
 */
export function nextDailyState(
	state: DailyState,
	since: string,
	searchedAt: string,
	rows: ApiTournament[],
	night: DailyNight
): DailyState {
	const byKey = new Map(rows.map((t) => [t.key, t]))
	const fallos: DailyState['fallos'] = {}
	for (const key of night.failed) {
		const before = state.fallos[key]
		const lastUpdate = byKey.get(key)?.lastUpdate ?? before?.lastUpdate ?? null
		// Tras agotarlas, sólo empieza de cero si ha vuelto a cambiar: si sale
		// porque otro retiene `desde`, no lo retiene él también.
		const again = before && before.noches >= DAILY_MAX_NIGHTS && before.lastUpdate !== lastUpdate
		const noches = (again ? 0 : (before?.noches ?? 0)) + (night.general ? 0 : 1)
		fallos[key] = { noches, lastUpdate }
	}
	const times = rows.map((t) => updateTime(t.lastUpdate)).filter((t) => t !== null)
	const margin = Date.parse(searchedAt) - SEARCH_MARGIN_MINUTES * 60_000
	let desde = Math.min(times.length > 0 ? Math.max(...times) : (updateTime(since) ?? margin), margin)
	for (const fallo of Object.values(fallos)) {
		if (fallo.noches >= DAILY_MAX_NIGHTS) continue
		// Sin last_update que se entienda, el de esta noche: así vuelve a salir.
		desde = Math.min(desde, updateTime(fallo.lastUpdate) ?? updateTime(since) ?? desde)
	}
	return { desde: isoSeconds(desde), fallos }
}

/** Lo que decide qué torneos lee la diaria. */
export interface DailyContext {
	/** Los excluidos (torneos_sensibles) y los ya descartados por su página (sync_state `sin_calendario`). */
	excluded: Set<string>
	today: string
}

/**
 * Uno que la diaria puede leer: empezado desde DAILY_FROM, ni excluido ni de las
 * listas a mano, ni de prueba (pruebas.ts), ni de menores por su nombre o por el
 * rótulo de su pestaña.
 */
export function readableTournament(t: ApiTournament, { excluded, today }: DailyContext): boolean {
	const start = t.startDate
	if (!start || start < DAILY_FROM || start > today) return false
	if (excluded.has(t.key) || isListedMinors(SOURCE, t.key) || isListedCopy(t.key)) return false
	if (isTestTournament(t.name)) return false
	return !isMinorsTournament(t.name, start) && !isMinorsTournament(ownLabel(t.related, t.key), start)
}

/** Los cambiados que se leen esta noche: los que puede leer, una vez cada uno, en el orden de la búsqueda. */
export function selectChanged(rows: ApiTournament[], ctx: DailyContext): ApiTournament[] {
	const seen = new Set<string>()
	return rows.filter((t) => {
		if (seen.has(t.key)) return false
		seen.add(t.key)
		return readableTournament(t, ctx)
	})
}

/** Lo que la lista semanal compara de un torneo guardado. */
export interface StoredListing {
	key: string
	name: string
	city: string | null
	startDate: string | null
	endDate: string | null
	timeControl: string | null
	/** El grupo guardado, en JSON. */
	related: string | null
}

/**
 * Lo que la lista dice de un guardado, para upsertTournament, si algo cambia: el
 * nombre, la ciudad, las fechas, el ritmo o el grupo. Un dato que la lista no
 * trae (null, o un grupo que no se guardaría) no cuenta: upsertTournament
 * conserva lo guardado. Null si nada cambia.
 */
export function listingUpdate(t: ApiTournament, stored: StoredListing, syncedAt: string): TournamentInput | null {
	const group = relatedGroup(t.related, t.key)
	const savedGroup = stored.related ? (JSON.parse(stored.related) as RelatedTournament[]) : null
	const changed =
		t.name !== stored.name ||
		(t.city !== null && t.city !== stored.city) ||
		(t.startDate !== null && t.startDate !== validDate(stored.startDate)) ||
		(t.endDate !== null && t.endDate !== validDate(stored.endDate)) ||
		(t.timeControl !== null && t.timeControl !== stored.timeControl) ||
		(group !== null && JSON.stringify(group) !== JSON.stringify(savedGroup))
	return changed ? tournamentInput(t, syncedAt) : null
}

/** Lo que se guarda de un torneo de la API. */
export function tournamentInput(t: ApiTournament, syncedAt: string): TournamentInput {
	return {
		source: SOURCE,
		key: t.key,
		type: t.type,
		name: t.name,
		city: t.city,
		startDate: t.startDate,
		endDate: t.endDate,
		timeControl: t.timeControl,
		url: `${INFO64_URL}/${t.key}`,
		syncedAt,
		related: relatedGroup(t.related, t.key)
	}
}

/**
 * De una página de la lista, los que la diaria leería y no están guardados, sin
 * los ya leídos esta noche.
 */
export function missingTournaments(
	rows: ApiTournament[],
	stored: Set<string>,
	readTonight: Set<string>,
	ctx: DailyContext
): ApiTournament[] {
	return rows.filter((t) => !stored.has(t.key) && !readTonight.has(t.key) && readableTournament(t, ctx))
}

/** Los no guardados que se leen, los más recientes primero, hasta `limit`, una vez cada uno. */
export function selectMissing(rows: ApiTournament[], limit: number): ApiTournament[] {
	const byKey = new Map(rows.map((t) => [t.key, t]))
	return [...byKey.values()]
		.sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? '') || a.key.localeCompare(b.key))
		.slice(0, limit)
}

/** Un guardado cuyas partidas son de lichess, para releerlas sin pedir nada a info64. */
export interface OpenBroadcastTournament {
	id: number
	key: string
	name: string
	city: string | null
	startDate: string | null
	endDate: string | null
	timeControl: string | null
	/** La retransmisión de la que salen sus partidas. */
	gamesSourceUrl: string | null
	gamesCheckedAt: string | null
}

/**
 * Los que siguen abiertos (como selectPending: hasta `recheckDays` días tras su
 * fin) y no se han leído esta noche, ni están excluidos ni son de prueba o de
 * menores por su nombre (uno aún guardado, sin reprocesar, no se lee).
 */
export function selectOpenBroadcasts(
	tournaments: OpenBroadcastTournament[],
	readTonight: Set<string>,
	ctx: DailyContext,
	recheckDays: number
): OpenBroadcastTournament[] {
	return tournaments.filter((t) => {
		const listed = ctx.excluded.has(t.key) || isListedMinors(SOURCE, t.key) || isListedCopy(t.key)
		if (readTonight.has(t.key) || listed || isTestTournament(t.name)) return false
		if (isMinorsTournament(t.name, t.startDate)) return false
		const end = validDate(t.endDate)
		if (!t.gamesCheckedAt || !end) return true
		return t.gamesCheckedAt.slice(0, 10) < addDays(end, recheckDays)
	})
}
