# Planta Mínima web

Abrí `Abrir-PlantaMinima.vbs` para usar el visor en el navegador con el lector en segundo plano. El lector se cierra unos segundos después de cerrar la última pestaña del visor y terminar sus lecturas. `Abrir-PlantaMinima.cmd` abre el mismo visor con una consola de diagnóstico. El lanzador inicia un lector local que usa los permisos de tu sesión de Windows. La pantalla inicial muestra un logo 3D y una flecha que apunta a **Abrir Maqueta**. Arrastrá el logo para orientarlo. Al soltarlo, retoma el giro desde esa posición. El primer icono de la barra muestra u oculta el panel derecho sobre la vista, conservando la proyección, con los tabs **Buscar**, **Atributos** y **Opciones**. **Buscar** consulta los atributos marcados en **Campos de búsqueda** y admite los comodines `*` y `%`. Si UID está habilitado, un identificador completo se resuelve directamente en el catálogo. Parte de los nueve campos del visor nativo. UID se consulta cuando se habilita en **Campos de búsqueda**. Un clic en una superficie 3D selecciona el objeto y presenta sus atributos de origen ordenados en las categorías del visor nativo. El lanzador reutiliza en modo lectura las categorías personales de Windows. Los grupos se pueden plegar y **Otros** empieza cerrado. **Ctrl + clic** alterna un objeto en la selección, **Escape** la limpia y **Atributos** muestra los valores compartidos. El clic derecho en la tabla abre **Copiar Valor** y **Seleccionar Todo**. La selección contextual compara de forma literal el nombre y el valor, conserva los colores del resto de la planta y respeta la habilitación de UID. **Enfocar** centra la selección conservando la orientación de la cámara. La barra permite resaltar, aislar, ocultar y restaurar objetos.

**Abrir Maqueta** despliega las acciones de apertura y cierre. Desde allí se accede al listado de maquetas. El botón de carpeta al lado de cada fila lee directamente la dirección indicada, sea local o UNC. **Agregar Ruta** incorpora una carpeta de modelo o su subcarpeta `data` al listado.

El lector atiende solo en `127.0.0.1` y abre el índice y los nodos geométricos en modo lectura. La sesión de navegador controla la duración del lanzador sin consola.

