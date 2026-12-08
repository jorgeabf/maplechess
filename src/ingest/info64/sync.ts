// Sincronización de info64 como Cloudflare Workflow.
//
// Un Workflow persiste el resultado de cada paso y reintenta sólo el que
// falla, así que una carga de horas sobrevive a errores puntuales de info64.
// Entre petición y petición hay una pausa (step.sleep) para no pasar de
// 1 petición/s: el servidor de info64 es modesto.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { eventHeaders, parseGames, type ParsedGame } from '../../lib/chess/pgn'
import { addDays, endOfMonth, isoDate, madridDateTime, validDate } from '../../lib/dates'
import { saveHealth, type HealthCounts } from '../../lib/salud'
import { refreshExampleStep } from '../ejemplo'
import { buildGameRows, type Participant } from '../games'
import { fetchText, HttpError } from '../http'
import {
	fetchBroadcastPgn,
	gamesOfTournament,
	LICHESS_PAUSE,
	LICHESS_STEP,
	parseBroadcastUrl,
	resolveTourId
} from '../lichess/api'
import {
	deletePastPairings,
	loadCheckedTournaments,
	loadDiscardedTournaments,
	loadExcluded,
	loadGamesBroadcast,
	loadLinkedBroadcasts,
	loadOpenBroadcastTournaments,
	loadParticipants,
	loadStandingsRound,
	loadStoredListings,
	loadTournamentIds,
	loadTournamentsStarting,
	loadTournamentContext,
	markGamesChecked,
	proposeSensitive,
	refreshTotals,
	replacePairings,
	replaceParticipations,
	replaceStandings,
	saveGames,
	saveGroup,
	saveGroupFailures,
	upsertTournament,
	type CheckedTournament,
	type GamesSource
} from '../repo'
import { isListedMinors, isMinorsTournament } from '../menores'
import { isTestTournament } from '../pruebas'
import { isListedCopy } from '../repetidos'
import { sensitiveName } from '../sensibles'
import {
	API_HEADERS,
	API_MAX_PAGES,
	apiGamesUrl,
	apiRoundUrl,
	apiSearchUrl,
	apiTournamentsUrl,
	fetchApiParticipants,
	fetchApiTournament,
	fetchPlayedRound,
	INFO64_URL,
	parseApiGames,
	parseApiRound,
	parseApiTournaments,
	roundsToCheck,
	type ApiTournament
} from './api'
import {
	isWeeklyNight,
	listingUpdate,
	loadDailyState,
	missingTournaments,
	MISSING_PER_WEEK,
	nextDailyState,
	saveDailyState,
	searchSince,
	SEARCH_MAX_PAGES,
	selectChanged,
	selectMissing,
	selectOpenBroadcasts,
	tournamentInput,
	type DailyContext,
	type DailyNight
} from './diaria'
import {
	compareList,
	compareSample,
	countStoredTournaments,
	emptyRehearsal,
	loadStoredTournaments,
	mergeDiffs,
	pickSample,
	readApiGames,
	readApiParticipants,
	readApiPlayedRound,
	readApiRound,
	readGamesPage,
	readRoundPage,
	readStandingsPage,
	readTeamListing,
	readTournamentPage,
	roundToCompare,
	sampleSize,
	type ApiRehearsal,
	type ApiSide,
	type PageSide
} from './ensayo'
import {
	ownLabel,
	parseEvents,
	parseGamesPage,
	parseGroupPage,
	parseStandingsPage,
	parseTeamListing,
	parseTournamentPage,
	parseUpcomingRounds,
	PageFormatError,
	relatedGroup,
	type EventTournament,
	type StandingsPage,
	type TournamentPlayer,
	type TournamentType,
	type UpcomingRound
} from './parse'

const SOURCE = 'info64'

export interface Info64SyncParams {
	/**
	 * La pasada diaria por la API (syncDaily, info64/diaria.ts): los torneos
	 * cambiados desde la anterior, las partidas de lichess de los abiertos, los
	 * emparejamientos y, una noche por semana, la lista entera. Sin from ni to.
	 */
	diaria?: boolean
	/** Con diaria: lee también la lista entera, aunque no sea la noche de la semana que toca. */
	semanal?: boolean
	/**
	 * Ventana de fechas de ronda (YYYY-MM-DD, ambas incluidas), por el calendario
	 * y las páginas: para las cargas encadenadas (chain), hasta el PR que las quite.
	 */
	from: string
	to: string
	/** Sólo estos torneos ("slug" o "team/slug"), sin consultar el calendario, por la API. */
	keys?: string[]
	/** Vuelve a leer torneos que ya se dieron por cerrados. */
	force?: boolean
	/**
	 * Carga inicial encadenada: al terminar, lanza la ventana siguiente de
	 * `months` meses hasta llegar a `until`. Así sólo hay una instancia
	 * pidiendo páginas a info64 en cada momento.
	 */
	chain?: { until: string; months: number }
	/**
	 * Emparejamientos publicados de la próxima ronda de cada torneo individual
	 * que juegue en los próximos PAIRINGS_DAYS días: 'also', además de la ventana
	 * o de keys; 'only', sólo eso, sin usar from y to. Con keys, sólo los de esos
	 * torneos. La diaria los lee siempre.
	 */
	pairings?: 'also' | 'only'
	/**
	 * Guarda las partidas leídas aunque sean muchas menos que las guardadas
	 * (ver saveGames): para cuando el organizador ha retirado partidas de verdad.
	 */
	replace?: boolean
	/**
	 * 'only': sólo la clasificación de los torneos ya guardados, los de keys o
	 * los que empiezan en la ventana, sin pedir el calendario. Para cargar la de
	 * los torneos que ya no se releen; encadenable con chain.
	 */
	standings?: 'only'
	/**
	 * 'only': sólo el grupo de torneos (tournaments.related) de los ya guardados:
	 * los de keys o los que empiezan en la ventana y aún no lo tienen, sin pedir el
	 * calendario ni tocar nada más. Para los torneos que ya no se releen;
	 * encadenable con chain. Pide siempre después de la diaria (msUntilAfterDaily).
	 */
	groups?: 'only'
	/**
	 * 'ensayo': compara la API con lo guardado y con las páginas, sin escribir
	 * nada (info64/ensayo.ts). Pide después de la diaria, como el grupo; from y
	 * to no cuentan.
	 */
	api?: 'ensayo'
	/** Torneos de la muestra del ensayo (REHEARSAL_SAMPLE, como mucho REHEARSAL_MAX_SAMPLE). */
	muestra?: number
}

/** Lo que deja en su salida una ventana de sólo grupo. */
export interface GroupsSummary {
	/** Torneos que se han pedido. */
	tournaments: number
	/** Los que tienen grupo. */
	groups: number
	/** Los que no tienen esa página (404). */
	missing: number
	/** Los que han fallado tras sus reintentos. */
	failed: string[]
}

/** Torneo leído y guardado; es lo que pasa del paso "torneo" al de "partidas". */
interface SyncedTournament {
	id: number
	key: string
	name: string
	city: string | null
	startDate: string | null
	timeControl: string | null
	players: number
	/** Retransmisiones de lichess enlazadas desde la página del torneo o halladas en lichess. */
	broadcasts: string[]
	/**
	 * Participantes tal como los da la fuente, con el año de los homónimos, para
	 * cruzar las partidas: en D1 se guardan sin el de los menores (nombres.ts).
	 * Las instancias lanzadas antes de que existiera no lo traen, y tampoco
	 * cuando se conservan los guardados porque la página no trae ninguno.
	 */
	participants?: Participant[]
	/** Lecturas que una guarda no ha dejado guardar (participantes conservados). */
	avisos?: number
}

interface GamesSummary {
	games: number
	/** Jugadores (dos por partida) con FIDE ID asignado. */
	identified: number
	illegal: number
	source: string | null
	/** info64 no tiene partidas pero hay retransmisión: se buscan en lichess. */
	deferred?: boolean
	/** Lecturas que una guarda no ha dejado guardar (partidas conservadas). */
	avisos?: number
}

const FETCH_STEP: WorkflowStepConfig = {
	retries: { limit: 5, delay: '30 seconds', backoff: 'exponential' },
	timeout: '5 minutes'
}

const PAUSE = '1 second'

/** Un torneo guardado, de los que lee una pasada que no pide el calendario. */
interface StoredTournament {
	key: string
	id: number
	type: TournamentType
	hasGroup: boolean
}

/**
 * Página de la que se leen sólo las pestañas del grupo: salen en todas las del
 * torneo, y ésta pesa poco (unos 26 KB; la principal lleva el ranking inicial).
 */
const GROUP_PAGE = 'schedule'

/**
 * Pocos reintentos y seguidos de GROUP_MAX_FAILURES: con los de FETCH_STEP, unos
 * 15 minutos por torneo, una caída de info64 seguiría pidiendo más de una hora.
 */
const GROUP_STEP: WorkflowStepConfig = {
	retries: { limit: 2, delay: '30 seconds', backoff: 'exponential' },
	timeout: '2 minutes'
}
const GROUP_MAX_FAILURES = 5

