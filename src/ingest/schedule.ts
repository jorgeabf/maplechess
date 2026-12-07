// Tareas programadas (Cron Triggers). Las expresiones tienen que coincidir
// literalmente con las de wrangler.jsonc.
import { isoDate } from '../lib/dates'
import { dailyInstanceId } from './info64/sync'

// info64 pide que su robot le consulte sólo de madrugada (INFO64_HOURS en
// info64/sync.ts). Los crons van en UTC: a las 00:00 UTC son la 01:00 en
// invierno y las 02:00 en verano. La diaria (info64/diaria.ts) lee por la API
// los torneos cambiados desde la anterior y trae también los emparejamientos de
// los próximos días: los de la ronda de la mañana se publican casi siempre la
// noche antes.
export const CRON_INFO64_DAILY = '0 0 * * *'
export const CRON_LICHESS_DAILY = '30 6 * * *'
export const CRON_FIDE_MONTHLY = '0 6 3 * *'

export async function runScheduled(controller: ScheduledController, env: Env): Promise<void> {
	const today = isoDate(new Date(controller.scheduledTime))
	switch (controller.cron) {
		case CRON_INFO64_DAILY:
			await env.INFO64_SYNC.create({
				id: dailyInstanceId(today),
				params: { from: '', to: '', diaria: true }
			})
			break
		// Después de la de info64, que también pide a lichess: nunca dos a la vez
		// (si aún no ha terminado, la de lichess la espera).
		case CRON_LICHESS_DAILY:
			await env.LICHESS_SYNC.create({ id: `lichess-diario-${today}`, params: {} })
			break
		case CRON_FIDE_MONTHLY:
			await env.FIDE_SYNC.create({ id: `fide-${today}`, params: {} })
			break
		default:
			console.warn(`[cron] expresión sin tarea: ${controller.cron}`)
	}
}
