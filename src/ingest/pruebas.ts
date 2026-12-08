// Torneos de prueba de info64 que no se guardan (decidido por Jorge el
// 8-dic-2026): los que llevan el nombre que pone Vega por defecto
// («myTournament», y «myTournament_2»…) o se llaman «test». Sus participantes
// son «a», «b»… o de prueba, sin partidas, pero cada uno salía publicado e
// indexable: el 8-dic había 11 guardados, casi todos de los torneos sin
// calendario. Por el nombre entero, sin más: la ciudad «myTown» la dejan también
// torneos de verdad (25 ese día), y «prueba» es también la etapa de un circuito.
// Lo guardado, el reprocesado {"pruebas":true}.

const TEST_NAME = /^(?:mytournament(?:_\d+)?|test)$/i

/** ¿Es un torneo de prueba, por su nombre? */
export function isTestTournament(name: string): boolean {
	return TEST_NAME.test(name.trim())
}