/** Días tras el final de un torneo durante los que se sigue buscando si sube partidas. */
export const RECHECK_DAYS = 14

/**
 * Días por delante en los que se buscan rondas emparejadas. Los torneos de una
 * ronda por semana publican la siguiente días antes, y es cuando más tiempo
 * hay para prepararla.
 */
export const PAIRINGS_DAYS = 8

/**
 * Pocos reintentos, como los del grupo (GROUP_STEP): si info64 deja de
 * responder, los fallos seguidos (MAX_FAILURES_IN_A_ROW) lo paran en minutos y no
 * en más de una hora. El tiempo, el de FETCH_STEP: las partidas y la
 * clasificación de un torneo grande pesan más que /schedule. Los de la diaria: un
 * torneo que falla vuelve a salir la noche siguiente (diaria.ts).
 */
const FEW_RETRIES_STEP: WorkflowStepConfig = { retries: GROUP_STEP.retries, timeout: FETCH_STEP.timeout }
/** Fallos seguidos tras los que se deja de leer: info64 no responde. */
const MAX_FAILURES_IN_A_ROW = 5

/**
 * Los torneos sin fecha de fin cuyas partidas de lichess relee la diaria
 * (selectOpenBroadcasts): los empezados en estos días. Con fecha de fin, hasta
 * RECHECK_DAYS días después, como los releía la diaria del calendario.
 */
export const OPEN_WINDOW_DAYS = 60

/**
 * Horas de Madrid en que una pasada puede empezar a pedir a info64. Su
 * administración pidió el 25-oct-2026 que el robot le consulte sólo de 00:00 a
 * 06:00: fuera de esa franja puede responder 429. Se empieza a las 00:05 y no
 * después de las 05:00, para acabar antes de las 06:00 (la diaria del calendario
 * tardaba unos 20 minutos, y algo más de una hora con los torneos sin calendario;
 * una carga larga en ventanas encadenadas sigue a la noche siguiente).
 */
export const INFO64_HOURS = { from: '00:05', until: '05:00' }

/** Milisegundos que faltan para que una pasada pueda empezar a pedir a info64: 0 si ya puede. */
export function msUntilInfo64Hours(date: Date): number {
	const time = madridDateTime(date).slice(11, 16)
	if (time >= INFO64_HOURS.from && time < INFO64_HOURS.until) return 0
	const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
	// Antes de las 00:05, unos minutos; después de las 05:00, hasta las 00:05 del
	// día siguiente. El cambio de hora es a las 02:00 o las 03:00: nunca por medio.
	const wait = (minutes(INFO64_HOURS.from) - minutes(time) + 24 * 60) % (24 * 60)
	return wait * 60_000 - (date.getTime() % 60_000)
}

/**
 * Minuto UTC del día desde el que una carga larga puede pedir a info64 sin
 * coincidir con la diaria (CRON_INFO64_DAILY, a las 00:00 UTC), que del 1 al
 * 7-nov-2026 acabó antes de las 00:22 UTC. Si se retrasa o se alarga (la noche
 * de la lista entera), lo ve waitAfterDaily.
 */
const AFTER_DAILY_MINUTE = 30

/**
 * Milisegundos que faltan para que una carga larga pueda pedir a info64: 0 entre
 * las 00:30 UTC (la 01:30 de Madrid en invierno y las 02:30 en verano) y las
 * 05:00 de Madrid. Va por UTC, como el cron: el cambio de hora no la mueve.
 */
export function msUntilAfterDaily(date: Date): number {
	const minute = date.getUTCHours() * 60 + date.getUTCMinutes()
	const time = madridDateTime(date).slice(11, 16)
	// Hasta mediodía UTC: de 22:00 a 24:00 UTC también es de madrugada en Madrid, pero aún no ha pasado la diaria.
	if (minute >= AFTER_DAILY_MINUTE && minute < 12 * 60 && time < INFO64_HOURS.until) return 0
	const wait = (AFTER_DAILY_MINUTE - minute + 24 * 60) % (24 * 60)
	return wait * 60_000 - (date.getTime() % 60_000)
}

/** Cada cuánto y cuántas veces se mira si la diaria ha acabado: hasta las 02:00 UTC, por si se alarga. */
const DAILY_WAIT = '10 minutes'
export const DAILY_WAIT_TRIES = 9
const FINISHED = new Set(['complete', 'errored', 'terminated'])

/**
 * ¿Se ve acabada la diaria de ese día (UTC, como la lanza el cron)? Sin instancia
 * o sin poder leerla no se sabe, y no cuenta como acabada: el cron puede llegar
 * tarde, y empezaría después, a la vez.
 */
async function dailyFinished(env: Env, today: string): Promise<boolean> {
	try {
		const instance = await env.INFO64_SYNC.get(dailyInstanceId(today))
		return FINISHED.has((await instance.status()).status)
	} catch {
		return false
	}
}

export class Info64SyncWorkflow extends WorkflowEntrypoint<Env, Info64SyncParams> {
	async run(
		event: WorkflowEvent<Info64SyncParams>,
		step: WorkflowStep
	): Promise<GroupsSummary | ApiRehearsal | undefined> {
		const params = event.payload
		const db = this.env.DB
		if (params.api === 'ensayo') {
			await this.waitAfterDaily(step, 'ensayo')
			return this.rehearseApi(step, sampleSize(params.muestra))
		}
		let groups: GroupsSummary | undefined
		if (params.groups === 'only') {
			await this.waitAfterDaily(step, 'ventana')
			groups = await this.syncStoredGroups(params, step)
		} else {
			// Lanzada a mano o encadenada fuera de la franja de info64: la espera.
			const wait = await step.do('franja de info64', async () => msUntilInfo64Hours(new Date()))
			if (wait > 0) await step.sleep('espera a la franja de info64', wait)
			if (params.standings === 'only') {
				await this.syncStoredStandings(params, step)
			} else if (params.diaria) {
				await this.syncDaily(params, step)
			} else {
				// A mano: con keys, por la API; una ventana del calendario, por las páginas.
				const tournaments =
					params.pairings === 'only'
						? null
						: params.keys
							? await this.syncKeys(params.keys, params.replace ?? false, step)
							: await this.syncWindow(params, step)
				// Antes de encadenar la ventana siguiente: nunca dos instancias pidiendo a info64.
				const upcoming = params.pairings ? await this.syncUpcomingRounds(params, step) : null
				// La salud (lib/salud.ts) la escribe la diaria (syncDaily). De una pasada
				// a mano, sólo la de los emparejamientos sin keys: así se comprueba a mano
				// lo que lee la web de la FADA (/api/emparejamientos).
				if (!params.keys && !params.chain && upcoming) {
					await step.do('salud emparejamientos', () => saveHealth(db, 'emparejamientos', upcoming.health))
				}
				const changed = (tournaments?.pending ?? 0) + (upcoming?.added ?? 0)
				if (changed > 0) {
					await step.do('totales', () => refreshTotals(db))
					await refreshExampleStep(step, db, 'info64')
				}
			}
		}

		const chain = params.chain
		if (chain && params.to < chain.until) {
			await step.do('siguiente ventana', async () => {
				const from = addDays(params.to, 1)
				const to = minDate(endOfMonth(from, chain.months), chain.until)
				const id = windowInstanceId(from, to, windowMode(params))
				// Idempotente: si el paso se reintenta tras crearla, no se duplica.
				try {
					await this.env.INFO64_SYNC.get(id)
					return id
				} catch {
					// No existe todavía.
				}
				await this.env.INFO64_SYNC.create({
					id,
					params: { from, to, chain, force: params.force, standings: params.standings, groups: params.groups }
				})
				return id
			})
		}
		return groups
	}

	/**
	 * Espera a poder pedir sin coincidir con la diaria: a su hora y a verla acabada.
	 * Si no se la ve acabada, para la cadena con un error: nunca dos instancias
	 * pidiendo a info64 (pasarían de 1 petición/s). `at` distingue los nombres de
	 * los pasos, porque una ventana puede esperar más de una vez.
	 */
	private async waitAfterDaily(step: WorkflowStep, at: string): Promise<void> {
		const wait = await step.do(`franja tras la diaria ${at}`, async () => msUntilAfterDaily(new Date()))
		if (wait > 0) await step.sleep(`espera a que pase la diaria ${at}`, wait)
		// Después de dormir: es la diaria de ese día la que hay que ver acabada.
		const today = await step.do(`día de la diaria ${at}`, async () => isoDate(new Date()))
		for (let i = 0; i < DAILY_WAIT_TRIES; i++) {
			const finished = await step.do(`diaria acabada ${at} ${i}`, () => dailyFinished(this.env, today))
			if (finished) return
			await step.sleep(`espera a la diaria ${at} ${i}`, DAILY_WAIT)
		}
		throw new Error(`info64: la diaria del ${today} no se ve acabada; no se pide nada`)
	}