Para usar el visor sin lector, extraé el paquete y abrí `PlantaMinima.html` en Edge o Chrome. En **Abrir Maqueta → Maquetas → Abrir carpeta…**, autorizá la lectura de la carpeta local o de red que selecciones. La apertura por rutas guardadas, la caché de disco del lector y la búsqueda de actualizaciones requieren el lanzador. [File System Access](https://wicg.github.io/file-system-access/)

El lanzador usa el puerto `53761` cuando está libre. Si está ocupado, busca otro cercano y abre el navegador en la nueva dirección. Los datos de usuario del lanzador se mantienen al cambiar de puerto.

**Filtros combinados** permite anidar grupos AND/OR, importar y exportar `.pmfilter` o XML de Excel y pegar hasta 200 celdas desde una hoja. Al completar la consulta, se seleccionan las coincidencias. La búsqueda muestra los valores originales que coinciden, agrupados por atributo. Dentro de cada grupo se ordenan por el volumen estimado a partir de las dimensiones de cada objeto. Se muestran los 250 objetos de mayor volumen. El botón de selección incluye todas las coincidencias encontradas.

## Preferencias

`configuracion.json` contiene las preferencias iniciales de la distribución. Usá **Agregar Ruta** para guardar tus maquetas en el perfil del visor. También podés copiar la configuración a `configuracion.local.json` y editarla para definir los valores iniciales de tu equipo. El lanzador usa esa copia si existe y Git la ignora. **Opciones** permite elegir el fondo, la perspectiva, el suelo infinito, las transparencias, la brújula 3D y el resaltado. La sensibilidad de la rueda y las unidades y decimales de medición también se guardan. La iluminación admite Luz natural, Luz fija y Desde la cámara, con luz ambiente de 40 %, 60 %, 80 % o 100 %. El cubo admite clics en caras, aristas y vértices. Aguja, Anillo y Flecha usan la misma orientación que Norte en la barra de Zoom. La perspectiva inicial es de 60° y el cielo nuboso usa dos capas procedurales.

Con el lanzador, las preferencias y el estado de revisión se conservan en `%LOCALAPPDATA%\PlantaMinima\Web`, aunque cambie el puerto. Cada ruta de maqueta tiene su propio estado y última cámara. **Al abrir una maqueta** permite elegir **Vista Inicio** o **Última vista**. Al abrir solo el HTML, el navegador conserva sus propias preferencias. **Vincular archivo…** permite elegir un JSON y autorizar su actualización. **Guardar copia…** descarga las preferencias actuales.

## Herramientas de revisión

- **Medición** toma puntos de superficies o vértices. Cada clic de medición toma la intersección con la malla dibujada. La distancia total y las componentes X, Y y Z tienen rótulos separados, del color de su línea y con texto de contraste. **Recortar Maqueta** permite ajustar por separado los seis planos del cubo.
- **Pintar** aplica colores y patrones, importa estilos de Excel con las columnas `Atributo`, `Valor`, `Color` y `Patrón`, y lee los atributos personalizados disponibles en los libros del modelo.
- **Etiquetas** permite anclar notas, cambiar su formato y controlar su visibilidad. Al reproducir un recorrido se funde la etiqueta visible más cercana antes y después de cada vista. **Recorrido y Video** admite recorridos web y Excel XML del visor original. **Exportar para Planta Mínima original** genera su variante de Excel XML. El formato web conserva los tiempos por vista. La proyección ortográfica de las vistas originales se conserva al recuperarlas y exportarlas. Los materiales nativos por aspecto se aproximan en la vista web. Los cambios de color se interpolan sobre la geometría 3D durante la reproducción y la exportación. Se puede exportar en MP4/H.264 o WebM, con resolución, calidad y estimación de tiempo. El navegador confirma la disponibilidad de H.264 al iniciar la exportación. [WebCodecs AVC](https://www.w3.org/TR/webcodecs-avc-codec-registration/)
- **Avance temporal** lee `start_date`, `end_date`, `user_text10` y `Text 2` del cronograma original. Incluye reproducción de 1× a 128×, fundido de estados y exportación con cámara fija y fecha opcional. **Listados y cantidades** agrupa por las columnas marcadas, admite un filtro de texto por atributo y puede exportar a XLSX o copiar la tabla.

Los atributos personalizados disponibles se muestran en la tabla con fondo celeste y usan las categorías del visor original. Las consultas por valor y los filtros combinados conservan coincidencias por grupo en el caché del lector local. Al repetir la consulta, comparan tamaño y fecha UTC, y vuelven a leer los grupos modificados. Para **Seleccionar Todo**, un índice compacto resuelve los UID sin ordenar el catálogo. Al consultar un valor nuevo, el lector puede descartar grupos ya indexados cuyo contenido no puede coincidir. Los restantes se verifican en los datos de origen. Una modificación de tamaño o fecha invalida la entrada del grupo. En red, los grupos pendientes pueden viajar en paquetes y cada archivo conserva la validación LZ4. La caché derivada queda separada de los archivos de la maqueta. **Resaltar** aplica 60 % de transparencia al gris y conserva el color y la opacidad de la selección.

## Vista 3D experimental

En **Opciones**, **Seleccionar por parte** limita el resaltado a la pieza bajo el cursor. **Geometría visible** usa los aspectos definidos por la maqueta. El **Tamaño mínimo de objeto** empieza en 20 px y filtra las piezas antes de dibujarlas. **Modo Textura** incluye Sin Color, Blueprint y Height Map. **Contorno** detecta cambios de color y profundidad como el visor original y oscurece el tono de la superficie frontal. La escala de Height Map es fija por modelo y asigna cero a la altura del suelo infinito.

Los gestos de cámara en 3D siguen los del visor nativo. Las **flechas** trasladan la cámara en la dirección de la mirada. Con **Ctrl** giran la mirada desde el mismo punto y con **Mayús** desplazan la vista en su plano. **Arrastre izquierdo** gira alrededor de la superficie opaca bajo el cursor y mantiene su posición en pantalla. **Mayús + arrastre** o **botón central** desplazan la vista. **Botón derecho** o **Ctrl + izquierdo** giran la mirada desde la posición actual de la cámara. **Alt + arrastre** centra la órbita en el pivote. La **rueda** avanza o retrocede en la dirección del cursor y **Ctrl + rueda** gira alrededor del pivote. Si bajo el cursor todavía falta geometría dibujada, se usa el plano de la vista. `configuracion.json` conserva las sensibilidades iniciales del visor nativo.

**Vista Inicio**, dentro de **Zoom**, vuelve al encuadre inicial. **Norte**, **Oeste** y **Superior** conservan el punto de la cámara y cambian su dirección. **Zoom Ventana** acerca la región dibujada. **Caminata** empieza al hacer clic en una superficie. Mové el mouse para mirar y usá WASD o las flechas para desplazarte a 5,6 m/s. El avance y el retroceso siguen el rumbo de la cámara. La cámara mantiene 1,8 m sobre una superficie detectable y conserva su altura al cruzar un hueco. **Esc** libera el mouse. Hacé clic en la maqueta para volver a capturarlo. **Ctrl+F12** muestra u oculta el fusil visual en primer plano. El clic izquierdo anima el destello y el retroceso. La carga presenta las mallas a medida que llegan y conserva nodos decodificados en memoria para reutilizarlos al cambiar de zona.

La selección de mallas agrupa por archivo y reserva parte del presupuesto para superficies grandes. Usa un máximo de 96 archivos, 4.800 partes y 900.000 triángulos de malla por zona. Conserva los colores del índice y usa iluminación por cara para las mallas. La transparencia es aproximada.

El lector procedural genera cilindros, reducciones, codos, perfiles de revolución, esferas, segmentos esféricos, extrusiones de contorno simple y líneas de sección triangular. Aplica la pose de cada comando y comprueba los límites de la parte. Usa normales analíticas para cilindros, reducciones, codos y superficies esféricas, con iluminación difusa y especular del visor nativo. Conserva las normales junto a la geometría, las aristas de extrusión y los cambios bruscos de perfil. El número de segmentos aumenta con el tamaño proyectado de cada curva. La selección procedural de base usa hasta 16 nodos, 1.100 referencias y 180.000 triángulos por zona. El panel indica las piezas que siguen diferidas o se omiten al validar los datos. Las superficies de base tienen 16 MiB de caché propios y el detalle adicional usa de 4 a 24 MiB según la memoria disponible estimada.

La vista 3D selecciona la geometría con la perspectiva real de la cámara. La cámara reutiliza los buffers visibles ya enviados a la GPU al rotar, desplazarse o hacer zoom. El lector prepara los elementos que pasan a verse y las variantes finas que faltan. Al alcanzar el límite de memoria puede retirar lotes alejados de la vista. Al cambiar a un encuadre cercano, la escena anterior permanece hasta que terminan las etapas de la nueva. Los cambios de zona publican una base antes del refinamiento. Después agrega geometría de los nodos en memoria y lee otros nodos visibles en segundo plano. El trabajo adicional se limita según la memoria estimada por Chrome y una nueva vista puede interrumpirlo. En equipos con suficiente memoria, la vista general incluye una pasada adicional para geometría pequeña y superficies que quedaron fuera del lote inicial. Al acercarse se admiten piezas más pequeñas y se amplía el presupuesto de la segunda pasada. Dentro de los 30 m, el visor intercala las mallas finas del objeto enfocado y de sus vecinos visibles con la carga de base. Cuando ambas escenas comparten origen, muestra el detalle conforme llega y comparte los buffers durante el cambio de escena. Luego sigue incorporando piezas visibles de fondo en tandas y cede ante una vista nueva.

La apertura directa muestra un sector navegable mientras sigue leyendo el índice y después completa la vista general. La rueda y Caminata anticipan la lectura de nodos por delante de la cámara. El trabajo de anticipación cede ante las solicitudes de dibujo de la vista actual. El lector local trabaja sin enumerar todos los archivos de la carpeta de red. Las vistas también pueden compartir una lectura en curso durante un movimiento corto. Al volver a una maqueta, el visor recupera el último encuadre general validado para la vista provisional mientras lee el índice vigente. En **Opciones → General** se puede consultar y borrar la caché de la maqueta cuando termine de leerse, o guardar un diagnóstico de apertura, geometría y atributos. El índice y los nodos leídos se pueden reutilizar desde la caché de disco en `%LOCALAPPDATA%\PlantaMinima\Cache\models\web-v1`, separada por ruta de maqueta. La versión web usa su propio formato dentro de la carpeta de caché de Planta Mínima y vuelve a leer los archivos cuyo tamaño o fecha de modificación cambió.

## Cambios de 0.9.29

- Los lotes compatibles transfieren índices de 16 bits. Los lotes grandes conservan los de 32 bits y las coordenadas mantienen su precisión.
- Las subidas pequeñas reutilizan páginas de buffers después de las primeras tandas de apertura. Los segmentos de mediciones y etiquetas reutilizan la configuración de atributos de WebGL.
- La selección, la medición y Caminata pueden reutilizar un índice por triángulo para piezas densas. El índice se construye en segundo plano al detectar consultas repetidas.

## Cambios de 0.9.28

- Las sombras de contacto tienen más contraste, incluyen bases bajas y se dibujan en vistas cercanas en perspectiva y ortográficas, incluso con luz ambiente al 100 %. En bordes y cambios de nivel conservan las secciones verificadas sobre el piso.

## Cambios de 0.9.27

- En la navegación en perspectiva se dibujan sombras suaves en apoyos cercanos que coinciden con una superficie. Los apoyos se verifican de forma escalonada conforme cambia la vista, con un índice local para plataformas de mucha geometría. Las sombras se dibujan en un único lote de hasta 28 apoyos. El diagnóstico registra su cantidad y tiempo de preparación.

## Cambios de 0.9.26

- En perspectiva, las superficies con el color original y el suelo infinito tienen un degradado tonal sutil según la profundidad. Se acentúa al mirar a ras de la superficie y usa el sombreado existente.
- La barra muestra Zoom, Resaltar, Enfocar y Mostrar solo seleccionado en ese orden.

## Cambios de 0.9.25

- Se duplican los presupuestos de geometría residente, refinamiento, cachés y exportación de video. El lector admite hasta 1.536 MiB de caché compartida y archivos de hasta 256 MiB por entrada de geometría. Avance temporal puede preparar datos de transición para hasta 131.072 objetos.

- El lector de red agrupa hasta cuatro nodos pequeños de una misma tanda de dibujo y entrega cada nodo a medida que se lee. Los nodos ausentes, grandes o fallidos se leen individualmente.
- En **Opciones → General → Publicar índice de la maqueta**, el publicador guarda `PlantaMinima-catalogo-v1.pmindex` junto a `octree.bytes`. Se necesita permiso de escritura. Al volver a abrir la maqueta desde el lector local, el visor comprueba el tamaño y la fecha UTC del índice de origen. Si coinciden, muestra una vista general compacta mientras lee el catálogo compartido completo.
- **Guardar diagnóstico** incluye la preparación de la geometría, la subida a WebGL desde CPU, los intervalos durante la navegación y el dibujo en GPU cuando el navegador ofrece mediciones asíncronas.

En la maqueta grande de red, cuatro aperturas alternadas con la misma revisión y los mismos presupuestos dieron una mediana de 64,7 s de carga en segundo plano con lecturas individuales y 42,3 s con lotes. Ambas variantes dibujaron 3.473 piezas al completar esa etapa. La muestra comprimida del índice compartido ocupó 0,87 MiB y contenía 11.948 objetos.

## Cambios de 0.9.24

- **Avance temporal** acepta exportaciones de Primavera con los identificadores de los campos en la primera fila y los nombres de los atributos en la segunda. En maquetas de red, la búsqueda de coincidencias reutiliza la lectura por lotes del visor.

## Cambios de 0.9.23

- **Iluminación** ofrece Luz natural, Luz fija y Desde la cámara. Una preferencia Web guardada con Sin sombreado se traduce a Desde la cámara con luz ambiente al 100 %. Al exportar una vista al formato original, Luz natural se representa como Luz fija.

## Cambios de 0.9.22

- **Luz natural** combina una luz fija con el color del cielo y el suelo. Los contornos dan prioridad a las siluetas, los cambios de profundidad y las aristas. Durante la navegación con Contorno, el visor aplica SMAA cuando la cadencia permite conservar la fluidez.

## Cambios de 0.9.21

- Al seleccionar un equipo completo, el visor también colorea sus componentes asociados por la jerarquía de origen. Comprueba los atributos de las piezas cercanas en segundo plano.

## Cambios de 0.9.20

- La navegación aplaza la lectura de los objetos que quedan enteramente detrás de superficies opacas ya preparadas. Usa caras reales, por lo que las aberturas siguen dejando ver el interior. La cámara vuelve a comprobar la cobertura al desplazarse. Con recortes, Blueprint, transparencias aplicadas por estilos o exportación de video, se prepara la geometría necesaria para esos modos.

## Cambios de 0.9.19

- La carga en segundo plano conserva los identificadores de los codos y tramos de tubería. El tamaño mínimo se calcula para el objeto completo y los componentes curvos de la zona que se está inspeccionando tienen un umbral de detalle de hasta 2 px.
- El dibujo mejora la precisión de profundidad cuando la cámara tiene espacio libre. Las intersecciones entre las superficies originales se siguen mostrando según sus cotas.

## Cambios de 0.9.18

- El exportador reutiliza el índice y los nodos ya leídos por el visor. La preparación sigue cubriendo todo el trayecto de cámara y tiene su propia selección de geometría.
- El lanzador local registra el manejador de lectura una vez por entorno de ejecución de PowerShell, lo que reduce el trabajo por cada nodo de la maqueta.

## Cambios de 0.9.17

- Al exportar un recorrido, el visor prepara la geometría visible a lo largo del movimiento de cámara. El tamaño mínimo se aplica al objeto completo para conservar las piezas pequeñas que lo componen. Si la cobertura del tramo excede la memoria disponible, el exportador la divide en intervalos más cortos.

## Cambios de 0.9.16

- **General → Importar datos del visor original** lee las rutas de `models.txt` y las categorías y campos de `attributes.txt`. Con la maqueta abierta, también acepta `.pmview`, `.pmnotes`, `.pmtours`, `excluded.txt` y recorridos tabulares. Para un catálogo `.pmtours`, seleccioná también las vistas que referencia. Con el lector local, las vistas binarias se guardan una sola vez por contenido en el perfil de Planta Mínima Web.
- **Excluir lo seleccionado** y **Gestionar exclusiones** guardan UID por maqueta. Las exclusiones se aplican al preparar geometría y se conservan al usar **Mostrar Todo**. El borrado de caché puede programarse mientras hay lecturas y reintentarse al volver a abrir la maqueta.
- **Atributos → Agregar a Categorías** abre la organización desde un atributo concreto. Se pueden crear o renombrar categorías y asignarles atributos del modelo o personalizados. **General → Evitar colisiones** limita el movimiento de la cámara ante superficies trianguladas residentes.
- Los recorridos interpolan el campo visual y la luz ambiente. La geometría que cambia de visibilidad, las mediciones y los recuadros de selección se funden durante el movimiento de cámara. Si las dos vistas usan recorte, los límites también se interpolan y el exportador prepara la cobertura intermedia. La ventana de video muestra la tasa acumulada y conserva el resumen final.
- MP4/H.264, HEVC y WebM pueden escribirse por tramos con **Guardar directamente en un archivo**. **AVI · Sin compresión** escribe los fotogramas RGB y avisa si supera el límite de 4 GiB del contenedor clásico. **HEVC CRF 18 · Lento** usa el FFmpeg/libx265 ya instalado por el visor original o disponible en PATH. El paquete web incluye el codificador del navegador como alternativa. [Escritura a archivo](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemWritableFileStream/write) · [Formato AVI](https://learn.microsoft.com/windows/win32/directshow/avi-riff-file-reference)
- En una vista asentada, el visor intenta SMAA en equipos compatibles. Las texturas y el shader proceden de la versión MIT incluida en el visor original. Los filtros de igualdad con varios valores de un mismo atributo leen directamente el campo y el UID y aprovechan los índices disponibles.

## Cambios de 0.9.15

- **Perspectiva** recupera la vista inclinada desde la vista superior o una proyección ortográfica, conservando el centro y el zoom.
- En **Caminata**, la barra espaciadora permite saltar. Si se inicia el salto en movimiento, conserva el rumbo hasta aterrizar.
- Al cerrar **Cubo de recorte**, se ocultan las líneas y los tiradores de edición y queda activo el volumen elegido. La carga cancela los pedidos de la vista anterior y descarta las piezas exteriores antes de preparar los buffers. Los archivos de nodo que contienen piezas de ambos lados se leen para recuperar las piezas que intersectan el volumen.

## Cambios de 0.9.14

- El diagnóstico distingue la primera geometría aceptada por el renderer, el primer fotograma con geometría enviado a WebGL y el primer fotograma de la escena publicada después de solicitar una vista. El tiempo de GPU y la presentación física siguen siendo mediciones separadas.
- El filtro OR agrupa búsquedas de texto literal por un mismo atributo cuando hay al menos 32 condiciones distintas compatibles. Un microbenchmark con 200 condiciones y 25.000 valores sintéticos dio 182,0 ms de mediana en 0.9.12 y 7,8 ms en la candidata, con las mismas 1.471 coincidencias. La medición cubre sólo la evaluación en memoria.
- La descompresión LZ4 copia directamente las referencias cortas. La mediana de descompresión del índice de prueba en memoria pasó de 1,72 a 1,16 s. Los 244.926.374 bytes decodificados y la salida de otros 49 nodos de malla y procedurales coincidieron por SHA-256.
- El lector descarta los trabajos de nodos invalidados cuando cambia el origen, mantiene la escena válida mientras prepara el reemplazo y reutiliza las solicitudes de geometría ya completadas.
- Si se restablece WebGL, vuelve a preparar la escena desde el encuadre actual. **General → Acerca de** muestra la versión y la licencia MIT. La apertura manual desde el HTML solicita sólo acceso de lectura.
- Al activar el suelo infinito, el gotero permite tomar el color dibujado de una superficie y guardarlo como color de suelo.
- El video espera por espacio disponible en la cola del codificador. El archivo se termina tras recibir y comprobar todos los fotogramas.

### Comparar aperturas y navegación

Usá dos carpetas con las versiones ya generadas y la misma maqueta. La prueba alterna A/B/B/A. Cada par con `-Warm` abre una vez desde una carpeta temporal de datos vacía y vuelve a abrir con la caché creada en esa corrida. La caché de Windows no se purga. Los perfiles de prueba del lector se limpian al terminar, salvo con `-KeepReaderCache`.

```powershell
.\tests\benchmark-opening.ps1 -Reference 'C:\Pruebas\web-0.9.12' -Candidate '.' -ModelFolder 'C:\Maquetas\Planta' -Warm
```

`-NavigationRoute .\tests\fixtures\navigation-route.json` agrega 30 acercamientos desde posiciones de pantalla y registra la pose alcanzada, piezas, triángulos y tiempo. `-EquipmentUid` acepta objetivos concretos. Para comparar por red, pasá la misma ruta UNC a los dos visores. Revisá el sello de la fuente, el encuadre y la cobertura al comparar corridas.

## Cambios de 0.9.12

- En **Buscar**, un clic selecciona y enfoca el elemento, conservando abierto el listado. **Ctrl + clic** agrega o quita el elemento de la selección y conserva la cámara.
- **Opciones** agrupa los controles en **Geometría visible**, **Vista**, **Selección**, **Medición** y **General**. **Buscar Actualización** queda al final de **General** y está disponible desde el inicio.

## Cambios de 0.9.11

**Pintar → Estilos de Excel → Aplicar estilos por atributo** abre los libros del visor original. La hoja `Reglas` usa `Color`, `Condition`, `Aspect`, `GroupName`, `Pattern` y `PatternSize`. `Condition` admite coincidencias exactas, comodines con `*` y condiciones unidas por `&`. El visor ignora mayúsculas y minúsculas y aplica la primera coincidencia de cada aspecto. `GroupName` identifica la regla en el libro. Una ruta como `patrones/grava.png` usa el patrón incluido del mismo nombre y el tamaño de mosaico se expresa en metros. El formato `Atributo`, `Valor`, `Color` y `Patrón` sigue disponible.

- **Apertura y caché.** La vista provisional ampliada distribuye sus primeras tandas por aporte en pantalla. El flujo principal conserva el orden que ganó la comparación. El visor reutiliza lotes preparados de detalle y video al coincidir nodo, sello, origen y partes. Las mallas calculan su caja a partir de los límites de origen que ya se verificaron.
- **Actualización de la maqueta.** Cuando cambia el índice, el visor resuelve por UID la selección, el aislamiento, la visibilidad parcial y los colores de la revisión. Conserva cámara, recorte, mediciones, etiquetas y el estado del filtro.
- **Dibujo.** Los rangos compatibles se agrupan en GPU cuando el navegador admite dibujo múltiple. En una cámara estable, WebGL puede descartar un lote opaco únicamente si una consulta conservadora confirma que lo tapa otra superficie opaca. Las vistas con transparencias superpuestas usan orden por pieza o hasta doce capas según la cantidad visible. [Dibujo múltiple](https://developer.mozilla.org/en-US/docs/Web/API/WEBGL_multi_draw/multiDrawElementsWEBGL) · [Consultas de oclusión](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/beginQuery)
- **Recorridos y avance temporal.** La compatibilidad con Excel XML original conserva estilos por aspecto, opacidad y patrones incluidos. El avance temporal indexa inicios y finales y reutiliza el estado al pasar entre fechas sin cambios. El video puede tomar el índice preparado del visor y comparte la caché de mallas de detalle.
- **Actualizaciones del visor.** En la distribución ZIP, **Opciones → Buscar Actualización** consulta las publicaciones de GitHub. **Instalar al cerrar** verifica la suma SHA-256 del paquete y aplica la actualización después de cerrar el visor. Si falla la sustitución o la prueba de arranque del lanzador, se restaura la instalación anterior. El flujo de GitHub adjunta el ZIP al publicar una versión estable con una etiqueta `vX.Y.Z` igual a `VERSION`. [API de publicaciones](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)

### Validación de 0.9.11

El libro original se leyó sin editarlo. Sus 27 reglas y 2 patrones se aplicaron a 613.770 objetos de la maqueta de red. La prueba de Excel XML verificó la ida y vuelta de un patrón por aspecto con escala de 2,5 m y 50 % de opacidad. La sustitución de un índice verificó la conservación de la cámara, la selección y el pintado por UID. La prueba de actualización instaló un paquete en una copia temporal, comprobó el arranque y preservó la configuración local. También indujo un fallo de sustitución y verificó la restauración.

En una prueba A/B consecutiva de apertura en frío por red, la primera geometría pasó de 0,90 a 0,77 s. El índice pasó de 6,37 a 5,65 s y la escena principal, después del índice, de 10,47 a 8,61 s. Ambas versiones entregaron 1.811 piezas y 1.021.978 triángulos. A los 15 s, el visor tenía 1.693 piezas en 0.9.10 y 1.834 en 0.9.11. La latencia de red y la caché de Windows varían entre corridas. El video de dos vistas reales usó el índice en memoria en 0,24 s, preparó sus vistas en 10,64 s y produjo un MP4 legible de 6 fotogramas.

Queda pendiente verificar el intercambio en el ejecutable original y medir el dibujo en una sesión interactiva con GPU física. Las pruebas automáticas ejecutaron WebGL, incluida la invalidación de la oclusión al girar la cámara.

## Cambios de 0.9.10

- **Apertura.** El lector mantiene una lectura adelantada durante la descompresión del índice de red. La vista provisional amplía su cobertura en cuanto hay más referencias y el diagnóstico separa espera de lectura, descompresión, análisis y armado del índice espacial.
- **Actualización y detalle.** Con la maqueta abierta, el visor verifica periódicamente los sellos de los nodos de la escena. Para un cambio aislado, prepara el lote modificado en segundo plano y conserva cámara, índice y buffers vigentes. El equipo enfocado recibe prioridad por archivo y el diagnóstico registra su detalle aparte del entorno.
- **Selección, medición y Caminata.** Los lotes grandes usan un índice espacial de partes creado al primer uso. La prueba conserva la intersección exacta con los triángulos, el recorte y la selección por vértice.
- **Consultas.** Los valores exactos de alta cardinalidad se representan mediante huellas compactas por grupo. Un grupo candidato todavía se comprueba en origen. La búsqueda por fragmento y comodines mantiene su propio índice.
- **Dibujo.** La transparencia se ordena por pieza en encuadres acotados. Las escenas densas conservan el orden por lote. El contorno suaviza el píxel exterior de las siluetas finas.
- **Recorridos y Avance Temporal.** El XML conserva las dos hojas del original y agrega una hoja opcional de tiempos. Web recupera las pausas y transiciones de esa hoja. El avance recorre ejes y codos conectados cuando se recupera su trazado, con un revelado por plano para casos sin esa información.
- **Video.** Los recorridos largos preparan hasta cuatro vistas por tramo, con un encuadre compartido entre tramos. El diagnóstico registra por separado el índice, la preparación de vistas, el dibujo y el envío al codificador. El archivo codificado se entrega al terminar.
- **Distribución.** GitHub Actions regenera el HTML, ejecuta las pruebas y prepara un ZIP con la versión, el lanzador y las instrucciones. Abrí `Abrir-PlantaMinima.vbs` desde una carpeta donde hayas extraído el ZIP completo. [Sintaxis de GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)

### Mediciones de 0.9.10

- El catálogo de 1.971.125 objetos y 2.063.218 partes produjo el mismo SHA-256 que 0.9.9. En una prueba de actualización sobre una copia temporal de la maqueta, cambiar el sello de un nodo reutilizó 2.617 partes y conservó la cámara y el índice.
- En 2.400 rayos sintéticos, las intersecciones de un lote de 3.200 piezas pasaron de 136–141 ms a 5–7 ms tras construir el índice. La construcción inicial llevó 11 ms y todas las distancias coincidieron. Las pruebas de WebGL incluyen transparencias superpuestas, color del contorno y revelado angular y las de video incluyen seis vistas en dos tramos.
- En 48 grupos de atributos de la maqueta, la consulta exacta de Nombre devolvió los mismos 76 UID y leyó 38 grupos en ambas versiones. En memoria, la consulta tardó 107 ms en 0.9.9 y 103 ms en 0.9.10. Los 48 grupos admitieron el índice de huellas.
- En la corrida fría de aceptación por red, la primera geometría llegó a los 0,51 s y el índice a los 5,20 s. La referencia 0.9.9 marcó 0,53 s y 5,28 s. Después del índice, la escena principal tardó 8,64 s frente a 7,59 s, con las mismas 1.811 piezas y 1.021.978 triángulos. Cuatro lectores concurrentes dieron 8,65 s en otra corrida y se conservaron tres. El primer lote de detalle de dos equipos llegó a los 0,21 y 0,16 s. Los tiempos por red variaron entre corridas.
- El MP4 de dos vistas reales con el mismo encuadre se abrió correctamente. En esa prueba de seis fotogramas, el índice tomó 2,55 s, la preparación de vistas 8,84 s, el dibujo medido desde JavaScript 0,02 s y el codificador 0,13 s. La preparación de la escena sigue siendo el mayor costo de esa exportación.
- La prueba de intercambio comprobó el formato y el estado del recorrido al volver a abrirlo con la versión web. Sigue pendiente medir UDiTH con la misma cámara y abrir el archivo de prueba en el ejecutable original desde un escritorio con acceso a aplicaciones nativas.

## Cambios de 0.9.9

- **Opciones** ordena apertura, geometría visible, transparencia, brújula, fondo, suelo, selección, textura, navegación, iluminación y medición. **Abrir Configuración** abre el selector del JSON de preferencias.
- El lanzador conserva una vista previa compacta y el catálogo espacial comprimido por revisión del índice. La vista previa puede dibujarse mientras se recupera el catálogo completo. Si cambia el índice de una maqueta abierta, el visor prepara la revisión en segundo plano. Cambia de catálogo al verificar la revisión y publica la nueva geometría por tandas. Los cambios aislados en nodos se revalidan al reabrir la maqueta.
- Las solicitudes de detalle comienzan por el objeto enfocado junto con su entorno. El visor limita el tiempo de envío de tandas por fotograma. Las curvas cercanas admiten reutilización entre sesiones del mismo perfil y puerto cuando el nodo conserva su sello de origen. **Consultar caché** informa el espacio del lector local. **Borrar caché de esta maqueta** también solicita eliminar las superficies guardadas en el perfil del navegador.
- Las coincidencias exactas pueden consultar un diccionario acotado de valores por campo y grupo. Los grupos de alta cardinalidad usan la máscara existente y verifican las coincidencias en el origen.
- **Transiciones suaves** ordena los cambios que coinciden en una fecha y revela procedurales a lo largo de su dimensión dominante. La previsualización y el video comparten ese cálculo. Los recorridos reutilizan las escenas de encuadres repetidos al exportar.
- **MP4 · HEVC** aparece cuando el navegador admite el codificador para el tamaño inicial. La exportación comprueba de nuevo el tamaño y la tasa elegidos. MP4/H.264 y WebM siguen disponibles. [Registro HEVC de WebCodecs](https://www.w3.org/TR/webcodecs-hevc-codec-registration/)

### Validación de la migración

Comparación con Chrome sin ventana sobre la misma ruta UNC. La primera geometría marca la entrega del primer lote al dibujador. El tiempo de escena parte de la solicitud posterior al índice. Cada fila corresponde a una corrida. La caché de Windows y la latencia de red influyen en la apertura.

| Versión y caché del visor | Primera geometría | Índice | Escena principal | Partes de la escena |
| --- | ---: | ---: | ---: | ---: |
| 0.9.8, nueva | 0,51 s | 5,59 s | 8,02 s | 1.811 |
| 0.9.9, nueva | 0,55 s | 7,55 s | 7,42 s | 1.811 |
| 0.9.8, reutilizada | 0,46 s | 5,16 s | 5,33 s | 1.803 |
| 0.9.9, reutilizada | 0,38 s | 2,98 s | 4,73 s | 1.809 |

El catálogo completo ocupa unos 84 MiB comprimido y unos 233 MiB sin compresión. Su SHA-256 coincide al descomprimirlo. La vista previa se almacena por separado. Las dos escenas principales con caché nueva publicaron 1.021.978 triángulos. Una maqueta temporal construida con el índice real y 206 nodos permitió sustituirlo por un índice incompleto y restaurar una revisión válida. El visor mantuvo el encuadre y la escena mientras reintentaba.

| Equipo en red | Primer lote de detalle desde la planificación | Escena de detalle desde Enfocar |
| --- | ---: | ---: |
| Equipo A | 0,26 s | 9,46 s |
| Equipo B | 0,23 s | 8,67 s |

En una muestra de 48 grupos de atributos ya leídos en memoria, la búsqueda por Nombre usó la máscara de alta cardinalidad. Pasó de 48 a 38 grupos leídos y devolvió los mismos 76 UID. El ensayo con comodín leyó 48 grupos y devolvió 268 UID. El diccionario exacto se verificó con un grupo de valores repetidos en las pruebas automáticas.

Chrome leyó el MP4 de un recorrido de dos vistas reales con el mismo encuadre. Una prueba sintética de 24 fotogramas generó archivos reproducibles en H.264 y HEVC. El ensayo de ida y vuelta de Excel XML comprobó cámara, recorte, selección por parte, apariencia y etiquetas. Las pausas por vista se guardan en el formato Web. La variante XML del visor original usa sus pausas predeterminadas.

Queda pendiente comparar directamente con UDiTH y abrir un recorrido actualizado en el visor original. El entorno de Computer Use sólo expuso un navegador integrado. La comprobación de actualización usó la maqueta temporal, y los tiempos de red se tomaron con el índice vigente estable.

## Cambios de 0.9.7

En **Buscar**, un clic selecciona ese elemento y mantiene el listado y el encuadre. Ctrl + clic lo agrega o lo quita de la selección. El doble clic enfoca el objeto. El contorno usa un tono más oscuro de la superficie visible que forma el borde.

El lector acelera la decodificación de enteros del modelo y la copia de secuencias cortas LZ4. En tres corridas con el mismo índice de la maqueta grande ya leído en memoria, la mediana de decodificación y armado del catálogo bajó de 6,27 s a 4,78 s. La comparación SHA-256 de los catálogos completos dio el mismo resultado. La medición excluye la lectura de red y la preparación de la escena. Al cambiar una selección pequeña por color, el visor recalcula el resaltado de los lotes que contienen los objetos afectados.

En una muestra de 59 archivos de malla y geometría procedural de la misma planta, leer los nodos en memoria pasó de 1,45 s a 1,22 s de mediana en cuatro corridas. El número de registros decodificados y su tamaño coincidieron.

En Chrome sobre el modelo de red, las aperturas con caché nueva mostraron la primera geometría a los 1,33 s en 0.9.6 y a los 0,91 s en 0.9.7. La lectura del índice terminó a los 7,99 s y 7,04 s, respectivamente. La escena principal tardó cerca de 18 s desde la apertura en ambas corridas y mostró las mismas 1.811 partes y 1.021.978 triángulos. La prueba de interfaz verificó el UID seleccionado desde un resultado real. Las pruebas WebGL comprobaron el contorno por píxel para superficies rojas, verdes y azules.

## Validación de 0.9.6

Las pruebas en Chrome sobre la maqueta de red verificaron las flechas con Ctrl y Mayús, el borrado de selección con Escape y el disparo visual en Caminata. Las pruebas del listado verificaron los valores originales, los grupos y el orden por volumen, incluidos los filtros anidados. En una muestra sintética de 180.000 objetos, mantener los 250 mayores llevó 11–13 ms frente a 180–224 ms al ordenar toda la muestra. Ambas variantes devolvieron los mismos 250 objetos en el mismo orden. Esta prueba mide la clasificación. Los tiempos de lectura del modelo y de los atributos se miden por separado.

La vista, la brújula y los rótulos se actualizan juntos en el siguiente fotograma. La búsqueda por UID usa el mismo listado agrupado y la extracción de atributos comparte el lector por objeto y por grupo.

## Validación de 0.9.5

En la maqueta de red, el regreso al primer sector pasó de 48,84 a 10,79 MB de geometría subida y de 10,47 a 9,12 s hasta completar la tanda principal. La segunda visita reutilizó los lotes que seguían residentes y siguió agregando detalle. Una prueba WebGL separada verificó que al cruzar el límite de origen y volver se recuperen los buffers de la zona anterior. La retención de zonas está limitada por memoria. **Cargando…** sigue visible mientras haya preparación, lecturas anticipadas o refinamiento en curso.

En 48 grupos de datos reales con nueve campos, el índice de fragmentos de texto evitó leer cinco grupos y devolvió los mismos 114 UID. Con los archivos decodificados en memoria, la consulta pasó de 375 ms a 295–308 ms. Leer los atributos de 128 objetos agrupados por archivo tomó 4–6 ms frente a 95–99 ms con lecturas por objeto. La primera indexación de un modelo por red puede requerir recorrer todos los grupos. El índice de texto también ayuda a Seleccionar Todo cuando el campo está habilitado para Buscar.

La referencia nativa de Planta Mínima conserva índices por campo para coincidencias exactas. Las pruebas de esta sección corresponden a Chrome y al lector local.

## Validación de 0.9.4

En el catálogo real de 1.971.125 objetos, la preparación del índice de UID pasó de 2,7–3,0 s a 40–67 ms en un ensayo A/B/B/A. Las 25.000 consultas de cada corrida encontraron su UID. En una muestra de 48 grupos, buscar un segundo valor de Nombre recuperó los mismos 27 UID y evitó leer 26 grupos. Ese ensayo pasó de 745 a 342 ms. Los lotes del lector local transfirieron los mismos archivos que las lecturas individuales en 48 grupos verificados por hash.

En una corrida con la caché del visor vacía, Chrome mostró geometría a los 2,63 s, terminó de leer el índice a los 32,19 s y después preparó la escena principal en 22,01 s. La escena principal presentó 1.811 partes y 1.021.978 triángulos, igual que la referencia para ese encuadre. En un control frío posterior de 0.9.3, con el mismo lector y encuadre, la primera geometría apareció a los 1,82 s, el índice tardó 31,54 s y la escena principal 27,15 s. La latencia de red varió durante las pruebas. Una consulta fría completa en esa red superó el tiempo de espera de 260 s de la prueba. Los ensayos de índices y paquetes no demuestran una reducción equivalente en la apertura fría ni una ventaja frente a UDiTH.

Con la caché de geometría reutilizada, la primera geometría se publicó en 0,50 s. Se registraron 251 partes entregadas al dibujador a los 5 s. Dos acercamientos independientes llegaron al nivel de detalle 2 en 21,06 s y 13,24 s desde el gesto. Reutilizaron 2.528 y 9.894 partes y completaron las tandas sin errores de lectura. Estos tiempos corresponden al visor en Chrome sin ventana y al estado de la red de esa corrida.

La prueba de navegador puede medir cobertura de apertura con `-OpeningBenchmark`, repetir una consulta contextual con `-BenchmarkAttributes` y registrar dos acercamientos con `-BenchmarkDetail`. La opción `-RequireMigrationParity` comprueba por píxel la transparencia de Resaltar y verifica el retorno a la opacidad original.

## Mediciones históricas de apertura y detalle

Chrome leyó y decodificó el índice en 9,9 s en una corrida. Identificó 1.970.899 objetos y 2.062.915 partes. La prueba automatizada también comprobó el acercamiento sobre el modelo. El tiempo observado depende de la red, el equipo y la caché del sistema operativo.

Con cinco vistas, mínimo de 5 px, dos cargas simultáneas, 18 ms de latencia simulada y 2,5 s por vista, la prioridad por aporte visual alcanzó un 15,1 % de cobertura media simulada frente al 11,0 % por cercanía al centro. La estimación del primer objeto fue de 76,2 ms y 18,4 ms respectivamente. La prueba de línea de comandos fija el plano en 1100 × 720 px para repetir la comparación independientemente del tamaño de la ventana.

### Referencia de mallas anterior a la incorporación procedural

Preparar el índice con referencias de malla llevó 7,4 s. La prueba usó el selector de directorio de Chrome sin ventana. La enumeración del selector queda fuera de ese tiempo y la caché del sistema operativo puede influir en las lecturas.

| Vista 3D | Partes | Triángulos | Primera malla preparada | Preparación total de la zona | Datos leídos |
| --- | ---: | ---: | ---: | ---: | ---: |
| General | 1.613 | 450.000 | 143 ms | 2,25 s | 35,5 MiB |
| General repetida, 42 nodos en memoria | 1.613 | 450.000 | 69 ms | 84 ms | 0 MiB |
| Acercamiento, 19 nodos en memoria | 2.400 | 419.645 | 42 ms | 1,32 s | 20,3 MiB |

En la vista general, agrupar por nodo y reservar presupuesto para distintos tamaños elevó la selección de 50 a 1.613 partes con el mismo límite de triángulos. Esa versión necesitó más lectura en la primera vista. Las mediciones de la tabla corresponden a la preparación de mallas y excluyen la presentación del fotograma en pantalla.

### Mallas y procedurales en Chrome

El índice con referencias procedurales se preparó en 7,9 s. Se probaron la vista general, su repetición en la misma sesión, el acercamiento y el regreso a la vista en planta. Las cifras de esta tabla empiezan con el índice ya cargado.

| Vista | Partes de malla | Partes procedurales | Primera geometría | Primer procedural | Preparación total |
| --- | ---: | ---: | ---: | ---: | ---: |
| General | 1.613 | 630 | 138 ms | 193 ms | 2,55 s |
| General repetida | 1.613 | 630 | 72 ms | 76 ms | 113 ms |
| Acercamiento | 2.400 | 704 | 41 ms | 66 ms | 1,49 s |

La vista repetida reutilizó 51 nodos y las 630 superficies reconstruidas, con 0 MiB leídos. La primera versión con un presupuesto procedural global reconstruía 90 partes en la vista general. Repartir el presupuesto entre nodos y graduar los segmentos por tamaño elevó esa cifra a 630. En el conjunto seleccionado se encontraron cilindros, reducciones, codos y perfiles de revolución. En las dos zonas de Chrome se difirieron 470 y 396 partes por presupuesto, respectivamente.

### Refinamiento en segundo plano

La siguiente prueba partió de la misma maqueta y de la misma vista general. Los tiempos arrancan con el índice cargado y miden preparación de geometría. El refinamiento agregó sólo partes de nodos que seguían en memoria. La corrida de vista general inicial leyó 37,4 MiB en la etapa de base.

| Vista | Partes de base | Mallas añadidas | Procedurales añadidas | Partes finales | Base | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| General | 2.243 | 33 | 470 | 2.746 | 2,56 s | 2,66 s |
| General repetida | 2.243 | 33 | 470 | 2.746 | 97 ms | 178 ms |
| Acercamiento | 3.104 | 44 | 396 | 3.544 | 1,67 s | 1,74 s |

Las tres ampliaciones registraron 0 MiB leídos. Repetir la vista reutilizó los 51 nodos y las 1.100 superficies procedurales. La prueba también inició un acercamiento mientras se ampliaba la vista anterior y verificó que se completara la nueva solicitud. Los tiempos de apertura desde el selector y de presentación del fotograma quedan fuera de estas mediciones.

## Código y pruebas

Ejecutá `.\build.ps1` desde esta carpeta para regenerar el HTML. Las pruebas de lectura, planificación, mallas y procedurales se ejecutan con `node .\tests\model.test.cjs` y aceptan como argumento un índice real. La prueba `.\tests\check-browser.ps1` comprueba en Chrome la interfaz, las preferencias y el paralaje del cielo. Acepta `-ViewerUrl` con la dirección de sesión del lanzador junto a `-ModelFolder` para abrir una ruta ya guardada desde su fila. Agregá `-RequireProcedural` para exigir que la vista 3D genere superficies y `-RequireRefinement` para verificar el refinamiento desde memoria. `-RequireMigrationParity` comprueba rótulos, XLSX, las vistas originales, Blueprint y la decodificación MP4 cuando el navegador ofrece H.264.

La implementación se basa en el formato de índice, la descompresión LZ4 y las decisiones de apertura progresiva del repositorio `maqueta-visor`. Para las mallas toma como referencia `ModelPipeline.cs`, `NativeCoordinates.cs` y `NativeAppearance.cs`. Para los procedurales toma las formas y convenciones de coordenadas de `ProceduralProbe.cs`, `ProceduralGeometry.cs` y `NativeProcedural.cs`.
