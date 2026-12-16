// Sitemap: el índice (/sitemap.xml) y sus trozos (/sitemap/{parte}.xml). Las
// consultas, en db/sitemap.ts.
import { canonicalHref } from './urls'

/** Máximo de URL por trozo, el del estándar (sitemaps.org). */
export const SITEMAP_SIZE = 50_000

/** Trozos que salen de D1. Cada uno es también la ruta de sus páginas: /jugadores/{id}. */
export const SITEMAP_KINDS = ['jugadores', 'torneos', 'partidas'] as const
export type SitemapKind = (typeof SITEMAP_KINDS)[number]

/**
 * Trozos con sólo lo reciente (RECENT_DAYS), que también está en los demás. Son
 * pequeños y van con su fecha en el índice, para que un buscador encuentre lo
 * nuevo sin releer los grandes. Uno por tipo: Search Console da las indexadas
 * de cada trozo.
 */
export const RECENT_KINDS = ['torneos', 'partidas'] as const
export type RecentKind = (typeof RECENT_KINDS)[number]

/** Días desde el fin de un torneo en los que cuenta como reciente; también los que siguen o están por jugar. */
export const RECENT_DAYS = 90

/** Trozos únicos: las páginas fijas y los torneos por provincia (lib/provincias.ts). */
const SINGLE_KINDS = ['paginas', 'provincias'] as const

/** Un trozo: uno único, lo reciente de un tipo o el n-ésimo (desde 1) de un tipo. */
export type SitemapPart =
	| { kind: 'paginas'; n?: undefined }
	| { kind: 'provincias'; n?: undefined }
	| { kind: RecentKind; n: 'recientes' }
	| { kind: SitemapKind; n: number }

/** Páginas fijas que se indexan; las búsquedas no (robots.txt). */
export const STATIC_PAGES = [
	'/',
	'/jugadores',
	'/partidas',
	'/torneos',
	'/torneos/campeones',
	'/acerca',
	'/privacidad',
	'/aviso-legal'
]

export function partName(part: SitemapPart): string {
	return part.n === undefined ? part.kind : `${part.kind}-${part.n}`
}

/** El trozo de un nombre («partidas-3», «torneos-recientes»); null si no es ninguno. */
export function parsePart(name: string | undefined): SitemapPart | null {
	const single = SINGLE_KINDS.find((kind) => name === kind)
	if (single) return { kind: single }
	const recent = RECENT_KINDS.find((kind) => name === `${kind}-recientes`)
	if (recent) return { kind: recent, n: 'recientes' }
	const match = /^(jugadores|torneos|partidas)-([1-9]\d{0,5})$/.exec(name ?? '')
	return match ? { kind: match[1] as SitemapKind, n: Number(match[2]) } : null
}

/** Todos los trozos, con `counts` trozos de cada tipo (sitemapCounts). */
export function sitemapParts(counts: Record<SitemapKind, number>): SitemapPart[] {
	return [
		...SINGLE_KINDS.map((kind) => ({ kind })),
		...RECENT_KINDS.map((kind) => ({ kind, n: 'recientes' as const })),
		...SITEMAP_KINDS.flatMap((kind) => Array.from({ length: counts[kind] }, (_, i) => ({ kind, n: i + 1 })))
	]
}

const XML_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
const escapeXml = (text: string) => text.replace(/[&<>"']/g, (c) => XML_ENTITIES[c])

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'
const XMLNS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'

const lastmodTag = (date: string | null | undefined) => (date ? `<lastmod>${escapeXml(date)}</lastmod>` : '')

/**
 * Índice con los trozos, en el dominio (`site`). Los recientes llevan `updated`,
 * la fecha de los totales (sitemapCounts); los demás no: de los grandes casi
 * ninguno cambia y no se sabe cuál, y la lista de provincias y años, tampoco.
 */
export function sitemapIndex(parts: SitemapPart[], site: URL, updated: string | null = null): string {
	const entries = parts.map((part) => {
		const loc = escapeXml(canonicalHref(`/sitemap/${partName(part)}.xml`, site))
		return `<sitemap><loc>${loc}</loc>${lastmodTag(part.n === 'recientes' ? updated : null)}</sitemap>\n`
	})
	return `${XML_HEAD}<sitemapindex ${XMLNS}>\n${entries.join('')}</sitemapindex>\n`
}

/** Una página de un trozo: su ruta y el día en que cambió (YYYY-MM-DD), si se sabe. */
export interface SitemapPage {
	path: string
	lastmod?: string | null
}

/**
 * Trozo con las páginas de `pages`, en su URL canónica: la misma que da Base.
 * Google sólo hace caso de lastmod si es fiable: lo llevan los torneos de
 * info64 (changedSql, en db/sitemap.ts). Ignora changefreq y priority.
 */
export function urlSet(pages: Iterable<SitemapPage>, site: URL): string {
	const entries: string[] = []
	for (const { path, lastmod } of pages)
		entries.push(`<url><loc>${escapeXml(canonicalHref(path, site))}</loc>${lastmodTag(lastmod)}</url>\n`)
	return `${XML_HEAD}<urlset ${XMLNS}>\n${entries.join('')}</urlset>\n`
}

/** Respuesta XML. No depende de la cookie yo: se puede guardar una hora. */
export function xmlResponse(body: string): Response {
	return new Response(body, {
		headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }
	})
}