	/**
	 * Torneos de la ventana (o de keys): participantes, clasificación y
	 * partidas. Devuelve cuántos tenía pendientes y la salud de la pasada:
	 * cuántos han ido bien, cuántos han fallado y cuántos avisos han dejado las
	 * guardas.
	 */
	private async syncWindow(
		params: Info64SyncParams,
		step: WorkflowStep
	): Promise<{ pending: number; health: HealthCounts }> {
		const today = isoDate(new Date())
		const candidates = params.keys
			? params.keys.map(keyToCandidate)
			: await step.do('calendario', FETCH_STEP, () => listTournaments(params.from, params.to))

		const pending = await step.do('pendientes', async () => {
			// Los sensibles (torneos_sensibles), los de menores, los de prueba
			// (pruebas.ts) y los que repiten las partidas de otro (repetidos.ts) no se
			// leen ni a mano. Por el nombre del calendario: el de la página se mira otra
			// vez al leerla (syncTournament).
			const excluded = await loadExcluded(this.env.DB, SOURCE)
			const allowed = candidates.filter(
				(c) =>
					!excluded.has(c.key) &&
					!isMinorsTournament(c.name, c.firstRound) &&
					!isTestTournament(c.name) &&
					!isListedMinors(SOURCE, c.key) &&
					!isListedCopy(c.key)
			)
			const checked = await loadCheckedTournaments(
				this.env.DB,
				SOURCE,
				allowed.map((c) => c.key)
			)
			return selectPending(allowed, checked, today, params.force ?? Boolean(params.keys))
		})
		console.log(`[info64] ${params.from}…${params.to}: ${candidates.length} torneos, ${pending.length} pendientes`)

		const health = { ok: 0, fallos: 0, avisos: 0 }
		const replace = params.replace ?? false
		for (const candidate of pending) await this.syncCandidate(step, candidate, replace, health)
		return { pending: pending.length, health }
	}

	/**
	 * Un torneo: su página, la plantilla si es por equipos, la clasificación y las
	 * partidas, cada cosa en su paso y con su pausa. Suma a `health` lo que pase y
	 * dice si se ha guardado, si no se guarda (de menores o de prueba por su página)
	 * o si ha fallado. Un torneo que falla tras sus reintentos no para los demás, ni los
	 * emparejamientos y los totales de después. Sin games_checked_at, se vuelve a
	 * intentar al día siguiente. `config`, los reintentos de los pasos de info64.
	 */
	private async syncCandidate(
		step: WorkflowStep,
		candidate: EventTournament,
		replace: boolean,
		health: HealthCounts,
		config: WorkflowStepConfig = FETCH_STEP
	): Promise<'ok' | 'skipped' | 'failed'> {
		try {
			const synced = await step.do(`torneo ${candidate.key}`, config, () =>
				failFast(() => syncTournament(this.env.DB, candidate))
			)
			await step.sleep(`pausa torneo ${candidate.key}`, PAUSE)
			if (!synced) return 'skipped'
			let tournament = synced
			health.avisos += tournament.avisos ?? 0
			// Antes de las partidas: sus nombres se cruzan con la plantilla.
			if (candidate.type === 'team') {
				const roster = await step.do(`plantilla ${candidate.key}`, config, () =>
					failFast(() => syncTeamRoster(this.env.DB, tournament))
				)
				tournament = { ...tournament, participants: roster.participants }
				health.avisos += roster.avisos ?? 0
				await step.sleep(`pausa plantilla ${candidate.key}`, PAUSE)
			}
			// Después de los participantes: la de un torneo individual casa con ellos.
			health.avisos += await this.standingsStep(step, candidate.key, candidate.type, tournament.id, config)
			let summary = await step.do(`partidas ${candidate.key}`, config, () =>
				failFast(() => syncGames(this.env.DB, tournament, replace))
			)
			// Otro servidor: no hace falta la pausa de info64 antes de pedir a lichess.
			if (summary.deferred) {
				summary = await step.do(`lichess ${candidate.key}`, LICHESS_STEP, () =>
					syncBroadcastGames(this.env.DB, tournament, replace)
				)
			}
			health.avisos += summary.avisos ?? 0
			health.ok++
			if (summary.games > 0) console.log(`[info64] ${candidate.key}: ${JSON.stringify(summary)}`)
			await step.sleep(`pausa partidas ${candidate.key}`, PAUSE)
			return 'ok'
		} catch (error) {
			health.fallos++
			console.warn(`[info64] ${candidate.key}: ${String(error)}`)
			await step.sleep(`pausa partidas ${candidate.key}`, PAUSE)
			return 'failed'
		}
	}

	/**
	 * La diaria por la API (info64/diaria.ts). En orden: los torneos cambiados
	 * desde la anterior (/search), las partidas de lichess de los abiertos, los
	 * emparejamientos, que la web de la FADA lee a las 00:47 UTC, y, una noche por
	 * semana, la lista entera. Escribe la salud de `info64` (los torneos), la de
	 * `emparejamientos` y la de `lista` (la búsqueda, la lista entera y los que
	 * ésta lee).
	 */
	private async syncDaily(params: Info64SyncParams, step: WorkflowStep): Promise<void> {
		const db = this.env.DB
		const start = await step.do('diaria inicio', async () => {
			const now = new Date()
			const state = await loadDailyState(db)
			return {
				now: now.toISOString(),
				today: isoDate(now),
				since: searchSince(state, now),
				weekly: params.semanal ?? isWeeklyNight(now),
				state,
				// Ni los excluidos ni los que la diaria del calendario leyó y no guardó.
				excluded: [...(await loadExcluded(db, SOURCE)), ...(await loadDiscardedTournaments(db))]
			}
		})
		const ctx: DailyContext = { excluded: new Set(start.excluded), today: start.today }
		const health = { ok: 0, fallos: 0, avisos: 0 }
		const list = { ok: 0, fallos: 0, avisos: 0 }

		let changed: ApiTournament[] | null = null
		try {
			changed = await this.searchChanged(step, start.since)
			list.ok++
		} catch (error) {
			list.fallos++
			console.warn(`[info64] diaria: la búsqueda de los cambiados falla: ${String(error)}`)
		}
		const rows = changed ?? []
		const pending = selectChanged(rows, ctx)
		console.log(`[info64] diaria: ${rows.length} cambiados desde ${start.since}, ${pending.length} para leer`)
		const night = await this.readTournaments(step, pending, health, 'diaria')
		// Sin búsqueda, `desde` se queda: la noche siguiente pide también lo de ésta.
		if (changed) {
			const state = nextDailyState(start.state, start.since, start.now, rows, night)
			await step.do('diaria apuntada', () => saveDailyState(db, state))
		}
		const readTonight = new Set(pending.map((t) => t.key))
		const broadcasts = await this.syncOpenBroadcasts(step, ctx, readTonight, health)

		const upcoming = await this.syncUpcomingRounds(params, step, new Map(rows.map((t) => [t.key, t])))
		await step.do('salud emparejamientos', () => saveHealth(db, 'emparejamientos', upcoming.health))
		await step.do('salud', () => saveHealth(db, 'info64', health))

		const missing = start.weekly ? await this.syncWeekly(step, ctx, readTonight, list) : 0
		await step.do('salud lista', () => saveHealth(db, 'lista', list))
		if (night.ok.length + broadcasts + upcoming.added + missing > 0) {
			await step.do('totales', () => refreshTotals(db))
			await refreshExampleStep(step, db, 'info64')
		}
	}

	/**
	 * Los torneos cambiados desde `since` (/search, de 10 en 10), página a página
	 * hasta la última. Lanza si falla una página tras sus reintentos, si son más de
	 * SEARCH_MAX_PAGES o si acaba con menos filas de las que decía su total: entonces
	 * `desde` no avanza.
	 */
	private async searchChanged(step: WorkflowStep, since: string): Promise<ApiTournament[]> {
		const found: ApiTournament[] = []
		let rows = 0
		let total = 0
		for (let page = 1; ; page++) {
			const result = await step.do(`cambiados ${page}`, FEW_RETRIES_STEP, () =>
				failFast(async () => parseApiTournaments(await fetchText(apiSearchUrl(since, page), API_HEADERS)))
			)
			await step.sleep(`pausa cambiados ${page}`, PAUSE)
			// De 10 en 10 (comprobado el 4-dic-2026), o lo que dé la primera página.
			if (Math.ceil(result.count / Math.max(result.rows, 10)) > SEARCH_MAX_PAGES) {
				throw new Error(`info64: ${result.count} cambiados desde ${since}, más de los que se piden en una noche`)
			}
			found.push(...result.tournaments)
			rows += result.rows
			// El de la primera: los que cambian mientras se lee suben a la cabeza y lo aumentan.
			if (page === 1) total = result.count
			if (!result.next) {
				if (rows < total) throw new Error(`info64: la búsqueda acaba en ${rows} de ${total}`)
				return found
			}
			if (page === SEARCH_MAX_PAGES) throw new Error(`info64: la búsqueda no acaba en ${SEARCH_MAX_PAGES} páginas`)
		}
	}

