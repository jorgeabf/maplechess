# Decisiones de MapleChess

La historia, las medidas, los casos concretos y el detalle de cada página que salieron del `CLAUDE.md` el 30-oct-2026, bajo sus mismos títulos. Cada viñeta va entera, tal como estaba, con las de encima para situarla. Antes de cambiar algo de una sección, lee aquí la suya. Las reglas están también, más cortas, en el `CLAUDE.md`: si dicen cosas distintas, manda el `CLAUDE.md`.

## Stack

### Workflows

- **Workflows** para la ingesta: `INFO64_SYNC` (`src/ingest/info64/sync.ts`), `LICHESS_SYNC` (`src/ingest/lichess/sync.ts`), `FIDE_SYNC` (`src/ingest/fide/sync.ts`), `FCA_IMPORT` (`src/ingest/fca/sync.ts`) y `SICHESS_IMPORT` (`src/ingest/sichess/sync.ts`), estos dos sólo a mano (ver «Fuentes de datos»). Crons en `wrangler.jsonc` y `src/ingest/schedule.ts`: las expresiones tienen que coincidir.
  - Clasificación (tabla `standings`, migración 0011): `INFO64_SYNC` lee `/{slug}/standings` de cada torneo tras sus participantes, en su paso. Una pasada de sólo emparejamientos (`'only'`) la relee en los torneos ya empezados con ronda próxima, para prepararla con la de la ronda anterior; la diaria no, porque ya la ha leído en la ventana. Si falla o una guarda no la deja guardar, es un aviso, y las partidas se leen igual. Los torneos propios de lichess no tienen: su API sólo cuenta las partidas retransmitidas y no aplica los desempates del torneo.
    - En los individuales no se guarda el jugador: la página lo toma de `participations` por su número inicial (`start_rank`), ya sin el año de los menores y con los retirados anonimizados. En los de equipos, el nombre y el ELO medio de cada equipo.
    - Título (`standingsHeading` en `src/lib/db/standings.ts`): «Clasificación final» si va tras la última ronda; si no, «Clasificación tras la ronda X». Los de equipos no dicen la ronda: final si ya ha pasado la fecha de fin y, mientras dura, «Clasificación». La regla de «final» es `standingsOver`, que usa también la ficha del jugador (`standingProgress`).
    - `{"standings":"only"}` sólo la lee, de los torneos de info64 guardados que empiezan en la ventana o de los de `keys`, sin calendario ni partidas: para cargar la de los torneos que ya no se releen. Sus ventanas encadenadas se llaman `info64-clasificacion-…`, porque las `info64-…` de la carga inicial ya existen y la cadena se pararía al encontrarlas.

#### info64 sólo de madrugada

- **info64 sólo de madrugada** (lo pidió su administración el 25-oct-2026: fuera de 00:00–06:00 puede responder 429). La diaria va a las 00:00 UTC, que es la 01:00 de Madrid en invierno y las 02:00 en verano. La del calendario tardaba unos 20 minutos (unas 434 peticiones) y, con los torneos sin calendario, algo más de una hora; la de la API lee sólo los cambiados (unos 75 la noche del 4-dic) y, la noche del lunes, la lista entera (ver «La diaria por la API»): su duración, sin medir aún. Cualquier pasada de `INFO64_SYNC` lanzada a otra hora, también a mano o encadenada, espera a las 00:05 antes de pedir nada (`INFO64_HOURS`, `msUntilInfo64Hours`): una que empieza después de las 05:00, a la noche siguiente. Las pasadas de sólo emparejamientos de las 15:00 y las 22:00 se quitaron por eso.

#### Emparejamientos

- Emparejamientos: con `pairings`, `INFO64_SYNC` lee además la próxima ronda de los torneos individuales que juegan en los próximos 8 días (tabla `pairings`, sólo una ronda por torneo). La diaria lo hace con `'also'`: la ronda de la mañana se empareja casi siempre la noche antes. Se pierde la ronda de la tarde de los días con dos rondas, que se empareja hacia las 14:00. Con `'only'` (a mano) sólo lee los emparejamientos. Los torneos que aún no han empezado se guardan antes, para tener su ranking inicial.

#### `LICHESS_SYNC`

- `LICHESS_SYNC` (06:30 UTC): retransmisiones oficiales de lichess con jugadores españoles, aunque info64 no las enlace. Mira las activas y las terminadas desde la pasada anterior (`/api/broadcast/top`; los grupos se expanden con `/api/broadcast/{id}`). De cada retransmisión nueva pide los jugadores y, si hay españoles, el torneo y el PGN. Luego busca el torneo de info64 por los FIDE ID de los participantes y las fechas, con `findInfo64Tournament` (al menos 2 españoles y la mitad):
  - torneo de info64 sin partidas: queda **enlazado**. Sus partidas van a ese torneo y `syncTournament` suma la retransmisión a las que enlaza info64 (`loadLinkedBroadcasts`);
  - torneo de info64 con partidas: **duplicado**, no se toca;
  - sin torneo en info64: torneo **propio** con `source = 'lichess'`, sólo con las partidas en las que juega algún español. Antes se quitan las que ya estén en otro torneo: mismos FIDE ID y colores, a ±3 días (`gamesStoredElsewhere`).
  Lo decidido queda en `lichess_tours`. Las propias se releen cada día hasta que terminan; las que no tienen españoles, una vez más al terminar. Si a esa hora sigue la diaria de info64, que también pide a lichess, la espera.

#### `GAMES_REPROCESS`

- `GAMES_REPROCESS` (`src/ingest/reprocess.ts`) recalcula desde el PGN guardado y el ritmo del torneo las columnas derivadas (`opening_moves`, `time_class` y `clocks`, con `derivedColumns()` de `src/ingest/games.ts`, la misma función que usa la ingesta) y, del torneo, cuántas de sus partidas son de lichess (`lichess_games`, ver «Licencia CC BY-SA 4.0»). Además aplica a lo guardado la regla de los nombres de los menores (ver «Menores»): en las partidas (columnas y cabeceras `White`/`Black` del PGN, como texto), los participantes y los emparejamientos, y borra los torneos sensibles, los de menores, los de prueba y los repetidos (ver «Torneos sensibles», «Torneos de menores», «Torneos de prueba» y «Torneos repetidos»). Y quita los FIDE ID inverosímiles de los participantes, las partidas (columnas y cabeceras del PGN) y los emparejamientos, antes de la columna Fed. (ver «FIDE ID inverosímiles»). Y deja en la columna Fed. de los participantes sólo los códigos de federación (ver «Menores»). Y vuelve a decidir dónde se juega cada torneo (ver «Buscar torneos por sitio»). Se lanza a mano tras una migración que añade una de esas columnas o cambia cómo se calcula, o si cambia esa regla.

### Ajedrez

- **Ajedrez:** `chessops` (PGN, SAN, FEN) en servidor y cliente, `@lichess-org/chessground` (tablero) y Stockfish 19 *lite single-thread* en un Web Worker.
  - Al ser de un solo hilo, no necesita cabeceras COOP/COEP.
  - Cada búsqueda para en la profundidad 22 o a los 10 s, lo que llegue antes (`ENGINE_DEPTH` y `ENGINE_TIME_MS` en `motor.ts`): con un hilo, la 22 de una posición táctica eran 34 s en escritorio, y en un móvil, de uno a dos minutos. Con la pestaña oculta se para y, al volver, sigue si no había terminado (`onVisibility` en `panel-motor.ts`).
    - Terminada la búsqueda, «Seguir analizando» en la línea de estado sigue con esa posición sin topes (`go infinite`) hasta pasar a otra. Mientras dura, el mismo botón queda inactivo y dice «sin límite»: explica por qué no para y no pierde el foco. Es un verbo porque es una acción, y no «análisis infinito», que es el nombre de un modo y promete algo que no ocurre: para al cambiar de jugada.
    - Con el panel por debajo de 18rem, la línea de estado guarda siempre dos renglones (`min-block-size: 2lh`, en `PanelMotor.astro`). Terminada la búsqueda, «Seguir analizando» la partía en dos, y el panel crecía y encogía 18 px con cada jugada. Pide unos 258 px con Segoe UI; el margen es para otras fuentes.
    - Una búsqueda que vuelve a empezar en la misma posición (sin límite, al volver a la pestaña) parte de cero: la tabla de transposiciones apenas acorta. Las líneas que ya se ven se quedan hasta que las supera (`shown`).

#### Piezas propias

- **Piezas propias** (`src/assets/pieces/maple/`, en lugar de las cburnett de chessground; decididas con Jorge el 7-nov-2026): el juego «Libro», piezas de diagrama de un libro de ajedrez, en blanco y negro puros. Las pone `components/visor/board.css`, y Vite las incrusta en ese CSS.
  - **Por qué:** piezas más familiares, separar los bandos y quitar el borde que se veía raro. Sustituyen a «Torneado y taracea» (24-oct-2026), de perfiles de torno, con un filete claro por fuera de las negras.
  - **Cómo se dibujaron:** con cburnett y mpchess a la vista y midiendo contra cburnett, sin abrir sus trazados. La IoU centrada de las siluetas con cburnett es de 0,759 de media y de 0,861 en la que más se parece, la torre.
  - Las genera `scripts/piezas.mjs` (`node scripts/piezas.mjs [pieza…] [--muestra <carpeta>]`): un módulo por pieza (`scripts/piezas/<pieza>.mjs`) sobre lo común (`scripts/piezas/comun.mjs`: lienzo de 100, grosores, molduras, colores de los tokens, `torno()`). Escribe también las figuras de la notación (`scripts/piezas/figuras/`) y, con `--muestra`, una hoja para comparar en el tablero real (`muestra.mjs`).
  - **Visibilidad:** blanco y negro puros (`--board-piece-light`, `--board-piece-ink`). Las blancas llevan relleno blanco y contorno negro. Las negras son macizas, con la misma silueta y sin encoger; sus juntas, líneas blancas que no tocan el borde.
  - **La cruz y el buzón,** a petición de Jorge sobre el tablero: el palo horizontal de la cruz, centrado en lo que asoma sobre la corona, porque más arriba parecía la de una lápida, y relleno de blanco en el rey blanco, con la misma silueta que el negro. El buzón del alfil, de 7,3 u de boca a 9,4 y de 14,3 de fondo a 16,2: uno que llegaba al eje dejaba la derecha de la mitra en una cuña fina.
  - **El caballo,** también a petición de Jorge: dos mechones y dos pelos en la crin, porque con tres y tres era lo más cargado del juego. En el negro, la mejilla hace el recorrido de la del blanco, de grueso uniforme, en lugar de un creciente que separaba peor la cabeza de la crin. Frente a la tinta, y a 32 px a 1×, su píxel más claro da 18,3:1, y el mejor de cada fila, de 8 a 18,3:1. Lo más débil de la negra es el pelo de abajo: su píxel más claro da 3,3:1 a 32 px y 6,6:1 a 41.
  - **La casilla oscura** (`--board-dark`, `#877259`) es otra madera: `--walnut` se queda en la marca (el logo, los iconos y la tarjeta para compartir, cuya franja ya no son las casillas del tablero). Blanco y negro puros dan 4,58:1 sobre ella, y queda a 3,51:1 del arce.
  - **La casilla elegida:** `--board-selected` al 30 %, porque una pieza negra sobre la casilla oscura baja de 3:1 a partir del 32 %. La marca un anillo interior de `--board-dest`, a 12,4:1 del arce y a 3,53:1 de la casilla oscura, que pasa el 3:1 frente a las casillas de al lado. Mide 3 px (`--mark-width`): de 32 a 72 px por casilla, del 9,4 al 4,2 %, y el 6 % de la maqueta a 50 px. Con `cqi` sería exacto, pero pide `container-type`, con su contención, en la caja del tablero, alrededor de chessground, por 1,3 px como mucho. Un destino, al pasar por encima, se marca igual: con el tinte al 30 % y sin anillo, se quedaría a 1,85:1 en el arce y a 1,48:1 en la oscura.
  - **Las coordenadas,** de 9 px fijos, quedan debajo de la pieza. La corona de la dama llega a la esquina del número: tapaba un 7 % a 42 px por casilla, un 12 % a 40 y un 29 % a 35, y las piezas anteriores, nada. Por eso el número va con `line-height: 1`, 2 px más arriba, y no se bajaron las bolas de la corona (decidido con Jorge el 7-nov-2026, entre esto, bajarlas y las dos cosas). Queda libre desde 40 px; tapa un 3 % a 35, un 17 % a 31 y un 32 % a 26 (una ventana de 250 px, o de 375 con la letra al 150 %). Las letras, desde 40 px, como con las piezas anteriores. A cambio, mientras una casilla de la columna a está elegida, su número pisa el anillo: del 14 al 49 % de su tinta, y el de una casilla clara se funde con él (1,32:1).
  - `piezas.mjs` mide con resvg, a 32 y 41 px a 2× y a 56 y 72 a 1×, y sale con error si ni el borde ni el cuerpo dan 7:1 sobre el arce, 4,5:1 sobre la casilla oscura y 3:1 en las casillas marcadas, o si una SVG llega a 4 KB (dejaría de incrustarse). Hoy, 16,1:1 y 4,58:1.
  - El borde se mide como el mejor contraste a menos de un grosor de contorno en cada punto de la orilla: un anillo fijo dependía de cómo caían los bordes en los píxeles. resvg da los píxeles premultiplicados.

#### `scripts/copy-engine.mjs`

- `scripts/copy-engine.mjs` (postinstall) copia el motor a `public/engine/<versión>/`, que no se versiona. La carpeta es la versión del paquete `stockfish`, que `motor.ts` lee de su `package.json`, y `public/_headers` la sirve con caché inmutable de un año. Si `copy-engine.mjs` pasa a copiar otra build sin que cambie la versión, hay que cambiar también el nombre de la carpeta: con `immutable`, los navegadores se quedarían con la anterior. La licencia queda fuera, en `public/engine/Copying.txt`, porque `/acerca` la enlaza. El código de la versión lo enlazan `/acerca` y `/aviso-legal` con `ENGINE_SOURCE` (`src/lib/licenses.ts`): la etiqueta `v<versión>` de stockfish.js.

#### Notación

- Notación: SAN en inglés («Nf3»), siempre escrita con `formatMove` y `formatLine` de `src/lib/format.ts` («34…Qxc3 35.Qa4»), también las variantes del motor. Las letras en castellano no: «cxd4» y «Cxd4» sólo se distinguen por la mayúscula, y «Re1» es rey en castellano y torre en inglés.
  - **Con figuras** (decidido con Jorge el 24-oct-2026): una fuente propia, «Figuras» (`src/assets/fonts/figuras.woff2`), dibuja las mayúsculas K, Q, R, B y N como las piezas del tablero.
    - El DOM sigue diciendo «Nf3»: copiar, el PGN y los lectores de pantalla no cambian, y sin la fuente se ven las letras.
    - Los caracteres de ajedrez (♘) no valen: iOS y Android los pintan como emoji.
  - La ponen `--font-moves` y `--font-moves-serif`, en la regla que ya tiene cada elemento que muestra jugadas: la lista, la franja de la variante, la jugada actual, el motor, el explorador y el dossier. Una clase global, en `@layer base`, perdería frente a ellas.
  - La prosa y los nombres siguen con letras: los nombres de apertura, los comentarios del PGN y el tooltip del gráfico de evaluación.
    - En el cruce del dossier, las jugadas van en su propio `<span>`, fuera de la frase: con la fuente en la frase entera, las mayúsculas de los nombres saldrían como piezas.
    - El NAG 146 (la novedad, una «N») se queda en letra (`.glyph`).
    - **Los consejos de lichess** que traduce la web («Mejor Qxc3.», `translateAdvice`) sí van con figuras, enteros (`advice` en `GameComment`): sus frases no llevan K, Q, R, B ni N mayúsculas, y un test lo comprueba. Una frase nueva en `LICHESS_JUDGMENTS` tiene que cumplirlo.
  - Escala intermedia: el rey a 0,88 em, cada figura a 0,88 × √(su alto / el del rey), y 0,04 em a cada lado. Jorge eligió primero 0,76 y, con las figuras definitivas, 0,88: a 0,76 el rey del motor se quedaba en unos 10 px en el escritorio. Con 0,88, en el motor (a `--text-s`, como la tabla del explorador o la variante propia), el rey mide 12,3 px y la torre 11,5. Medido el 7-nov-2026 con el juego «Libro», una lista de 43 jugadas ocupa un 4 % más de ancho que con letras y un 3,2 % más que con las figuras de antes.
  - Pesa 1,2 KB: Vite la incrusta en el CSS como `data:`, de ahí el `font-src 'self' data:` de la CSP. Con `font-display: block` no asoma la letra. El script falla si llega a 4 KB.
  - Las figuras salen de las piezas (`scripts/piezas/figuras/`). Si cambia una, `node scripts/piezas.mjs <pieza>` y `python scripts/fuente-figuras.py`.

#### Flechas

- Flechas: la mejor jugada del motor, en `paleBlue` en el visor y en el explorador; la vista previa (una jugada del explorador, la línea del motor señalada), en `paleGrey`. Nunca en verde, que es el de los resultados.

#### Tablero pintado en el servidor, en el explorador

- **Tablero pintado en el servidor, en el explorador** (`components/visor/Tablero.astro` y `src/lib/chess/tablero.ts`; decidido con Jorge el 25-oct-2026): el explorador pinta la posición con el mismo marcado que chessground 10.4 (`cg-board`, `piece`, `square` y `coords`). Cada pieza lleva un `transform: translate` en tantos por ciento de su casilla, que la CSP admite en `style-src-attr`. Después chessground se monta en el mismo `.board`.
  - Así se ve desde el primer pintado, también sin JavaScript. Cada jugada es una página nueva, y en un móvil lento el tablero tardaba de 0,2 a 0,9 s en aparecer en cada clic.
  - En frío, el primer pintado llega unos 0,15 s más tarde, porque las SVG de las piezas se preparan antes de pintar.
  - Si chessground cambia de versión, hay que comprobar que su marcado siga siendo el mismo.
  - En el visor no se usa: el servidor no ve el `#j` del enlace (ver «Antes de montarse chessground»).

## Estructura

### `src/ingest/`

- `src/ingest/`: ingesta. Se divide en:

#### `info64/parse.ts`

- `info64/parse.ts`: HTMLRewriter.

#### `lichess/api.ts`

- `lichess/api.ts`: API de retransmisiones; `lichess/sync.ts`: el Workflow de las oficiales con españoles.

#### `fide/`

- `fide/`: lista FIDE.

#### `fca/`

- `fca/`: el archivo de partidas de la Federación Cántabra (ver «Fuentes de datos»).

#### `nombres.ts`

- `nombres.ts`: el nombre que se guarda, sin el año de los menores (`publicName`, ver «Menores») ni el de quien lo ha ocultado (`withoutHiddenYear`, ver «Ocultar el sexo o el año»).

#### `federaciones.ts`

- `federaciones.ts`: la columna Fed. que se guarda, sólo con códigos de federación (ver «Menores»).

#### Torneos sensibles

- **Torneos sensibles** (`sensibles.ts`; tabla `torneos_sensibles`, migración 0012): los que revelan un dato de salud de quien juega (art. 9 RGPD), como los de ciegos (FEDC, clasificatorios de la ONCE), sordos (FEDS, ICCD) o discapacidad física (IPCA) y los campeonatos de ajedrez inclusivo; o un dato penal (art. 10), los de una prisión. **No se guardan** (decidido el 23-oct-2026): anonimizarlos como a los retirados no bastaba, porque con el ELO, la ronda y la mesa la fuente dice quién es cada uno.
  - Se deciden a mano, por `source` y `source_key`: `excluido` 1, no se guarda; 0, se guarda como los demás; NULL, por revisar.
  - La ingesta se los salta antes de pedir nada: info64 (la ventana, `keys`, los emparejamientos y la clasificación) y lichess, también con `force`.
  - Los que lo parecen por el nombre o la ciudad (`looksSensitive`, en castellano, inglés, catalán y gallego) los apunta por revisar la ingesta al guardarlos (info64, torneos propios de lichess y el archivo de Cantabria) y, mientras, los guarda como los demás. `/api/estado` da entonces la alarma (ver «Producción»). Cómo revisarlos, en la guía de operación.
    - «A la ciega» y «a la cega» no cuentan: es jugar sin ver el tablero. El 23-oct-2026 cinco torneos así (el Desafío a la Ciega de València y el Pablo Morán de Oviedo) dieron la alarma y se marcaron con 0.
    - «Parainclusivo», junto, cuenta desde el 25-oct-2026: los I y II Juegos Parainclusivos de la Comunidad de Madrid (2018 y 2019) se colaban.
  - El reprocesado (`{"sensibles":true}`, `applySensitive`) borra los marcados, con sus partidas, participantes, emparejamientos y clasificación en cascada, y apunta los guardados que lo parecen y no están en la tabla.
  - **Sus retransmisiones de lichess:** borrado un torneo de info64, la pasada de lichess no reconocería su retransmisión (ya no hay participantes con los que cruzarla) y la guardaría como torneo propio. Por eso, antes de borrar, el reprocesado marca también (`source` `lichess`, `excluido` 1) las que esa pasada ha decidido del torneo (`lichess_tours`) y la que enlaza info64, de la que salen sus partidas (`games_source_url`). Si el enlace es de una ronda, pregunta a lichess de qué torneo es (`resolveTourId`); por eso el paso lleva los reintentos de lichess. Una ya revisada con 0 no cambia.
    - Queda un hueco: una retransmisión que nadie había enlazado antes de borrar el torneo. Si el nombre o el sitio lo parecen, se apunta; si no, se guardaría.
  - Los benéficos («Jaque al Alzheimer», «Blitz solidario…») y los abiertos a todos no revelan nada de quien juega, salvo si juegan internos de una prisión: el detector no los mira, o se marcan con 0.
    - Tampoco los inclusivos en los que juegan juntas personas con y sin discapacidad, si no la separan en categorías ni en premios (decidido por Jorge el 25-oct-2026): el de La Serranía en Alpuente (de 2024 a 2026, con categorías sólo por edad) y los Juegos Parainclusivos de Madrid van con 0. Los Campeonatos de España de ajedrez inclusivo, con 1: sus premios van por grado de discapacidad.
  - **Los de una prisión** (decidido por Jorge el 7-nov-2026): revelan un dato penal (art. 10 RGPD) y no se guardan, con 1, si juegan internos, aunque jueguen también otros: figurar en la lista ya hace pensar que estás preso. Van con 0 los de funcionarios de prisiones y los benéficos jugados fuera, en los que no juega ningún interno.
    - El detector mira también la ciudad, para todos los torneos sensibles, porque el organizador puede escribir ahí el local. Con las palabras de una prisión, también en inglés, catalán, gallego y euskera. «Interno» no cuenta: los tres que había eran torneos internos de un club. «Cárcel» y «preso», sin sufijos libres: casarían con Carcelén, Càrcer y Prešov.
    - Quedan huecos: uno con el nombre y la ciudad corrientes no se detecta, y del archivo de Cantabria se mira sólo el primer `Site` de cada Event.
    - Medido ese día: ningún torneo de una prisión entre los 8.728 guardados ni entre los 105 revisados, ni con estas palabras ni con los nombres propios de las prisiones (sólo salen pueblos con opens corrientes, como Zuera o Daroca). Ninguna alarma nueva. De los 8.132 municipios y 9.201 núcleos, sólo Sordillos casa, y sólo propone.

#### Torneos de menores

