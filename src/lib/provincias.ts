// Las páginas de los torneos de cada provincia (/torneos/provincia/{provincia} y
// una por año): sus direcciones, cómo se nombran y cuáles se indexan. Las
// consultas, en db/tournaments.ts.
import { stripDiacritics } from './chess/names'
import { PROVINCE_NAME } from './toponimos'

/**
 * Torneos que necesita una de estas páginas para indexarse y entrar en el
 * sitemap: con menos, no dice casi nada que no diga ya la de cada torneo.
 */
export const PROVINCE_MIN_TOURNAMENTS = 5

export interface Province {
	/** Código del INE (tournaments.provincia). */
	code: string
	name: string
	/** Su trozo de la URL: «a-coruna». */
	slug: string
	/** Tras «en»: el nombre, con artículo si lo pide («las Islas Baleares»). */
	place: string
}

const BALEARES = '07'

/** Sin el artículo ni «Islas», que no cuentan para ordenar: A Coruña va en la C y Las Palmas, en la P. */
const sortName = (name: string) => name.replace(/^(?:A|La|Las|Islas) /, '')

/** Las provincias, con Ceuta y Melilla, por orden alfabético. */
export const PROVINCES: readonly Province[] = [...PROVINCE_NAME]
	.map(([code, name]) => ({
		code,
		name,
		slug: stripDiacritics(name).toLowerCase().replaceAll(' ', '-'),
		place: code === BALEARES ? `las ${name}` : name
	}))
	.sort((a, b) => sortName(a.name).localeCompare(sortName(b.name), 'es'))

const BY_SLUG = new Map(PROVINCES.map((p) => [p.slug, p]))
const BY_CODE = new Map(PROVINCES.map((p) => [p.code, p]))

export const provinceBySlug = (slug: string | undefined): Province | null => BY_SLUG.get(slug ?? '') ?? null
export const provinceByCode = (code: string | null): Province | null => BY_CODE.get(code ?? '') ?? null

/** La página de la provincia o, con `year`, la de ese año. */
export const provinceHref = (province: Province, year?: string): string =>
	`/torneos/provincia/${province.slug}${year ? `/${year}` : ''}`