	/**
	 * Lee esos torneos por la API, uno a uno y con pocos reintentos, mirando la
	 * franja antes de cada uno. Para al salir de ella o tras MAX_FAILURES_IN_A_ROW
	 * fallos seguidos (info64 no responde): los que quedan cuentan como fallidos,
	 * también en la salud, porque esa noche no se leen, y vuelven a salir la
	 * siguiente. `at` distingue los pasos de la franja.
	 */
	private async readTournaments(
		step: WorkflowStep,
		tournaments: ApiTournament[],
		health: HealthCounts,
		at: string
	): Promise<DailyNight> {
		const night: DailyNight = { ok: [], skipped: [], failed: [], general: false }
		let failures = 0
		for (const [i, t] of tournaments.entries()) {
			const open = await step.do(`franja ${at} ${t.key}`, async () => msUntilInfo64Hours(new Date()) === 0)
			if (!open || failures === MAX_FAILURES_IN_A_ROW) {
				const why = open ? `${failures} fallos seguidos` : 'fuera de la franja'
				console.warn(`[info64] ${at}: ${why}; ${tournaments.length - i} sin leer, para la noche siguiente`)
				night.failed.push(...tournaments.slice(i).map((r) => r.key))
				health.fallos += tournaments.length - i
				break
			}
			const result = await this.syncApiCandidate(step, t, false, health, FEW_RETRIES_STEP)
			night[result === 'ok' ? 'ok' : result === 'skipped' ? 'skipped' : 'failed'].push(t.key)
			failures = result === 'failed' ? failures + 1 : 0
		}
		// Parada por los fallos seguidos sin leer ninguno bien: es info64 o la API, no esos torneos.
		night.general = failures === MAX_FAILURES_IN_A_ROW && night.ok.length + night.skipped.length === 0
		return night
	}

	/**
	 * Un torneo por la API: el torneo con sus participantes, la clasificación y las
	 * partidas, cada cosa en su paso y con su pausa. Como syncCandidate: suma a
	 * `health` lo que pase y dice si se ha guardado, si no se guarda (de menores
	 * por el nombre o el rótulo, o de prueba) o si ha fallado; uno que falla no
	 * para los demás.
	 * `config`, los reintentos de los pasos de info64.
	 */
	private async syncApiCandidate(
		step: WorkflowStep,
		t: ApiTournament,
		replace: boolean,
		health: HealthCounts,
		config: WorkflowStepConfig = FETCH_STEP
	): Promise<'ok' | 'skipped' | 'failed'> {
		const db = this.env.DB
		try {
			const synced = await step.do(`torneo ${t.key}`, config, () => failFast(() => syncApiTournament(db, t)))
			await step.sleep(`pausa torneo ${t.key}`, PAUSE)
			if (!synced) return 'skipped'
			const { tournament, standings } = synced
			health.avisos += tournament.avisos ?? 0
			// Después de los participantes: la de un torneo individual casa con ellos.
			health.avisos += await this.apiStandingsStep(step, t, tournament.id, standings, config)
			let summary = await step.do(`partidas ${t.key}`, config, () =>
				failFast(() => syncApiGames(db, tournament, replace))
			)
			// Otro servidor: no hace falta la pausa de info64 antes de pedir a lichess.
			if (summary.deferred) {
				summary = await step.do(`lichess ${t.key}`, LICHESS_STEP, () => syncBroadcastGames(db, tournament, replace))
			}
			health.avisos += summary.avisos ?? 0
			health.ok++
			if (summary.games > 0) console.log(`[info64] ${t.key}: ${JSON.stringify(summary)}`)
			await step.sleep(`pausa partidas ${t.key}`, PAUSE)
			return 'ok'
		} catch (error) {
			health.fallos++
			console.warn(`[info64] ${t.key}: ${String(error)}`)
			await step.sleep(`pausa partidas ${t.key}`, PAUSE)
			return 'failed'
		}
	}

	/**
	 * La clasificación leída con los participantes, en su paso, con tras qué ronda
	 * va (syncApiStandings). Devuelve los avisos, como standingsStep: uno si falla
	 * o si una guarda no la deja guardar. Ni lo uno ni lo otro impide leer las partidas.
	 */
	private async apiStandingsStep(
		step: WorkflowStep,
		t: ApiTournament,
		tournamentId: number,
		standings: StandingsPage,
		config: WorkflowStepConfig
	): Promise<number> {
		let avisos = 0
		try {
			const saved = await step.do(`clasificación ${t.key}`, config, () =>
				failFast(() => syncApiStandings(this.env.DB, t, tournamentId, standings))
			)
			avisos = Number(!saved)
		} catch (error) {
			avisos = 1
			console.warn(`[info64] clasificación de ${t.key}: ${String(error)}`)
		}
		// Sólo pide algo un individual con puntos (las rondas que mira).
		if (t.type === 'individual' && hasPoints(standings)) await step.sleep(`pausa clasificación ${t.key}`, PAUSE)
		return avisos
	}

	/**
	 * Las partidas de lichess de los torneos abiertos que no se han leído esta
	 * noche (selectOpenBroadcasts), sin pedir nada a info64: subir partidas a
	 * lichess no mueve su last_update. Cada una en su paso, como las demás de
	 * lichess. Cuentan en `health`. Devuelve cuántos ha leído.
	 */
	private async syncOpenBroadcasts(
		step: WorkflowStep,
		ctx: DailyContext,
		readTonight: Set<string>,
		health: HealthCounts
	): Promise<number> {
		const db = this.env.DB
		const open = await step.do('abiertos con lichess', async () => {
			const { today } = ctx
			const stored = await loadOpenBroadcastTournaments(
				db,
				addDays(today, -RECHECK_DAYS),
				addDays(today, -OPEN_WINDOW_DAYS),
				today
			)
			const selected = selectOpenBroadcasts(stored, readTonight, ctx, RECHECK_DAYS)
			return Promise.all(
				selected.map(async (t): Promise<SyncedTournament> => {
					const linked = await loadLinkedBroadcasts(db, t.id)
					const own = t.gamesSourceUrl ? [t.gamesSourceUrl] : []
					const { id, key, name, city, startDate, timeControl } = t
					// Sin participants: se cruzan con los guardados (participantsOf).
					return { id, key, name, city, startDate, timeControl, players: 0, broadcasts: [...new Set([...own, ...linked])] }
				})
			)
		})
		console.log(`[info64] diaria: ${open.length} abiertos con las partidas de lichess`)
		let read = 0
		for (const tournament of open) {
			try {
				const summary = await step.do(`lichess abierto ${tournament.key}`, LICHESS_STEP, () =>
					syncBroadcastGames(db, tournament, false)
				)
				health.avisos += summary.avisos ?? 0
				health.ok++
				read++
			} catch (error) {
				health.fallos++
				console.warn(`[info64] lichess de ${tournament.key}: ${String(error)}`)
			}
			await step.sleep(`pausa lichess abierto ${tournament.key}`, LICHESS_PAUSE)
		}
		return read
	}

	/**
	 * La lista entera (diaria.ts): cada página, en su paso, refresca lo guardado
	 * que ha cambiado (listingUpdate) y apunta los que la ingesta leería y no están
	 * guardados; luego lee hasta MISSING_PER_WEEK de éstos, los más recientes
	 * primero. Suma a `list` la lista y los que lee. Devuelve cuántos ha leído bien.
	 */
	private async syncWeekly(
		step: WorkflowStep,
		ctx: DailyContext,
		readTonight: Set<string>,
		list: HealthCounts
	): Promise<number> {
		const db = this.env.DB
		const open = await step.do('franja semanal', async () => msUntilInfo64Hours(new Date()) === 0)
		if (!open) {
			list.fallos++
			console.warn('[info64] semanal: fuera de la franja; la lista entera, la semana siguiente o a mano')
			return 0
		}
		const missing: ApiTournament[] = []
		let refreshed = 0
		// El último de una página sale también en la siguiente si uno cambia mientras se lee.
		const seen = new Set<string>()
		try {
			let offset = 0
			for (let page = 0; ; page++) {
				if (page === API_MAX_PAGES) throw new Error(`la lista no acaba en ${API_MAX_PAGES} páginas`)
				const from = offset
				// La D1, en el mismo paso: en otro, éste tendría que devolver la página
				// entera (casi 1 MB, al borde del tope de un paso). Si falla, se repite todo.
				const result = await step.do(`semanal ${from}`, FEW_RETRIES_STEP, () =>
					failFast(async () => {
						const listed = parseApiTournaments(await fetchText(apiTournamentsUrl(from), API_HEADERS))
						const rows = listed.tournaments.filter((t) => !seen.has(t.key))
						const stored = await loadStoredListings(
							db,
							rows.map((t) => t.key)
						)
						const byKey = new Map(stored.map((s) => [s.key, s]))
						const syncedAt = new Date().toISOString()
						let updated = 0
						for (const t of rows) {
							const saved = byKey.get(t.key)
							const input = saved && !ctx.excluded.has(t.key) ? listingUpdate(t, saved, syncedAt) : null
							if (!input) continue
							await upsertTournament(db, input)
							// Si ahora lo parece, por el nombre, la ciudad o el rótulo, se apunta para revisarlo.
							const name = sensitiveName(t.name, t.city, ownLabel(t.related, t.key))
							if (name) await proposeSensitive(db, [{ source: SOURCE, key: t.key, name }])
							updated++
						}
						const notStored = missingTournaments(rows, new Set(byKey.keys()), readTonight, ctx)
						return {
							count: listed.count,
							rows: listed.rows,
							keys: rows.map((t) => t.key),
							updated,
							missing: selectMissing(notStored, MISSING_PER_WEEK)
						}
					})
				)
				await step.sleep(`pausa semanal ${from}`, PAUSE)
				for (const key of result.keys) seen.add(key)
				refreshed += result.updated
				missing.push(...result.missing)
				offset += result.rows
				if (offset >= result.count) break
				if (result.rows === 0) throw new Error(`la lista se acaba en ${offset} de ${result.count}`)
			}
			list.ok++
		} catch (error) {
			list.fallos++
			console.warn(`[info64] semanal: la lista entera falla: ${String(error)}`)
		}
		const selected = selectMissing(missing, MISSING_PER_WEEK)
		console.log(`[info64] semanal: ${refreshed} guardados al día, ${missing.length} sin guardar, ${selected.length} para leer`)
		return (await this.readTournaments(step, selected, list, 'semanal')).ok.length
	}

