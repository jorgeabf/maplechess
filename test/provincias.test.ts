import { describe, expect, it } from 'vitest'
import { provinceByCode, provinceBySlug, provinceHref, PROVINCES } from '../src/lib/provincias'

describe('PROVINCES', () => {
	it('las 50 provincias, Ceuta y Melilla, cada una con su dirección', () => {
		expect(PROVINCES).toHaveLength(52)
		expect(new Set(PROVINCES.map((p) => p.slug)).size).toBe(52)
		for (const { slug } of PROVINCES) expect(slug).toMatch(/^[a-z]+(-[a-z]+)*$/)
	})

	it('por orden alfabético, sin contar las tildes, el artículo ni «Islas»', () => {
		const names = PROVINCES.map((p) => p.name)
		expect(names.slice(0, 9)).toEqual([
			'Álava',
			'Albacete',
			'Alicante',
			'Almería',
			'Asturias',
			'Ávila',
			'Badajoz',
			'Islas Baleares',
			'Barcelona'
		])
		const after = (a: string, b: string) => expect(names.indexOf(a), `${a} tras ${b}`).toBe(names.indexOf(b) + 1)
		after('A Coruña', 'Córdoba')
		after('Las Palmas', 'Palencia')
		after('La Rioja', 'Pontevedra')
	})
})

describe('las direcciones', () => {
	it('van sin tildes ni espacios, y vuelven a su provincia', () => {
		const slugs = { '01': 'alava', '07': 'islas-baleares', '15': 'a-coruna', '38': 'santa-cruz-de-tenerife', '48': 'bizkaia' }
		for (const [code, slug] of Object.entries(slugs)) {
			expect(provinceByCode(code)?.slug).toBe(slug)
			expect(provinceBySlug(slug)?.code).toBe(code)
		}
	})

	it('la de la provincia y la de un año', () => {
		const valencia = provinceByCode('46')!
		expect(provinceHref(valencia)).toBe('/torneos/provincia/valencia')
		expect(provinceHref(valencia, '2025')).toBe('/torneos/provincia/valencia/2025')
	})

	it('lo que no es una provincia, null', () => {
		for (const slug of [undefined, '', 'Valencia', 'álava', 'cataluna', '46']) expect(provinceBySlug(slug), slug).toBeNull()
		for (const code of [null, '', '99', 'valencia']) expect(provinceByCode(code), String(code)).toBeNull()
	})

	it('con artículo, sólo las que lo piden', () => {
		expect(provinceByCode('07')?.place).toBe('las Islas Baleares')
		expect(provinceByCode('26')?.place).toBe('La Rioja')
		expect(provinceByCode('46')?.place).toBe('Valencia')
	})
})