- **Torneos de menores** (`menores.ts`): hasta Sub 14 (y las categorías hasta infantil) y los escolares, que son los de un colegio o entre colegios y el deporte en edad escolar (juegos escolares, JUDEX, Juegos Deportivos, Jocs Esportius…). **No se guardan** (decidido el 23-oct-2026): dicen la edad o el colegio de quien juega, aunque su ficha no enseñe el año (ver «Menores»).
  - Se reconocen por el nombre y su fecha (`isMinorsTournament`), sin tabla ni revisión. En info64, el del calendario o, con `keys`, el slug, que lleva las mismas palabras; y otra vez el de su página, con su fecha, antes de guardarlo (`syncTournament`). En lichess, el de la retransmisión. La ingesta se los salta en los mismos sitios que a los sensibles.
  - **Los que sólo lo dicen en el slug,** o lo dicen con una errata, por una lista a mano en el código (`isListedMinors`, por `source` y `source_key`; decidido por Jorge el 28-oct-2026). La regla no puede mirar el slug de lo guardado: los organizadores lo reutilizan, y el Torneo Absoluto del Albariño lleva el de uno infantil.
    - Medido en producción: de 8.299 torneos de info64, 12 lo parecen por el slug y no por el nombre. Entran 4, con 188 participaciones y 28 partidas: el Open Promoción Santa Catalina Park 2021 (de 7 a 12 años), el III Torneo Semana Cultural de Navarrés (de 7 a 16) y su retransmisión de lichess, los Jocs «La Vila-Gasparot» y el «Circuito Inter[escolar]» de Alcalá.
    - Se quedan los dos Albariño absolutos, el CTM por equipos Sub 18, el juvenil de Ciudad Real, el «por edades» Sub 18 de León, el grupo mixto de PROMOCHESS y el Xaque Mate Eduardo Pondal, abierto (de 9 a 68 años).
    - El Torneo Regional Imaginalia de Albacete va por el nombre, para que entren sus ediciones nuevas: en las dos guardadas, todos los que tienen año tienen de 7 a 16.
    - Uno nuevo se añade con su PR y, tras desplegar, el reprocesado. Si sus partidas salen de una retransmisión de lichess, también ella (`lichess:<id>`), por el hueco de abajo.
  - En info64, también por el rótulo de su pestaña en el grupo de torneos (ver «Torneos del grupo»), que pone el organizador y puede decir lo que el título calla: un «Torneo de Navidad Grupo C» con la pestaña «Sub 12» (decidido por Jorge el 25-oct-2026). Un rótulo que parece sensible apunta el torneo por revisar. Desde el 7-nov-2026 el reprocesado también mira el rótulo guardado: borra los de menores y apunta por revisar los que lo parecen. Hasta entonces, un torneo guardado con un rótulo así se quedaba y su pestaña llevaba el nombre.
  - No entran los topes de ELO («Sub 1400», «U2400»), Sub 16 y Sub 18, cadete y juvenil, ni las escuelas de ajedrez («Escuela», «Eskola»), que son clubes.
  - Las categorías de la FIDE, también con edad impar desde 2026 («- G11», «| O10»). Con una cifra («- O7», «| G9»), sólo al final del nombre y tras un guion o una barra, porque «Jornada de Entrenamiento G8» es un grupo. También entran «Kids» y «para niños», pero no «Santos Niños», que es una fiesta.
  - «Para niños» también en gallego («para nenos», «para rapaces»), catalán («per a nens», «per a infants») y euskera («Umeentzat», «Haurrentzat», «Txikientzat»), desde el 25-oct-2026: se colaba el «I Aiarako Txapelketa Umeentzat». Medido en `/torneos` de producción, esas formas sólo encontraban ese torneo.
  - **Por años de nacimiento y «por edades»** (25-oct-2026): se colaban 101 torneos, con 4.724 participaciones y 697 partidas.
    - Las categorías que dan los años de nacimiento en vez de «Sub», como el Circuito PROMOCHESS de Alicante («Cat. A (2019-2018-2017)», «Grupo B (2011, 2012 y 2013)», «(2017-18-19)»): 67 torneos. Cuentan dos o más años seguidos en los que el más joven tiene de 4 a 13 años en el año del torneo, así que una temporada («2014-2015», o «2008/09» con la barra) no entra. Por eso `isMinorsTournament` recibe la fecha; sin ella (el slug, con `keys`), sólo cuentan tres años con el más joven de 2000 o después. El calendario de info64 quita el último paréntesis del título, que puede ser el de los años: por eso se mira también la página.
    - Los «por edades» con todas las categorías juntas o por letras («Previa A», «Final D»): 34 torneos de Asturias, Burgos y Palencia. No los que dicen Sub 16, Sub 18, cadete, juvenil o veteranos (+50, +65, V50, Supra). Las letras cambian de un año a otro, así que también se van los pocos grupos de adultos por letra (decidido por Jorge).
    - Se quedan las categorías absolutas del circuito y tres grupos mixtos de niños y adultos sin federar («Cat. C y Absoluta NO federados»).
  - Medido el 23-oct-2026 en `/torneos` de producción: casan 3.593 de los unos 12.500 torneos, con 131.733 participaciones y 12.985 partidas. Las partidas son de 177 torneos, casi todas de los Campeonatos de España Sub 8 a Sub 14 y de los mundiales de cadetes.
  - Se cuelan los grupos de adultos de algunos torneos mixtos («Copa Diputación … General, S16 y S14», «Torneo Escolar … Adultos») y se escapan los que no lo dicen en el nombre. Se acepta, como en la búsqueda por sitio.
    - Añadidos el 24-oct-2026 los que se escapaban por no decirlo con las palabras de la regla, catorce torneos, todos sin partidas:
      - el «Torneig d'Escoles» de Xàtiva (cinco ediciones, de 2022 a 2026), de Sub 8 a Sub 16. Se busca la frase entera, también como «torneig descoles» en el slug;
      - los interescolares en euskera («Eskolarteko Xake Txapelketa», «Eskolartekoa»: seis);
      - en gallego, el programa «Xadrez nas Escolas» (dos) y el «Torneio das Escolas» (uno).
    - «Escola», «Escolas» y «Escola d'Escacs» solos siguen sin entrar: son clubes, como «Escolas Xadrez As Burgas».
    - Añadidos el 25-oct-2026 más escolares que no lo decían con esas palabras: 59 torneos, 1.338 participaciones y ninguna partida (medido en producción, sin ninguno de más):
      - las siglas y nombres de los juegos escolares: JDN, los Juegos Deportivos de Navarra (33, de Sub 16 y Sub 18); JJ.EE. (uno), y el «Deporte Base» de Ciudad Real (13), su campeonato en edad escolar;
      - los de un colegio: los torneos FEC Vedruna (tres), «Ajedrez en el recreo» (tres), «I.E.S.» con puntos (dos) y el «Circuito … Inter Esc», con el nombre recortado (uno);
      - «Eskola Txapelketa», el campeonato escolar en euskera (los tres de Lekunberri). «Eskola» sola sigue siendo un club.
    - Los grupos «Especial» de los torneos de jóvenes de Navarra (de 12 a 16 años; seis torneos) se quedan, como un Sub 16 (decidido por Jorge el 25-oct-2026). El Cto. de Navarra absoluto por equipos «Especial» es la división.
    - **Añadidos el 4-dic-2026** (decidido por Jorge), medidos en producción con todos los nombres y rótulos guardados (10.877 torneos) y las 1.235 retransmisiones de lichess decididas. Ninguno de los que ya se borraban deja de borrarse.
      - **La edad en inglés,** de 4 a 14 años: «Age 10», «Aged 8-10», «Ages 5-7», «Age 12 and under». Salió en una búsqueda de Search Console de un torneo juvenil extranjero que no está guardado; no lo dice ningún torneo guardado ni ninguna retransmisión decidida. «Ages» sólo con dos edades: suelto no dice si es hasta esa edad, y «Agés» es un pueblo de Burgos. No entran los de esa edad en adelante («Ages 12+», «Age 14 and over»), «Age Group … | Under-17» ni una sigla con un ordinal («AGE 10ª»).
      - **El Mundial Cadete de la FIDE** («World Cadet(s)»), de Sub 8 a Sub 12: en inglés, «cadet» no es el cadete de aquí. Se colaba su retransmisión de 2026, que juntaba las categorías («| Combined», 16 jugadores, 14 partidas; los dos españoles, de 8 y 10 años). Del que se juega con el juvenil («World Cadet & Youth Rapid and Blitz»), que llega a Sub 18, no entran los grupos de 15 a 18 años («| G18», «| O16»), y sí uno que los junte todos. Tampoco un «Cadet» sin «World» (en Estados Unidos es Sub 16).
      - **«Edades» sin «por»**, con las mismas excepciones (también «50+», además de «+50»), y no dentro de una frase: «las Edades del Hombre», «todas las edades», «categorías y edades», «sin distinción de edades», «edades mixtas». Son 7 torneos sin partidas: los 4 del circuito provincial de Guadalajara (de 8 a 16 años; Sub 14, 48 de los 61 con año), el de Ávila y el blitz de Castilla y León de 2025 (Sub 14, 5 de 7 y 66 de 106) y «Edades León 2025», mixto (8 jugadores de 9 a 41 años), como los grupos de adultos por letra.
      - Queda un hueco que ya había con «por edades»: el rótulo de la pestaña y el slug (con `keys`) se miran aparte del nombre, sin sus excepciones. Un torneo «… Sub 16» con la pestaña «Edades» se borraría. No pasa con ninguno guardado.
      - **Por la lista,** la XV Fiesta del Ajedrez de Dos Hermanas de 2023, «Intantil y Cadete», con la errata también en el slug (82 jugadores, ninguno con FIDE ID).
      - «Per edats», en catalán, no: los tres torneos guardados son de Sub 16 a Sub 20, y el Sub 20 no es una excepción de «por edades».
  - El reprocesado (`{"menores":true}`, `applyMinorsTournaments`) borra los guardados con todo lo suyo en cascada, de 100 en 100 (`deleteTournaments`). Se lanza tras desplegar y si cambia la regla.
  - El mismo hueco que con los sensibles: la retransmisión de lichess de un torneo de info64 de menores se guardaría como torneo propio si su nombre no lo dice.

#### Torneos repetidos

- **Torneos repetidos** (`repetidos.ts`): los de info64 que repiten las partidas de otro torneo. **No se guardan**, por una lista a mano de slugs (`isListedCopy`; decidido por Jorge el 4-nov-2026). Cada partida contaba tantas veces como copias en el dossier y el repertorio, y Google veía páginas duplicadas (las 28 «Duplicada: Google ha elegido una versión canónica diferente» de Search Console).
  - **Por qué pasa:** sus partidas salen de una retransmisión de lichess que enlazan varios torneos de info64, y cada uno guarda las de sus participantes (ver «Las enlazadas desde info64»). `uniqueGames` sólo junta copias dentro de un torneo.
  - **Medido el 4-nov-2026 en producción** (blancas, negras, fecha, jugadas y resultado iguales en torneos distintos, con 10 jugadas o más; unas 230.000 filas leídas): 752 partidas en más de un torneo, 1.716 copias y 964 de más, un 0,8 %.
    - El Granada Chess Open 2026, dado de alta dos veces (349): se queda `granada-chess-open-2026`, el slug sin «-1».
    - Las tres «Variacion Elo FIDE Std» del Campeonato de Asturias Individual 2024, el cálculo del ELO por tramos de rondas, cada una con sus 87 partidas (83). Se queda el campeonato, aunque sólo ellas tienen clasificación: es la de cada tramo, no la del torneo.
    - Unas 300 de un torneo general y sus grupos: el Open San Miguel (de 2020 a 2025), el Trofeo Princesa de Asturias (2024 y 2026) y el Open Promoción Heuristic 2024. **Se quedan:** la página de cada grupo enseña sus partidas. Quitar las copias del dossier y el repertorio pediría consultas caras, y no compensa.
    - Una decena de errores sueltos (Mislata, Altiplano Granadino, European Senior): se quedan.
  - **Una regla no vale:** no distingue la copia del grupo, y lo guardado dependería del orden de lectura.
  - El reprocesado (`{"repetidos":true}`, `applyListedCopies`) borra los de la lista en cascada. Uno nuevo, con su PR y el reprocesado tras desplegar. La retransmisión sigue en el torneo que se queda, así que la pasada de lichess no la guarda como propia.

#### Torneos de prueba

- **Torneos de prueba** (`pruebas.ts`): los de info64 con el nombre que pone Vega por defecto («myTournament», «myTournament_2»…) o que se llaman «test», enteros y sin mirar mayúsculas (`isTestTournament`). **No se guardan** (decidido por Jorge el 8-dic-2026): la ingesta de info64 se los salta donde a los de menores por el nombre, sin pedir nada más que, con `keys`, su detalle (la diaria, `keys`, los emparejamientos, las cargas por el calendario y las de sólo la clasificación o el grupo por ventanas; con `keys`, éstas no saben el nombre).
  - **Por qué:** sus participantes son «a», «b», «c»… o de prueba, sin partidas, pero cada uno salía publicado e indexable. El 8-dic había 11 guardados (seis «myTournament» individuales y tres por equipos, un «myTournament_2» y un «test»), casi todos entrados desde el 11-nov con los torneos sin calendario.
  - **No la ciudad «myTown»,** que también es la que pone Vega por defecto: la dejan también torneos de verdad (25 el 8-dic, entre ellos el Campeonato de España por Equipos de 1990). **Ni «prueba» en el nombre:** también es la etapa de un circuito (descartado el 1-nov).
  - El reprocesado (`{"pruebas":true}`, `applyTestTournaments`) borra los guardados en cascada.

### `src/lib/chess/`

- `src/lib/chess/`: nombres, PGN, ECO, árbol de jugadas, UCI y repertorio. Se comparte entre servidor y cliente.

#### `repertoire.ts`

- `repertoire.ts`: árbol de aperturas de un jugador (`/jugadores/{id}/repertorio`). Repite `games.opening_moves` (las 40 primeras medias jugadas en UCI) y compara por posición, así que junta transposiciones. `explore` consulta una posición; `indexPositions` indexa todas en una pasada (dossier).

#### `dossier.ts`

- `dossier.ts`: dossier para preparar a un rival (`/jugadores/{id}/preparar`): primera jugada (`firstMoves`), líneas principales, cambios del último año, resultados según el ELO del rival y cruce con tus partidas (`crossReference`).
  - **La primera jugada** va antes de las líneas, en su tarjeta (`components/dossier/PrimeraJugada.astro`).
    - Con blancas, sus primeras jugadas; con negras, las de sus rivales y, debajo de cada una, sus respuestas.
    - Cada jugada lleva su % de partidas y enlaza al repertorio en esa posición. La puntuación (ScoreBar) va en la jugada de la primera columna: con negras, la suya contra cada primera jugada, que es lo que eliges tú.
    - Una jugada sale sola si se juega en al menos el 5 % de las partidas de la posición, como mucho 4 (3 respuestas). Las demás se suman en «otras».
    - Sale del mismo índice que las líneas: ninguna lectura de D1 más.
  - La cabecera del dossier y la del repertorio cuentan todas las partidas y, si no todas tienen jugadas desde la posición inicial (`repertoireGames`), también cuántas sí: «162 partidas suyas con blancas (156 con jugadas)». Las líneas, la primera jugada y el explorador salen de éstas.

#### `clock.ts`

- `clock.ts`: apuros de tiempo del dossier a partir de `games.clocks` (segundos que le quedan a cada jugador tras cada media jugada, del `[%clk]` del PGN; lo trae el 43 % de las partidas). Cuenta como apuro bajar del 5 % del tiempo inicial, y el resumen no mezcla ritmos.

#### `timecontrol.ts`

- `timecontrol.ts`: clasifica el ritmo (estándar, rápidas, blitz) según la FIDE a partir del texto libre del torneo o de la cabecera `TimeControl`.

#### `rating.ts`

- `rating.ts`: ELO verosímiles (1000–3000).

### `src/lib/db/`

- `src/lib/db/`: consultas de la web. `repertoire.ts` (`getPlayerGames`) da las partidas de un jugador con un color para el repertorio y el dossier. `games.ts` (`getTournamentGames`) da las de un torneo o de una de sus rondas, con el recuento por ronda, que hace de total. `pairings.ts` da las próximas partidas emparejadas, que salen en la ficha (la de un posible menor, sólo en la suya: ver «Menores»), en la página del torneo, en el dossier y, con la cookie `yo`, en la portada. `standings.ts` (`getTournamentStandings`) da la clasificación del torneo: en uno individual sustituye a los participantes en cuanto la hay, y en uno por equipos va encima de las plantillas. Recorre la clave de `standings` sin ordenar y busca cada jugador en `participations` por la suya: unas dos filas por jugador. Los códigos de los desempates se explican con `TIEBREAK_NAMES` (`src/lib/chess/tiebreaks.ts`); los que no están ahí salen sin explicar.
  - `/partidas` sin búsqueda: «Se juegan pronto» (`getTopUpcomingPairings`, las 8 mesas de más ELO medio de las próximas rondas) y «Partidas de la semana» (`getTopRecentGames`, las 10 de más ELO medio de los últimos 7 días). En las dos, como mucho dos por torneo, con `topPerTournament`: lee las candidatas sin ordenar, elige en TS y sólo después pide el detalle de las elegidas (ver «D1 cobra por filas recorridas»). `players.ts` (`getRanking`) da, sin búsqueda, el ranking de `/jugadores` (absoluto, femenino, sub-18, +50 y +65; las edades, por año natural como la FIDE y la FEDA: `ageLimit`): los 10 primeros activos y los 10 que más suben, cada lista por su índice (`players_rating_std`, `players_rating_gain`).

#### Buscar torneos por sitio

- **Buscar torneos por sitio** (decidido con Jorge el 25-oct-2026): cada torneo guarda dónde se juega, en `tournaments.provincia` y `comunidad` (códigos del INE; migración 0017). Lo saca `tournamentPlace` (`src/lib/lugares.ts`) de su ciudad y, si la ciudad no lo dice, de su nombre. Lo escribe `upsertTournament`, y lo ya guardado lo rellena el reprocesado `{"lugares":true}`.
  - **La ciudad** se cruza con los municipios del INE, por cualquiera de sus denominaciones y con el artículo delante o sin él. De forma aproximada, también con los núcleos de población del IGN de 100 habitantes o más y con los principios de nombre («Vilagarcía»).
    - Va por trozos («Collado Villalba (Madrid)»), entiende las abreviaturas («Vva.», «C. Real», «GC») y quita las calles («C/Cifuentes», «… Kalea»).
    - Reconoce las islas y el extranjero. Un país que también es un sitio de aquí (Montserrat, Santa Lucía) sólo cuenta si el resto de la ciudad no lo es.
    - Entre homónimos, se queda con el que tiene diez veces más habitantes.
  - **El nombre** (`placesInName`, con los topónimos y gentilicios de `toponimos.ts`):
    - manda si la ciudad no dice el sitio;
    - afina la ciudad que sólo dice la comunidad;
    - gana a un cruce aproximado que diga otro sitio: «Torrente», con «Open Valencia», no es Torrente de Cinca.
    - Un torneo del extranjero no tiene sitio.
  - **Medido el 25-oct-2026** con los 8.850 torneos de producción:
    - info64: el 93,3 % con provincia y el 6,1 % sin sitio (locales, erratas, en línea);
    - la FCA: todos con provincia;
    - lichess: 52 en España y 221 fuera.
  - **Corregido el 7-nov-2026**, medido con `tournamentPlace` empaquetado sobre los 8.728 torneos de producción: cambian 26 y ninguno pasa de un sitio a otro.
    - **Un municipio en el nombre** (`municipalityInName`), si la ciudad no dice el sitio y el nombre no dice una comunidad: «Spain», con «Open de Barberà del Vallès». Sólo exacto y de tres palabras o más. De 568 torneos sin sitio da 21, todos bien (2 de lichess y 19 de info64).
    - **Comprobado con los que ya tienen provincia:** de 7.871, 232 nombran un municipio así. En 225 coincide con la ciudad, y en los otros 7 acierta el nombre y se equivoca lo guardado («Bembibre» con «Concello do Val do Dubra», «Arcos» con «Arcos de la Frontera», «Villarejo» con «Villarejo de Salvanés»). Ahí sigue mandando la ciudad.
    - **Con dos palabras no:** daba 40 más y sólo 2 estaban bien. «San Pedro» Alcántara no es el de Albacete; el «Santa Bárbara» de Sama de Langreo no es el de Tarragona, ni la Colònia de Sant Jordi el de Castellón.
    - **Con los cruces aproximados no:** ganaría 2 torneos y se equivocaría con barrios y advocaciones («San José Obrero», «Virgen del Carmen», «San Francisco Javier»), que son núcleos de otra provincia.
    - **El riesgo que queda:** un apellido que sea un municipio («Memorial Castro del Río»), si la ciudad no dice el sitio. Hoy, ninguno.
    - **Ciudades de fuera escritas solas** (`FOREIGN_TOWNS`): «Gaia» caía en Gaià (Barcelona) y «Lagos», en un núcleo de Vélez-Málaga. Exigir «Spain» a las de lichess perdería Alfaro, Blanes y Palmanova, que no lo dicen: por eso, una lista a mano. Así escritas no dicen el sitio, y el nombre aún puede decirlo; con la tilde o con algo más («Gaià», «Lagos, Spain», «Lagos (Málaga)»), son de aquí.
    - **«Catalonia»**, un nombre más de Cataluña en `toponimos.ts`: 3 torneos pasan a tener comunidad. En `/torneos`, «catalonia» busca ya como «cataluña», por el sitio y por la palabra, así que esos 3 no salen hasta el reprocesado.
  - **Cómo se escribe la ciudad, corregido también el 7-nov-2026**, medido igual sobre 8.728 torneos: 96 ganan provincia, 1 cambia y, en estos datos, ninguno la pierde. Sin provincia, y sin contar el extranjero, quedan 507 de 603.
    - **Sin los conectores** (`withoutConnectors`), aproximado y en ambos lados: «San Pedro Alcántara» por «San Pedro de Alcántara» (31 torneos), «Villarejo Salvanes», «Muros del Nalón». El que cambia estaba mal: «Colonia Sant Jordi/Las Salinas» salía en Valladolid y es Baleares.
      - **En una tabla aparte, y sólo para un trozo que no casa con nada.** En la tabla de los nombres, «Costa de la Calma» (Mallorca) empataba con el núcleo «Costa Calma» y lo tapaba, y «Rozas Madrid» dejaba de separar la provincia escrita y pasaba a aproximado.
    - **El punto del IGN** (`withoutDottedLetters`, en `scripts/lugares.mjs`): en Asturias escribe así las letras con punto debajo, y partía el nombre en dos palabras. «L.luarca» es Luarca (17 torneos); hay 14 núcleos así. En Mallorca («es Pil.larí»), el punto es la ele geminada y se queda: «Es Pil·larí» casa por él.
    - **Cada denominación de un núcleo:** 177 tienen dos («Arespalditza/Respaldiza») y sólo casaban las dos juntas. Las dos juntas se conservan: «Donostia San Sebastian» casa por ellas. Salen homónimos nuevos: «Ariñez» ya no es sólo el de Canarias, y sin diez veces más habitantes no dice el sitio; «Las Arenas» pasa a Getxo.
    - **Nombres de siempre** que el INE no da (`OTROS_NOMBRES`, a mano): «Alfaz del Pi», «Mieres del Camino», «Roa de Duero» y cinco más. Entran como una denominación más del municipio, no aproximada.
    - **Buscar el municipio con el que empieza la ciudad no vale:** daba casi los mismos, sin Alfaz, y 9 errores de 30. «Aldea de los Ríos» sería L'Aldea (Tarragona); «Andorra la Vella», Andorra (Teruel); «Valle de Aranguren», El Valle (Granada); «Campo de Conil», Campo (Huesca).
  - **En `/torneos`** (`tournamentTerms`, en `fts.ts`), una provincia o una comunidad se busca por dónde se juega el torneo o por la palabra escrita en su nombre (la columna `name` del FTS). Así «galicia» no encuentra el Memorial Gallego de Gijón, y «memorial gallego» sí.
    - Gana el nombre más largo («castilla y leon» frente a «leon») y vale el plural («gallegos»).
    - Las demás palabras se buscan en el nombre y en la ciudad, que está en el FTS («gijon»). El rótulo del campo es «Nombre o lugar».
    - **Equivalencias en inglés** (`EQUIVALENTS` en `fts.ts`, un `Map`): las retransmisiones de lichess del extranjero se llaman en inglés. europeo, europea y europa buscan también «europe» (como prefijo, también «european»); mundial, «world»; olimpiada, «olympiad», y copa, «cup», con OR y también en plural. Sólo van en el texto: no cambian los nombrados primero. «ce» no, porque como prefijo casa con «Cervera». Las palabras van con AND explícito: FTS5 no admite el implícito junto a un paréntesis. Medido en remoto el 25-oct-2026, sin ruido: «europeo» pasó de 1 a 43 torneos (129 filas), «mundial» de 4 a 60 (180) y «copa» de 90 a 107 (321).
    - **Primero van los torneos que nombran el sitio** (decidido con Jorge el 25-oct-2026): por cualquiera de sus nombres o gentilicios, como prefijo, y aparte el plural en -ces («andaluces»; `named` en `tournamentTerms`). Después, el orden de siempre por fecha, en «Ya empezados» y en «Próximos»; «Emparejados» va siempre por la hora de la ronda.
      - Con «campeonato andalucia», los Campeonatos de Andalucía salen antes que los provinciales.
      - Esos nombres sólo ordenan: no cuelan torneos de otro sitio.
      - Con dos sitios, va antes el que nombra más de los buscados.
      - La clave va en la subconsulta que elige la página (`page.named`). Los recuentos no la llevan.
    - Sólo se perdieron los 13 resultados de otro sitio que traían los gentilicios.
    - Siguen las coincidencias de la propia palabra (unas 20, como «Sevilla la Nueva» con «sevilla»), como en cualquier búsqueda por nombre.
    - Por provincias se pasa de 1.934 resultados a 8.004, y por comunidades, de 477 a 5.891.
    - Una comunidad va por su índice (`tournaments_comunidad_start_date`) y no por sus provincias: con `IN` habría que ordenarlas todas.
    - En remoto, una búsqueda por sitio lee de 840 a 1.510 filas en los recuentos y de 6.200 a 13.100 en la lista de 50 («asturias», 13.078). La mayoría son los participantes de los torneos de la página, que con los nombrados primero son los más grandes.
      - La lista elige primero los id de la página y sólo después cuenta los participantes de esos 50 (`searchTournaments`).
      - Antes los contaba de todos los torneos que casaban, porque al ordenar SQLite calcula las columnas de cada fila antes del `LIMIT`. Así llegaba a leer 72.310 filas («madrid»).
  - **Los datos** están en `data/lugares/` (INE e IGN, CC BY 4.0). Los citan `/acerca` y `/aviso-legal`, con `INE_MUNICIPIOS` e `IGN_NUCLEOS` de `licenses.ts`.
    - `node scripts/lugares.mjs` genera `src/lib/lugares.json`.
    - Cada febrero, cuando el INE publica la relación del año: `--descargar <año>`, después la fecha y el enlace de `INE_MUNICIPIOS`, y luego el reprocesado `{"lugares":true}`.
  - **Las ciudades se buscan por su texto:** «Donostia» no encuentra un torneo cuya ciudad dice «San Sebastián».

#### Las búsquedas

- **Las búsquedas** (decidido con Jorge el 25-oct-2026, en la revisión de usabilidad):
  - **En `/jugadores`, unas cifras (de 4 a 10) son un FIDE ID** (`fideIdQuery`). Si tiene ficha (`hasProfile`: `players` por la clave o, si no, `participations_fide_id`; 1 o 2 filas), una 303 a ella; si no, «Ningún jugador con el FIDE ID …». Así se llega a los de otras federaciones, que la búsqueda por nombre no encuentra: no se indexan (decidido por Jorge).
  - **Un solo resultado** lleva a la ficha (303) sólo con el nombre completo (al menos dos palabras de 2 letras o más), en la página 1 y sin filtros. Con una palabra no: la búsqueda va por prefijo, y «caruana» da un único jugador español que no es el GM.
  - **Sin jugadores,** «Buscar «x» en partidas (N) · en torneos (M)», cada enlace sólo si su cifra pasa de 0. Las cuentan `countGamesByName` (`games_fts`) y `countTournamentsByName` (el WHERE de `searchTournaments`, `tournamentsWhere`, con los ya empezados), con el tope (`countSql`) y sólo en ese caso. En remoto: 28 filas con «gukesh» y 1.000 con «garcia»; en torneos, 1 con «gukesh» y 1.480 con «madrid».
  - **«Quitar filtros»** va junto al botón cuando hay algún filtro además del nombre, en las tres búsquedas y en la ficha. Un enlace en un `.form-row` tiene el alto de los campos (`.form-row > a`, como `.check`): alineado por abajo, su texto quedaba más bajo que el del botón.
  - **Con 0 resultados,** ni recuento ni paginación, y la de abajo sólo con más de una página. En la última página de una búsqueda con tope, cómo afinarla (`refine` de `Pagination`).
  - **En el móvil,** `/partidas` y `/torneos` pliegan el formulario tras buscar, si hay resumen y filas en la página (`FiltrosPlegables` con `label="Búsqueda"`): el primer resultado subió de y = 626 a 351 en `/partidas`.
  - El título de la pestaña lleva lo buscado («Partidas: x», «Torneos: x»). Los campos de nombre llevan `autocorrect="off"`, `spellcheck="false"` y `minlength="2"`, y el del ECO, un `title` con el formato.

#### Menores

- **Menores:** puede serlo quien es sub-18 por año natural (`mayBeMinor`); sin año en la lista FIDE, o sin FIDE ID, cuenta como adulto. Las tres primeras medidas son de la auditoría legal del 23-oct-2026:
  - **Su ficha** (`minor` de `getPlayer`) no se indexa ni entra en el sitemap, y no enseña su próxima partida salvo en la suya (`isOwn`). Sigue en la página del torneo, en «Se juegan pronto» y, con su cookie, en la portada.
  - **Sin dossier ni repertorio, ni sus PGN**, ni siquiera con su cookie `yo`, que no prueba quién eres (ver `src/lib/me.ts`). Responden con `jugadores/[fideId]/no-disponible.astro` (404, `noindex`; el PGN, el mismo texto en plano, `MINOR_UNAVAILABLE`). Se quedan así hasta que lo vea un abogado.
    - Los enlaces a ellos (la ficha, la próxima partida, el torneo y «Se juegan pronto») salen sólo con `hasDossier` (`hasDossierSql`: tiene partidas y no puede ser menor). La edad se mira tras las partidas: una fila más por jugador con partidas.
    - «Tú contra…» sí cruza las partidas de un menor en el dossier de un adulto, si «tú» eres él.
  - El ranking sub-18 y «Los que más suben» sub-18 se quedan: son una categoría oficial de la FIDE y la FEDA.
  - **Su año de nacimiento** no sale en ninguna página, aunque la FIDE lo publique. Lo quitan las consultas de `players.ts`. Tampoco el de quien ha pedido ocultarlo (ver «Ocultar el sexo o el año»).
  - **La columna Fed.** (`federaciones.ts`, 25-oct-2026): sólo códigos de federación de la FIDE (los 207 y FID).
    - Desde mayo de 2024 el árbitro de info64 puede poner ahí otro campo, y la página del torneo enseñaba la categoría o el año («S12», «2017») junto al nombre.
    - Muchos campeonatos de España traen la comunidad de los españoles (AND, MAD, CAT) junto a la federación de los extranjeros. Lo que no es un código se vacía. MAD, AND y CAN son códigos (Madagascar, Andorra, Canadá) y también comunidades: se vacían en quien está en la lista FIDE española (por su FIDE ID, una fila por cada uno) y, sin FIDE ID, si la columna trae algo que no es un código (`federationColumn`). Así se conservan los extranjeros de verdad, también en un torneo con una errata («ESp»).
    - Lo aplica `replaceParticipations` al escribir y, a lo guardado, el reprocesado `{"federaciones":true}` (`clearNonFederations`). Medido en producción: 65.785 filas en 1.123 torneos, 17.364 con cifras.
  - **Del nombre de los homónimos** («Apellido Inventado, Nombre 2011»), `publicName` (`src/ingest/nombres.ts`). Se aplica a todo nombre que se guarda, venga de donde venga: la lista FIDE, y los participantes, las plantillas, los emparejamientos y las partidas de info64 y de lichess, que copian el nombre FIDE con su año. En las partidas, también en la cabecera `White`/`Black` del PGN. Lo mismo con el de quien ha ocultado su año.
  - **Se sanea al escribir, no al leer:** las partidas se cruzan con los participantes por el nombre completo (la salida del paso del torneo, `SyncedTournament.participants`, no lo guardado). Sin el año, dos homónimos del mismo torneo serían el mismo nombre y ninguno recibiría su FIDE ID.
  - El año del nombre es el de nacimiento, así que no hace falta el FIDE ID. Los adultos lo conservan.

