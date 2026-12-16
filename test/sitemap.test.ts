import { describe, expect, it } from 'vitest'
import { parsePart, partName, sitemapIndex, sitemapParts, urlSet, xmlResponse } from '../src/lib/sitemap'

const site = new URL('https://maplechess.es')

describe('parsePart', () => {
	it('las páginas fijas y los trozos numerados desde 1', () => {
		expect(parsePart('paginas')).toEqual({ kind: 'paginas' })
		expect(parsePart('provincias')).toEqual({ kind: 'provincias' })
		expect(parsePart('jugadores-1')).toEqual({ kind: 'jugadores', n: 1 })
		expect(parsePart('torneos-2')).toEqual({ kind: 'torneos', n: 2 })
		expect(parsePart('partidas-12')).toEqual({ kind: 'partidas', n: 12 })
		expect(parsePart('torneos-recientes')).toEqual({ kind: 'torneos', n: 'recientes' })
		expect(parsePart('partidas-recientes')).toEqual({ kind: 'partidas', n: 'recientes' })
		for (const name of ['paginas', 'provincias', 'jugadores-1', 'partidas-12', 'torneos-recientes']) expect(partName(parsePart(name)!)).toBe(name)
	})

	it('nada más', () => {
		for (const name of ['', 'partidas', 'partidas-0', 'partidas-01', 'partidas-1.xml', 'PARTIDAS-1', 'otros-1', 'paginas-1', 'partidas-1234567', 'jugadores-recientes', 'recientes', 'provincias-1'])
			expect(parsePart(name), name).toBeNull()
		expect(parsePart(undefined)).toBeNull()
	})
})

describe('sitemapParts', () => {
	it('las páginas fijas, las provincias, lo reciente y, de cada tipo, sus trozos', () => {
		expect(sitemapParts({ jugadores: 2, torneos: 1, partidas: 0 }).map(partName)).toEqual([
			'paginas',
			'provincias',
			'torneos-recientes',
			'partidas-recientes',
			'jugadores-1',
			'jugadores-2',
			'torneos-1'
		])
	})
})

describe('XML', () => {
	it('el índice enlaza los trozos en el dominio', () => {
		expect(sitemapIndex([{ kind: 'paginas' }, { kind: 'partidas', n: 1 }], site)).toBe(
			'<?xml version="1.0" encoding="UTF-8"?>\n' +
				'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
				'<sitemap><loc>https://maplechess.es/sitemap/paginas.xml</loc></sitemap>\n' +
				'<sitemap><loc>https://maplechess.es/sitemap/partidas-1.xml</loc></sitemap>\n' +
				'</sitemapindex>\n'
		)
	})

	it('en el índice, sólo los recientes llevan la fecha de la última pasada, si la hay', () => {
		const parts = sitemapParts({ jugadores: 1, torneos: 1, partidas: 1 })
		const dated = sitemapIndex(parts, site, '2026-12-16T00:04:23.645Z').split('\n').filter((line) => line.includes('<lastmod>'))
		expect(dated).toEqual(
			['torneos', 'partidas'].map(
				(kind) =>
					`<sitemap><loc>https://maplechess.es/sitemap/${kind}-recientes.xml</loc><lastmod>2026-12-16T00:04:23.645Z</lastmod></sitemap>`
			)
		)
		expect(sitemapIndex(parts, site)).not.toContain('lastmod')
	})

	it('una página lleva su fecha, si se sabe', () => {
		const xml = urlSet([{ path: '/torneos/1', lastmod: '2026-10-18' }, { path: '/torneos/2', lastmod: null }], site)
		expect(xml).toContain('<url><loc>https://maplechess.es/torneos/1</loc><lastmod>2026-10-18</lastmod></url>\n')
		expect(xml).toContain('<url><loc>https://maplechess.es/torneos/2</loc></url>\n')
	})

	it('cada trozo da la URL canónica de sus páginas, escapada', () => {
		expect(urlSet([{ path: '/' }, { path: '/acerca/' }, { path: '/a&b' }], site)).toBe(
			'<?xml version="1.0" encoding="UTF-8"?>\n' +
				'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
				'<url><loc>https://maplechess.es/</loc></url>\n' +
				'<url><loc>https://maplechess.es/acerca</loc></url>\n' +
				'<url><loc>https://maplechess.es/a&amp;b</loc></url>\n' +
				'</urlset>\n'
		)
		expect(urlSet([], site)).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>')
	})

	it('se sirve como XML y se puede guardar', () => {
		const res = xmlResponse('<urlset/>')
		expect(res.headers.get('Content-Type')).toBe('application/xml; charset=utf-8')
		expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600')
	})
})