	/**
	 * Los torneos de keys, por la API: el detalle de cada uno y, después, como uno
	 * de la diaria (syncApiCandidate), aunque ya esté cerrado. Los sensibles, los de
	 * menores por el slug y los de las listas a mano no se piden. Devuelve cuántos
	 * había para leer y la salud de la pasada.
	 */
	private async syncKeys(
		keys: string[],
		replace: boolean,
		step: WorkflowStep
	): Promise<{ pending: number; health: HealthCounts }> {
		const pending = await step.do('pendientes', async () => {
			const excluded = await loadExcluded(this.env.DB, SOURCE)
			return keys
				.map((k) => keyToCandidate(k).key)
				.filter(
					(key) => !excluded.has(key) && !isMinorsTournament(key) && !isListedMinors(SOURCE, key) && !isListedCopy(key)
				)
		})
		const health = { ok: 0, fallos: 0, avisos: 0 }
		for (const key of pending) {
			let t: ApiTournament
			try {
				t = await step.do(`detalle ${key}`, FETCH_STEP, () => failFast(() => fetchApiTournament(key)))
			} catch (error) {
				health.fallos++
				console.warn(`[info64] detalle de ${key}: ${String(error)}`)
				await step.sleep(`pausa detalle ${key}`, PAUSE)
				continue
			}
			await step.sleep(`pausa detalle ${key}`, PAUSE)
			await this.syncApiCandidate(step, t, replace, health)
		}
		return { pending: pending.length, health }
	}

	/**
	 * Emparejamientos de la próxima ronda de los torneos individuales que juegan
	 * en los próximos PAIRINGS_DAYS días: cuáles, por el calendario (/events.json),
	 * que no depende de que cambie su last_update; las mesas, por la API. Uno aún
	 * sin guardar se guarda antes, con los datos de la búsqueda de esta noche
	 * (`rows`) o con su detalle. Devuelve cuántos torneos nuevos ha guardado (los
	 * que aún no han empezado) y la salud de la pasada.
	 */
	private async syncUpcomingRounds(
		params: Info64SyncParams,
		step: WorkflowStep,
		rows = new Map<string, ApiTournament>()
	): Promise<{ added: number; health: HealthCounts }> {
		const { now, rounds } = await step.do('próximas rondas', FETCH_STEP, () => listUpcomingRounds(new Date()))
		const keys = params.keys?.map((k) => keyToCandidate(k).key)
		const excluded = await step.do('torneos sensibles', async () => [...(await loadExcluded(this.env.DB, SOURCE))])
		const upcoming = rounds.filter(
			(r) =>
				(!keys || keys.includes(r.key)) &&
				!excluded.includes(r.key) &&
				!isMinorsTournament(r.name, r.startsAt) &&
				!isTestTournament(r.name) &&
				!isListedMinors(SOURCE, r.key) &&
				!isListedCopy(r.key)
		)
		const ids = await step.do('torneos con ronda próxima', () =>
			loadTournamentIds(
				this.env.DB,
				SOURCE,
				upcoming.map((r) => r.key)
			)
		)
		console.log(`[info64] ${upcoming.length} torneos con ronda en los próximos ${PAIRINGS_DAYS} días`)

		let added = 0
		const health = { ok: 0, fallos: 0, avisos: 0 }
		for (const round of upcoming) {
			let standings: number | null = null
			// Un fallo en un torneo no para los demás.
			try {
				let id = ids[round.key]
				if (id === undefined) {
					// Aún sin empezar: hace falta su ranking inicial para saber quién es quién.
					const listed = rows.get(round.key)
					const t =
						listed ??
						(await step.do(`detalle próximo ${round.key}`, FETCH_STEP, () =>
							failFast(() => fetchApiTournament(round.key))
						))
					if (!listed) await step.sleep(`pausa detalle próximo ${round.key}`, PAUSE)
					const synced = await step.do(`torneo próximo ${round.key}`, FETCH_STEP, () =>
						failFast(() => syncApiTournament(this.env.DB, t))
					)
					await step.sleep(`pausa torneo próximo ${round.key}`, PAUSE)
					if (!synced) continue
					id = synced.tournament.id
					added++
					health.avisos += synced.tournament.avisos ?? 0
				}
				const tournamentId = id
				const saved = await step.do(`emparejamientos ${round.key}`, FETCH_STEP, () =>
					failFast(() => syncApiPairings(this.env.DB, tournamentId, round, now))
				)
				health.ok++
				if (saved.pairings) console.log(`[info64] ${round.key}: ${JSON.stringify(saved)}`)
				// La clasificación de antes de esta ronda, para prepararla (por la página,
				// como las demás pasadas de sólo la clasificación). La diaria no la pide: la
				// lee con el torneo cuando cambia, al publicarse los resultados.
				if (params.pairings === 'only' && round.round > 1 && ids[round.key] !== undefined) standings = tournamentId
			} catch (error) {
				health.fallos++
				console.warn(`[info64] emparejamientos de ${round.key}: ${String(error)}`)
			}
			await step.sleep(`pausa emparejamientos ${round.key}`, PAUSE)
			if (standings !== null) health.avisos += await this.standingsStep(step, round.key, 'individual', standings)
		}
		await step.do('emparejamientos pasados', () => deletePastPairings(this.env.DB, now))
		return { added, health }
	}

	/**
	 * Los torneos guardados de una pasada que no pide el calendario: los de keys o
	 * los que empiezan en la ventana. Uno sensible, de menores, de prueba o repetido
	 * aún guardado (sin reprocesar) no se lee. El de menores, por la lista o por su
	 * nombre y su fecha o, con keys, por el slug; el de prueba, por su nombre.
	 */
	private async storedTournaments(params: Info64SyncParams): Promise<StoredTournament[]> {
		const excluded = await loadExcluded(this.env.DB, SOURCE)
		const listed = (key: string) => excluded.has(key) || isListedMinors(SOURCE, key) || isListedCopy(key)
		const skipped = (key: string) => listed(key) || isMinorsTournament(key)
		if (!params.keys) {
			const stored = await loadTournamentsStarting(this.env.DB, SOURCE, params.from, params.to, isoDate(new Date()))
			return stored
				.filter((t) => !listed(t.key) && !isMinorsTournament(t.name, t.startDate) && !isTestTournament(t.name))
				.map(({ key, id, type, hasGroup }) => ({ key, id, type, hasGroup: Boolean(hasGroup) }))
		}
		const candidates = params.keys.map(keyToCandidate).filter((c) => !skipped(c.key))
		const ids = await loadTournamentIds(
			this.env.DB,
			SOURCE,
			candidates.map((c) => c.key)
		)
		return candidates.flatMap((c) =>
			ids[c.key] === undefined ? [] : [{ key: c.key, id: ids[c.key], type: c.type, hasGroup: false }]
		)
	}

	/** Sólo la clasificación (standings: 'only') de los torneos guardados. */
	private async syncStoredStandings(params: Info64SyncParams, step: WorkflowStep): Promise<void> {
		const tournaments = await step.do('torneos guardados', () => this.storedTournaments(params))
		console.log(`[info64] ${params.from}…${params.to}: clasificación de ${tournaments.length} torneos`)
		let avisos = 0
		for (const t of tournaments) avisos += await this.standingsStep(step, t.key, t.type, t.id)
		if (avisos > 0) console.warn(`[info64] ${params.from}…${params.to}: ${avisos} clasificaciones sin guardar`)
	}