#### Retirada de datos

- **Retirada de datos** (tabla `retiradas`, migraciones 0010 y 0013; `/privacidad` explica cómo pedirla):
  - Quien está en la tabla no tiene ficha: la lista FIDE no lo importa (`upsertFidePlayers`) y la importación borra la fila que tuviera.
  - En participantes, partidas y emparejamientos, su nombre pasa a «Jugador retirado» (`RETIRED_NAME`), sin FIDE ID ni título. En el PGN, también sus cabeceras.
  - Las partidas de sus rivales se conservan.
  - Se anonimiza al escribir (`replaceParticipations`, `saveGames`, `replacePairings` en `repo.ts`), después de cruzar: el cruce necesita su nombre y su ID para saber que es él.
  - Con FIDE ID se reconoce sólo por él. Sin él, por el nombre (`isRetired`), así que un homónimo sin ID también se anonimiza: en la duda, se protege a quien lo pidió.
  - Quien no tiene FIDE ID va con `fide_id` NULL. Hasta la 0013 era la clave primaria, y con NULL SQLite le daba el mayor de la tabla más uno: el FIDE ID de otra persona, que se quedaba sin ficha.
  - Una petición se aplica a lo guardado con el reprocesado (`{"retiradas":true}`, `applyRetired`), sin recorrer todas las partidas. Cómo atenderla en producción está en la guía de operación (ver «Producción»).
  - Quedan copias en Time Travel (30 días) y en los registros (7 días), que caducan solas.

#### Ocultar el sexo o el año

- **Ocultar el sexo o el año** (tabla `ocultaciones`, migración 0015; art. 21 RGPD, decidido el 24-oct-2026): quien lo pide deja de enseñar su sexo, su año de nacimiento o los dos. Los trae la lista FIDE, que no deja de traerlos: el sexo viene siempre, y el año sólo desaparece si la FIDE lo oculta.
  - Una fila por FIDE ID y `campo` (`'sexo'` o `'anio'`), con la petición (`P-AAAA-NNN`). Sin FIDE ID no hay ficha que ocultar.
  - **El sexo** se guarda NULL (`upsertFidePlayers`): sale del ranking femenino, de «Los que más suben» femenino y del filtro `sexo`, sin tocar sus consultas. No sale en ninguna página. Los títulos femeninos (WGM…) se siguen viendo: son el título.
  - **El año** se guarda igual, con `birth_year_hidden` 1, porque hace falta para saber si puede ser menor (`mayBeMinor`, `hasDossierSql`, el sitemap); sin año contaría como adulto. No sale en ninguna página (`publicBirthYear` en `players.ts`, como el de los menores) y el jugador no entra en los rankings por edad (`rankingQueries`). La marca va en la misma fila: el plan y las filas de los rankings no cambian.
    - Una consulta nueva que enseñe el año o filtre por edad tiene que mirar `birth_year_hidden`; una que mire si puede ser menor, no.
  - **Tampoco en el nombre de los homónimos** («…, Nombre 1980», unos 900 adultos): `withoutHiddenYear` (`nombres.ts`) lo quita de todo nombre que se guarda, como `publicName` el de los menores y también después de cruzar. Como la retirada, con FIDE ID sólo por él y sin él por el nombre y el año, contra la ficha (`yearKey`).
  - **Al escribir:** la lista FIDE en el SQL de `upsertFidePlayers`, por el índice único de la tabla y sin cargarla (una fila leída más por jugador que está en ella; el nombre sin el año va en `bareName`, sólo en los homónimos); los participantes, las partidas (también el PGN) y los emparejamientos, con `loadHiddenYears`, que se lee en cada escritura como `loadRetired`.
  - A lo ya guardado lo aplica el reprocesado (`{"ocultaciones":true}`, `applyHidden`), sin recorrer las partidas: las candidatas, por FIDE ID y por el FTS (`loadGameCandidates`, el de la retirada). Los participantes sí se recorren enteros (unas 700.000 filas leídas), para encontrar a los homónimos.
  - Si se borra la fila, vuelven con la importación siguiente; el nombre de los torneos, cuando se releen. El sexo no está en otra parte.

#### Rectificación y limitación

- **Rectificación y limitación** (`src/ingest/rectificaciones.ts`; tabla `rectificaciones`, migración 0014; arts. 16 y 18 RGPD, H-7 de la auditoría legal, 24-oct-2026): corrige un dato de una persona en un torneo, o lo deja vacío mientras se comprueba, y las relecturas de la fuente lo respetan.
  - **Quién:** el torneo, por `source` y `source_key`, y la persona tal como la lee la ingesta de la fuente, antes de rectificar: su FIDE ID, su nombre (con `nameKey`: sin tildes ni año de homónimo) o los dos. Con `ronda`, sólo su partida de esa ronda.
    - Ni el id de la partida ni su mesa valen: `saveGames` los conserva mientras no cambien la ronda, la mesa y `seq`, y la mesa se numera por orden si la fuente no la da.
  - **Qué:** `campo` y `valor`. `fide_id`, `nombre`, `titulo` y `elo`, de todo el torneo o de una ronda; `resultado` y `oculta`, de una ronda. NULL deja el dato vacío (la limitación) y `oculta` no guarda la partida. Los `CHECK` rechazan al insertarla una fila mal escrita, y el índice único, dos valores para el mismo dato.
  - **Al escribir,** en `replaceParticipations` y `saveGames`, después de `publicName` y antes de la retirada, que mira a quien es de verdad. Los emparejamientos lo toman de los participantes, por el JOIN. En el PGN, `setPgnTags` y `setPgnResult` cambian sólo esas líneas.
  - Gana la fila de una ronda sobre la del torneo y, a igualdad, la más nueva.
  - **Se aplica releyendo el torneo** (`keys`, o `tours` con `force`), no con el reprocesado: lo guardado ya está rectificado, y una segunda fila de la misma persona, que dice lo que da la fuente, no casaría con ello. Si la fuente ya no sirve las partidas, nada pisa lo guardado y vale un `UPDATE` a mano.
  - **`aplicada`:** cada escritura apunta la hora en las filas que aplica y NULL en las que le tocaba aplicar y no casan, porque la fuente lo ha corregido o ha cambiado el dato. Los participantes responden de las de todo el torneo; las partidas, de las de ronda y, sólo si casan, de las del torneo (una persona puede no tener partidas). Una guarda que conserva lo guardado no escribe ni toca `aplicada`. Con alguna en NULL, `/api/estado` da la alarma (ver «Producción»).
  - No cubre la ficha, que se corrige en la FIDE; la clasificación, que es del árbitro, ni las jugadas, que se ocultan mientras la fuente las corrige. Cómo atender una petición, en la guía de operación.

### `src/lib/me.ts`

