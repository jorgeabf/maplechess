// Un trozo del sitemap: /sitemap/paginas.xml, /sitemap/provincias.xml,
// /sitemap/{torneos|partidas}-recientes.xml o /sitemap/{jugadores|torneos|partidas}-{n}.xml,
// con hasta 50.000 URL. Uno que no está en el índice da 404.
import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'
import { provincePages, recentPages, sitemapCounts, sitemapPages } from '../../lib/db/sitemap'
import { notFound } from '../../lib/pgn-response'
import { parsePart, STATIC_PAGES, urlSet, xmlResponse } from '../../lib/sitemap'

export const GET: APIRoute = async ({ params, site, url }) => {
	const part = parsePart(params.parte)
	if (!part) return notFound()
	const base = site ?? url
	if (part.kind === 'paginas') return xmlResponse(urlSet(STATIC_PAGES.map((path) => ({ path })), base))
	if (part.kind === 'provincias') return xmlResponse(urlSet(await provincePages(env.DB), base))
	if (part.n === 'recientes') return xmlResponse(urlSet(await recentPages(env.DB, part.kind), base))
	if (part.n > (await sitemapCounts(env.DB)).parts[part.kind]) return notFound()
	return xmlResponse(urlSet(await sitemapPages(env.DB, part.kind, part.n), base))
}