	/**
	 * Sólo el grupo (groups: 'only') de los torneos guardados: los de keys o los
	 * que aún no lo tienen. La franja se mira antes de cada torneo: una ventana
	 * lenta sigue la noche siguiente. Si info64 deja de responder, para la cadena.
	 * Los que fallan quedan apuntados (saveGroupFailures), también si se para.
	 */
	private async syncStoredGroups(params: Info64SyncParams, step: WorkflowStep): Promise<GroupsSummary> {
		const tournaments = await step.do('torneos guardados', async () =>
			(await this.storedTournaments(params)).filter((t) => !t.hasGroup)
		)
		const summary: GroupsSummary = { tournaments: tournaments.length, groups: 0, missing: 0, failed: [] }
		const attempted: string[] = []
		let failures = 0
		try {
			for (const t of tournaments) {
				const open = await step.do(`franja ${t.key}`, async () => msUntilAfterDaily(new Date()) === 0)
				if (!open) await this.waitAfterDaily(step, t.key)
				attempted.push(t.key)
				try {
					const size = await step.do(`grupo ${t.key}`, GROUP_STEP, () =>
						failFast(() => syncGroup(this.env.DB, t.id, t.key))
					)
					if (size === null) summary.missing++
					else if (size > 0) summary.groups++
					failures = 0
				} catch (error) {
					summary.failed.push(t.key)
					console.warn(`[info64] grupo de ${t.key}: ${String(error)}`)
					if (++failures === GROUP_MAX_FAILURES) {
						throw new Error(`info64: ${failures} fallos seguidos al leer el grupo, hasta ${t.key}; se para la cadena`)
					}
				}
				await step.sleep(`pausa grupo ${t.key}`, PAUSE)
			}
		} finally {
			await step.do('grupos fallidos', () => saveGroupFailures(this.env.DB, attempted, summary.failed))
		}
		console.log(`[info64] ${params.from}…${params.to}: grupos ${JSON.stringify(summary)}`)
		return summary
	}

	/**
	 * Ensayo de la API (api: 'ensayo'): la lista entera frente a lo guardado y una
	 * muestra de los cambiados hace menos, leída por la API y por las páginas. No
	 * escribe nada, ni la salud. Mira la franja antes de cada página de la lista y
	 * de cada torneo y se para al salir de ella o tras MAX_FAILURES_IN_A_ROW
	 * torneos fallidos seguidos (info64 no responde); uno que falla no para los demás.
	 */
	private async rehearseApi(step: WorkflowStep, size: number): Promise<ApiRehearsal> {
		const db = this.env.DB
		const report = emptyRehearsal()
		const start = await step.do('ensayo inicio', async () => ({
			today: isoDate(new Date()),
			// La de las huellas de los nombres (ensayo.ts): la misma en todos los pasos de la instancia.
			salt: crypto.randomUUID(),
			// Como la diaria: ni los excluidos ni los que la del calendario descartó por su página.
			excluded: [...(await loadExcluded(db, SOURCE)), ...(await loadDiscardedTournaments(db))]
		}))
		const { today, salt } = start
		const ctx: DailyContext = { excluded: new Set(start.excluded), today }
		const open = (at: string) => step.do(`ensayo franja ${at}`, async () => msUntilAfterDaily(new Date()) === 0)

		let sample: ApiTournament[] = []
		// Los ya vistos: si uno cambia durante el ensayo, sube a la cabeza y el último
		// de cada página sale también en la siguiente (compareList).
		const seen = new Set<string>()
		try {
			let offset = 0
			for (let page = 0; ; page++) {
				if (page === API_MAX_PAGES) throw new Error(`la lista no acaba en ${API_MAX_PAGES} páginas`)
				if (!(await open(`lista ${offset}`))) {
					report.parada = 'franja'
					return report
				}
				const from = offset
				// La D1, en el mismo paso: en otro, éste tendría que devolver la página entera
				// (casi 1 MB, al borde del tope de un paso). Si falla, se repite la petición.
				const result = await this.rehearsalRead(step, `lista ${from}`, async () => {
					const list = parseApiTournaments(await fetchText(apiTournamentsUrl(from), API_HEADERS))
					const keys = list.tournaments.map((t) => t.key)
					return {
						count: list.count,
						rows: list.rows,
						keys,
						...compareList(list.tournaments, await loadStoredTournaments(db, keys), ctx, seen),
						sample: from === 0 ? pickSample(list.tournaments, ctx, size) : []
					}
				})
				for (const key of result.keys) seen.add(key)
				if (from === 0) sample = result.sample
				report.lista.api = result.count
				report.lista.comparados += result.comparados
				report.lista.faltan += result.faltan
				mergeDiffs(report.lista.diferencias, result.diferencias)
				offset += result.rows
				if (offset >= result.count) break
				if (result.rows === 0) throw new Error(`la lista se acaba en ${offset} de ${result.count}`)
			}
		} catch (error) {
			report.lista.fallo = String(error)
			console.warn(`[info64] ensayo de la API, lista: ${String(error)}`)
		}
		report.lista.guardados = await step.do('ensayo guardados', () => countStoredTournaments(db))

		report.muestra.torneos = sample.length
		let failures = 0
		for (const t of sample) {
			if (!(await open(t.key))) {
				report.parada = 'franja'
				break
			}
			try {
				const sides = await this.rehearseTournament(step, t, today, salt)
				if (sides) {
					compareSample(t.key, sides[0], sides[1], report.muestra)
					report.muestra.leidos++
				} else {
					report.muestra.omitidos.push(t.key)
				}
				failures = 0
			} catch (error) {
				report.muestra.fallidos.push(t.key)
				console.warn(`[info64] ensayo de la API, ${t.key}: ${String(error)}`)
				if (++failures === MAX_FAILURES_IN_A_ROW) {
					report.parada = 'fallos'
					break
				}
			}
		}
		const { lista, muestra } = report
		const count = (diffs: object) => Object.keys(diffs).length
		console.log(
			`[info64] ensayo de la API: lista ${lista.comparados} de ${lista.api}, ${count(lista.diferencias)} diferencias; ` +
				`muestra ${muestra.leidos} de ${muestra.torneos}, ${count(muestra.diferencias)} diferencias`
		)
		return report
	}

	/** Un paso del ensayo que pide a info64, con su pausa también si falla. */
	private async rehearsalRead<T extends Rpc.Serializable<T>>(
		step: WorkflowStep,
		name: string,
		fn: () => Promise<T>
	): Promise<T> {
		try {
			return await step.do(`ensayo ${name}`, FEW_RETRIES_STEP, () => failFast(fn))
		} finally {
			await step.sleep(`pausa ensayo ${name}`, PAUSE)
		}
	}

	/**
	 * Un torneo de la muestra, por las páginas y por la API, cada petición en su
	 * paso. Null si es de menores por el nombre o el rótulo de su página
	 * (readTournamentPage): como la ingesta (syncTournament), no se lee más.
	 */
	private async rehearseTournament(
		step: WorkflowStep,
		t: ApiTournament,
		today: string,
		salt: string
	): Promise<[PageSide, ApiSide] | null> {
		const read = <T extends Rpc.Serializable<T>>(what: string, fn: () => Promise<T>) =>
			this.rehearsalRead(step, `${what} ${t.key}`, fn)
		const team = t.type === 'team'
		const page = await read('página', () => readTournamentPage(t.key, salt, t.startDate))
		if (!page) return null
		const players = team ? await read('plantilla', () => readTeamListing(t.key, salt)) : page.players
		const standings = await read('clasificación', () => readStandingsPage(t.key))
		const games = await read('partidas', () => readGamesPage(t.key))
		const participants = await read('api participantes', () => readApiParticipants(t.key, salt))
		const apiGames = await read('api partidas', () => readApiGames(t.key))
		const played = team ? null : await read('api rondas', () => readApiPlayedRound(t, participants.standings, today))
		const n = team ? null : roundToCompare(t, today)
		const round = n === null ? null : await read(`ronda ${n}`, () => readRoundPage(t.key, n, salt))
		const apiRound = n === null ? null : await read(`api ronda ${n}`, () => readApiRound(t.key, n, salt))
		return [
			{ tournament: page.tournament, players, standings, games, round },
			{ tournament: t, ...participants, games: apiGames, played, round: apiRound }
		]
	}

	/**
	 * Clasificación de un torneo, en su paso y con su pausa. Devuelve los avisos:
	 * uno si falla tras sus reintentos o si una guarda no la deja guardar. Ni lo
	 * uno ni lo otro impide leer las partidas.
	 */
	private async standingsStep(
		step: WorkflowStep,
		key: string,
		type: TournamentType,
		tournamentId: number,
		config: WorkflowStepConfig = FETCH_STEP
	): Promise<number> {
		let avisos = 0
		try {
			const saved = await step.do(`clasificación ${key}`, config, () =>
				failFast(() => syncStandings(this.env.DB, tournamentId, key, type))
			)
			avisos = Number(!saved)
		} catch (error) {
			avisos = 1
			console.warn(`[info64] clasificación de ${key}: ${String(error)}`)
		}
		await step.sleep(`pausa clasificación ${key}`, PAUSE)
		return avisos
	}
}

/**
 * Instancia del ensayo de la API: una por noche, la de la madrugada en que pedirá
 * (tras la diaria, msUntilAfterDaily), para que dos no pidan a la vez aunque se
 * lancen en días distintos.
 */
export function rehearsalInstanceId(now: Date): string {
	return `info64-ensayo-${isoDate(new Date(now.getTime() + msUntilAfterDaily(now)))}`
}

/** Instancia de la pasada diaria (schedule.ts): la de lichess la espera por este id. */
export function dailyInstanceId(day: string): string {
	return `info64-diario-${day}`
}