- `src/lib/me.ts`: «tú» en el dossier: el FIDE ID propio llega en el campo `yo` de un formulario POST (desde el dossier o con «Soy yo» en tu ficha, `readMeField`) y se recuerda en la cookie funcional `yo` (un año, `HttpOnly`); `yo` vacío la borra. Con ella, tu ficha, tu dossier y tu repertorio te hablan a ti (`isOwn`: «Mi dossier», «Tus líneas principales»), y el panel de la lupa enlaza a tu ficha. La portada te saluda por tu nombre (ver `src/pages/`), y en la página de un torneo, lo tuyo va marcado (ver «Página del torneo», «Tú»). Es la única cookie (ver `/privacidad`).
  - Guardada o borrada, la ficha y el dossier vuelven a sí mismos por GET (303); el dossier, con el ancla del formulario (#tu). El dossier no lo hace con un ID que no existe o es el del rival, ni con un nombre: responde al POST diciendo por qué o con la lista (`redirectsAfterForm`). Esa respuesta no entra en bfcache (un POST no puede) y, al volver a ella con Atrás, el navegador pide reenviar el formulario.
  - Astro rechaza con un 403 los POST de formularios de otros sitios (`security.checkOrigin`, activo por defecto).
  - En el dossier, `yo` puede traer tu nombre en vez del ID (`meName`). La tarjeta «Tú contra…» lista los 8 primeros que casan (`findPlayersByName` en `db/players.ts`, sin el rival), en un formulario donde cada nombre es un botón que envía su ID. No hay parámetro de vuelta desde la ficha: sería una redirección abierta.

#### Por POST, no en la URL

- **Por POST, no en la URL** (decisión de la auditoría legal, 24-oct-2026): así tu FIDE ID o tu nombre no quedan en los registros de Cloudflare, en el historial ni en un enlace que se comparta. «Soy yo» y «No soy yo» son botones `.link` dentro de la frase. Un `?yo=` en la URL ya no hace nada.

#### No prueba quién eres

- **No prueba quién eres:** cualquiera la consigue con «Soy yo». De un posible menor (ver «Menores»), con su cookie se ven su próxima partida en su ficha, que sale igual en la página del torneo, y en el dossier de un adulto «Tú contra…», que cruza sus partidas con las del adulto.

### `src/lib/charts.ts`

- `src/lib/charts.ts`: escalas y trazados para los gráficos SVG generados en el servidor (evaluación de la partida, ELO).

### `src/layouts/Base.astro`

- `src/layouts/Base.astro`: cabecera, pie y `<title>`. El nombre del sitio (`siteName`, «MapleChess») va detrás del título de cada página; la portada lo pone delante y Base no lo repite.

#### Cabecera

- **Cabecera:** 64 px en escritorio, con el logo a 40 px y el nombre a `--text-xl`. El logo, el relleno y el hueco crecen de 320 a 640 px de ancho; en el móvil, con el menú en otra fila, mide 98 px a 375. El visor (`100svh - 20rem`) y el explorador del repertorio (`23rem`) le reservan el alto: si la cabecera crece, hay que revisarlos.
  - La pestaña de la sección lleva `aria-current="page"` en su página y `"true"` en lo que cuelga de ella (una ficha, una partida, un torneo). Si no caben (a 250 px, la letra al 150 %), la lista lleva la sombra de borde de `.table-wrap` y se abre en la activa con `scroll-initial-target: nearest`, como mejora progresiva. Su `scroll-padding-inline-start` es el relleno: sin él, Chromium pegaba la primera al borde.
  - La lupa lleva `title="Buscar jugador"` y, en su panel, con la cookie `yo`, «Mi ficha» (sin D1).

#### Pie

- **Pie:** con el fondo y la raya de la cabecera. Lleva la marca en pequeño (logo a 32 px, nombre a `--text-l`) con una frase de qué es la web, dos listas de enlaces y, debajo, las atribuciones y el código.
  - La primera lista es la portada («Prepara tu partida») y las secciones de `nav`, la misma del menú: una sección nueva sale en los dos. La segunda, las páginas del sitio: Acerca de, Privacidad y Aviso legal.
  - Las listas van junto a la marca o debajo, sin punto de corte.
  - Las reglas del menú van con `.tabs`: un `nav` a secas en el `<style>` de Base alcanzaría también el del pie.

#### Canonical

- **Canonical:** la ruta sin query sobre `site` (`canonicalHref` en `src/lib/urls.ts`), sin barra final. Los filtros, la página y la ronda son variantes de la misma página. La ficha, el torneo y la partida la construyen con su ID (prop `canonical`): `positiveInt` acepta `/jugadores/02200000`. Una página con `noindex` no lleva canonical, para no dar señales contrarias.

#### `noindex`

- **`noindex`:** búsquedas, dossier, repertorio, páginas de error, fichas sin torneos ni partidas o de posibles menores (ver «Menores»), torneos sin partidas y con menos de dos jugadores (`isIndexableTournament`: cancelados, o sin la lista ni las partidas en la fuente; 47 el 24-oct-2026) y partidas sin jugadas (`plyCount`). Las variantes con query no se rastrean (`robots.txt`, ver «`public/robots.txt`»), y su canonical es la página sin query.

#### OpenGraph

- **OpenGraph** en todas las páginas: `og:title` sin el nombre del sitio, que va en `og:site_name`; `og:url`, sólo si hay canonical. La imagen es `src/assets/compartir.png` (1200×630, `summary_large_image`), importada: lleva hash, así que cambia de URL al regenerarla.

#### Datos estructurados

- **Datos estructurados** (`src/lib/structured-data.ts`, decidido con Jorge el 22-nov-2026, pasada 5 de SEO): un `<script type="application/ld+json">` que escribe Base con la prop `structuredData`. Los clics de Google vienen sobre todo de los torneos de club en curso, y Google puede enseñar las fechas y el sitio de un evento en el resultado.
  - **`SportsEvent` en `/torneos/{id}`** (`tournamentEvent`), sólo si la página se indexa, tiene fecha de inicio, se juega en una provincia (`tournaments.provincia`, ver «Buscar torneos por sitio») y no ha terminado: el fin o, sin él, el inicio, desde hoy en Madrid. Lo terminado ya no es un evento, y sin el sitio Google no lo enseña; el extranjero y lo no reconocido tienen la provincia NULL.
    - Lleva el nombre, las fechas, `EventScheduled`, `OfflineEventAttendanceMode`, `sport` «Ajedrez», la canonical y el sitio.
    - **El sitio:** la ciudad es texto libre del organizador («Calle Alava, 14. Madrid», un hotel, «Cantabria»), así que va como nombre del `Place` y no como `addressLocality`; sin ciudad, el de la provincia. La dirección sólo lleva `addressRegion`, el primer nombre de la provincia (`PROVINCE_NAME` de `toponimos.ts`: «Bizkaia», «Islas Baleares»), y `addressCountry` `ES`. El nombre no sale de `lugares.ts`, que arrastra `lugares.json`.
    - `getTournament` lee `provincia`, `comunidad` y `rounds` en su propio SELECT, no en `COLUMNS`, que comparten los listados.
  - **`WebSite` en la portada** (`websiteData`): el nombre y la URL, para que Google no adivine el nombre del sitio. Sin `SearchAction`, que Google retiró en 2024. El humo (`scripts/humo.mjs`) comprueba que se lee como JSON.
  - **Sin personas:** ni `competitor`, ni `performer`, ni `organizer`, y nada en las fichas ni en las partidas. Todo lo que se marca ya sale en la página, así que `/privacidad` no cambia.
  - **El escapado:** los nombres de torneo vienen de fuera, y un «</script>» cerraría la etiqueta. `jsonLd` escapa `<` como `\u003c`, como el JSON del visor (`VisorPartida.astro`); un test lo comprueba. El bloque no se ejecuta, así que la CSP no lo mira.
  - **Cómo se mide:** el informe «Eventos» de Search Console y los clics de los torneos en curso frente a los 28 días anteriores.

#### Títulos y descripciones

- **Títulos y descripciones** (`src/lib/descripciones.ts`: la descripción del torneo y el título y la descripción de la ficha; decidido con Jorge el 22-nov-2026, pasada 5 de SEO): casi todas las impresiones son de fichas, buscadas por el nombre («nombre», «nombre fide», «nombre ajedrez»), con un CTR medio del 4,5 %. La descripción del torneo repetía su nombre y la ficha se titulaba sólo con el nombre.
  - **El torneo:** «Bilbao, 17 oct – 28 nov 2026. 7 rondas · 66 jugadores, 2 GM, 5 IM · ELO medio 2105. Clasificación y partidas.» (`tournamentDescription`), con la ciudad y las fechas de la cabecera, las rondas de la fuente (`tournaments.rounds`: el `rounds` de la página cuenta sólo las que tienen partidas) y lo que resume el torneo (`tournamentFacts`, lo mismo que la línea de resumen). Sin un dato, sin su trozo; sin ninguno, el nombre. Sin clasificación, «Participantes y partidas.».
  - **El título de la ficha:** «{nombre}: ELO y partidas de ajedrez» (`playerTitle`) y, si con « · MapleChess» pasa de 65 caracteres (Google corta hacia los 60), «{nombre}: ELO y partidas». El nombre va delante: es lo que se busca y lo que mira el humo. El `<h1>` no cambia.
  - **La descripción de la ficha** (`playerDescription`): el título FIDE, el ELO de cada ritmo, cuántos torneos y partidas tiene y el último torneo que ya ha empezado (`lastStartedTournament`: el primero de la lista puede ser uno por empezar). Fuera de la lista FIDE (`inFideList`), «ELO» sin «FIDE»: es el de su último torneo.
    - **Un posible menor y una ficha vacía** llevan la de siempre («Partidas y torneos de {nombre} (FIDE {id}).»): aunque no se indexen, la descripción sale al compartir (`og:description`), y con un torneo por empezar diría dónde va a jugar.
  - **160 caracteres como mucho** (`DESCRIPTION_MAX`): los nombres de torneo y las ciudades vienen de fuera y pueden pasar de eso ellos solos. Se recorta lo que viene de fuera (la ciudad, el último torneo), con «…», y lo demás se queda; al final, todo, por si no cabe. `clip` corta entre palabras, salvo si el último espacio queda en la primera mitad, y no deja delante de «…» puntuación ni un conector («de…»); tras «…» no va punto. Cuenta caracteres, no unidades de UTF-16. No dice si el ELO está inactivo: la ficha sí.
  - **Sin consultas nuevas:** todo sale de lo que la página ya lee.
  - **Cómo se mide:** el CTR por página en Search Console, a las cuatro semanas.

### `src/pages/`

- `src/pages/`: páginas (formularios GET, funcionan sin JS) y endpoints `.pgn`.
  - La portada (`index.astro`) lleva un tablero de fondo en la esquina de arriba a la derecha, sólo con CSS (`repeating-conic-gradient` de `--board-dark` y `--board-light`, y una máscara). Como mucho al 12 %: sobre una casilla oscura, el gris queda a 5:1. No sale al imprimir ni con `forced-colors` o `prefers-contrast: more`.
  - **Con la cookie `yo`, la portada te saluda** (decidido con Jorge el 4-nov-2026, sobre maquetas): el h1 es «Hola, Ana» en vez de «¿Contra quién juegas?», con tu nombre de pila (`givenName`, sin el año de los homónimos), de `getPlayer`. Así se ve a quién cree la web que eres, también en un ordenador compartido. Con un nombre que no se lee como tal, la pregunta de siempre.
    - **Sin saludo, 48 de los 98.195 de la lista** (4-nov-2026): 23 sin coma, 4 con otra coma («Ana, María» parecería saludar a dos), 19 sin una palabra de dos letras (sólo iniciales: «J.», «J.M.») y 2 con cifras que no son el año («Jose L. 4»). Una inicial con un nombre («M. Carmen») sí.
    - **Medido el 4-nov-2026:** el nombre de pila tiene una mediana de 6 caracteres, un p90 de 11, un p99 de 16 y un p99,9 de 19. A 360 y 375 px, «Hola, N» cabe en una línea con todos ellos. «¿Contra quién, N?» y «Buenas tardes, N» pasan a dos desde el p90, y «¿Contra quién juegas, N?» siempre. Un saludo por la hora, además, necesita la de Madrid (Canarias va una antes) y se queda viejo en una página que vuelve de bfcache.
    - **Sin ronda emparejada, nada más:** no sale la presentación, y tampoco una frase como «Cuando te emparejen, aquí verás a tu rival», porque sólo se leen los emparejamientos de los torneos individuales: quien juega por equipos no lo vería nunca. Con la ronda emparejada, la tarjeta, que se entiende sola, con su título sólo para lectores de pantalla.
    - 27 nombres de pila de la lista vienen en mayúsculas y otros 27 en minúsculas: se dejan como vienen.
    - **Sin ficha, como sin la cookie:** si el FIDE ID de la cookie no tiene ficha (retirado, o un ID que no existe), ni saludo ni «Mi ficha», que daría un 404, y sí la nota de «Soy yo». «Mi ficha» y la nota dependen de la ficha, no de la cookie.
    - **Al volver con Atrás** tras «Soy yo» o «No soy yo», la portada puede salir de bfcache como estaba, con el saludo o sin él, hasta recargarla: la cookie es `HttpOnly` y desde JS no se ve si ha cambiado. Ya pasaba con la tarjeta, «Mi ficha» y la nota, y no se renuncia a bfcache por eso (ver «bfcache»).
  - **Debajo, las próximas rondas emparejadas** (decidido con Jorge el 11-nov-2026, sobre maquetas): las rondas ya emparejadas que aún no han empezado, la más cercana primero (`getPairedRounds`), cada una con su ronda, su hora, la ciudad y sus mesas, y un enlace a los emparejamientos de su torneo (`#proxima-ronda`): de ahí se va a la mesa y al dossier del rival. Eran 8 y son 6 desde que encima va el ejemplo (ver «Un ejemplo con un dossier real»). Con más, «Ver las N rondas emparejadas» lleva a la pestaña «Emparejados» de `/torneos`.
    - **Antes salían los 8 últimos torneos con partidas,** y casi todos eran retransmisiones de lichess del extranjero: lichess trae las partidas en directo, e info64, tarde o nunca. Medido el 11-nov-2026: 7 de las 8 tarjetas eran de lichess y 5 del extranjero, con una mediana de 8 partidas; de los 60 últimos torneos con partidas, 36 eran del extranjero; desde agosto, los de fuera eran la mitad de los torneos con partidas (88 de 175) y el 11 % de las partidas (833 de 7.545); de los 30 torneos de info64 empezados en noviembre, 1 tenía partidas.
    - **La consulta va en directo, sin guardar nada:** 736 filas con 42 rondas y 694 mesas (recorre `pairings` entera y busca cada torneo por su clave primaria). La portada se sirve unas 1.000 veces por semana (`wrangler d1 insights`, del 4 al 11-nov-2026: sus dos consultas corrieron 892 y 1.168 veces): unas 105.000 filas al día. Guardar el resumen al acabar la pasada de la noche las ahorraría, pero un torneo borrado (sensible o de menores) seguiría en la portada hasta la noche siguiente.
    - **Sin ninguna ronda,** los 6 últimos torneos con partidas jugados en España (`latestTournamentsWithGames`, los que tienen comunidad: 100 filas). El sitio va con `+` (`LATEST_WITH_GAMES_SQL`): `comunidad IS NOT NULL` deja al planificador ir por el índice parcial de la comunidad, que obligaría a leerlos todos y ordenarlos; hoy no lo elige, y así no puede. Con `source = 'info64'` serían 9.481: va por el índice único de la fuente y ordena.
    - **La pestaña «Emparejados»** (`cuando=emparejados`, `searchPairedTournaments`) usa el nombre, el lugar y la modalidad como las otras dos, y pagina en TS, porque lee todas las rondas. No pone primero los torneos que nombran el sitio: va siempre por la hora de la ronda.
      - **«Desde» y «Hasta» miran el día de la ronda,** que es la fecha que enseña la lista, y no las del torneo: uno del 17 de octubre al 28 de noviembre con la ronda el 14 saldría buscando desde el 15.
      - **Sin recuento en la pestaña:** contarlas recorre `pairings` entera, y saldría en cada búsqueda de torneos.
      - Con la modalidad «Por equipos» no sale nada: sólo se leen los emparejamientos de los torneos individuales.
      - **La primera pestaña se llama «Ya empezados»** (decidido con Jorge el 11-nov-2026) y no «En curso y terminados», como hasta entonces: con las tres, el rótulo largo pedía 368 px, con «Próximos (20)», y a 360, 375 y 390 px de ancho hay 328, 343 y 358, así que «Emparejados» bajaba sola a una segunda línea. Con el corto piden 320 px y van en una desde 360 px.
    - **Una ronda a las 00:00 no tiene hora:** el calendario de info64 la da así cuando el organizador no la dice (1 de las 42 del 11-nov-2026), y `formatRoundTime` dice sólo el día, también en el torneo, en «Se juegan pronto» y en la ficha. `/api/emparejamientos` la sigue dando como viene.
      - **Esa ronda deja de salir a las 00:00 de su día,** en la portada, la pestaña, el torneo, la ficha y la API: todas miran `starts_at > now`, y la pasada de esa madrugada la borra por empezada. Ya pasaba, pero diciendo sólo el día se nota más. Arreglarlo toca la ingesta y lo que da la API ese día: pendiente aparte.
    - **Sin medir:** cuántas rondas hay emparejadas cada día de la semana (la tabla sólo guarda la última lectura; las 42 son de un miércoles).
    - **El humo** (`scripts/humo.mjs`) busca en la portada `<ul class="cards"`, la lista, y no su título, que cambia con los datos; no distingue las rondas de los torneos de reserva. Pide también la pestaña: su consulta va antes de pintar, y si falla es un 500.
  - `api/admin/sync.ts` lanza y consulta Workflows, protegido con el secreto `ADMIN_TOKEN`.

#### Un ejemplo con un dossier real

- **Encima de las rondas, tres tarjetas del dossier de verdad** (decidido con Jorge el 11-nov-2026, sobre maquetas, a la vez que las rondas emparejadas): «Qué juega con blancas» (`PrimeraJugada`), «Cómo le va según el rival» (`ResultadosRival`) y «Si se apura con el reloj» (`ApurosReloj`), y «Ver el dossier de …», que lo abre con blancas: las mismas cifras, porque son sus partidas con blancas resumidas por las mismas funciones que el dossier sin filtros. Las dos últimas tablas se sacaron del dossier a componentes sin cambiar su HTML (comparado en seis variantes: blancas, negras, otro jugador, el propio, blitz y sin reloj).
  - **Quién:** el primero de los diez del ranking (activos, ELO estándar) cuyas partidas con blancas den para las tres tarjetas: alguna jugada desde la inicial, algún rival con ELO y `MIN_CLOCK_GAMES` con reloj de un ritmo (`summarizeExample`). Sin quien puede ser menor, que no tiene dossier, ni quien ha pedido no salir (`portada_excluidos`). El título dice su puesto: «el n.º 2» si se salta al primero. Se eligió frente a un jugador fijo: el título siempre es cierto y el criterio, objetivo.
    - Medido el 11-nov-2026: el n.º 1 (GM, 2661) también lo era en la lista anterior, con 35 puntos sobre el segundo, y tiene 166 partidas con blancas (160 con jugadas y 80 a estándar con reloj, 118 del último año). De los diez, sólo a uno le faltarían datos (5 partidas con blancas).
  - **Se calcula de noche y se guarda** (`refreshExampleStep`, tras los totales): al final de cada pasada de info64 o de lichess que guarda algo (también las lanzadas a mano: con `keys`, encadenadas, de emparejamientos, con `tours` o `rounds`), de la lista FIDE (puede cambiar el n.º 1) y de cada reprocesado. Como los totales, no tras las cargas de Cantabria y SICHESS, que añaden partidas. Si falla, la pasada sigue tras un solo reintento (`EXAMPLE_STEP`; con los cinco de por defecto tardaría unos 5 minutos, en cada ventana de una carga encadenada), y la portada se queda con el anterior. El resumen va en `sync_state` (`portada.ejemplo`, 1,2 KB). La tabla de quien pide no salir (`portada_excluidos`) sí lleva migración, la 0021: la portada la lee en cada visita, así que va antes de desplegar, o daría un 500.
    - En cada visita costaría 167 filas y de 23 a 51 ms de CPU (medido con las partidas del n.º 1 y las funciones del dossier); la portada respondía en 150–335 ms. Los 450 ms que se suponían eran el dossier entero, con sus líneas, el cruce y las últimas partidas. La portada lee dos filas.
    - **Al leerlo** (`getExample`) se mira su ficha: si se retira (`applyRetired` la borra en el acto), si pide no salir o si pudiera ser menor, deja de salir sin esperar a la noche. Uno guardado con otra forma (`EXAMPLE_VERSION`) tampoco sale, hasta recalcularlo.
    - **Para calcularlo sin esperar a la noche,** tras desplegar, tras añadir a alguien a `portada_excluidos` o tras una carga de Cantabria o SICHESS: `{"workflow":"reprocess","params":{"ejemplo":true}}`. Con un Worker sin esa opción sería el reprocesado entero; un test comprueba que, con ella, el reprocesado sólo da ese paso.
    - **Si cambia la forma de lo guardado** (`FirstMoves`, `Stats`, `ClockSummary`), se sube `EXAMPLE_VERSION`: un test fija sus claves y lo recuerda.
    - **El ritmo del reloj** lo eligen el dossier y el ejemplo con la misma función (`dossierClock`): si cambia el criterio, cambia en los dos.
  - **Seis rondas debajo, no ocho.** Medido en el móvil (375 px, hasta el pie): sin ejemplo y con ocho rondas, 1.694 px; con el ejemplo, unos 2.744 con ocho, 2.496 con seis y unos 2.100 con tres. El ejemplo ocupa unos 1.050 px y las rondas empiezan hacia los 1.600. Seis llenan filas enteras con una, dos y tres columnas; ocho dejaban la última fila con dos de tres en escritorio. Los torneos de reserva, también seis.
  - **Las tarjetas, en una fila flexible** (`flex: 1 1 min(100%, 18rem)`): pasan a tres por fila con el mismo ancho que tres rondas, y entonces miden lo mismo que ellas. Con dos por fila, la tercera ocupa la fila entera: en una rejilla se quedaría sola, a media anchura. A 768 px su tabla del reloj se estira a todo el ancho (686 px), como ya hacía el dossier a ese ancho.
  - **No sale a quien la web reconoce** por la cookie `yo` (tiene ficha): es una presentación, como la frase de bajo el título. Con un FIDE ID sin ficha, sí.
  - **En los buscadores:** la portada se indexa y el dossier no (`noindex` y `robots.txt`). `/privacidad` lo prometía de todos, también como garantía del interés legítimo, y ahora dice la excepción: tres resúmenes del dossier de uno de los diez primeros, que puede pedir no salir (art. 21; sale el siguiente). No hay forma limpia de dejar un trozo de una página indexable fuera del índice: `data-nosnippet` sólo lo quita del fragmento que enseña Google, y un `iframe` de una página `noindex` sería un apaño (alto fijo, CSS duplicado y otra petición). Sin el nombre, seguiría siendo alguien identificable. Las cartas a la FEDA, info64 y la FCE sólo prometen lo de los posibles menores.
  - **El humo** sigue buscando `<ul class="cards"`: el ejemplo no lleva esa lista. No lo pide, porque tras desplegar no existe hasta calcularlo.

#### Torneos de la ficha

- **Torneos de la ficha** (`TorneosJugador.astro`, que la ficha usa dos veces): se ven los 20 más recientes y, si hay más de 25, el resto va en un `<details>` «Ver los N anteriores». Con 279 torneos, la ficha medía 36.100 px a 375 de ancho (24-oct-2026). El gráfico de ELO sigue con todos.
  - No se pagina: no ahorraría filas de D1, porque el gráfico, el recuento y el orden por fecha necesitan todos los torneos (838 filas con `LIMIT` y sin él, en esa ficha).
  - En escritorio, la tabla plegada calcula sus propios anchos de columna.
  - «Nº inicial» y «Partidas con PGN» van en dos líneas (`<br>`): en una sola le quitaban unos 100 px a la columna del torneo. En los torneos por equipos, el número es el tablero y va con el equipo.
  - **«Lugar» parte línea** (`td.city` de `global.css`, decidido con Jorge el 31-oct-2026; también en `/torneos` desde el 3-nov): entera, una dirección larga hacía desplazarse la tabla en paralelo. Con una inventada de 64 caracteres, pedía 1.075 px a 60rem, y ahora 737. No lleva `.wrap`: su mínimo de 12rem ensanchaba las ciudades cortas. Con «Cantabria», la tabla pedía 109 px más y crecía 147 px de alto. Las cortas quedan igual. Con la tabla justa (cerca de los 60rem) parte también una ciudad de varias palabras, y a cambio parten menos nombres de torneo: con «Marbella (Hotel Alanda)», a 60rem, la tabla mide 21 px menos de alto. Lo que no tiene dónde partir (una URL, «Calle,12») sigue entero.
  - **Puesto y puntos** (decidido con Jorge el 25-oct-2026, sobre maquetas): la última columna dice el puesto y los puntos de la clasificación del torneo, «1.º · 8 / 9». Antes salían sólo los puntos de las partidas con PGN, que faltan en unos 4 de cada 5 torneos; sin clasificación, siguen ésos.
    - Si no es la final (`standingsOver`), «tras la ronda 5» debajo, y los puntos sobre las rondas jugadas (`standingProgress`). Apilada, tras una coma.
    - En los torneos por equipos, el puesto del equipo tras su nombre, «C.A. Solvay (1.º)», y «(3.º, en juego)» hasta su fecha de fin, porque la fuente no dice la ronda. Se busca por el nombre, como las plantillas (en producción casan las 93.507 participaciones), en una subconsulta porque el nombre se podría repetir. Los puntos del equipo no salen.
    - La columna parte línea antes que ensanchar la tabla, que en paralelo ya pedía 958 px.
    - **Filas:** +1 por torneo individual y +2 por torneo por equipos, con los índices de la migración 0019: `standings_start_rank`, único (con uno no único se leían dos filas por torneo y, sin estadísticas, el planificador prefería recorrer la clave: 18.497 filas en vez de 1.357 en la siembra), y `standings_team_name`, parcial, sólo en las filas de equipos.
    - En una liguilla impar el descanso no puntúa: sale «5 / 9» a quien jugó 8.
  - **Mejor ELO estándar en sus torneos** (`bestStandardRating`, 25-oct-2026): sobre el gráfico de ELO, «2688 (CE …, agosto de 2020)», con el torneo enlazado. Sale de las mismas filas: sólo los torneos de ritmo estándar que ya han empezado (los participantes se guardan antes, con el ELO de la última lista), y la primera vez que lo tuvo. Con menos de dos torneos, no sale. No es su máximo FIDE: el rótulo dice «en sus torneos».

#### Las tres páginas del jugador

- **Las tres páginas del jugador** (decidido con Jorge el 25-oct-2026, sobre maquetas): bajo la cabecera de la ficha, del dossier y del repertorio van las pestañas «Ficha · Preparar · Repertorio» (`PestanasJugador.astro`; en las tuyas, «Mi ficha · Mi dossier · Mi repertorio»), con `aria-current="page"` en la actual. «Jugadores» del menú lleva `"true"`, y la miga de jugadas del explorador, `"step"`: el lector oye una sola «página actual».
  - Van sin caja, con la raya de las pestañas del menú, porque los `Segmented` de los filtros, justo debajo, llevan caja. A 250 px, las tuyas parten en dos líneas.
  - A un posible menor no se le ponen (`hasDossier`).
  - Entre el dossier y el repertorio conservan el color, el periodo y el ritmo; en los dos, `color` es el del jugador. Al dossier el color va siempre: sin él, abriría con el de vuestra próxima partida.
  - Sustituyen a «← Ficha de …» de `CabeceraJugador`, que llevaba al mismo sitio.
  - **El repertorio, desde la ficha,** va en «Aperturas más jugadas», que ya va por su color: «Explorar su repertorio con blancas», en su propia fila al final de cada grupo. En la fila del color formaría parte de la cabecera del grupo, y el lector la repetiría en cada celda. En la fila de preparar, «con blancas» era el tuyo en los botones y el suyo en el enlace.

#### Sus partidas de un torneo

- **Sus partidas de un torneo:** el número de «Partidas con PGN» lleva a `/jugadores/{id}?torneo={t}#partidas` (`nofollow`). La ficha dice el torneo encima de los filtros (va oculto en el formulario), el índice da el total de la lista, la tabla va sin su columna y la descarga lo conserva.
  - Sólo vale uno de sus torneos, de los de su tabla. Con otro, una 302 a la ficha sin él, o con el id bien escrito: `positiveInt` lee «1e3» como 1.
  - Con los dos colores, SQLite va por el índice del torneo: lee como mucho las partidas del más grande (866 el 25-oct-2026). En remoto, 189 + 177 filas por 11 partidas, y 353 + 331 forzando el del jugador (`+g.tournament_id`), que en un jugador con miles de partidas las leería todas. Con un color, va por `games_white` o `games_black`.

#### 20 partidas por página

- **20 partidas por página** en la ficha y en el repertorio (`PLAYER_PAGE_SIZE`; `toPage` y `offset` con tamaño): la lista era el 58 % de la ficha y el 79 % del repertorio. Las búsquedas siguen de 50 en 50: su tope son 20 páginas de 50.
  - Con el índice «En esta página» y las pestañas, la ficha pasó a 375 de 12.175 a 8.122 px, y los torneos de 9.170 a 5.116; el repertorio, de 8.732 a 4.730 (25-oct-2026).

#### Página del torneo

- **Página del torneo** (`torneos/[id].astro`; decidido con Jorge el 25-oct-2026, sobre maquetas): primero lo que resume el torneo. La próxima ronda, la clasificación (o, sin ella, los participantes), las partidas y, en uno por equipos, las plantillas al final. Sin ninguna partida, «Partidas» va la última, con «Aún no ha empezado.» si empieza después de hoy (`madridDate`). El orden sale de la lista `sections`, y el índice, de la misma.
  - Medido el 25-oct-2026 en producción: la clasificación del CE Absoluto 2025 pasó de 6.393 a 356 px a 375, y de 2.952 a 288 a 1280.
  - **Índice «En esta página»** (`IndicePagina.astro`, con `items: { href, label, count? }[]`): rótulo y anclas en una línea, sin JS ni D1, sólo con las secciones que hay y la cifra de su título (la de «Participantes» o «Plantillas», no, si la da el resumen). Con menos de dos, no sale. Va sin caja, para que no parezca un `Segmented`.
  - **La próxima ronda** se titula «Emparejamientos de la ronda N · …». Cada mesa lleva `id="mesa-N"` (`boardIds` de `Emparejamientos`, sólo aquí: en `/partidas` se mezclan torneos) y se resalta con `:target`, a un cuarto de pantalla del borde (`scroll-margin-top: 25svh`). «mesa N» de la próxima partida lleva ahí, y su torneo, a `#proxima-ronda`.
  - **Tú** (`myPlace`, `src/lib/tu-torneo.ts`; decidido con Jorge el 4-nov-2026, sobre maquetas): con la cookie `yo` van marcadas (`.tu`) tu fila de la clasificación o de los participantes, la de tu equipo y su plantilla, que sale abierta, tu mesa de la próxima ronda y tus partidas. Arriba, una línea lleva a cada cosa: «Tu mesa: 2 · Tu puesto: 20.º de 66 · Mis partidas (4)».
    - **Por qué:** medido el 4-nov-2026 en local, a 375 × 812, una clasificación de 66 jugadores ocupa 3.288 px (50 por fila, 4 pantallas), y las 7 partidas de un jugador iban sueltas entre 43 filas, en unos 5.000 px. En los 60 torneos de la D1 local, los individuales tienen una mediana de 16 jugadores, un p75 de 72 y un p90 de 101 (unas 6 pantallas).
    - **La marca** es la de la fila enlazada (`:target`, como `#mesa-12`), en `global.css`: el fondo de lo actual (`--accent-soft`) y la raya del acento. Se eligió entre tres maquetas: la raya sola no se veía de reojo en claro, y una etiqueta «tú» se perdía y empujaba «preparar» a otra línea.
      - El fondo va en la fila; la raya, en la primera celda. En GamesTable, cuyas filas son rejillas (en el móvil la primera celda va abajo; a todo el ancho, centrada, y su raya se quedaba corta), y en los participantes apilados, la raya va en la fila.
      - Al pasar el ratón por una partida tuya, el fondo pasa al de pasar, como en las demás: la fila es un enlace. La raya se queda.
      - Con colores forzados, que quitan fondos y sombras, va un contorno. El peor contraste sobre el fondo es de 5,28:1 (la fecha gris, en claro).
      - El lector de pantalla oye «(tú)» dentro del enlace del nombre (`PlayerName`, `you`), o «(tu equipo)».
    - **La línea de arriba:** sin clasificación, «Tu número inicial: 23 de 80»; en uno propio de lichess o del archivo de la FCA, nada, porque van numerados por ELO (los de la FCA casi nunca lo traen, y quedan por el nombre). Por equipos, «Tu equipo: X, 3.º de 10», que lleva a su fila de la clasificación o, sin ella, a su plantilla.
    - **Una sola fila:** se marca la del número inicial que da `myPlace`. Si dos equipos se llaman igual, el de mejor puesto, como en la ficha.
    - **«Mis partidas (4)»** va a tu ficha filtrada por el torneo, sólo si juegas en él. Es la única lectura más: `countPlayerTournamentGames` cuenta por el índice del torneo, el que ya recorre `getTournamentGames`. Por los índices de cada color serían todas las partidas de tu carrera.
    - Siempre por el FIDE ID: un homónimo sin él no se confunde contigo. `GamesTable` y `Emparejamientos` marcan con la prop `me`, que sólo pasa esta página: en tu ficha serían todas las filas.
  - **Torneos del grupo** (`PestanasGrupo.astro`; decidido con Jorge el 25-oct-2026, sobre maquetas): las pestañas del «Grupo de Torneos» de info64, bajo la cabecera y antes del índice.
    - La ingesta las lee de la página del torneo, que ya pide (`parseTournamentPage`), y las guarda en `tournaments.related` (migración 0018) si son dos o más e incluyen el propio torneo (`relatedGroup`). Se guarda el grupo entero, también los torneos que no tenemos, y una lectura sin pestañas no lo borra (`coalesce`, como la ciudad).
    - **Los torneos que ya no se releen** (`{"groups":"only"}`, decidido con Jorge el 7-nov-2026): la diaria sólo trae el grupo a los torneos vivos. Medido ese día en producción: 59 de 8.320 lo tienen, de 171 leídos desde la migración 0018 (el 34,5 %, con 3,5 torneos por grupo). Faltan 8.261.
      - Pide `/schedule` (de 24 a 26 KB) y no la principal (59 KB), que lleva el ranking inicial; la clasificación pesa 51. Sólo escribe `related`, ni siquiera `synced_at`. Una página sin título es un fallo, no un torneo sin grupo; un 404 cuenta como `missing` en la salida de la instancia.
      - **El ritmo real es de unos 2,3 s por página, no 1 s:** 1,3 s de petición y escritura y 1 s de pausa, medido en las 107 clasificaciones de la diaria del 7-nov-2026. Los 8.261 son unas 5 h 17 min. Por eso van en dos tandas, cada una en su noche: desde 2024 (3.768, 2 h 24 min) y lo anterior (4.493, 2 h 52 min), sólo si la primera dice que merece la pena.
      - **Nunca a la vez que la diaria:** pasarían de 1 petición/s. Del 1 al 7-nov-2026 empezó a la 01:01 de Madrid y acabó antes de la 01:22. Se pide de 00:30 UTC (la 01:30 en invierno y las 02:30 en verano) a las 05:00 de Madrid, unos 5.480 torneos por noche en invierno. Va por UTC, como el cron, para que el cambio de hora no la mueva. Antes de la diaria sólo cabrían unos 1.170 (de 00:05 a 00:50) y no se ahorraría ninguna noche. Meterla dentro de la diaria tocaría la pasada de la que depende la FADA, para una carga que sólo se hace una vez.
      - **La hora se mira antes de cada torneo,** no sólo al empezar la ventana: con info64 inestable (cuatro fallos y un acierto, en bucle, unos 73 s por torneo) una ventana de 150 torneos que empieza a las 04:59 acabaría hacia las 08:00. A las 05:00 se queda esperando y sigue la noche siguiente. Es un paso más por torneo, sin petición: en la diaria, dos pasos añaden unos 30 ms.
      - **Hay que ver acabada la diaria de ese día** (`dailyFinished`). Si sigue, espera; si a la hora no se ve acabada, la cadena se para con un error. Sin instancia o sin poder leerla, «no se sabe», no «acabada»: el cron puede llegar tarde, y empezaría después, a la vez. `info64Running`, en lichess, lo trata al revés, porque allí coincidir sólo es una molestia; aquí es salirse de lo acordado con info64. En local no hay diaria: este modo se prueba con los tests.
      - **Si info64 deja de responder, para:** con los reintentos de `FETCH_STEP`, unos 15 minutos por torneo, una caída seguiría pidiendo más de una hora. `GROUP_STEP` da unos 90 s por torneo y `GROUP_MAX_FAILURES` para la cadena tras 5 fallos seguidos en una ventana. No cruza ventanas: un mes con 4 torneos o menos no la para, y lo que falle queda apuntado.
      - **Lo que falla, en un solo sitio** (`sync_state`, `grupos_fallidos`): en la D1 un fallo no se distingue de un torneo sin grupo, y una carga son unas 150 ventanas, cada una con su salida. Se vuelven a pedir con `keys`, y al leerlos salen de la lista.
      - **Una cadena parada no avisa:** su instancia queda `errored`, sin salud ni alarma, y las ventanas siguientes no se crean. Durante la carga se mira cada mañana con `wrangler workflows instances list info64-sync`. Se retoma con `wrangler workflows instances restart info64-sync <id>` de esa ventana, que lee sólo lo que aún no tiene grupo y sigue con las demás. Lanzarla otra vez con el mismo `from` y `to` no vale, porque el id ya existe. Una segunda pasada sobre ventanas ya corridas, tampoco: la cadena se para sin error al encontrar la siguiente. Para lo que falló, `keys`.
      - **Descartado, una página por grupo:** ahorraría cerca del 25 % (unas 2.000 páginas), pero 2 de 114 pares leídos no dicen el mismo grupo, y esos torneos llevarían las pestañas de otro.
      - **El reprocesado decide por el rótulo, y antes se ensaya** (`{"ensayo":true}`, `rehearseLabels`): las reglas se hicieron para nombres, y un rótulo no es un nombre. Medido con las funciones reales, dan de menores «G10» a «G14» y «S10», que podrían ser un grupo o una serie, y «Colegio de Abogados» o «Sub 1410». Un «Por edades» en un torneo cuyo nombre dice Sub 18 también, porque cada uno se mira por separado (la ingesta hace lo mismo). El borrado va en cascada y no hay excepción como el `excluido = 0` de los sensibles; una relectura lo volvería a saltar, y sólo queda Time Travel. Por eso no se ajusta la regla de antemano: se carga, se mira la lista real y un falso positivo se arregla en la regla antes de lanzar `{"menores":true}` y `{"sensibles":true}`. En los 59 de hoy no sale ninguno. También lo borraría un reprocesado completo, así que el ensayo va antes de cualquiera de los dos.
      - **Probado en la franja el 8-nov-2026** (seis páginas a las 00:10 de Madrid, una cada 2 s): `/schedule` trae el mismo `#tournament-selection-nav` que la principal, en el mismo sitio y con los mismos enlaces, a la raíz de cada torneo (`/slug` o `/team/slug`), y el propio marcado como activo; la de un torneo de 2016 sin grupo responde con su título y sin `nav`. `parseGroupPage` lee con el mismo selector y la misma limpieza que `parseTournamentPage`. Si las pestañas fueran otra cosa (un enlace a `/otro/schedule`, por ejemplo), `INFO64_KEY` las descartaría sin error y toda la noche daría `groups: 0`.
      - **Antes de la cadena, una prueba con `keys`:** unos torneos que ya tienen grupo, en una noche, para ver el Workflow entero en producción (la espera a la diaria, los pasos, la escritura y la salida) antes de soltar 150 ventanas.
    - Salen sólo los guardados, en el orden de info64 (`getTournamentGroup`): los de menores y los sensibles no están. Con uno solo, nada.
    - **El rótulo** es el del organizador sin las palabras que comparten todos al principio y al final (`groupLabels`): «Absoluto · Primera · Tercera». Si dos quedan iguales, se recorta menos a todos. Si dice que es de menores o parece sensible, la pestaña lleva el nombre del torneo.
      - Las palabras van separadas por espacios y por el punto seguido de una palabra que empieza por mayúscula: «2026.GrupoA» da «GrupoA». «Sub 1.800», «1.ª», «C.A.» o una fecha no se parten: con cualquier punto, «Sub 1.800 · Sub 2.800» quedaban en «Sub 1 · Sub 2» (decidido con Jorge el 31-oct-2026). Queda el trozo del rótulo tal como viene, con su puntuación.
      - Al que se queda sin una palabra que diga algo se le devuelven sólo a él las suyas, primero por el principio: «Open 2026 · Open 2026 - Rápido» pasan a «Open 2026 · Rápido». «Grupo A · Grupo B» y «Sub 2000 · Sub 1600» se quedan como están. Hasta el 31-oct-2026 se recortaba menos a todos, y un rótulo que era el principio de otro dejaba los dos casi enteros.
      - El número romano de la edición, de I a XXXIX, no es una palabra que diga algo: «IV Open · III Open», no «IV · III». «CD» sí lo es.
      - Medido el 31-oct-2026 en producción: de los 19 grupos con pestañas, 4 salían mal y pasan a bien; los otros 15 quedan igual. Si un torneo no comparte nada con los demás, no se recorta ninguno: habría que agrupar los rótulos (descartado con Jorge).
    - **Se desplazan** en una fila, como el menú, y se abren en la actual: partiendo línea, cinco pestañas ocupaban cuatro filas a 250 px.
    - **Lo común con las del jugador** (el margen bajo la cabecera, el enlace de 44 px con su subrayado de `--mark-width`, el del menú, los colores, el alto contraste y el papel) va en `.page-tabs` (`global.css`, 31-oct-2026); cada componente pone la raya de debajo y lo que hacen si no caben. El menú de la cabecera (`.tabs`) va aparte.
    - **La consulta** va con `CROSS JOIN` sobre `json_each`, por la clave única: de 4 a 24 filas. Con `JOIN`, SQLite recorría todos los torneos de info64; con `IN (SELECT …)`, contaba además la lista.
  - **Resumen** (decidido con Jorge el 25-oct-2026): bajo la línea gris, «100 jugadores · 7 GM · 16 IM · ELO medio 2211» (`tournamentSummary`), de la clasificación o de los participantes, ya leídos: 0 filas más. Sólo GM e IM, y el ELO medio de los que lo tienen. Por equipos, los títulos de las plantillas y la media del ELO medio de los equipos de la clasificación. No va en los torneos propios de lichess: sus jugadores son sólo los de sus partidas.
  - **Por equipos:**
    - **Plantillas:** un `<details>` por equipo, con sus jugadores y el ELO medio de la clasificación (el que publica info64; sin clasificación, no sale). Los jugadores sin equipo de una retransmisión de lichess van al final, en «Sin equipo». En papel salen abiertas (`::details-content`). En el CE de Rápidas por Equipos 2026 (52 equipos) pasaron de 20.425 a 3.136 px a 375.
    - **El encuentro** de cada partida (`gameMatches`, `src/lib/encuentros.ts`) sale de las plantillas, que ya se leen, por FIDE ID y, sin él, por el nombre: info64 recorta los nombres de las plantillas, y por nombre sólo casaban 42 de 50 partidas. Los equipos van en el orden de la primera partida del encuentro en la página, y sin marcador, que pediría leer la ronda entera. En `GamesTable` es la prop `match`: en el móvil, una línea bajo los jugadores; en escritorio, la columna «Encuentro», que con nombres largos alarga las filas. Si no casa ninguna partida de la página, no hay columna.
    - **La clasificación** no enseña el desempate que es la propia puntuación: el que da lo mismo que «Pts.» en todas las filas (`pointsTiebreaks`, mirado en los datos y no en el código). La nota lo nombra («MP no sale en la tabla: es la misma cifra que Pts.»).
      - Sólo con 4 filas o más. En la D1 remota (25-oct-2026) era MP en 64 torneos, MatPnt en 59 y GP o GamPnt en 26, de 584 por equipos con clasificación.
      - En los individuales coincide por casualidad (victorias = puntos sin tablas: Mwns en 47 y WIN en 41, casi todos de 3 a 6 jugadores), y no se quita.

#### Campeones de España

- **Campeones de España** (`torneos/campeones.astro`; decidido con Jorge el 25-oct-2026, sobre maquetas): una tabla por categoría con el año, el campeón y sus puntos y, debajo, su torneo y «sus partidas» (`/jugadores/{id}?torneo={t}#partidas`). Indexable y en el sitemap. La enlazan `/torneos`, junto a las pestañas, y la página de cada campeonato de la lista, junto a sus botones (`championshipsOf`, sin D1). No va en el menú.
  - **La lista va a mano** en `src/lib/campeonatos.ts`, por categoría y año, con la clave natural del torneo (`source`, `source_key`) y no su id. No se busca por el nombre: «absoluto» casa con cientos de regionales y abiertos, y hay torneos con nombre de campeonato que no son el oficial (el «Relámpago Hotel Churra» de 2023).
  - **Siete categorías,** desde 2015: Absoluto, Femenino, Rápido, Relámpago, Veteranos +50 y +65, y División de Honor. Sin las de menores (Sub 16, Sub 18, sus rápidos, las selecciones cadete y la Copa Sub-18), ni los tramos de ELO ni el Universitario. Faltan las ediciones que no están en D1 (el Rápido de 2017 y 2020, el Relámpago de 2015 a 2017 y de 2020, los Veteranos de 2020).
  - **El campeón** es el primero de la clasificación final; con empate, el primero por desempate. Si no lo es, la edición lleva su número inicial (`startRank`), nunca su nombre ni su FIDE ID, porque el repositorio es público: la mejor mujer de un absoluto mixto (desde 2018, y en 2016) o el mejor español de un abierto («1.º español»: el Rápido de 2015, que encabeza un jugador de Perú).
    - Comprobado con la FEDA (hasta 2020), Wikipedia y OlimpBase. En Veteranos +50 de 2015 el primero por desempate tenía Fed. «FID» en el torneo y no hay resultado publicado: se queda él.
  - **El nombre** es el de la lista FIDE si está en ella (cada torneo lo escribe a su manera) y, si no, el de participante. Los dos ya van saneados.
  - **Un posible menor** sale sin nombre ni enlace, con el torneo y los puntos. **Quien ha pedido ocultar** lo que dice su categoría no sale en ella: el sexo en Femenino y el año en los Veteranos. En el Absoluto, sí. Lo dice `/privacidad`.
  - **Unas 440 filas por visita** (`getChampions`, una sentencia por edición en un `db.batch`): 4 por edición, 2 en las de equipos y, con número inicial, además tantas como el puesto, hasta llegar a su fila de `standings`.
  - **Cada temporada** (de agosto a diciembre, de 6 a 8 ediciones), cuando cada campeonato tenga la clasificación final: su `source_key` y, en un mixto, el número inicial de la mejor mujer, a la cabeza de su categoría. Cotejarlo con la noticia de la FEDA. Un test comprueba que no se repiten categoría y año.

#### Torneos por provincia

- **Torneos por provincia** (`torneos/provincia/[provincia]/[...anio].astro`; decidido con Jorge el 16-dic-2026, sobre maquetas): `/torneos/provincia/valencia`, con los próximos (50 como mucho; el 16-dic había 31 en toda España) y los 50 últimos, y `/torneos/provincia/valencia/2025`, con todos los de ese año.
  - **Por qué:** Google no abría lo nuevo (ver «Sitemap»). Desde la portada, `/torneos`, `/partidas`, `/jugadores` y los campeones había enlaces a 122 de los 10.945 torneos: las páginas siguientes y los filtros de `/torneos` llevan query, que `robots.txt` bloquea, y el resto dependía de las fichas y del sitemap. Con éstas, a 9.985 se llega en tres clics desde `/torneos`. Y responden a «torneos de ajedrez en …», que ninguna página contestaba (cuánto se busca, sin medir).
  - **Pestañas de años y no el último año por meses** (la otra maqueta): en el móvil, 4.300 px de alto frente a 11.654 en Valencia, y cada año queda como una página.
  - **Cada año, entero y sin paginar:** el que más tiene, Madrid en 2026, son 228. Un año sin torneos da 404; una provincia sin ninguno, «Aún no hay torneos».
  - **`noindex` con menos de 5 torneos** (`PROVINCE_MIN_TOURNAMENTS`), en la provincia y en el año: no dirían casi nada que no diga ya la página de cada torneo. Se indexan las 50 provincias con 5 o más (no Ceuta ni Teruel) y 343 de los 503 años, que reúnen 9.605 torneos. El sitemap lleva esas mismas (`provincePages`).
  - **Qué falta:** los torneos sin provincia (los del extranjero y los que no dicen dónde se juegan) y los que no tienen fecha de inicio (2, del archivo de Cantabria), que tampoco enlazan su provincia.
  - **La canonical,** hecha con la provincia y el año, no con la dirección pedida: Astro quita «.html» de los parámetros, y `…/valencia/2025.html` sería otra página indexable.
  - **El humo** pide la de Álava (unas 2.300 filas): si falla una de sus consultas, es un 500.
  - **Los nombres,** los de la web (`PROVINCE_NAME`): Bizkaia, A Coruña, Girona. La dirección, sin tildes ni espacios; otra forma («vizcaya», «álava») da 404. Para ordenar no cuentan el artículo ni «Islas».
  - **Se llega** desde el final de `/torneos`, con un enlace arriba junto a «Campeones de España», y desde «Torneos en Valencia» en cada torneo. La lista sale sólo en `/torneos` sin buscar ni filtrar, la que se indexa, y no lee D1.
  - **Filas** (en remoto, 16-dic-2026): los años, dos por torneo de la provincia (Madrid, 2.567); los próximos y los últimos, 4.749 en Madrid y 2.140 en Álava; el año más lleno, 15.578; el trozo del sitemap, 19.972. Casi todas son los participantes que cuenta la columna «Jugadores».

#### `api/emparejamientos.ts`

- `api/emparejamientos.ts` (#92, 31-oct-2026): la próxima ronda ya emparejada de cada torneo de info64 que aún no ha empezado, `{"rondas":[{"info64":"<slug>","ronda":4,"empieza":"2026-11-07 16:00","mesas":7}]}`. La lee el build diario de la web de la Federación Alavesa (fadaajedrez.com), que así avisa en su portada en cuanto info64 publica los emparejamientos, en vez de 2 días antes a ciegas.
  - `info64` es `tournaments.source_key`, lo que va tras `https://info64.org/`; `empieza`, `starts_at` tal cual (hora local de España); `mesas`, sus filas en `pairings`. Una entrada por torneo, por hora y slug, con el criterio de `getUpcomingRound` (`starts_at` posterior a `madridDateTime`).
  - Sin nombres, FIDE ID ni ELO: `/privacidad` no cambia. Los torneos sensibles y los de menores no están porque no se guardan, y las páginas públicas no filtran nada más al leer: enseña lo mismo que ellas.
  - 503 (`no-store`) si la pasada `emparejamientos` da la alarma (`isAlarm`, la regla de `/api/estado`): lo guardado puede no ser lo publicado, y la FADA vuelve a deducir la ronda de las fechas. «sin datos» da 200, como allí. Si no, `public, max-age=300`: los datos cambian una vez por noche.
  - **Filas:** 398 en una siembra local de 8.700 torneos y 360 mesas (`pairings` entera y cada torneo por su clave primaria), y 12 la salud. Con `JOIN` en vez de `CROSS JOIN`, 8.830: el planificador recorría antes los torneos de info64 por el índice único de `(source, source_key)`. Un test comprueba el plan.
  - **Lo que no sale,** así que un torneo que falta no siempre está «aún sin emparejar»:
    - los torneos por equipos: no se leen sus emparejamientos;
    - los de menores y los sensibles: no se guardan;
    - la segunda ronda de un día con dos: se empareja durante el día, y la pasada es de madrugada;
    - las rondas a más de 8 días (`PAIRINGS_DAYS`);
    - una ronda emparejada después de la pasada: sale al día siguiente.
  - **La hora:** la FADA lo lee contando con que la diaria de info64 ya ha acabado (los emparejamientos son lo último). Si lo lee a mitad, recibe lo de la noche anterior, que sigue valiendo: cada torneo se sustituye en un solo `batch`. Si cambia `CRON_INFO64_DAILY`, hay que avisarles.

#### `api/clasificaciones.ts`, `api/elo.ts` y `api/torneos.ts`

- `api/clasificaciones.ts` y `api/elo.ts` (#96, 2-nov-2026): para los scripts de la web del club Eguidazu (eguidazu.com), que leían de info64 el primero de cada clasificación (`campeones:pendientes`) y de ratings.fide.com el perfil de cada socio (`generate:fide-data`). Así dejan de pedir a las fuentes y de mantener sus propios parsers. Contrato acordado con Jorge el 2-nov-2026: no se cambia sin avisar.
  - **`/api/clasificaciones?info64=<slug>,…`** (hasta 50): `{"torneos":[{"info64","final","ronda","rondas","primero":{"titulo","nombre","fide"} | {"equipo"}}]}`. `info64` es `source_key`, como en el enlace de info64: los de equipos, con `team/`. `final` es `standingsOver`. El primero, con las reglas de `getChampions`: el nombre de la lista FIDE si está en ella, y sin nombre ni FIDE ID si puede ser menor o se ha retirado (la clasificación del torneo sí lo enseña); con un empate, el de número inicial más bajo. Los que no tiene (no guardados, de menores, sensibles o sin clasificación) no salen: Eguidazu sigue con su enlace, como con chess-results.
  - **`/api/elo?fide=<id>,…`** (hasta 100): `{"lista":"2026-11","jugadores":[{"fide","titulo","estandar","rapido","relampago"}]}`, con cada ritmo como `{"elo","inactivo"}`, o null sin ELO. El título, en código FIDE (`FM`, `WGM`…). Sin nombre, año ni sexo: Eguidazu pinta el nombre de su ficha de socio. Los que no están en la lista española (otra federación, retirados) no salen. 503 (`no-store`) si la pasada `fide` da la alarma (`isAlarm`).
  - **El inactivo de cada ritmo** sale de las listas de rápido y de relámpago (ver «Lista FIDE»). Medido el 2-nov-2026: en los 30 socios de Eguidazu, el ELO y el inactivo de los tres ritmos coinciden con su perfil FIDE. `inactivo` es null hasta la primera importación tras la migración 0020.
  - `public, max-age=3600` en los dos: la clasificación cambia una vez por noche, y la lista, una vez al mes. Un 400 (lista vacía, demasiado larga o con un valor que no lo es) va con la caché por defecto.
  - **Filas,** en una siembra de 3.000 torneos y 100.000 jugadores: 4 por torneo (el torneo por `(source, source_key)`, su primera fila de `standings`, el participante y su ficha, todo por clave) y 3 por jugador (su ficha por la clave primaria, y la ordenación de `k.key`). Con la lista llena, 200 y 300.
  - `/privacidad` lo cuenta en «Quién los ve» desde el 2-nov-2026.
- **`/api/torneos`** (2-nov-2026): para que sus scripts propongan el enlace de clasificación de un torneo sin buscar en info64, que pide que se le lea sólo de madrugada (ver «info64 sólo de madrugada»). `{"torneos":[{"info64","nombre","ciudad","inicio","fin","equipos"}],"mas":false}`.
  - **Busca como `/torneos`** (`findInfo64Tournaments`, sobre su `tournamentsWhere`): los mismos parámetros (`q`, `desde`, `hasta`, `modalidad`), las palabras, los sitios y las equivalencias, y primero los que nombran el sitio buscado. Sólo los de info64, empezados o no, de los más recientes a los más antiguos, hasta 20; `mas` si hay más, para afinar con las fechas. Sin datos de nadie: `/privacidad` no cambia.
  - **Un valor mal escrito da 400** (`q` sin una palabra de dos letras, una fecha que no es `AAAA-MM-DD`, otra modalidad): la web lo ignora en silencio, pero un script tiene que enterarse.
  - **La fuente va con `+`** (`+t.source = 'info64'`): sin estadísticas, el planificador tomaría la igualdad por selectiva y recorrería con el índice único de `(source, source_key)` todos los torneos de info64. Con ella, la lista del FTS y cada torneo por su clave.
  - **Filas,** en una siembra de 30.000 torneos: 11.572 con «open» (3.000 coinciden), 231 con «memorial raro» (60) y 1.632 con «alava», frente a 30.100, 700 y 2.506 de `/torneos`, que además cuenta. Como `/torneos`, no entra en el límite de ritmo.

#### Páginas legales

- **Páginas legales:** `privacidad.astro` y `aviso-legal.astro`, junto a `acerca.astro` en el pie, con `.page-head` y `.prose`. La política cuenta lo que hace `main`, no lo previsto: el PR que cambia qué se publica, se guarda o se registra de alguien (la ingesta, los menores, las retiradas, una cookie, un proveedor) la actualiza a la vez, con su fecha.
  - `src/lib/legal.ts`: los titulares (`OWNERS`, «Oscar Arce y Jorge Arce», por ese orden), en el aviso legal y su copyright; el responsable de los datos (`CONTROLLER`, sólo Jorge Arce), en la política; y el correo.
  - `/privacidad` abre con el resumen (la capa básica del art. 11 LOPDGDD) en filas de `.def-list` y un índice que sale de la misma lista que los títulos de los apartados (`sections`). Desde 66rem el índice va a la derecha del texto y se queda fijo al bajar; por debajo, tras el resumen. Sus anclas (`#oposicion`, `#derechos`…) las enlazan el README y las otras páginas: no se cambian.
  - `/acerca` dice en «Cuándo se actualizan» la hora de la diaria de info64 (`CRON_INFO64_DAILY`): si cambia, también allí.

#### `500.astro`

- `500.astro`: el error de servidor, con `Base`, que no consulta D1, para que salga aunque la base de datos falle. No enseña el error (Astro se lo pasa en la prop `error`): queda en el registro de Workers.

### `src/middleware.ts`

- `src/middleware.ts`: `Cache-Control: private, max-age=0, must-revalidate` por defecto (`private`: las páginas cambian con la cookie `yo`). Una ruta sólo fija la suya si admite caché (las descargas PGN, `/api/emparejamientos`, `/api/clasificaciones` y `/api/elo`). Además, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN` y HSTS de un año en todas las respuestas, y el límite de ritmo (ver «D1 cobra por filas recorridas»). Sin `Referrer-Policy`: «← Volver» y el lado del tablero dependen del valor por defecto.
  - Las URL de las fuentes que se enlazan pasan por `sourceUrl` (`src/lib/urls.ts`): sólo `https://info64.org/`, `https://lichess.org/`, `https://www.fcajedrez.es/` (`FCA_SITE`) y `https://sichess.com/` (`SICHESS_SITE`). En los textos, la fuente se nombra con `sourceName` («Ver en fcajedrez.es»).

#### Redirección al dominio

- **Redirección al dominio** (`canonicalUrl`): un GET o HEAD a la URL de workers.dev o a `www` recibe una 301 a la misma dirección de `site` (`astro.config.mjs`). Va por host exacto, así que no redirige las URL de vista previa ni el entorno local. Los POST no se redirigen: tras una 301 llegarían como GET. La 301 lleva la caché por defecto, para que los navegadores no se queden con ella si hay que volver atrás.

#### CSP

- **CSP:** la pone Astro (`security.csp` en `astro.config.mjs`) como cabecera, con los hashes de sus scripts y estilos en línea, `'self'`, `'wasm-unsafe-eval'` y `style-src-attr 'unsafe-inline'` (los atributos `style` de los gráficos y de chessground). Los `<script>` y `<style>` que emite Astro llevan su hash; uno creado desde JS, un atributo `on…` o un recurso de otro origen se bloquean. `pnpm dev` no la aplica: se prueba con `pnpm build` y `pnpm exec wrangler dev`, mirando la consola o con `scripts/probar-build.mjs`.

### `src/client/`

- `src/client/`: código de navegador (`<visor-partida>`, motor, `<explorador-repertorio>` y el cierre del panel de búsqueda). Tiene **su propio `tsconfig`** y se incluye con `<script src>`; ver «Trampas».

#### Los dos tableros, en un solo script

- **Los dos tableros, en un solo script:** `src/client/tableros.ts`, que carga `components/visor/ScriptTableros.astro` en el visor y en el explorador. Con un script por componente, Vite sacaba lo común (chessground, chessops, el panel del motor) a otro archivo que el navegador sólo pedía tras leer el primero, y Astro no emite `modulepreload`. Cada página trae así el código del otro elemento: 1,8 KB comprimidos más en el repertorio.

#### Antes de montarse chessground

- **Antes de montarse chessground** (decidido con Jorge el 25-oct-2026):
  - `.board` lleva las casillas de `board.css` (`.board:not(.cg-wrap)`);
  - chessground se crea ya en la posición que va a enseñar, la del `#j` o la final (`linkTarget` en `visor-partida.ts`).
  - Antes, en un móvil lento, el hueco quedaba vacío de 0,3 a 0,55 s y las piezas entraban volando desde la salida.
  - Pintar en el servidor el tablero del visor se descartó: el servidor no ve el `#j`, y con un enlace a una jugada enseñaría otra posición durante unos 0,3 s.

#### Teclado del visor

- **Teclado del visor:**
  - ← y → valen en toda la página.
  - ↑, ↓, Inicio, Fin y F (girar), sólo con el foco en el visor: un atajo de una letra en toda la página incumple WCAG 2.1.4.
  - De la lista de jugadas sólo la actual está en el tabulador (`tabindex` itinerante, `markCurrent`), y el foco la sigue. En la posición inicial, la primera jugada.
  - Los botones de navegación van en un `role="group"`, no `toolbar`: una barra de herramientas promete moverse con las flechas entre sus botones.
  - El tablero lleva `aria-hidden`: chessground pinta las coordenadas como texto.
  - Los botones con atajo lo llevan también en `aria-keyshortcuts` (`ArrowUp Home`, `ArrowLeft`, `ArrowRight`, `ArrowDown End`, `F`): el `title` no lo leen todos los lectores de pantalla y con el teclado no se ve. Mayús+← y Mayús+→ son otra acción y sólo van en el `title`.
  - En el explorador, ← sigue «← Atrás» (`onKey` en `explorador-repertorio.ts`), con las mismas excepciones y sin repetir con la tecla mantenida, porque cada jugada es una página nueva. Su `title` y su `aria-keyshortcuts` los pone el script: sin JS no hay atajo que anunciar.
  - Los botones del tablero llevan `touch-action: manipulation`: con `auto`, iOS amplía con dos toques seguidos. Sin JavaScript, las jugadas de la lista no tienen mano ni fondo al pasar (`@media (scripting: enabled)`), porque no hacen nada.

#### La vuelta desde la partida

- **La vuelta desde la partida** (`backTarget` en `params.ts` y `backLink` en `partidas/[id].astro`; 25-oct-2026): «← Volver a la búsqueda», «← Volver a Partidas» (`/partidas` sin búsqueda) y, si es de uno de los dos jugadores, «← Volver a la ficha de {nombre}», al dossier o al repertorio (los tuyos, «a mi ficha»). Tras «Anterior» o «Siguiente del torneo», «← Volver al torneo», a la ronda y la página de la partida (`gameRoundPage`: una fila por mesa anterior de la ronda, por el índice único). Sin lecturas de D1 más que ésa: el Referer se compara con las partidas adyacentes, que ya se leen. Si el enlace es la página de antes, vuelve con el historial (`onBack`).

#### El lado del tablero

- **El lado del tablero** (`gameOrientation` en `params.ts`; 22-nov-2026): los enlaces de la ficha, el dossier y el repertorio llevaban `?color=black` en las partidas con negras, una URL más por partida que rastrear (casi todas las 1.096 «rastreadas sin indexar» del 23-oct) y, con `Disallow: /*?`, un enlace que Google ya no seguiría. Ahora lo decide el servidor con lo que ya sabe, en este orden:
  - `?color=`, si viene: los enlaces de antes y «Copiar enlace», que lo sigue escribiendo (lo comparte una persona, y la URL queda bloqueada y con canonical);
  - el tuyo, si juegas en ella (cookie `yo`), con los dos colores: en «Tú contra…», el Referer es el dossier de tu rival y daría su lado;
  - el del jugador de la ficha, el dossier o el repertorio del que se viene, por el Referer (`backTarget`), como «← Volver»; de un torneo, una búsqueda u otra partida, no;
  - si no, blancas. Googlebot no manda Referer y ve la partida desde blancas; un enlace pegado en otra web o un marcador, también.
  - La página cambia con el Referer y no lleva `Vary: Referer`: vale mientras vaya con `private, max-age=0` y sin ETag. Con una caché o un 304 en `/partidas/{id}`, el lado quedaría viejo.
  - Descartado, el color en el fragmento (`#negras`): cambiaba el formato del `#j`, y el servidor no lo ve, así que las barras de los jugadores se pintarían al revés hasta montarse chessground.

#### Comentario de la jugada en el móvil

- **Comentario de la jugada en el móvil:** en una columna, el de la jugada actual sale bajo los botones (`.move-note`), sólo en las partidas con comentarios y con su línea reservada, para que el motor no salte. En dos columnas, no. Se anuncia con la jugada: va oculto a la vista dentro de la región viva (`showCurrent`), y la línea lleva `aria-hidden`.

#### Variante propia

- **Variante propia** (`visor-partida.ts`, `variante.ts`; decidido con Jorge el 24-oct-2026, sobre maquetas): en el visor se mueven las piezas del bando al que le toca, como en el explorador (o se escribe la jugada, ver «Escribir jugadas»), y pulsar una línea del motor la convierte en variante. No se guarda nada ni cambia el PGN.
  - Jugar la jugada de la partida o la de una variante del PGN sigue la partida. Si no, empieza la variante, en una franja encima del motor (en una columna, bajo los botones): «Variante propia», «Volver a la partida» y sus jugadas. Una jugada nueva en mitad de la variante sustituye a lo que seguía.
  - Dentro de la variante, ←, →, Inicio y Fin la recorren desde la posición de la partida de la que sale; Mayús+← o «Volver a la partida» salen.
  - **En el enlace** (decidido con Jorge el 25-oct-2026): el `#j` lleva la variante hasta la jugada que se ve, `#j12+g1f3+b8c6` (UCI estándar, separada por `+`; desde la inicial, `#j0+e2e4`), y «Copiar enlace» la copia. Al retroceder en la variante se acorta, y con «Volver a la partida» queda `#j12`.
    - Al cargar (y con `hashchange`), `followLink` (`variante.ts`) juega las jugadas desde el nodo: mientras coinciden con la partida o con una variante del PGN, se siguen por ella, y desde la primera que no, son variante propia.
    - Lo que no es legal se descarta sin aviso, y la URL no se toca hasta la siguiente jugada.
    - «Copiar PGN» copia la partida sin la variante, y «Copiar FEN», la posición del tablero. Los tres van en la barra de acciones de la página, dentro de `<visor-partida>`: el botón cuadrado «FEN» salió de los controles el 25-oct-2026.
  - Las líneas del motor son botones (`.pv-line`). Llevan su primera jugada en `data-uci`, para la flecha gris al señalarlas, y se actualizan sobre los mismos nodos: si se rehacían, unas siete veces por segundo, se perdían el clic y el foco. En el explorador, pulsar una línea juega su primera jugada.
  - Deslizar sobre el tablero vale si el dedo no empieza en una pieza del bando que mueve ni hay una pieza elegida (`onlyBoard`): del 76 % del tablero en la apertura al 92 % en el final. Al tocar una pieza, chessground no deja desplazar la página, como en el explorador.
  - Mover piezas es con puntero, porque chessground no tiene teclado. Con el teclado, la jugada se escribe en el campo «Tu jugada» o se pulsa una línea del motor.

#### Coronar

- **Coronar** (`components/visor/Coronacion.astro`, `client/visor/coronacion.ts`; decidido con Jorge el 25-oct-2026): en el visor y en el explorador, un peón que llega a la última fila abre un `<dialog>` nativo con las cuatro piezas (las del tablero, sobre el arce, en las mismas reglas de `board.css`) y su nombre. Es un formulario `method="dialog"`: cada pieza lo cierra con su nombre en `returnValue`; Esc o «Cancelar», sin ninguna, y el peón vuelve.
  - El foco va a la dama (`autofocus`): sin él, Chrome enfoca el diálogo. Con el teclado, Intro corona dama.
  - Devolver una pieza es poner el tablero entero (`setBoard` en el visor, `position()` en el explorador): tras mover, chessground ya ha cambiado el turno y quitado los destinos.
  - Con el diálogo abierto, ← y → no cambian de jugada (`onKey` ignora lo que pasa dentro de un `dialog`).
  - Por debajo de 20,5rem las piezas van de dos en dos: la fila pide 324 px con «Caballo».
  - La página atenuada detrás es el token `--backdrop`.

#### Escribir jugadas

- **Escribir jugadas** (`components/visor/CampoJugada.astro`, `client/visor/campo-jugada.ts`; maqueta aprobada por Jorge el 25-oct-2026): un campo «Tu jugada», porque chessground no tiene teclado (WCAG 2.1.1). En el visor va arriba del lateral, encima del motor (en una columna, bajo los botones). En el explorador, detrás de la tabla, también en dos columnas, y no en la última jugada del repertorio (decidido con Jorge el 25-oct-2026, sobre maquetas): delante, en un móvil de 667 px de alto la primera fila empezaba a 634 px y no se veía ninguna entera tras cada jugada; detrás, se ven dos. Vacío no se envía (`required`).
  - `readMove` lee SAN o UCI, y también lo que chessops no acepta: «nf3», «0-0», «e2-e4», «bd5» (la «b» minúscula es primero el peón) y los signos de detrás. Una coronación sin pieza abre el diálogo de coronar. Lo ambiguo («Puede ser Nbd4 o Nfd4.», con figuras) y lo ilegal se dicen bajo el campo, en una región viva y con `aria-invalid`.
  - Las jugadas legales van en un `<datalist>`, que se rellena al entrar en el campo y tras cada jugada. Con `list`, el campo es un combobox.
    - `MoveInput.focus()` lo rellena antes de poner el foco: si pasa de vacío a lleno con el foco dentro, Chrome baja hasta el campo aunque se pida `preventScroll`, y en el explorador, tras escribir una jugada, el tablero se iba de la vista en el móvil. Así se ven el tablero y las primeras jugadas, y al teclear el navegador trae el campo.
  - En el visor, el campo se vacía y se queda con el foco. En el explorador, la jugada lleva a la página siguiente con `#jugada`: no es el id de ningún elemento, el explorador se pone a la vista y el foco vuelve al campo.

#### Lo que puede fallar o limitarse va después del estado

- **Lo que puede fallar o limitarse va después del estado:** la URL, el portapapeles, el almacenamiento. Safari lanza un `SecurityError` tras 100 `history.replaceState` en 10 s (en 30 s hasta Safari 16), así que el visor escribe `#j` 300 ms después de la última jugada, en un `try/catch`.

#### `panel-busqueda.ts`

- `panel-busqueda.ts`: el popover de la cabecera se cierra cuando el foco sale de él hacia otro elemento; si no, quedaba encima del elemento enfocado. Sin `relatedTarget` no se cierra: Safari no enfoca el botón «Buscar» al pulsarlo. También se cierra en `pagehide`, al buscar: si no, al volver con Atrás bfcache lo enseñaba abierto.

#### bfcache

- **bfcache:** todas las páginas entran (salvo la respuesta a un POST del dossier, ver `me.ts`), también la partida con el motor (su Worker se congela y sigue al volver). Comprobado el 23-oct-2026 en Chrome, con el evento `Page.backForwardCacheNotUsed` de CDP: `notRestoredReasons` sólo dice «masked», y Playwright arranca Chromium sin bfcache.
  - Para no perderlo: nada de `unload` ni de `Cache-Control: no-store`.
  - Lo que haya que hacer al salir, en `pagehide`: escribir el `#j` pendiente, cerrar el buscador.

### `public/robots.txt`

- `public/robots.txt`: bloquea toda URL con query, `/api/`, repertorio, dossier y PGN. Estos tres no aportan al índice y cada visita lee todas las partidas de un jugador; el repertorio, además, tiene un enlace por jugada y es un espacio de URL casi infinito. Su línea `Sitemap:` lleva la URL absoluta del dominio, escrita: si cambia `site` (`astro.config.mjs`), cambiarla también.
  - **Toda URL con query es una vista de otra página** (`Disallow: /*?`, 22-nov-2026): la canonical ya quita la query (`canonicalHref`), y la regla dice lo mismo. Sustituye a `/partidas?`, `/jugadores?` y `/torneos?`, y cubre sin acordarse un filtro nuevo. El 16-nov, Search Console daba 91.313 páginas «Descubiertas: actualmente sin indexar» y 1.655 «alternativas con canónica adecuada» (50 el 23-oct): `?color=black`, `?ronda=`, `?color=…&eco=`, `?torneo=` y `?p=`. El `nofollow` de `?ronda=` y `?torneo=`, desde el 22–25-oct, no lo paró: los rastreó del 11 al 13-nov. La canonical y el `nofollow` son pistas para elegir qué se indexa, no para no rastrear; para los filtros, Google recomienda `robots.txt`. Los enlaces a filtros siguen con `nofollow` (`Segmented`, las aperturas de la ficha).
  - **`Allow: /_astro/`:** ningún recurso de una página lleva query (CSS, JS, fuentes, el motor y su wasm, manifest, iconos e imagen OG; comprobado el 22-nov-2026 en el build), pero Astro admite una contra el desfase de versiones, y si la activara el adaptador la regla bloquearía lo que Google necesita para pintar la página. Gana por ser la regla más larga. Un recurso nuevo fuera de `/_astro/`, sin query.
  - Una URL con query muy enlazada desde fuera puede salir «Indexada, aunque bloqueada por robots.txt», como las búsquedas.

### Sitemap

- **Sitemap** (`src/pages/sitemap.xml.ts` y `src/pages/sitemap/[parte].xml.ts`): un índice y trozos de hasta 50.000 URL (`src/lib/sitemap.ts`, consultas en `src/lib/db/sitemap.ts`), con la misma URL canónica que da Base.
  - Las páginas fijas (`paginas.xml`), las de torneos por provincia (`provincias.xml`, ver «Torneos por provincia») y, por trozos, los torneos con partidas o al menos dos jugadores (`indexableTournamentSql`), las partidas con jugadas y las fichas con torneos o partidas que no son de posibles menores. Lo que lleva `noindex` no entra.
  - Torneos y partidas van por rangos de id. Los jugadores, por posición (`LIMIT`/`OFFSET`), porque los FIDE ID son dispersos.
  - Un trozo que no está en el índice da 404.
  - **Los trozos recientes** (`torneos-recientes` y `partidas-recientes`; 16-dic-2026): los torneos que acabaron hace 90 días o menos (`RECENT_DAYS`), siguen o están por jugar, y las partidas de esos torneos. Están también en los trozos grandes: una URL puede salir en varios.
    - **Por qué:** en el informe del 11-dic, Google tenía dentro 7.120 de los 10.810 torneos; 3.630 estaban «descubiertos» sin leer y sólo había descartado 59 de los leídos. Las páginas leídas, de cualquier tipo, habían subido en 50 en 25 días. Desde el 2-nov la web sale 40 veces al día en los resultados, frente a 725 antes. Los 10.865 torneos iban en un trozo sin fechas, y las páginas de entrada sólo enlazan 122.
    - **Dos y no uno:** Search Console da las páginas indexadas de cada trozo, y así se ve si entran los torneos recientes y, aparte, sus partidas. Hay que enviar los dos en Search Console, además del índice.
    - **Por la fecha de fin** y no por la de inicio: una liga que empezó en septiembre sigue entrando. Los que no tienen fecha de fin (2 en total, ninguno reciente) quedan sólo en el trozo grande.
    - **En el índice llevan `lastmod`,** la fecha de `site_totals`, que se recalcula cuando una pasada guarda torneos o partidas: sin leer ninguna fila más. Es aproximada: no la mueven los emparejamientos ni las cargas de Cantabria y SICHESS, y sí la lista FIDE. Los grandes no la llevan: casi ninguno cambia y no se sabe cuál.
    - **Si pasaran de 50.000,** se caerían los torneos que acabaron antes (`ORDER BY end_date DESC`, por el índice, sin ordenar aparte).
  - **`lastmod` en los torneos de info64** (`changedSql`; 16-dic-2026): el día de `synced_at`. Hasta el 7-dic no servía, porque la diaria releía los abiertos aunque no cambiaran; por la API sólo se leen los cambiados (15 la noche del 16-dic) y la lista semanal sólo escribe los que cambian (1.060 la primera vez, por los grupos). No es exacto:
    - **Se mueve sin cambios** en pocos casos: el último cambiado de la noche anterior, que la búsqueda vuelve a incluir; los de las noches que retiene uno que falla; y las relecturas a mano con `keys`.
    - **No se mueve, y la página cambia,** al enlazar una retransmisión de lichess o releerla (4 de los 24 recientes con partidas de lichess, el 16-dic), con los emparejamientos de uno sin empezar, con SICHESS, con «sólo la clasificación» y «sólo el grupo» y con el reprocesado. Google lo relee entonces a su ritmo, como sin fecha.
    - **Lo exacto** sería una columna propia que sólo escribieran los cambios de verdad: pide una migración y comparar en cada escritura. Sólo si se ve que Google hace caso de la fecha.
    - **En los de lichess, no:** la pasada de las 06:30 UTC relee los suyos a diario hasta que acaban (hasta 7 al día, del 8 al 16-dic), también en un día de descanso.
    - **En las partidas, no:** `seen_at` se reescribe en todas las del torneo con que llegue una nueva. Una fecha que no es fiable hace que Google deje de mirarlas todas.

### `public/_headers`

- `public/_headers`: la caché de los archivos estáticos, que no pasan por el Worker (ni por `src/middleware.ts`). El adaptador le añade la regla de `/_astro/` (inmutable, un año); la del motor (`/engine/<versión>/`) es nuestra. El resto de `public/` va con la de Workers por defecto (`public, max-age=0, must-revalidate`). Todos llevan `nosniff` y HSTS, como las respuestas del Worker. No se redirigen al dominio: en workers.dev y `www` se sirven tal cual.

### Nada de comentarios en lo que se sirve

- **Nada de comentarios en lo que se sirve:** en las plantillas, `{/* … */}` y nunca `<!-- … -->`, que Astro deja en el HTML; `public/` va sin comentarios (lo que haya que explicar, aquí o en el script que genera el archivo). El JS y el CSS los minifica Vite.

### `src/assets/fonts/`

- `src/assets/fonts/`: la serif de los titulares (`--font-serif`), Source Serif 4 de Adobe (OFL) en peso 600, recortada y renombrada «Titulares»; su licencia, en `public/fonts/OFL.txt`. Se sirve desde el propio sitio, nunca desde un CDN. Pasa por Vite, como el CSS, para que lleve hash y quede en `/_astro/`, que el adaptador sirve con caché inmutable de un año. La regenera `scripts/fuente-titulares.py` (Python con fonttools), que también calcula el ajuste de métricas de sus respaldos en `global.css`. Si cambia, hay que volver a sacar el nombre en trazos de la tarjeta para compartir (`scripts/nombre-marca.py`, ver `public/favicon.svg`). Aquí está también la fuente de las figuras de la notación, `figuras.woff2` (ver «Notación»), que va incrustada en el CSS.

### `src/styles/global.css`

- `src/styles/global.css`: **tokens** de color, espaciado, radio y tipografía, con `light-dark()`. Usar tokens, nunca valores literales.
  - Todo menos los `@font-face` va en `@layer base`: cualquier regla de un componente le gana, tenga la especificidad que tenga. Sin la capa mandaba el orden de las hojas, que sigue al de los imports, y por el orden alfabético los componentes llegan antes que `Base.astro`. Si un componente no debe pisar una clase global (los colores de `.result.win`), que no declare esa propiedad. `board.css` y el CSS de chessground van sin capa: `board.css` pisa a chessground por orden.
  - Tres papeles para el color. **Marca:** madera de arce y nogal frío (`--maple`, `--walnut`, `--brand`), para logo, favicón y, el arce, las casillas claras. Es distinta de las maderas de lichess y chess24, y nunca se usa para interacción. La casilla oscura es otra madera (`--board-dark`). **Acento:** azul tinta (`--accent`), para enlaces, botones, foco, lo actual y la última jugada. **Significado:** resultados y ritmos, siempre con texto o leyenda al lado. En las barras de reparto (ScoreBar), las tablas van atenuadas hacia la superficie (`--result-draw-soft`): ganadas, tablas y perdidas tienen casi la misma luminosidad y, cuando faltaba un tramo, sólo el tono decía cuáles quedaban.
  - Campos, selects, botones y Segmented miden `--control-height`, para que cuadren en una fila: el alto lo da `min-height`, no el relleno. La sombra (`--shadow-m`) es sólo para lo que flota: el buscador y el aviso de copiado.
    - El `label` es una rejilla de una columna `minmax(0, 1fr)`. Con una columna `auto`, su mínimo era el ancho propio del campo (206 px por `size=20`), y a 250 px el campo de «Tú contra…» y el del buscador de la cabecera se salían de su caja. Así encoge cuando no cabe, también dentro de una fila flex, y con sitio mide lo mismo.

#### Texto grande

- **Texto grande:** un mínimo en rem dentro de una rejilla o de un `clamp` va dentro de `min(100%, …)`. Con la letra del navegador al 150 %, `minmax(18rem, 1fr)` (las tarjetas de la portada) o `--board-min` desbordaban el móvil. Para comprobarlo, una ventana de 250 px equivale a 375 px con la letra al 150 %.

#### Visor en horizontal

- **Visor en horizontal:** dos columnas desde 54rem y, en horizontal, desde 40rem, lo que piden el tablero mínimo, el hueco y el lateral. Las cuatro consultas de `VisorPartida.astro` llevan esa condición o su complemento exacto.

#### Barras del móvil

- **Barras del móvil:**
  - `theme-color` (en `Base.astro`) es el `--bg` del fondo de la página, en claro y en oscuro, escrito en `src/lib/theme-color.ts`: una meta no lee variables CSS. Un test lo compara con el token.
  - No es el `--surface` de la cabecera porque Chrome Android descarta los colores con luminosidad HSL mayor que 0,94 (`isThemeColorTooBright`, la media del canal más alto y el más bajo): `--surface` da 0,98 y la barra se quedaba blanca. `--bg` da 0,937, justo en el límite, y el test lo comprueba.
  - En modo oscuro, Chrome no usa el color de la página en una pestaña normal, sólo en apps web instaladas (`shouldAllowThemingInNightMode`). Safari 26 sólo lo usa en la app instalada: en una pestaña tiñe con el fondo de la página, que es el mismo `--bg`.
  - Con `viewport-fit=cover`, la página llega hasta el borde de abajo: en Android 135+ con gestos no sale la barra de Chrome sobre la de gestos, y la franja enseña el fondo de la página.
  - Todo lo que toque un borde de la pantalla deja su `env(safe-area-inset-*)`: la cabecera (arriba), `.page` (los lados, con `max()`), el pie (abajo) y el popover del buscador. Los insets son físicos, así que van con `padding-left`/`right`, no con `padding-inline`.
  - Un elemento fijo nuevo pegado a un borde (un aviso abajo, una barra) tiene que hacer lo mismo.

#### App web instalable

- **App web instalable** (`/manifest.webmanifest`, `src/lib/manifest.ts`):
  - Chrome ofrece instalarla con nombre, `start_url`, `display` e iconos de 192 y 512 px. Un test lo comprueba, y también que cada icono exista en `public/`.
  - `display` es `standalone`, con `display_override: ["minimal-ui"]`: en Android deja atrás y el menú para copiar o compartir el enlace; Safari no lee `display_override` y se queda con `standalone`.
  - Sin service worker, a propósito: sin datos no sirve funcionar sin conexión, y un HTML guardado apuntaría, tras un despliegue, a CSS y JS con hash que ya no existen.
  - Un manifest no distingue claro y oscuro: Blink no lee colores oscuros del manifest, `color_scheme_dark` sigue en propuesta y los campos `dark_theme_color`/`dark_background_color` de Chrome son de un experimento abandonado. Por eso:
    - **`background_color` es el nogal (`--walnut`, `WALNUT` en `manifest.ts`).** En la app instalada es el fondo de la pantalla de arranque y la franja que asoma bajo la barra de gestos. Con el `--bg` claro, en modo oscuro quedaba una franja crema, y sin `background_color` Chrome pone `#F8F9FA` (`webapp_default_bg`, sin variante oscura). El nogal de la marca no se funde con la página en ningún modo, pero no desentona en ninguno. Un test lo compara con el token;
    - **no lleva `theme_color`, a propósito:** Chrome puede pintar con él la barra de abajo (`WebappIntentDataProvider.getNavigationBarColor`), con el mismo problema de un solo color. Quitarlo (#10) no cambió nada a la vista mientras `background_color` fue el claro. Un test lo comprueba;
    - la barra de arriba la da la meta `theme-color` de cada tema, que Chrome sí usa en oscuro en una app instalada.
  - Chrome guarda los colores del manifest al instalar y tarda días en actualizarlos: para probar un cambio, desinstalar y volver a instalar.
  - El manifest no fija caché propia: va con la del middleware, que revalida siempre. Con una hora de caché, al reinstalar justo después de desplegar, Chrome seguía usando el manifest viejo.
  - Se comprueba con CDP: `Page.getAppManifest` y `Page.getInstallabilityErrors`.
  - Ni Chromium de escritorio ni Playwright los simulan solos: se comprueban con `Emulation.setSafeAreaInsetsOverride` de CDP, y en un móvil de verdad.

#### Contraste

- Contraste: 4,5:1 para texto y 3:1 para bordes de campos y partes de gráficos (WCAG 2.2 AA), en claro y en oscuro. También los placeholders, en `--text-muted`: el gris del navegador quedaba a 3,7:1 en oscuro.

#### Barras de desplazamiento

- **Barras de desplazamiento:** `scrollbar-color` en `:root`, que se hereda: el pulgar en `--border-strong` (3:1 o más sobre `--bg` y `--surface`, en claro y en oscuro) y el carril transparente. Lo de dentro de `body`, con `scrollbar-width: thin`; la barra de la página conserva su ancho. Nada de `::-webkit-scrollbar`: Chrome lo ignora donde hay `scrollbar-color`. Sólo se ven con barras clásicas (Windows, Linux); las superpuestas (macOS, móviles) pintan sólo el pulgar, al desplazar.

#### Enlaces

- **Enlaces:** subrayado fino y tenue (el 40 % de su color), entero al pasar o enfocar. En un texto no se quita: el acento frente al texto da 1,9:1 en claro y 1,5:1 en oscuro, y el color solo no basta (WCAG 1.4.1). Se quita en lo que se ve de otra forma, con fondo, borde o en negrita: el resultado de `GamesTable`, las líneas y las jugadas del explorador, `Segmented`, botones, pestañas y la marca. En un titular (los nombres del h1 de la partida) el enlace va en el color del texto, con el mismo subrayado, y en el acento al pasar por encima: en acento, era lo que más pesaba de la página.

#### Botón principal

- **Botón principal** (`.button`): la acción principal de la vista (Buscar, preparar la partida). Descargar, copiar y navegar van en `.button.secondary`.
  - Uno por vista. Si un componente trae el suyo, los demás pasan a secundarios: con la tarjeta de la próxima partida, los dos de «preparar» de la ficha.
  - Todos a `--text-s` y, si parten línea, centrados y en líneas parejas. El único grande es el del buscador de la portada (`--control-height-l` y `--text-m`).
  - Inactivo (el extremo de una lista: el visor, la paginación): `aria-disabled="true"`, nunca `disabled`, que pierde el foco justo al llegar al final.

#### Etiquetas

- **Etiquetas** (`.tag`): neutras, para datos de clasificación (el título FIDE, «Equipos» en los torneos por equipos, que son la excepción: los individuales no llevan nada). Con un color de significado, las del cruce del dossier. Nunca con el acento, que es para lo que se pulsa.

#### Cabecera de página

- **Cabecera de página** (`.page-head`): el enlace de vuelta encima (`.back`: «← Volver a …» en la partida; en las páginas del jugador, sus pestañas debajo), h1, sus datos en gris (`.page-meta`, a `--text-s`) y sus acciones (`.page-actions`). La usan la ficha, la partida, el torneo y `CabeceraJugador`.

#### Tablas

- **Tablas:** cabecera sin fondo, con la raya en `--border-strong`. El fondo `--surface-muted` es sólo para las filas de grupo (`.group-row`: un torneo en «Se juegan pronto», un color en las aperturas de la ficha). Al pasar por encima sólo se marcan las filas que son un enlace (GamesTable). Una celda sin dato se deja vacía: `td:empty` pinta la raya en gris.
  - Una tabla que se apila con un container query (GamesTable, Emparejamientos, las aperturas de la ficha) pasa a columnas sólo donde le cabe lo que piden como mínimo, medido con su contenido real (la tabla a `width: min-content`). GamesTable pide de 835 a 878 px y se pone en paralelo desde 60rem.
  - En el móvil ninguna tabla esconde tras un scroll horizontal el dato que decide. Los listados de más de 3–4 columnas sin estructura propia (la búsqueda de jugadores, los torneos de la ficha, `/torneos`) llevan `.table-wrap.stack`:
    - por debajo de 60rem, cada fila es un bloque con la primera celda a todo el ancho y las demás debajo, en pequeño;
    - cada cifra lleva su rótulo (`<span class="cell-label" aria-hidden="true">`), sólo en las celdas con dato, para que `td:empty` siga pintando la raya;
    - en paralelo piden de 653 a 745 px (3-nov-2026): `/torneos`, 653 en su primera página; la búsqueda de jugadores, 725, y los torneos de la ficha, hasta 745. Con «Lugar» entero, `/torneos?q=gran canaria` pedía 1.001 y se desplazaba; partido, 608, y la tabla mide 1.197 px menos de alto.
  - Las tablas cortas se compactan en vez de apilarse (el ranking y los participantes del torneo): el nombre parte línea y el relleno se estrecha bajo 26rem.
    - Los participantes, además, se apilan por debajo de 17,5rem de tabla (pantallas de menos de unos 314 px; 375 con la letra a partir del 120 %): ni sin el FIDE ID caben el número, el nombre, la federación y el ELO, que piden de 190 a 279 px (30 torneos, 24-oct-2026). Las plantillas de cada equipo, también.
  - La clasificación del torneo también, con los desempates detrás del scroll. Bajo 30rem el nombre pide `min(10rem, 45cqi)`: sin eso, con cinco desempates, se quedaba en unos 90 px a 375. Medido en cuatro torneos de 250 a 700 px, no desborda donde antes cabía.
  - **El explorador del repertorio,** por debajo de 19.5rem de ventana, pone cada jugada en dos líneas: arriba la jugada y sus partidas, y debajo la barra a lo ancho. «Resultado» queda sólo para los lectores de pantalla (decidido con Jorge el 25-oct-2026, sobre maquetas).
    - A 250 px, la tabla pedía de 224 a 246 px en una tarjeta de 184, y la puntuación quedaba tras el scroll.
    - Va con media query: con `container-type`, la tarjeta dejaba de aportar el mínimo de la tabla a la columna lateral, y a 960 px la tabla se desplazaba 36 px.
  - **Indicio de scroll:** una `.table-wrap` que se desplaza enseña una sombra (`--border-strong`, 3:1) en el borde por el que queda tabla. Son sombras fijas y, encima, tapas del color de la superficie con `background-attachment: local`, que Safari hace bien desde la 15.4. Va debajo de las celdas: una con fondo (la fila de un grupo) la tapa. Las tablas que se desplazan dentro de una `.card` (el explorador del repertorio) no la llevan.
    - **Las sombras van 1 px dentro de la caja, por los cuatro lados,** también en el menú y en las pestañas del grupo. Si no, en un borde fraccionario la sombra y la tapa no se ajustan igual a los píxeles y asoma una raya de 1 píxel de dispositivo, del color de la sombra: junto a «Jugadores» o a la lupa en el menú, y en el borde derecho de las tablas, a 1,5× y, con la ventana de ancho impar, a 2× y 3×. Sólo por los lados no basta: en el móvil queda un tramo oscuro sobre el borde de la cabecera, cuyo alto también cae en fracciones.
    - **Medido el 7-nov-2026,** en Playwright, comparando cada caja sin desbordar con la misma sin sus degradados; d es la mayor diferencia por canal, de 0 a 255.
      - En Chromium. Menú, 27 anchos y 8 densidades, de 1× a 3,5×, en claro y en oscuro: raya en 350 de 400 casos, ninguno a 1×; después, ninguno. Tablas, sin contar las esquinas: 40 de 40 a 1,5× y 10 de 40 a 2× y a 3× (d hasta 126); pestañas del grupo, 8 de 32; después, ninguno. A 250 px el indicio sigue saliendo sólo por el lado que tiene más lista, con el contraste de antes.
      - Otros navegadores, en el menú, a 2× y 3× y con la parte decimal del borde barrida (24 casos por densidad): raya en 6 y 9 en Chromium, 9 y 8 en WebKit 26.4 y ninguno en Firefox 156; después, ninguno en los tres. Con los decimales de la fuente de Windows, WebKit no la da: no se había visto por eso. Es el WebKit de Playwright, no un iPhone.
    - **Se quedan, porque no son la raya:** en las densidades fraccionarias, una fila con d de hasta 13 sobre el borde de la cabecera, que es de la tapa (sale igual con sólo las tapas), y unos 20 píxeles con d de hasta 41 en las esquinas redondeadas de las tablas, también a 1×.
  - Una regla de página con `@container` sobre `.data-table` debe ir acotada a su tabla. La del ranking, sin acotar, se aplicaba también a la búsqueda en cuanto ésta pasó a ser contenedor.
  - El número de la partida en su ronda es la **mesa** («ronda 3, mesa 12»), no «tablero» ni «m.». «Tablero» queda para el puesto dentro de un equipo (las plantillas).
    - En la lista apilada de `GamesTable`, la ronda lleva su rótulo («ronda 5 · mesa 4», `.cell-label` con `aria-hidden`).
    - El enlace de cada fila de `GamesTable` lleva delante del resultado «Ver la partida», oculto a la vista (`.visually-hidden`): sin él, el lector de pantalla listaba 50 enlaces «1-0». Por eso ya no lleva `title`.

#### Iconos

- **Iconos** (`Icon.astro`, trazos de 24×24 en un mapa): sólo para acciones de significado universal (buscar, navegar, girar, descargar, copiar), que se repiten o que van donde falta sitio. Siempre con texto visible, salvo en los botones cuadrados (`.button.secondary.square`) con `aria-label` y `title`: los controles del visor, la paginación y la lupa. Nunca de adorno; tampoco para «preparar», los ritmos ni los resultados. Descargar es siempre «Descargar PGN», con un calificativo en gris si cambia lo que te llevas («· selección»). La excepción son las líneas del dossier: un enlace pequeño, «PGN» con el icono, que para el lector es «Descargar PGN de esta línea». Va seis veces por dossier, junto a «Explorar», y un botón pesaría demasiado (25-oct-2026).

### `public/favicon.svg`

- `public/favicon.svg`: el logo «!?» con los colores escritos, la misma figura que `Logo.astro`. `scripts/iconos.mjs` (con resvg) saca de él `favicon.ico`, `apple-touch-icon.png` y los iconos del manifest; hay que volver a ejecutarlo si cambia.
  - Los del manifest son `icono-192.png`, `icono-512.png` e `icono-maskable-512.png`. El maskable va a sangre, con el «!?» al 80 %, dentro de la zona segura de Android: el círculo central de radio 0,4 del lado. Medido: el glifo llega a 170,6 px del centro, y la zona segura, a 204,8.
  - También la tarjeta para compartir, `src/assets/compartir.png`: la losa y el nombre apilados en el centro (algunas apps recortan a un cuadrado), sobre arce claro y con una franja de casillas de arce y nogal. Los colores salen de los tokens de `global.css`. resvg no lee WOFF2, así que el nombre va en trazos en `scripts/nombre-marca.svg`, que saca `scripts/nombre-marca.py` (fonttools, brotli y uharfbuzz) de la fuente de los titulares, con su interletraje.
  - Botones, tarjetas, campos y tablas son **elementos nativos con clases globales** (`.button`, `.button.secondary`, `.link` (un botón con aspecto de enlace, para una acción dentro de una frase), `.card`, `.panel`, `.form-row`, `.field-label`, `.icon`, `.tag`, `select`, `.data-table`, `.group-row`, `.def-list` (filas de rótulo y dato), `.section-head`, `.eco`…). No hay componentes `Button` ni `Card`, porque sólo envolverían el elemento. Las reglas del tablero que comparten el visor y el explorador van en `components/visor/board.css`.
  - Componente sólo cuando se repite estructura o lógica: `Segmented.astro` (selector con enlaces de color, periodo, ritmo, ronda del torneo y pestañas de `/torneos`; las de periodo y ritmo están en `src/lib/options.ts`; con `showLabel`, el rótulo encima, como un campo. Cada opción mide al menos 2,5rem de ancho: las rondas medían 23,6 px en el móvil, y con 8 o más parten línea. Un filtro es `role="group"`, y sólo las pestañas de `/torneos` son un `nav` (`navigation`): con un `nav` por selector, el repertorio tenía siete zonas de navegación), `Icon.astro`, `RitmoSelect.astro`, `FiltrosPlegables.astro` (los filtros del dossier y del repertorio y, con `label="Búsqueda"`, el formulario de `/partidas` y `/torneos` tras buscar: en el móvil, plegados en un `<details>` que resume lo elegido; desde 40rem, siempre a la vista con `::details-content`), `CabeceraJugador.astro`, `ProximasPartidas.astro`, `Emparejamientos.astro` (mesas de la próxima ronda del torneo y, agrupadas por torneo, las de «Se juegan pronto») y `TorneosJugador.astro` (los torneos de la ficha, a la vista y plegados).

## Comandos

### `medir.mjs`

- **`medir.mjs`** (25-oct-2026) usa `playwright-core`, fijado en la 1.60.0 porque es la de `chromium-1223`, el que ya está en la carpeta de navegadores de Playwright, que comparten otros proyectos. Dependabot no lo sube. Nunca `playwright install`: puede borrar de esa carpeta versiones que usan otros.
  - Lanza Chromium con `channel: 'chromium'`: sin él busca `chromium_headless_shell`, que no está descargado.
  - Sólo abre localhost y maplechess.es, y la carpeta de salida va fuera del repositorio.
  - En Git Bash, una ruta que empieza por `/` llega como `C:/Program Files/Git/`: hay que lanzarlo con `MSYS_NO_PATHCONV=1` o desde PowerShell.
  - El navegador y los sitios que se pueden abrir están en `scripts/navegador.mjs` desde el 19-nov-2026, para que `probar-build.mjs` use los mismos.

### `probar-build.mjs`

- **`probar-build.mjs`** (19-nov-2026) salió del #129, el PR semanal de Dependabot que subía Astro de la 7.4.7 a la 7.4.11, el adaptador y, con ellos, Vite (de la 8.3.5 a la 8.3.8) y rolldown. La CI pasa el lint, los tipos y los tests, pero no construye el sitio, y los tests no cargan el handler de Astro (`vitest.config.ts`); el humo mira el estado, un texto y las cabeceras de 15 URL, sin navegador. Un fallo de la CSP o del JavaScript del cliente no lo vería nadie hasta entrar en una partida.
  - **Prueba lo que ejecuta JavaScript bajo la CSP:** el visor (chessground montado, ← y →), el motor (el wasm en su Web Worker), el explorador del repertorio y el buscador de la cabecera (el script en línea de `Base.astro`, con su hash). Además, el lado del tablero: una partida con negras pulsada desde la ficha sale desde negras y, sin Referer, desde blancas (ver «El lado del tablero»). Y la consola y la red: un error, una petición fallida o una a otro sitio lo hacen fallar.
  - **«Soy yo», por los dos lados:** en el navegador, el botón de la ficha, que tiene que dejar la cookie `yo` con `HttpOnly` y volver a la ficha con «No soy yo»; y con `fetch` de Node, un POST con otro `Origin`, que tiene que dar 403 (`security.checkOrigin`). Éste no puede hacerlo el navegador sin abrir otro sitio.
  - **Exige la cabecera `Content-Security-Policy`** en cada página que abre: contra `pnpm dev`, que no la aplica, pasaría todo sin probar nada.
  - **En el explorador no valen las piezas:** su tablero lo pinta el servidor con el marcado de chessground (`Tablero.astro`), y se ve igual con el script roto. Se mira la clase `manipulable`, que sólo pone chessground al montarse, que el motor analice y que «e4» escrito en «Tu jugada» lleve a `?jugadas=e2e4`. Con JavaScript desactivado fallan el visor, el motor, el explorador, la orientación y el buscador, y pasan la ficha, «Soy yo» y la consola.
  - **El visor abre en la última jugada:** se retrocede dos y se avanza una, esperando al `#j` de cada una (el visor lo escribe 300 ms después de moverse), y se compara dónde están las piezas. Avanzar desde el final no mueve nada, y la prueba pasaría igual.
  - **Del motor espera las líneas o su aviso,** lo que llegue antes: si no carga, el panel se apaga solo y dice «No se pudo cargar el motor», sin llegar a dar ninguna línea.
  - **Apaga el motor al acabar cada prueba:** la preferencia se recuerda (`localStorage`) y la página siguiente lo encendería sola. Salir de ella con el motor cargándose deja a medias la petición de `stockfish.js`, y Chromium la da por fallida (`net::ERR_BLOCKED_BY_RESPONSE`): contra producción, una de cada cuatro veces.
  - **El jugador,** el del humo: con sus partidas en la D1 local no hace falta el id de una partida, que en local es otro. Con la D1 vacía, su ficha da 404 y fallan casi todas. Con `--jugador`, cualquier otro.
  - **No arranca el servidor:** como el humo y `medir.mjs`, prueba una URL que sirve otro, y `wrangler dev` sirve el `dist/` que haya: antes, `pnpm build`. No se lanza desde `pnpm run deploy`.
  - **Lo medido con el #129,** con el build frente a producción: los siete CSS, idénticos (el mismo hash en el nombre; el despliegue sólo subió dos archivos nuevos, los dos de JS); la CSP, igual en nueve rutas; y el JS de los tableros, con otro hash sólo por la minificación (`(!a||!b)&&c` pasó a `a&&b||c`).

### `worktree.mjs`

- **`worktree.mjs`** sólo prepara una copia de este repositorio que esté fuera de OneDrive y de la carpeta temporal. El puerto tiene que ser el de una configuración de `.claude/launch.json`: `web` (4321), `web-4322` o `web-4323`, una por sesión que pruebe a la vez.

## Colaboración

### Repositorio público en GitHub

- **Repositorio público en GitHub** (`origin`, `SOURCE_CODE` en `src/lib/licenses.ts`, enlazado desde el pie y `/acerca`).

#### Nada de datos personales

- **Nada de datos personales:** los fixtures (`test/fixtures/`) son sintéticos. Conservan la estructura de las páginas de info64, del PGN de lichess y de la lista FIDE, las jugadas, los ELO, los títulos y los torneos, pero los nombres y los FIDE ID son inventados, y no hay árbitros ni contactos. Los tests usan nombres inventados («Supuesto Irreal, Otro»). Las únicas personas reales son GM de élite que salen en el ranking de la web, puestos de ejemplo en `scripts/humo.mjs` (que comprueba producción), en `scripts/probar-build.mjs` (el FIDE ID de uno de ellos) y en algún comentario del código. Un fixture nuevo se recorta igual: sólo los elementos que lee el parser, con nombres e ID inventados.

#### Capturas del README

- **Capturas del README** (`docs/capturas/`, 25-oct-2026; rehechas el 7-nov-2026, con las piezas nuevas, y las del móvil el 11-nov-2026, con el ejemplo de la portada y el dossier con negras): de producción, a densidad 2, en WebP (`quality` 80, `method` 6), en claro y en oscuro, que el README elige con `<picture>` y `prefers-color-scheme`. Sólo enseñan GM de élite y nombres de torneos: nunca a otros jugadores ni a posibles menores. El visor, a 1280×800 con el motor encendido. Las ocho pesan 440 KB.
  - **Quién sale:** la partida 53051, Anton Guijarro contra Gukesh, y el dossier de Anton (2285525). El 11-nov-2026 era también el ejemplo de la portada, sin su nombre; se recalcula cada noche y puede ser otro de los diez primeros.
  - **Las del móvil,** a 390×844, guardadas a 520 px de ancho y recortadas al mismo alto para que salgan alineadas. El corte va donde no parte nada visible en ninguna de las tres, y se vuelve a buscar si cambia lo que enseñan: el 11-nov-2026, 844 px CSS, la ventana entera (520×1125). A 819, la tabla del dossier con negras quedaba cortada justo bajo «Otras», y a 843, su tarjeta se quedaba sin la raya de abajo y la pastilla de la segunda línea del motor del visor, pegada al borde.
  - **El dossier va con negras** desde el 11-nov-2026: con blancas repetía la tabla del ejemplo de la portada.
  - **En el visor del móvil,** las líneas del motor cambian de una toma a otra tras pulsar la primera línea (por lo que queda en la caché de la búsqueda anterior), aunque las dos tomas lleguen a la profundidad 22: se repite hasta tener una toma en claro y otra en oscuro con las mismas líneas a la vista (el 11-nov-2026, de diez tomas, cinco por tema, sólo coincidió una pareja).

### `main` es lo desplegado y está protegido

- **`main` es lo desplegado y está protegido:** sólo entra por PR, con la CI en verde (`.github/workflows/ci.yml`: lint, `astro check` más `tsc` del cliente, y tests) y la revisión de la otra persona.
  - Las acciones de la CI van fijadas por SHA, con la etiqueta en un comentario, porque una etiqueta se puede mover. Las actualiza Dependabot (`.github/dependabot.yml`): cada semana, con 7 días de espera desde que sale una versión, y sus PR pasan por la CI y la revisión como los demás.

### Versión de Node

- **La versión de Node va en `engines` de `package.json`** (`^24`, decidido por Jorge el 7-nov-2026), y la CI la lee de ahí (`node-version-file`). En producción corre workerd: Node sólo afecta al build, los tests y los scripts.
  - **Sin `.node-version` ni `.nvmrc`:** en el equipo de Jorge, con ellos, `cd` falla en Bash y corta las cadenas con `&&`, y cada orden de la consola PowerShell de Claude tiene que ir con `fnm exec`.
  - **`^24`, no `>=24`:** fnm elige la versión instalada más alta que cumpla el rango. Con `>=24`, una Node 26 instalada para otro proyecto se usaría aquí sin que la CI la hubiera probado.
  - **Lo que hace cada herramienta** (medido el 7-nov-2026): pnpm sólo avisa si la versión no cumple (`Unsupported engine`) y sigue. La terminal de Jorge (`fnm env --use-on-cd`) pasa al entrar en la carpeta a la 24.x más alta que tenga instalada, entonces la 24.22.2, con su `pnpm`. Bash (`FNM_RESOLVE_ENGINES=false`) y las consolas de Claude se quedan en la de por defecto, la 24.14.1. Es el mismo major, así que comparten `node_modules`.

## Fuentes de datos

### info64.org

- **info64.org** (FEDA): Django. Se leen sus páginas.
  - PGN en `textarea#pgnText`: `/{slug}/games`.

#### API de info64

- **Decidido el 5-nov-2026**, leído sólo su esquema (https://info64.org/api/3/schema/swagger-ui/): seguir con las páginas, porque la API no traía PGN, calendario, retransmisiones ni grupos. Desde el 11-nov se lee su lista de torneos, para los que el calendario no enseña (ver «Torneos sin calendario»). `vega` son los individuales y `orion` los de equipos.
- **Desde el 27-nov-2026 trae lo que faltaba:** en cada torneo de la lista, `metadata` (URL adicional, retransmisión, FIDE ID, ritmo y calendario) y `groups` (el grupo, con el rótulo de cada pestaña); `/games`, por torneo y por ronda, con el PGN en base64; y `last_update`, que cambia con cualquier cosa, también al subir partidas. Su administrador confirmó el 1-dic que la lista va ordenada por `last_update`, que `/search` admite `last_update`, que la clasificación está en cada jugador o equipo (`finalranking`, `tiebreaks`) y que la franja de 00:00 a 06:00 vale también para la API.
- **Da lo mismo que las páginas** (pruebas de madrugada del 28-nov al 4-dic): el PGN, con el texto idéntico; el ranking inicial, las plantillas, la clasificación (también a mitad de torneo), los emparejamientos y los descansos, sin una diferencia en cinco torneos. `/players` y `/teams` admiten `page_size`: 277 jugadores en una petición, 213 KB.
- **Lo que no da:** tras qué ronda va la clasificación («Standings after the round 5» en la página). `points_per_round` no sirve, porque suma por adelantado los descansos pedidos: el 4-dic daba 9 y 8 donde la página decía 7. La lista `/rounds/` sólo trae el número, la fecha y la hora de cada ronda (comprobado el 7-dic): sale de `/rounds/{n}/` (ver «La diaria por la API»). La lista ya sólo trae el ritmo en `metadata`, y en los torneos por equipos viene vacío (912 de 917 el 7-dic); según su esquema, el detalle lo lleva arriba. Tampoco trae las retransmisiones que el organizador sólo cita en su texto libre (25 el 5-dic: `livegames` apunta a SICHESS o chess.com y la de lichess está en el texto).
- **Lo que arregla:** cuando el grupo tiene muchos torneos, info64 lo pinta como desplegable (`#tournament-selection-nav-menu`) y la ingesta no lo ve; la API da `groups` siempre. El 4-dic, en 27 torneos guardados, faltaban así 4 de 11 grupos.
- **El coste, medido el 3 y el 4-dic-2026:** la diaria leyó 127 torneos (104 individuales y 23 por equipos), unas 450 peticiones. En 25 h cambiaron 73, y sólo 13 habían empezado: leyendo por la API sólo los cambiados, serían unas 75.
- **Plan (4-dic-2026, decidido con Jorge):** pasar la ingesta a la API en tres PR. El primero, el ensayo; el segundo, la diaria por la API, con los cambiados por `last_update` en lugar del calendario y de los torneos sin calendario (ver «La diaria por la API»); el tercero, quitar los parsers HTML y las pasadas que aún los usan (las cargas encadenadas, sólo la clasificación y sólo el grupo).
- **El ensayo** (`{"api":"ensayo"}`, `rehearseApi` en `info64/sync.ts`; `info64/ensayo.ts`): no escribe nada, ni la salud.
  - Pide después de la diaria (`waitAfterDaily`, como el grupo) y mira la franja antes de cada página de la lista y de cada torneo; para también tras 5 torneos fallidos seguidos (`parada`). Sólo espera a la diaria: no se lanza con otra pasada de info64 en marcha. `/api/admin/sync` le da un id por noche, la de la madrugada en que pedirá (`rehearsalInstanceId`, `info64-ensayo-<fecha>`), para que dos no pidan a la vez; para relanzar el de esa noche, con `wrangler workflows trigger` y otro id.
  - **La lista entera** (unas 31 peticiones) frente a lo guardado: nombre, ciudad, fechas, ritmo, grupo y, si sus partidas son de lichess, si la API trae esa retransmisión. Cuenta también los que la ingesta leería y no están guardados.
  - **Una muestra** de la primera página, la de los cambiados hace menos (`muestra`: 30, hasta 100), primero hasta un quinto con retransmisión, luego hasta un tercio por equipos y luego individuales (si faltan, más por equipos), sin los que la diaria no lee (excluidos, de menores por el nombre o el rótulo, los `descartados` de `sin_calendario`), leída por las páginas y por la API: participantes, clasificación y su ronda, partidas (por una huella del PGN), los emparejamientos de la próxima ronda, el grupo y las retransmisiones, incluidas las que la página sólo cita en su texto. Unas 8 peticiones por torneo individual y 6 por equipos. Uno de menores por el nombre o el rótulo de su página no se lee más (`omitidos`), como en la ingesta, y su paso no guarda nada de él.
  - **La salida,** sólo recuentos y, de ejemplo, claves de torneo con el número inicial: ningún nombre de jugador. Cuenta también los titulados y los homónimos con año que ha visto.
  - **Sin nombres ni FIDE ID en el estado de la instancia:** cada paso guarda el nombre y el FIDE ID de cada jugador como huella (SHA-256 con una sal aleatoria de la instancia, `print`), que basta para compararlos; la clasificación de los individuales, sin nombre. La sal queda en el mismo estado: es seudonimizar, no anonimizar.
  - **Lo que encontró** (5-dic, con la sonda del 7-dic; el análisis, en el doc «Ensayo de la API de info64: diferencias y plan del PR 2»): partidas, participantes, puestos, puntos, desempates y emparejamientos iguales en la muestra de 30. Las diferencias: 1.041 grupos que la página no pinta en ninguno de sus torneos (744 de 13 torneos o menos), el ritmo de los de equipos, la Fed. (la página da la territorial y la API, ESP), las retransmisiones citadas sólo en el texto, el nombre, las fechas y el grupo que el organizador cambió en torneos ya cerrados, y la ronda de la clasificación, que el ensayo buscaba en `/rounds/`, sin emparejamientos.
  - **Las retransmisiones:** la de las partidas guardadas que enlazó la pasada de lichess (`lichess_tours`) no la cita info64 y se cuenta aparte. Una URL de ronda y otra de torneo se dan por la misma si llevan el mismo nombre de torneo (`/broadcast/{torneo}/…`): saber de qué torneo es una ronda pide a lichess.
- **Sus campos personales no se leen** (`api.ts`): de cada jugador, `birthdate`, `sex`, `origin` (el club), `info` y `natrat1id`, llenos los tres últimos; de los equipos, `email` y `captain` (vacíos desde el 1-dic, tras avisar); los árbitros. Lo que no se lee no puede guardarse ni registrarse.

#### La diaria por la API

- **Decidido con Jorge el 7-dic-2026** (PR 2 de la API), con lo medido en el ensayo del 5-dic y en la sonda del 7-dic. Lo que decide, en `info64/diaria.ts`; los pasos, en `syncDaily` (`info64/sync.ts`). El cron la lanza con `{"diaria":true}`.
- **Cada noche, los cambiados** (`/search?last_update=`, de 10 en 10): `last_update` cambia con cualquier cosa, también al publicar resultados, emparejamientos o partidas (comprobado del 28-nov al 4-dic). En 25 h cambiaron 73 torneos (4-dic), frente a los 127 que leía la diaria del calendario (unas 450 peticiones). Cada uno: `/players` o `/teams` (los participantes y la clasificación, en una petición), las rondas que hagan falta para la clasificación y `/games/`. Se leen los empezados desde 2014 que no son de menores por el nombre o el rótulo de su pestaña (`readableTournament`), sin pedir nada de los demás.
  - **`desde`** (`sync_state`, `info64_api`): el `last_update` más reciente de lo encontrado, redondeado al segundo hacia abajo, y nunca después de 10 minutos antes de la búsqueda (`SEARCH_MARGIN_MINUTES`): la búsqueda va por páginas, y lo que cambia mientras se lee puede quedar fuera; con el margen, sale la noche siguiente. La primera noche, sin `desde`, las últimas 26 horas. Si falla la búsqueda, no se lee nada y `desde` se queda.
  - **Los que fallan** (o no se leen porque se acaba la franja o tras 5 fallos seguidos, que también cuentan como fallidos en la salud) retienen `desde` en su `last_update` hasta 3 noches (`DAILY_MAX_NIGHTS`): así vuelven a salir en la búsqueda sin una lista aparte. Después ya no, para que uno roto no haga crecer la búsqueda cada noche: se lee si vuelve a cambiar (y entonces empieza de cero), o con `keys`. La noche en que fallan todos sin leer ninguno bien (5 seguidos) no cuenta en las de cada uno: es info64 o la API.
  - **Sólo se recuerdan los que han fallado esa noche:** uno que ya no sale en la búsqueda o que ya no se leería (excluido, de menores, aplazado) no retiene nada. Si no, un fallo que no vuelve a leerse retendría `desde` para siempre, y la búsqueda crecería cada noche hasta romperse (lo vio la revisión del PR).
  - **La búsqueda tiene que traer tantas filas como su total** (el de la primera página): si `next` acabara antes, se leerían sólo los primeros y `desde` saltaría los demás.
  - Con más de 300 páginas (3.000 cambiados), la búsqueda falla y `desde` se queda: para volver a empezar, se borra la fila `info64_api` de `sync_state` (la noche siguiente pide las últimas 26 horas) y se lanza la lista entera a mano.
- **La ronda de la clasificación** (`roundsToCheck`, `fetchPlayedRound`): en un individual con algún punto, `/rounds/{n}/` hacia atrás desde la última ronda con fecha de hoy o anterior (de España; sin fechas, desde la última), hasta la primera con un resultado entre dos jugadores (un descanso trae el suyo antes de jugarse; sin resultado van tres espacios). Acertó 12 de 12 con el título de la página el 7-dic, con 1,8 peticiones de media (de 1 a 3). Sin puntos no se pide nada: `replaceStandings` no la guardaría. Si no se sabe (la API no da el calendario o ninguna ronda mirada tiene resultado), se conserva la guardada (`loadStandingsRound`): lo que la API no dice no pisa lo guardado. Los de equipos, sin ronda, como en la página. B (pedir a info64 un campo) quedó para cuando se le escriba por el ritmo.
- **Lo que la API no trae no pisa lo guardado** (`upsertTournament` no pisa con nulos):
  - **El ritmo de los torneos por equipos:** los guardados lo conservan; los nuevos se quedan sin él, y fuera del filtro de ritmo, hasta que info64 lo añada (Jorge se lo pide a su administrador, `info64-mikel-ritmo-equipos`). El cruce de las partidas toma el ritmo guardado (`loadTournamentContext`).
  - **Las retransmisiones citadas sólo en el texto libre:** la lectura por la API usa también la de las partidas guardadas (`loadGamesBroadcast`), así que no se borra y sigue al día; y la pasada de lichess sigue enlazando las oficiales. Se pierden las no oficiales que un torneo nuevo cite sólo en el texto: de 5 ejemplos, 1.
- **La Fed., la de la API** (ESP en vez de la territorial): es el código de la FIDE, lo que la columna quiere guardar (`federationColumn` sigue igual), y ya lo tenían 482.280 de unas 610.000 participaciones. Las guardadas con la territorial (que se vaciaba) siguen vacías hasta que se releen.
- **Las partidas de lichess de los abiertos** (`syncOpenBroadcasts`, `selectOpenBroadcasts`): la pasada de lichess no relee las retransmisiones que enlaza; lo hacía la diaria del calendario, que releía cada noche los torneos abiertos. Subir partidas a lichess no mueve el `last_update` de info64, así que la diaria relee en lichess, sin pedir nada a info64, los empezados con las partidas de lichess hasta 14 días tras su fin (`RECHECK_DAYS`), como la del calendario; sin fecha de fin, los empezados en los últimos 60 días (`OPEN_WINDOW_DAYS`). Va por la fecha de fin, no por la de inicio: una liga de octubre a marzo sigue al día. No relee los de menores por el nombre aún guardados (sin reprocesar). Un torneo cuya retransmisión aún no tenía partidas cuando se leyó entra cuando info64 vuelve a cambiar (al publicar resultados) y las guarda.
- **Los emparejamientos:** cuáles, por `/events.json` (los de los próximos 8 días), que no depende de que cambie `last_update`: lo lee la web de la FADA a las 00:47 UTC. Las mesas, por `/rounds/{n}/` (iguales a las de la página en 17 rondas el 5-dic y en 6 el 7-dic). Uno que aún no está guardado se guarda antes con los datos de la búsqueda de esa noche o con su detalle (`/vega/{slug}/`). Las rondas sin fecha siguen sin leerse: no salen en `/events.json`, y `/api/emparejamientos` pide la hora.
- **La lista entera, una vez por semana** (la noche del lunes, `WEEKLY_DAY`; a mano, `"semanal":true`): unas 31 peticiones de casi 1 MB (74 s en la sonda). Cada página, en su paso, refresca de los guardados el nombre, la ciudad, las fechas, el ritmo y el grupo que cambian (`listingUpdate`: sólo lo que la lista trae) y apunta por revisar el que ahora parece sensible. Arregla los grupos que la página no pinta (1.041) y lo que el organizador cambia sin mover `last_update` (o antes de esta diaria). Lee también hasta 100 de los que se leerían y no están guardados (`MISSING_PER_WEEK`; el ensayo no encontró ninguno), los más recientes primero. Va después de los emparejamientos y de la salud de `info64`.
  - **La primera trae grupo nuevo o distinto a unos 1.055 torneos,** con sus rótulos: antes del reprocesado de menores o sensibles, `{"ensayo":true}` (ver «Torneos del grupo»).
- **Su salud:** `info64` (los torneos leídos y los de lichess), `emparejamientos` y `lista`, que sustituye a la de los torneos sin calendario: la búsqueda (una alarma si falla, porque esa noche no se lee nada), la lista entera y los que ésta lee.
- **Con `keys`, también por la API:** el detalle (`/vega/{slug}/` u `/orion/{slug}/`) y lo demás como la diaria, para que una relectura no devuelva lo que la API ya no da (la Fed. territorial). El detalle funciona (la primera diaria, el 8-dic-2026, guardó así el Open de Erandio): trae `metadata` con el calendario, `numberofrounds` y `last_update` con su desfase («+01:00»). Que traiga `groups`, sin ver aún; si no lo trajera, lo que falte no pisa lo guardado.
- **Siguen con las páginas** hasta el PR 3: las cargas encadenadas (`from`, `to`, `chain`), sólo la clasificación (también la que relee `{"pairings":"only"}`) y sólo el grupo.

#### Calendario

- Calendario: `/events.json?start=&end=`.

#### Torneos sin calendario

- **Hasta diciembre de 2026, con la diaria del calendario;** la diaria por la API los lee como a los demás. Lo que sigue es la historia.
- **El calendario sólo da rondas con fecha.** Un torneo cuyas rondas no la tienen en info64 (vacía, o escrita a mano, como «10:30h») no sale en `/events.json`, y la ingesta no lo veía nunca. Se vio con tres de Vitoria, que se cargaron con `keys` el 9-nov-2026.
- **Medido el 11-nov-2026 con la lista de la API** (31 peticiones, de madrugada): 15.499 torneos (14.201 individuales y 1.298 por equipos) y 8.335 guardados. Sin contar lo que se salta a propósito (4.865 de menores por el nombre, 89 sensibles, 4 repetidos, 113 sin empezar y 101 de antes de 2014), faltaban **1.996**: 1.780 acabados, 404 de 2025 y 361 de 2026, 288 por equipos. Ninguno de los 26 de octubre de 2025 salía en el calendario de ese mes.
- **La diaria los busca en la lista** (`syncUncalendared`), lo último: después de los emparejamientos, que lee la web de la FADA a las 00:47 UTC, y de guardar la salud de la ventana y la de los emparejamientos.
  - **La lista,** de 500 en 500 (`/api/3/tournaments?limit=…&offset=…`: unas 31 peticiones, a 1 por segundo), con `Accept: application/json`. Las listas `/vega/` y `/orion/` van de 10 en 10 y no admiten `page_size` (sus `/players` y `/teams`, sí): serían más de 1.500. Cada página empieza donde acaba la anterior, así que, si la API diera menos de 500, no se saltaría ninguno; un torneo que sale en dos páginas se lee una vez. De cada torneo la diaria usa el slug, el nombre, si es por equipos y las fechas; `parseApiTournaments` lee también lo que usa el ensayo de la API (ver «API de info64»), y del árbitro, nada.
  - **Cuáles** (`uncalendaredCandidates`, `selectUncalendared`): empezados, desde el 1-ene-2014 (el primer día de la carga inicial), ni de menores ni de las listas a mano, ni sensibles, ni los del calendario de esa noche; y, como los del calendario, los que no están guardados o siguen abiertos (`selectPending`). Uno guardado sin fecha de fin en la D1 toma la de la API: si no, contaría como abierto todas las noches.
  - **Como mucho 300 por noche, los más recientes primero** (`UNCALENDARED_PER_NIGHT`, decidido con Jorge): los nuevos entran al día siguiente y los que faltaban, en unas siete noches. Cada uno se lee como uno del calendario (página, plantilla, clasificación y partidas): 300 son unas 940 peticiones, y la diaria pasa de unos 20 minutos a algo más de una hora mientras quedan por leer. Por eso `pnpm run deploy` se niega a desplegar en la hora y media que sigue a la diaria (`LONG_CRON_WINDOWS`; tras los demás crons, media hora) y una cadena de sólo grupo mira hasta las 02:00 UTC si la diaria ha acabado (`DAILY_WAIT_TRIES`).
  - **`sync_state`, `sin_calendario`,** recuerda dos cosas. `descartados`: los que se leen y no se guardan (de menores por su página o por el rótulo de su pestaña, que la lista trae en `groups` desde el 27-nov pero la diaria aún no mira), para no pedirlos cada noche. `fallos`: las noches en que falla cada uno; tras 3 (`UNCALENDARED_MAX_NIGHTS`) no se vuelve a pedir, para que no gaste la noche ni tape a los demás, hasta que se lee bien con `keys` (queda con `games_checked_at` y vuelve a la pasada) o se quita de ahí. No cuenta la noche en que fallan los 5 primeros sin leer ninguno bien y también falla la ventana del calendario: es info64 o el parser, no esos torneos.
  - **Se para** si sale de la franja (antes de la lista y de cada torneo, `msUntilInfo64Hours`) o tras 5 fallos seguidos. Sus pasos reintentan poco (como los del grupo, `GROUP_STEP`, con el tiempo de `FETCH_STEP`): con info64 caído, se para en minutos.
  - **Su propia salud** (`salud.sin-calendario`, con `/api/estado`): si falla la lista, ese día no se lee ninguno y es un fallo de 1 entre 1, una alarma. Lo que falle aquí no impide los totales ni toca la salud de la ventana.

#### Ranking inicial con FIDE ID

- Ranking inicial con FIDE ID: `/{slug}`.

#### Plantillas de equipos

- Plantillas de equipos: `/team/{slug}/listing`.

#### Grupo de torneos

- Grupo de torneos: `#tournament-selection-nav`, encima del título en todas las páginas del torneo. Son las pestañas del «Grupo de Torneos» que crea el organizador, con su orden y su rótulo; la del propio lleva `class="active"`. Los enlaces son relativos, como nuestra `source_key`.

#### Clasificación

- Clasificación: `/{slug}/standings`. El título dice tras qué ronda va («Standings after the round 5»); sin resultados, y en los de equipos aunque hayan terminado, sólo «Standings», y entonces todos tienen 0 puntos. La cabecera de cada desempate es su código de Vega, distinto según el torneo y el año (BH, BH/M1, APRO; en 2015, BucT, Cmlt; en equipos, MatPnt). Las columnas van por la cabecera, porque las clases se repiten (`playerstartrank` vale para el puesto, el número inicial y los puntos). No da las partidas jugadas: sólo el cuadro cruzado, de 680 KB con 100 jugadores. Las rondas del torneo salen de los enlaces del menú.

#### Rondas

- Rondas: `/{slug}/{n}`, con la fecha y la hora en el título y `#pairing-table`; vacía si aún no está emparejada. Los jugadores van por su número del ranking inicial. En el calendario, cada entrada es una ronda («R.3 - …») con su hora.

#### Como máximo 1 petición/s

- **Como máximo 1 petición/s** (servidor modesto): `step.sleep` entre pasos.

#### Sólo de 00:00 a 06:00 de Madrid

- **Sólo de 00:00 a 06:00 de Madrid** (ver «info64 sólo de madrugada»). También cualquier prueba o análisis que pida páginas o llame a la API de info64 desde fuera de la ingesta.

### Lista FIDE

- **Lista FIDE** (`players_list.zip`, unos 45 MB): se descomprime en streaming con fflate, porque el Worker tiene 128 MB de memoria. Se filtra ESP (unos 98.000 jugadores; más de la mitad de los que tienen ELO, inactivos).
  - Al cambiar de lista, el ELO estándar que había pasa a `rating_std_prev` («Los que más suben»). `rating_list` guarda el mes de la lista (`YYYY-MM`) de la que sale el ELO de cada jugador, y es el mes en que se importa: así un reintento o un `force` en el mismo mes no lo pisa (`upsertFidePlayers` en `repo.ts`). No vale el `Last-Modified`, porque FIDE regenera el fichero a mitad de mes sin cambiar los ELO. El comentario de la migración 0007, ya aplicada, aún habla del `Last-Modified`. La primera lista con ELO anterior es la de noviembre de 2026.
  - **Inactivo por ritmo** (2-nov-2026, migración 0020): la combinada sólo trae una marca (`Flag`), la del estándar. Medido ese día con 30 jugadores frente a su perfil FIDE: coincide con el inactivo del estándar, y 13 de ellos eran inactivos en rápido o en relámpago sin marca en la combinada. Las listas de rápido (`rapid_rating_list.zip`, 11 MB) y de relámpago (`blitz_rating_list.zip`, 8 MB) traen la suya, con el mismo ancho fijo y el ELO en una columna con el nombre del mes («NOV26»), que no se lee: se descargan en el mismo paso, con `FLAGS_LIST`, y cada jugador lleva `rapid_inactive` y `blitz_inactive` (NULL si no está en esa lista, porque no tiene ELO de ese ritmo). Ese día traían 22.438 y 15.275 jugadores ESP, los mismos que tienen ese ELO en la combinada; si una trae menos del 90 %, la importación falla y conserva lo guardado. Lo usa `/api/elo`.

#### El filtro va sobre los bytes

- **El filtro va sobre los bytes** (`FideListParser`): sólo se decodifican las líneas ESP, una a una. Decodificado el texto entero, cada nombre era un trozo de la cadena del bloque descomprimido, sin copiar, y lo retenía: los jugadores ocupaban 317 MB (el TXT entero) en vez de 30, y el 21-oct-2026 un intento falló por memoria. El TXT es ASCII y con saltos LF, así que las columnas de la cabecera valen en bytes. Los lotes de `upsertFidePlayers` se generan de uno en uno (`jsonChunks`).

### lichess

- **lichess:** una petición cada vez; ante un 429, esperar al menos un minuto (`LICHESS_STEP`).
  - En `LICHESS_SYNC`, cada petición va en su paso y le sigue una pausa de 6 s (`LICHESS_PAUSE`). Desde Workers, a una petición cada uno o dos segundos, lichess respondía 429 tras unas quince seguidas: la primera tanda de la carga inicial (150 torneos) recibió 43 y tardó 2 h.
  - Retransmisiones enlazadas desde info64: sólo si info64 no publica el PGN. Se guardan las partidas con jugadas y con algún participante del torneo.
  - Oficiales con españoles (`LICHESS_SYNC`), aunque info64 no las enlace. En la medición de abril a septiembre de 2026 eran unas 1.280 partidas nuevas al mes; el 97 % trae `%clk`.
  - Volcados mensuales de las oficiales: `database.lichess.org/broadcast/lichess_db_broadcast_YYYY-MM.pgn.zst`, de 12 a 31 MB. Son de pzstd, con marcos saltables; `scripts/lichess-rondas.mjs` los lee para la carga inicial.

#### Con un token de lichess de sólo lectura

- **Con un token de lichess de sólo lectura** (secreto `LICHESS_TOKEN`, sólo `study:read`, en `Authorization: Bearer`; `lichessHeaders` en `lichess/api.ts`). Sale de la cuenta personal de quien opera producción, no de una del proyecto: las condiciones de lichess no permiten más de una cuenta por persona, salvo excepciones a su criterio. La API de retransmisiones limita mucho las peticiones anónimas y anuncia que dejará de responderlas ([lila#21283](https://github.com/lichess-org/lila/pull/21283)); con token, 120 peticiones JSON por minuto. Sólo va a lichess. Vacío en `.dev.vars`, se pide como anónimo. Está en `secrets.required`: `wrangler deploy` no despliega si falta en el Worker.

#### Datos del torneo por una de sus rondas

- **Datos del torneo por una de sus rondas** (`GET /api/broadcast/-/-/{idRonda}`, `fetchRound`): da lo mismo que `GET /api/broadcast/{id}` salvo las demás rondas. El del torneo daba un 429 cada tres minutos incluso a esa pausa: 59 en la segunda tanda, que tardó 3 h. El listado y la carga inicial ya traen una ronda de cada torneo. El endpoint del torneo queda para los demás torneos de un grupo y para `tours`.

#### Licencia CC BY-SA 4.0

- **Licencia CC BY-SA 4.0** (database.lichess.org): hay que citar la fuente y la licencia (pie, `/acerca`, torneo y partida, con `CC_BY_SA` de `src/lib/licenses.ts`). Lo derivado se ofrece con la misma licencia.
  - En los PGN que se descargan o se copian, un comentario antes de la primera jugada (`licensedPgn` en `src/lib/licenses.ts`, que aplican `pgnResponse` y la página de la partida), puesto al entregarlo y no en el guardado.
  - Una partida es de lichess si sus cabeceras `GameURL`, `Site` o `BroadcastURL` llevan una dirección de lichess (`lichessUrl`), no por el torneo: las descargas no leen más filas, y también se encuentran las de info64 que son una exportación de lichess (el CE Absoluto 2025, con su análisis). Lo mismo decide el crédito de debajo de la partida: en esas de info64, «retransmisión de lichess publicada en info64 (FEDA)». Comprobado el 24-oct-2026: ninguna partida de un torneo con `games_source = 'lichess'` va sin esas cabeceras.
  - **La página del torneo** no lee los PGN: lo decide por `games_source` y, en los de info64, por `tournaments.lichess_games` (migración 0016), cuántas de sus partidas guardadas son de lichess según `lichessUrl`. Con todas, «Sus partidas son de una retransmisión de lichess publicada en info64 (FEDA)»; con algunas, «N de sus M partidas…».
    - La escribe `saveGames`, con `games_count`, sobre las partidas que guarda (una oculta no cuenta). Lo ya guardado lo rellena la pasada completa de `GAMES_REPROCESS`, que suma los lotes y la guarda al final (`saveLichessGames`); retomada con `after`, no la guarda.
    - Medido el 24-oct-2026 en la D1 remota: 22 torneos de info64 con 2.574 partidas de lichess, 15 enteros (los CE Absolutos 2024 y 2025, el Iberoamericano…) y 7 en parte (el Memorial Pedro Lezcano 2026, 104 de 492).

### Archivo de la Federación Cántabra de Ajedrez (FCA)

- **Archivo de la Federación Cántabra de Ajedrez (FCA)** (`src/ingest/fca/`, `FCA_IMPORT`; decidido con Jorge el 24-oct-2026): https://www.fcajedrez.es/partidas/, PGN estáticos de la Liga Regional y los campeonatos regionales de 2007 a 2010, de 2012 y de 2021, sin cambios desde abril de 2024. Ninguno de sus torneos estaba en info64.
  - Lee la lista FIDE entera (unas 98.000 filas) una vez por archivo: unos 1,2 millones de filas por importación, que sólo se lanza a mano.

#### Cómo se guarda

- **Cómo se guarda:**
  - `source = 'fca'`; un torneo por cabecera Event de cada archivo (`source_key`: el archivo y el evento);
  - el nombre lleva la temporada si no trae año y «(Cantabria)» si no la nombra (`tournamentName`), para la búsqueda por sitio;
  - la Liga, por equipos.

#### Menores en el archivo de Cantabria

- **Menores en el archivo de Cantabria:** los archivos de Sub 12 y Sub 14 no se piden, y de los demás se saltan los torneos de menores por el nombre (`isMinorsTournament`). Quedan 2.683 partidas en 46 torneos. Dos de 2021 vienen sin fecha y no salen en el listado de `/torneos`.

#### Licencia CC BY 4.0

- **Licencia CC BY 4.0** (`CC_BY`; el aviso legal de la FCA la da para todo lo publicado): citar a la federación, enlazar la licencia y avisar de los cambios.
  - La importación pone el archivo en la cabecera `Source`, que da su aviso en el PGN (`fcaUrl`, `licensedPgn`) y el crédito de la partida.
  - El torneo lo dice por `source`.
  - También lo citan el pie, `/acerca` y el aviso legal; `/privacidad` cita el archivo.

#### Sin FIDE ID

- **Sin FIDE ID** (`FideMatcher`, `fca/jugadores.ts`): cada nombre se cruza con la lista FIDE española.
  - Los apellidos y el nombre de pila del archivo tienen que ser el principio de los de la lista: «Irreal, Supuesto» → «Irreal Lejano, Supuesto Ramón».
  - Sin coma (los de 2021, «Nombre Apellidos»), se prueban todas las formas de partirlo.
  - Sólo con un único candidato en toda la lista y un año de nacimiento que le deje haber jugado (`MIN_AGE`); si no, se queda sin FIDE ID.
  - Medido en local: 884 partidas con los dos jugadores enlazados, 1.343 con uno y 456 sin ninguno; 229 jugadores de la lista.

### SICHESS

- **SICHESS** (`src/ingest/sichess/`, `SICHESS_IMPORT`; decidido con Jorge el 6-nov-2026): https://sichess.com/web/feda/, donde la FEDA retransmite sus campeonatos de 2023 a 2026. La FEDA no puso inconveniente en noviembre de 2026, a la pregunta de la carta del 3-nov (incluir esas partidas, por ejemplo con sus PGN), sin más condiciones: se mantienen las de info64 (identificado, de madrugada, una petición por segundo, atribución, sin menores ni sensibles).

#### Qué aporta

- **Medido el 6-nov-2026** (unas 1.000 peticiones; 116.437 partidas en la D1): 14 torneos que no tenían ninguna, con 2.719 partidas con jugadas y participantes: 1.346 de estándar y 1.373 de rápido y relámpago.
  - **2023:** Absoluto 429, Rápido 378, Aficionados 90, 90 y 89, División de Honor 168, Rápido por equipos 282.
  - **2024:** Rápido 178, Relámpago 88, Primera 168, Rápido por equipos 223, Veteranos +65 144.
  - **2025:** Primera 168, Rápido por equipos 224.
- **Por eso es una carga única:** en 2026 todo llega ya por info64 o lichess, y lo que coincide no aporta nada. Una pasada periódica sería otra cosa que vigilar a cambio de nada.
- **Lo que no se carga:** 154 partidas más en 6 torneos que ya tienen (Absoluto 2025 +75, Primera 2023 +47, Iberoamericano 2024 +21, Absoluto 2024 +8, Veteranos +50 2025 +2, Segunda 2023 +1). Habría que fundirlas o sustituir lo guardado; no compensa. Tampoco los de jóvenes ni las selecciones autonómicas (sus posibles menores no tienen dossier ni repertorio) ni el Inclusivo (ver «Torneos sensibles»). El Relámpago 2023 no está en SICHESS.
- **Calidad:** no traen FIDE ID hasta finales de 2024, pero 1.193 de 1.195 jugadores cruzan con los participantes y sólo 3 partidas no quedan con los dos FIDE ID. Un 2,4 % tiene alguna jugada ilegal, que la ingesta corta. Rápido y Relámpago traen sólo las mesas con tablero electrónico.

#### Cómo se guarda

- **Sólo añade partidas:** el torneo sigue siendo `source = 'info64'`, con sus participantes y su clasificación; las partidas van con `games_source = 'sichess'` y el visor en `games_source_url` y en la cabecera `Source`.
- **La fecha es la de la ronda** (`withRoundDays`): la más repetida entre sus partidas, con `UTCDate` si la traen. Con la cabecera `Date` saldrían 168 partidas de las 2.719 hasta 6 días antes: en la Primera de 2025 dice el primer día en todas (144 mal; `UTCDate` acierta salvo en una por ronda) y en la de 2024 cuatro por ronda se quedan en el primer día (24). En los otros 12 torneos no cambia ninguna.
- **Lo que ya tiene partidas de otra fuente no se toca** (`loadTarget`). Después de la carga:
  - Si una relectura de info64 trae al menos la mitad, propias o de una retransmisión que enlace, mandan ellas.
  - La pasada de lichess no entra: con `games_source` escrito, lo da por duplicado (`decide`).
  - Una relectura de info64 sin partidas no pasa la guarda de `saveGames` y se conservan estas. Por eso una rectificación de una de estas partidas se aplica relanzando esta carga con `keys`: con la relectura de info64 se quedaría sin aplicar y `/api/estado` daría la alarma.
- **Un torneo con un «Jugador retirado» no se lee, ni uno sin participantes** (`loadTarget`). Los participantes guardados ya están saneados y estos PGN casi nunca traen FIDE ID: al retirado no se le reconocería en sus partidas, que saldrían con su nombre. Un nombre mal escrito tampoco cruzaría por nombre, y por eso no basta con `isRetired`. Medido el 6-nov-2026: de una retirada que hay en total, ninguna en estos 14 torneos, y tampoco rectificaciones ni años ocultos; así que no quita ninguna partida y sólo protege una recarga posterior. Una retirada posterior a la carga la aplica el reprocesado, como en las demás.
- **Lanzada a otra hora, espera a la madrugada** (`msUntilInfo64Hours`): se puede lanzar al desplegar. El resumen y los torneos que han fallado quedan en la salida de la instancia.
- **La lista va a mano** (`SICHESS_TOURNAMENTS`), por `source_key`, con las rutas escritas: la configuración del visor va ofuscada en 2023–2024, y el Worker no la evalúa.
- **Un torneo entero o nada:** cada torneo es un paso. Con un archivo que falle, falla el paso y no se guarda a medias; un PGN con menos partidas leídas que cabeceras `[Event` tampoco se guarda. Puede traer más: en los de equipos, alguna partida viene sin `[Event`, así que un recuento por esa cabecera se queda corto.
- **Una partida suelta sin cabeceras** en la Primera de 2024 cae con el filtro de `gamesOfTournament` (con jugadas y algún participante), como las vacías del Rápido por equipos 2023 (294 de 576).

#### Atribución

- **Sin licencia que citar:** es un permiso, no una licencia. El torneo y la partida dicen de dónde salen por `games_source`, con enlace al visor, y también el pie, `/acerca` y `/privacidad`; el aviso legal no, como info64.
- **Las exportadas de lichess** (la Primera de 2025) llevan además su CC BY-SA por sus cabeceras (`lichessUrl`), también en el PGN.

## Trampas conocidas

### Botones dentro de un texto

- **Botones dentro de un texto:** el navegador puede partir línea antes y después de un botón, aunque no haya espacio, porque es un elemento atómico. Lo que tiene que ir junto va en un `span` con `white-space: nowrap`: el número y su jugada, en `.ply` (la lista de jugadas y la franja de la variante).

### Fila entera como enlace (`GamesTable`)

- **Fila entera como enlace (`GamesTable`):** el enlace del resultado se estira sobre la fila con un `::after`. No vale `position: relative` en un `<tr>` de tabla: Safari no lo trata como bloque contenedor hasta la 27 (WebKit 240961), y la capa de cada fila taparía la tabla entera. Por eso las filas son rejillas: con áreas en el móvil y con subgrid en la tabla ancha, todo bajo `@supports (grid-template-columns: subgrid)`. Con `display: grid` la tabla conserva sus roles: compruébalo con el `ariaSnapshot` de Playwright, no con un árbol aplanado. Por debajo de 60rem la cabecera queda sólo para los lectores de pantalla (oculta como `.visually-hidden`).
  - El explorador del repertorio hace lo mismo con la jugada de cada fila (25-oct-2026): con áreas por debajo de 19.5rem y con subgrid por encima, sobre columnas `auto`, así que la columna lateral no cambia. La tabla va a plomo con el título de la tarjeta, así que el fondo al pasar y el anillo del foco van en un `::before` de la fila que sobresale `--space-2` por los lados. La capa tapa la barra de resultados: su desglose («5 ganadas, 3 tablas, 4 perdidas», `formatResults`) va también en el `title` del enlace.

### Lecturas vacías, parciales o con otra forma

- **Lecturas vacías, parciales o con otra forma:** ninguna sustituye lo guardado (guardas en `repo.ts` y en `info64/sync.ts`). Cada guarda que no deja guardar suma un aviso a `salud.*`, y la pasada sigue.
  - Una página sin título (`PageFormatError`) o un 404 fallan el paso a la primera (`failFast`, con `NonRetryableError`). Si info64 cambia su HTML, la pasada acaba pronto, con los fallos en `salud.info64`, en vez de gastar cinco reintentos por torneo.
  - Las fechas imposibles de las fuentes (mes 13, año 9999) se guardan como NULL (`validDate` en `src/lib/dates.ts`): con una así, `addDays` lanzaba y la pasada diaria fallaba entera.
  - **Cabeceras `[Event` que no empiezan partida** (diciembre de 2026): el Campeonato de Asturias Individual Primera 2026 publicó, tras el resultado de una partida, un resto de cabecera a mitad de línea (`1-0 42. [Event "Campeonato 43. de…"]`, con un BOM delante) y, en la línea siguiente, la de verdad: 177 `[Event` para 176 partidas, y la guarda dejó la ronda 8 sin guardar. `eventHeaders` cuenta ahora sólo las que empiezan línea tras `separateGames`, con los mismos blancos que `HEADER_LINE` (también el BOM y el espacio duro), que también separa una cabecera pegada al resultado con uno de ellos en medio. La llave sin cerrar se sigue viendo. Queda un hueco: un resto así que traiga un resultado o jugadas se lee como parte de la partida anterior, sin aviso; en el caso visto sólo traía el Event.

### Partidas repetidas en info64

- **Partidas repetidas en info64:** a veces publica el PGN entero dos veces (Xàbia 2026, CE Absoluto 2024), o la misma partida con y sin relojes o resultado, cortada a las pocas jugadas o sin jugadas. `uniqueGames()` junta las copias con la misma ronda y jugadores cuando la línea de una es el principio de la de la otra: se queda la de más jugadas y, si no tiene resultado, toma el de la otra. Una partida sin terminar (`*`) con otras jugadas, junto a una terminada de los mismos jugadores en la misma ronda, se descarta: es una grabación fallida o un tablero mal asignado. `seq > 0` queda para partidas distintas con la misma ronda.tablero (encuentros por equipos, desempates).

### ELO inverosímiles

- **ELO inverosímiles:** info64 publica a veces otra cosa en la columna FIDE (de 1 a 20 en torneos de menores, 118, 4296). Se guardan como NULL y se quitan del PGN (`plausibleRating`).

### FIDE ID inverosímiles

- **Medido en producción el 4-nov-2026:** 13.545 participaciones con un FIDE ID por debajo de 100.000, con 3.573 números distintos, en 239 torneos de info64 (142 de Málaga, casi todos andaluces y desde 2022), sin ningún FIDE ID de verdad en el torneo. Es el número de una federación territorial: cada uno, un solo nombre en decenas de torneos. 2.082 de esos nombres están tal cual en la lista española, con su FIDE ID real.
  - Además, el «1» de relleno de un organizador para 38 participantes del torneo 889 y uno del 7582: `/jugadores/1` juntaba a 39 personas.
  - Y 182 partidas con uno de esos números en la cabecera del PGN. En los emparejamientos, ninguno.
- **Por qué 100.000:** ninguno de los 9 números menores probados (del 1 al 99.999) tiene perfil en ratings.fide.com; el 100013 (Argentina) sí, y la lista española empieza en el 100234.
- **Qué hacían:** una ficha indexable por número, con un enlace a un perfil de la FIDE que no existe, sin año de nacimiento (contaba como adulto: con dossier y repertorio) y sin los torneos en la ficha real de quien la tiene.
- **Qué queda:** esos jugadores, sin FIDE ID, como cualquiera que no lo tiene. Cruzarlos por el nombre con la lista española, como el archivo de Cantabria (`FideMatcher`), es una mejora aparte: con un único candidato y un año compatible, y medido antes en local.
- **Los repetidos que no son de relleno se quedan:** la misma persona en dos equipos, el que da una simultánea y las variantes del nombre («Inventado Falso, Otro J» y «Inventado Falso, Otro José»).

### Ritmo

- **Ritmo:** `tournaments.time_control` es texto libre del organizador en varios idiomas («90'+30''», «Estandar: 60 min. + 30 seg.», «90min/40moves+30min/end+30sec»). La cabecera `TimeControl` de los PGN DGT de info64 viene en minutos («30+30»), no en segundos como dice el estándar.

### D1 cobra por filas recorridas

- **D1 cobra por filas recorridas:** evita `count(*)` y `ORDER BY` sin índice en páginas con tráfico. Los totales de la portada están en `site_totals` y se recalculan al final de cada sincronización, salvo en `FCA_IMPORT` y `SICHESS_IMPORT`.
  - Cuenta las entradas de índice recorridas, no las lecturas de la fila por rowid: medido en producción, 228 partidas por `games_white` son 229 filas, se pidan las columnas que se pidan. Un índice cubriente no abarata nada.
  - Ordenar sin índice vuelve a contar cada fila, aunque haya `LIMIT`, y una función de ventana, otras dos más. Medido el 21-oct-2026 con las 872 partidas de una semana por `games_date`: 872 filas leerlas, 1.731 con `ORDER BY … LIMIT 10` y 3.471 con `ROW_NUMBER() OVER (PARTITION BY tournament_id …)`. Para elegir unas pocas de unos cientos, mejor leerlas sin ordenar y elegir en TS.
  - Sí cuentan la búsqueda de cada fila por su clave primaria (`json_each` → `games`: dos por partida), cada coincidencia que da el FTS y la lista que materializa `x IN (SELECT …)`.
  - Si una consulta hay que ordenarla, una columna con subconsulta (un recuento) se calcula para cada fila que casa, antes del `LIMIT`. Hay que elegir primero la página de id y calcularla sólo para ella. En `searchTournaments` (25-oct-2026), la lista de «madrid» pasó así de 72.310 filas a 5.146.

#### Búsquedas

- **Búsquedas** (`searchGames`, `searchPlayers`, `findPlayersByName`; 22-oct-2026):
  - el orden, sin `date IS NULL` ni `rating_std IS NULL`: en DESC, SQLite ya deja los NULL al final y puede seguir el índice;
  - las búsquedas, con tope: el recuento para en 1.001 filas (`countSql`) y las páginas en la 20 (`SEARCH_PAGES`, `searchPage`); por encima, «más de 1000». Si el nombre es el único filtro, se cuenta en el FTS. La ficha (`searchGames` con un jugador, también con un torneo o una lista) no lleva tope: su recuento va por su índice y es barato, así que da el total exacto y todas sus páginas. `pageParam` no pone tope, ni tampoco los torneos;
  - con el nombre o el ECO, el recuento va primero y decide si recorrer el índice del orden (`games_date`, `players_rating_std`) con `INDEXED BY` (`countAndPlan`, `walkOrderIndex`). Con muchas coincidencias se recorre en las 20 páginas. Con un apellido raro, recorrerlo leería la tabla entera. Con el recuento en el tope, en una página honda se cuenta hasta √(necesarias × filas de la tabla) para decidir: «santos» (1.263 partidas) lee en la página 20 6.315 filas ordenándolas y 105.076 recorriendo `games_date`. Con `LIMIT 5000` SQLite prefería ordenar la tabla, así que con sólo fechas se recorre siempre;
  - medido en la D1 remota, en la página 1 y en la 20: `/partidas?desde=1000-01-01`, 1.738 y 4.372 (antes del tope, 529.752 en cualquiera); `?eco=B`, 4.034 y 17.243; «garcia», 21.190 y 42.494; `/jugadores?q=garcia`, 12.241 y 43.918; `?sexo=F`, 22.840;
  - el título y el sexo van por su índice (`players_title`, parcial, y `players_sex`, migración 0009), en el orden de `PLAYER_ORDER`: el listado para al llenar la página y el recuento cuenta sólo los suyos. `/jugadores?titulo=GM` leía 103.538 filas en remoto (el recuento recorría la tabla); con 98.000 jugadores sembrados, de 98.106 a 111;
  - sin `sqlite_stat1`, el planificador cree que `players_sex` filtra mucho, aunque son dos valores. En «Los que más suben» femenino lo prefería a `players_rating_gain` y ordenaba a todas las jugadoras (de 206 filas a 11.885): allí el sexo va con `+p.sex`, que no usa índice. Con nombre y `sexo=M`, el recuento va por `players_sex` y lee un 15 % más (63.042 → 72.678 en local); con `sexo=F`, la mitad (149.710 → 70.798). Se acepta;
  - la importación FIDE escribe una entrada más por jugador en `players_sex`: de 294.141 filas escritas a 393.198, el 0,8 % de los 50 M incluidos al mes.

#### Descargas PGN

- **Descargas PGN** en dos fases: los id por índice (`exportGameIds`) y los PGN de 500 en 500 (`gamesPgn`), enviados en trozos (`pgnResponse`). La de una búsqueda lleva las mismas que enseña, como mucho 1.000 (`exportLimit`); la de un jugador, un torneo o el repertorio, hasta 5.000. La segunda fase suma dos filas por partida, a cambio de la memoria constante. Medido: la de `?desde=1000-01-01` (5.000) leía unas 400.000 filas y juntaba 20,7 MB en memoria, y ahora (1.000) unas 4.200; la de «garcia», de 62.300 a unas 43.500.

#### Sitemap

- **Sitemap** (22-oct-2026, en remoto): el índice lee 3 filas (`max(id)` por la clave primaria y `site_totals`). Los trozos de partidas leen una fila por id del rango (48.601, 49.113 y 34.726) y el de torneos, 12.528. Desde que sólo entran los torneos con partidas o al menos dos jugadores (24-oct-2026), el de torneos lee 23.365 por 8.803 torneos: además de su fila, hasta dos entradas de participantes en cada uno de los 7.322 sin partidas. Los de jugadores leen las filas que salta `OFFSET` más una por ficha que entra: 69.829 y 119.968. Un `EXISTS` que no encuentra nada no suma. Sin los posibles menores (23-oct-2026) leen menos, porque con su año, que está en la misma fila, ya no se buscan sus torneos ni sus partidas: en local, con 98.000 jugadores sembrados, de 80.000 a 72.500 y de 126.800 a 119.600. El recorrido completo son unas 335.000 filas: leído a diario, el 0,04 % de lo incluido al mes. Los recientes (16-dic-2026, en remoto), por `tournaments_end_date`: 1.687 filas por 632 torneos y 5.417 por 4.649 partidas. Sólo se pide `max(id)`: con `min` en la misma consulta, recorrería la tabla.

#### Límite de ritmo

- **Límite de ritmo** (`src/middleware.ts`, binding `RATE_LIMITER`): 30 peticiones caras por minuto y por IP (búsquedas, PGN, dossier, repertorio y los trozos del sitemap que salen de D1; nunca fichas, partidas, torneos ni `/api`), con la página 429 y `Retry-After`. En local, `RATE_LIMIT=on` en `.dev.vars`. `robots.txt` aparta además toda URL con query.
  - **Apagado en producción a propósito** (`"RATE_LIMIT": "off"` en `wrangler.jsonc`; decidido el 22-oct-2026). Va por IP, y la documentación de Cloudflare lo desaconseja porque muchos usuarios comparten la suya: la wifi de una sala de juego o de un club, los datos del móvil. Con 30 por minuto, una sala con muchos jugadores preparando la ronda se bloquearía, y el repertorio hace una petición por jugada. El coste ya lo acotan los topes de las búsquedas. Cuándo encenderlo está en la guía de operación.

### Bloqueos de LaLiga

- **Bloqueos de LaLiga:** en horario de partido, las operadoras españolas bloquean IP de Cloudflare, incluidas las de `workers.dev` (188.114.96.0/23); el dominio también va por Cloudflare. Si la web no carga desde España, mira hayahora.futbol antes de depurar. La API de Cloudflare (wrangler) sigue funcionando.

## Producción

- Las migraciones sólo añaden (tablas, columnas, índices) o rehacen una tabla con su nombre y las columnas que lee el Worker anterior: así, volver atrás el Worker no obliga a restaurar D1. La 0013 rehace `retiradas`, porque SQLite no cambia la clave primaria de una tabla. La 0017 rehace el FTS de torneos, porque un FTS5 no admite columnas nuevas; como conserva el nombre y la columna `name`, el Worker anterior sigue funcionando.

### Vigilancia de la ingesta

- **Vigilancia de la ingesta** (`src/lib/salud.ts`):
  - Al terminar, cada pasada guarda en `sync_state` la clave `salud.<pasada>` (`info64`, `emparejamientos`, `lichess` y `fide`) con un JSON `{fin, ok, fallos, avisos}`: torneos bien, torneos fallidos y avisos de las guardas. Se escribe con `saveHealth`. La escriben la diaria de info64 (también `emparejamientos`), las de emparejamientos, la diaria de lichess y la FIDE (también sin cambios en la lista, y con un fallo si la importación falla). Una pasada a mano con `keys`, `chain`, `tours` o `rounds`, no, para no tapar que falle la programada. Sí la escriben las lanzadas a mano sin ellos, con la misma forma que las programadas, y una de ellas puede taparlo.
  - `GET /api/estado` es público y sin caché. Da 503 si alguna pasada está caducada (más de 26 h la diaria de info64, sus emparejamientos y la de lichess, y 35 días la FIDE) o con más del 20 % de torneos fallidos, y también si queda algún torneo sensible por revisar (`"sensibles":"por revisar"`, ver «Torneos sensibles») o alguna rectificación sin aplicar (`"rectificaciones":"por revisar"`, ver «Rectificación y limitación»). Si no, 200. Sólo dice el estado de cada pasada y de las revisiones, sin recuentos ni fechas. Una pasada que aún no ha escrito su clave sale «sin datos», con 200.

### Guía de operación

- **Guía de operación:** el dominio, el despliegue paso a paso, volver atrás, las credenciales, las sincronizaciones y cargas en producción, la retirada de datos y qué hacer ante un abuso. Es privada, en un repositorio aparte: quien opera la tiene en `~/.claude/maplechess-operacion/OPERACION.md`, y en otro equipo no existe.
  - No se importa con `@`: una importación de fuera del proyecto pide aprobarla en un aviso que la app de escritorio no enseña, y la aprobación va por carpeta, así que cada worktree la pediría otra vez.