const WINDOW_PREFIX = {
	initial: 'info64',
	standings: 'info64-clasificacion',
	groups: 'info64-grupo'
}

/** Qué lee una ventana con esos parámetros. */
export function windowMode(params: { standings?: unknown; groups?: unknown }): keyof typeof WINDOW_PREFIX {
	if (params.groups === 'only') return 'groups'
	return params.standings === 'only' ? 'standings' : 'initial'
}

/**
 * Instancia de una ventana. Cada modo lleva su nombre: las ventanas de la carga
 * inicial ya existen con el suyo, y la cadena se pararía al encontrarlas.
 */
export function windowInstanceId(from: string, to: string, mode: keyof typeof WINDOW_PREFIX = 'initial'): string {
	return `${WINDOW_PREFIX[mode]}-${from}-${to}`
}

function minDate(a: string, b: string): string {
	return a < b ? a : b
}

function keyToCandidate(key: string): EventTournament {
	const clean = key.replace(/^\/+|\/+$/g, '')
	return {
		key: clean,
		type: clean.startsWith('team/') ? 'team' : 'individual',
		name: clean,
		firstRound: '',
		lastRound: ''
	}
}

async function listTournaments(from: string, to: string): Promise<EventTournament[]> {
	const url = `${INFO64_URL}/events.json?start=${from}&end=${addDays(to, 1)}`
	return parseEvents(JSON.parse(await fetchText(url)))
}

/** Próxima ronda de cada torneo individual que juega en los próximos PAIRINGS_DAYS días. */
async function listUpcomingRounds(date: Date): Promise<{ now: string; rounds: UpcomingRound[] }> {
	const now = madridDateTime(date)
	const today = now.slice(0, 10)
	const url = `${INFO64_URL}/events.json?start=${today}&end=${addDays(today, PAIRINGS_DAYS + 1)}`
	return { now, rounds: parseUpcomingRounds(JSON.parse(await fetchText(url)), now) }
}

/**
 * Los errores que reintentar no arregla (un 404, una página con otra forma)
 * fallan el paso a la primera. Si info64 cambia su HTML, cada torneo gastaría
 * cinco reintentos, unos 15 minutos, y la pasada no acabaría a tiempo.
 */
async function failFast<T>(fn: () => Promise<T>): Promise<T> {
	try {
		return await fn()
	} catch (error) {
		const permanent =
			error instanceof PageFormatError || (error instanceof HttpError && (error.status === 404 || error.status === 410))
		throw permanent ? new NonRetryableError(String(error)) : error
	}
}

/**
 * Lee la ronda por la API y guarda sus emparejamientos (ninguno si aún no está
 * emparejada). `now` es la hora de la pasada, la misma de deletePastPairings.
 */
async function syncApiPairings(
	db: D1Database,
	tournamentId: number,
	upcoming: UpcomingRound,
	now: string
): Promise<{ round: number; pairings: number }> {
	const page = parseApiRound(await fetchText(apiRoundUrl(upcoming.key, upcoming.round), API_HEADERS))
	await replacePairings(db, tournamentId, page.round, page.startsAt ?? upcoming.startsAt, page.pairings, now)
	return { round: page.round, pairings: page.pairings.length }
}

/**
 * Lee la clasificación (/standings) y la guarda. Sin esa página, sin
 * clasificación. Devuelve false si una guarda de replaceStandings no la ha
 * dejado guardar.
 */
async function syncStandings(db: D1Database, tournamentId: number, key: string, type: TournamentType): Promise<boolean> {
	let html: string
	try {
		html = await fetchText(`${INFO64_URL}/${key}/standings`)
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return true
		throw error
	}
	const page = await parseStandingsPage(html)
	if (!page) throw new PageFormatError('info64: la página de la clasificación no tiene la tabla que se espera')
	const saved = await replaceStandings(db, tournamentId, type, page)
	if (!saved) console.warn(`[info64] ${key}: la clasificación no casa con los participantes o no trae puntos; se conserva`)
	return saved
}

/**
 * Lee las pestañas del grupo de un torneo guardado y las guarda, sin tocar nada
 * más. Devuelve cuántos torneos tiene el grupo: 0 sin grupo y null sin esa
 * página. Los de menores y los sensibles por el rótulo los decide el reprocesado.
 */
async function syncGroup(db: D1Database, tournamentId: number, key: string): Promise<number | null> {
	let html: string
	try {
		html = await fetchText(`${INFO64_URL}/${key}/${GROUP_PAGE}`)
	} catch (error) {
		if (error instanceof HttpError && error.status === 404) return null
		throw error
	}
	const group = relatedGroup(await parseGroupPage(html), key)
	if (!group) return 0
	await saveGroup(db, tournamentId, group)
	return group.length
}

/**
 * Qué torneos del calendario hay que leer: los ya empezados que no se hayan
 * comprobado después de RECHECK_DAYS días desde su final. Así los torneos en
 * curso y recién acabados se revisan a diario hasta que pasa ese margen.
 */
export function selectPending(
	candidates: EventTournament[],
	checked: CheckedTournament[],
	today: string,
	force: boolean
): EventTournament[] {
	const byKey = new Map(checked.map((c) => [c.key, c]))
	return candidates.filter((candidate) => {
		if (candidate.firstRound && candidate.firstRound > today) return false
		if (force) return true
		const state = byKey.get(candidate.key)
		const end = validDate(state?.endDate)
		if (!state?.gamesCheckedAt || !end) return true
		return state.gamesCheckedAt.slice(0, 10) < addDays(end, RECHECK_DAYS)
	})
}

/**
 * Lee la página del torneo y guarda el torneo y sus participantes. Null si es de
 * prueba por el nombre de la página (pruebas.ts) o si, por ese nombre y la
 * fecha, es de menores: con keys sólo se sabía
 * el slug, sin fecha, y el calendario quita el último paréntesis del título,
 * que puede ser el de los años de nacimiento («Cat. A (2019-2018-2017)»).
 * También si lo dice el rótulo de su pestaña en el grupo, que es otro nombre
 * que pone el organizador y puede decir lo que el título calla («Sub 12»).
 */
async function syncTournament(db: D1Database, candidate: EventTournament): Promise<SyncedTournament | null> {
	const url = `${INFO64_URL}/${candidate.key}`
	const page = await parseTournamentPage(await fetchText(url))
	const startDate = page.startDate ?? validDate(candidate.firstRound)
	const label = ownLabel(page.related, candidate.key)
	if (isMinorsTournament(page.name, startDate) || isMinorsTournament(label, startDate)) {
		console.log(`[info64] ${candidate.key}: de menores por su página; no se guarda`)
		return null
	}
	if (isTestTournament(page.name)) {
		console.log(`[info64] ${candidate.key}: de prueba por su página; no se guarda`)
		return null
	}
	const id = await upsertTournament(db, {
		source: SOURCE,
		key: candidate.key,
		type: candidate.type,
		name: page.name,
		city: page.city,
		startDate,
		endDate: page.endDate ?? validDate(candidate.lastRound),
		timeControl: page.timeControl,
		url,
		syncedAt: new Date().toISOString(),
		related: relatedGroup(page.related, candidate.key)
	})
	// Si lo parece, por el nombre, la ciudad o el rótulo, se apunta para revisarlo;
	// hasta entonces se guarda como los demás.
	const name = sensitiveName(page.name, page.city, label)
	if (name) await proposeSensitive(db, [{ source: SOURCE, key: candidate.key, name }])
	// En los torneos por equipos la página principal no trae jugadores: la
	// plantilla se guarda en su propio paso (syncTeamRoster).
	const kept = candidate.type === 'individual' && !(await replaceParticipations(db, id, page.players))
	if (kept) console.warn(`[info64] ${candidate.key}: la página no trae participantes; se conservan los guardados`)
	// Detrás de las que enlaza info64, las que ha encontrado la sincronización
	// de lichess (lichess/sync.ts) entre sus retransmisiones oficiales.
	const linked = await loadLinkedBroadcasts(db, id)
	return {
		id,
		key: candidate.key,
		name: page.name,
		city: page.city,
		startDate,
		timeControl: page.timeControl,
		players: page.players.length,
		broadcasts: [...new Set([...page.broadcasts, ...linked])],
		// Con los guardados conservados, las partidas se cruzan con ellos.
		participants: candidate.type === 'team' ? [] : kept ? undefined : page.players.map(toParticipant),
		avisos: Number(kept)
	}
}

/** Lo que guarda el paso «torneo» de la API: el torneo y la clasificación que llega con los participantes. */
interface ApiSynced {
	tournament: SyncedTournament
	/** Sin la ronda: la pone el paso de la clasificación (syncApiStandings). */
	standings: StandingsPage
}

/**
 * Guarda un torneo de la API con sus participantes (/players, o /teams con las
 * plantillas), pedidos antes de guardar nada: si la API falla, no queda un torneo
 * sin participantes. Null si es de menores por el nombre o el rótulo de su
 * pestaña, con su fecha, o de prueba por el nombre (pruebas.ts). Devuelve también la clasificación, que viene en la misma
 * respuesta y se guarda en su paso, tras los participantes.
 */
async function syncApiTournament(db: D1Database, t: ApiTournament): Promise<ApiSynced | null> {
	const label = ownLabel(t.related, t.key)
	if (isMinorsTournament(t.name, t.startDate) || isMinorsTournament(label, t.startDate)) {
		console.log(`[info64] ${t.key}: de menores por el nombre o el rótulo; no se guarda`)
		return null
	}
	if (isTestTournament(t.name)) {
		console.log(`[info64] ${t.key}: de prueba por el nombre; no se guarda`)
		return null
	}
	const { players, standings } = await fetchApiParticipants(t.key)
	const id = await upsertTournament(db, tournamentInput(t, new Date().toISOString()))
	// Si lo parece, por el nombre, la ciudad o el rótulo, se apunta para revisarlo;
	// hasta entonces se guarda como los demás.
	const name = sensitiveName(t.name, t.city, label)
	if (name) await proposeSensitive(db, [{ source: SOURCE, key: t.key, name }])
	const kept = !(await replaceParticipations(db, id, players))
	if (kept) console.warn(`[info64] ${t.key}: la API no trae participantes; se conservan los guardados`)
	// Lo guardado, no lo de la API: un dato que la API no trae (el ritmo de los de
	// equipos) se conserva, y lo necesita el cruce de las partidas.
	const context = await loadTournamentContext(db, id)
	// Detrás de las que cita info64 en la API, las que ha encontrado la pasada de
	// lichess y la de las partidas guardadas, que info64 puede citar sólo en su
	// texto libre: lo que la API no trae no se pierde.
	const linked = await loadLinkedBroadcasts(db, id)
	const stored = await loadGamesBroadcast(db, id)
	return {
		tournament: {
			id,
			key: t.key,
			name: context?.name ?? t.name,
			city: context?.city ?? t.city,
			startDate: context?.startDate ?? t.startDate,
			timeControl: context?.timeControl ?? t.timeControl,
			players: players.length,
			broadcasts: [...new Set([...t.broadcasts, ...linked, ...(stored ? [stored] : [])])],
			// Con los guardados conservados, las partidas se cruzan con ellos.
			participants: kept ? undefined : players.map(toParticipant),
			avisos: Number(kept)
		},
		standings
	}
}

function hasPoints(standings: StandingsPage): boolean {
	return standings.rows.some((r) => r.points > 0)
}

/**
 * Guarda la clasificación leída con los participantes, con tras qué ronda va: en
 * un individual con puntos, la primera de roundsToCheck con algún resultado (una
 * petición por ronda mirada) y, si no se sabe (la API no da el calendario o
 * ninguna tiene resultado), la guardada; en los de equipos, ninguna, como en la
 * página. Las rondas del torneo, las de la API. Devuelve false si una guarda de
 * replaceStandings no la ha dejado guardar.
 */
async function syncApiStandings(
	db: D1Database,
	t: ApiTournament,
	tournamentId: number,
	standings: StandingsPage
): Promise<boolean> {
	// Las fechas del calendario son de España.
	const today = madridDateTime(new Date()).slice(0, 10)
	const asks = t.type === 'individual' && hasPoints(standings)
	const round = asks
		? ((await fetchPlayedRound(t.key, roundsToCheck(t, today))) ?? (await loadStandingsRound(db, tournamentId)))
		: null
	const saved = await replaceStandings(db, tournamentId, t.type, { ...standings, round, rounds: t.roundCount })
	if (!saved) console.warn(`[info64] ${t.key}: la clasificación no casa con los participantes o no trae puntos; se conserva`)
	return saved
}

/** Plantillas de un torneo por equipos (/listing). Sin esa página, sin plantilla. */
async function syncTeamRoster(
	db: D1Database,
	tournament: SyncedTournament
): Promise<{ players: number; participants?: Participant[]; avisos: number }> {
	let players: TournamentPlayer[] = []
	try {
		players = await parseTeamListing(await fetchText(`${INFO64_URL}/${tournament.key}/listing`))
	} catch (error) {
		if (!(error instanceof HttpError && error.status === 404)) throw error
	}
	if (await replaceParticipations(db, tournament.id, players)) {
		return { players: players.length, participants: players.map(toParticipant), avisos: 0 }
	}
	console.warn(`[info64] ${tournament.key}: sin plantillas; se conservan las guardadas`)
	return { players: 0, avisos: 1 }
}

/** Lo que el cruce de partidas necesita de cada jugador del ranking o la plantilla. */
function toParticipant({ name, fideId, rating, title }: TournamentPlayer): Participant {
	return { name, fideId, rating, title }
}

/** Participantes para cruzar las partidas: los de la fuente o, si el paso no los trae, los guardados. */
async function participantsOf(db: D1Database, tournament: SyncedTournament): Promise<Participant[]> {
	return tournament.participants ?? (await loadParticipants(db, tournament.id))
}

/** Cruza, guarda y resume las partidas de una fuente. Si la guarda de saveGames no las deja guardar, avisa. */
async function storeGames(
	db: D1Database,
	tournament: SyncedTournament,
	parsed: ParsedGame[],
	source: GamesSource,
	replace: boolean
): Promise<GamesSummary> {
	const rows = buildGameRows(parsed, await participantsOf(db, tournament), tournament)
	const saved = await saveGames(db, tournament.id, rows, new Date().toISOString(), source, { replace })
	if (!saved) {
		console.warn(`[info64] ${tournament.key}: la lectura trae ${rows.length} partidas, menos de la mitad de las guardadas; se conservan`)
		return { ...NO_GAMES, avisos: 1 }
	}
	return {
		games: rows.length,
		identified: rows.reduce((n, r) => n + Number(r.whiteFideId !== null) + Number(r.blackFideId !== null), 0),
		illegal: parsed.filter((g) => g.illegalAt !== undefined).length,
		source: rows.length > 0 ? source.name : null
	}
}

const NO_GAMES: GamesSummary = { games: 0, identified: 0, illegal: 0, source: null }

async function syncGames(db: D1Database, tournament: SyncedTournament, replace: boolean): Promise<GamesSummary> {
	return storeInfo64Games(db, tournament, await parseGamesPage(await fetchText(`${INFO64_URL}/${tournament.key}/games`)), replace)
}

/** Las partidas por la API (/games): el mismo PGN que la página. */
async function syncApiGames(db: D1Database, tournament: SyncedTournament, replace: boolean): Promise<GamesSummary> {
	const pgn = parseApiGames(await fetchText(apiGamesUrl(tournament.key), API_HEADERS))
	return storeInfo64Games(db, tournament, pgn, replace)
}

/**
 * Guarda el PGN de info64 (null sin partidas). Sin partidas pero con
 * retransmisión, las deja para el paso de lichess (`deferred`).
 */
async function storeInfo64Games(
	db: D1Database,
	tournament: SyncedTournament,
	pgn: string | null,
	replace: boolean
): Promise<GamesSummary> {
	const parsed = pgn ? parseGames(pgn) : []
	// Una llave sin cerrar en un comentario se traga el resto del texto: chessops
	// no lanza y lee menos partidas de las que hay. Mejor no guardar nada.
	const expected = pgn ? eventHeaders(pgn) : 0
	if (parsed.length < expected) {
		console.warn(`[info64] ${tournament.key}: el PGN trae ${expected} partidas y sólo se leen ${parsed.length}; no se guarda`)
		await markGamesChecked(db, tournament.id, new Date().toISOString())
		return { ...NO_GAMES, avisos: 1 }
	}
	// Sin partidas en info64 pero con retransmisión: se guardan en el paso de lichess.
	if (parsed.length === 0 && tournament.broadcasts.length > 0) return { ...NO_GAMES, deferred: true }
	return storeGames(db, tournament, parsed, { name: SOURCE, url: null }, replace)
}

/**
 * Partidas de la primera retransmisión enlazada que exista y tenga partidas
 * de este torneo. Si alguna existe pero ninguna las tiene, el torneo queda
 * revisado y sin partidas, salvo que ya las tuviera (la guarda de saveGames).
 * Si ya no existe ninguna (lichess borra o hace privadas algunas), se
 * conservan las partidas guardadas: no hay fuente que las sustituya.
 */
async function syncBroadcastGames(
	db: D1Database,
	tournament: SyncedTournament,
	replace: boolean
): Promise<GamesSummary> {
	const participants = await participantsOf(db, tournament)
	let anyBroadcast = false
	for (const url of tournament.broadcasts) {
		const ref = parseBroadcastUrl(url)
		const tourId = ref && (await resolveTourId(ref))
		const pgn = tourId && (await fetchBroadcastPgn(tourId))
		if (!pgn) continue
		anyBroadcast = true
		const games = gamesOfTournament(parseGames(pgn), participants)
		if (games.length > 0) return storeGames(db, tournament, games, { name: 'lichess', url }, replace)
	}
	if (!anyBroadcast) {
		await markGamesChecked(db, tournament.id, new Date().toISOString())
		return NO_GAMES
	}
	return storeGames(db, tournament, [], { name: 'lichess', url: null }, replace)
}
