<div align="center">

  <img src="./app-icon.png" alt="Musex" width="160">

  <h1>Musex</h1>

  <p>
    Un espacio de trabajo musical local construido con Angular, Tauri y Rust.
  </p>

  <img src="./musex-preview-1.png" alt="Vista previa de Musex" width="900">

  <img src="./musex-preview-2.png" alt="Vista previa de Musex" width="900">

</div>

---

## Acerca de

Musex es un espacio de trabajo musical enfocado en la gestión, reproducción y descubrimiento de música local. Funciona en **Windows** como aplicación de escritorio completa y en **Android** como complemento pensado para escuchar tu música desde el teléfono, ya sea la guardada en el propio móvil o la de tu escritorio por red local.

> **Versión actual:** `v0.5.0` · **Estado:** *alpha*. Hay funciones en evolución y pueden aparecer errores. Si encuentras alguno, abre un *issue*.

Las notas de cada versión (qué cambia, instaladores y capturas) están en la sección de [**Releases**](../../releases) del repositorio.

## Novedades de la v0.5.0

- **Categorías** de artistas y álbumes con imágenes automáticas, detección con Sense **solo de las canciones que selecciones** y portada por URL.
- **Archivero**: gestor de archivos de las carpetas de Musex (crear, renombrar, mover y eliminar) que mantiene al día playlists, favoritos, historial y letras.
- **Conexión móvil por QR** con soporte para **varios dispositivos** sin duplicados y reconexión automática.
- **Archivos locales en Android**: busca música del teléfono y cópiala o muévela a Musex.
- **Pantalla de inicio** con resumen de todas las secciones.
- **Notificaciones** que ya no tapan los botones: modos *normal*, *transparente* y *esquivar*, con cola y botón para quitarlas todas.
- **Cierre configurable**: elige si Musex sigue en segundo plano o se cierra siempre, con advertencia opcional.
- **Portadas por capas**: URL, archivo físico y metadatos, cada una con su prioridad y su propio botón de eliminar.
- Correcciones en **Descargas**: el botón de eliminar ya funciona con descargas fallidas.

## Características

### Reproducción y biblioteca

- Biblioteca musical local con búsqueda, favoritos y listas de reproducción.
- Cola de reproducción con su propio panel: tarjeta de *Reproduciendo ahora*, duración total y vaciado de la cola.
- Reproductor completo con menú de opciones de la canción, cola con desplazamiento y manejo de títulos largos.
- **Letras sincronizadas** en el panel *Reproduciendo*: la línea actual se resalta y se mantiene centrada, y al tocar una línea el reproductor salta a ese momento. También puedes pegar o escribir tu propia letra.
- Edición de metadatos (título, artista, álbum, género) que **se conserva** al reiniciar o volver a escanear la biblioteca, con opción de *restaurar el original*. Los archivos de audio no se modifican.
- Portadas locales y portada predeterminada de Musex.
- **Portadas por capas**: una canción puede tener portada desde una **URL**, un **archivo físico** o los **metadatos**. Se aplican por prioridad y al eliminar eliges qué capa quitar.

### Categorías

- Vista de **artistas y álbumes** con su detalle y sus canciones.
- **Detección con Sense** de artista y álbum para las canciones que no los tienen. Puedes analizar **solo las canciones seleccionadas** en la biblioteca; las propuestas se revisan y se aplican desde Categorías, con las de mayor confianza ya marcadas.
- **Imágenes automáticas** para artistas y álbumes (Deezer y, para álbumes, iTunes), guardadas en disco. Una búsqueda sin resultado no se repite durante 7 días.
- Imagen de una categoría desde una **URL** que tú indiques.

### Archivero

- Recorre las carpetas `music` y `downloads` de Musex: crear carpetas, renombrar, mover (incluso entre ambas carpetas) y eliminar.
- Las rutas se validan para que nunca se salga de las carpetas de Musex.
- Al mover o renombrar, Musex actualiza playlists, favoritos, historial, letras y portadas.

### Inicio

- Resumen con lo que hay en cada sección (biblioteca, favoritos, playlists, categorías, descargas, historial, Explore, Archivero y Sense) y acceso directo a cada una.

### Historial y estadísticas

- **Historial unificado**: reproducción, descargas y selecciones del auto-picker en una sola línea de tiempo agrupada por día, con filtros.
- **Estadísticas de escucha**: tiempo real escuchado, reproducciones, artistas, canciones, álbumes y géneros más escuchados, racha de días y gráficas por hora y por día de la semana. Se filtran por semana, mes, año o siempre.
  - Una canción cuenta como reproducción si la escuchas al menos 30 segundos (o la mitad, si es corta).
  - Los datos se guardan solo en tu dispositivo.

### Ecualizador

- Ecualizador paramétrico con **curva de respuesta interactiva**: arrastra cada banda para cambiar su frecuencia y ganancia, y usa la rueda del ratón para ajustar la Q.
- **Presets integrados** (Graves, Voces, Brillo, Rock, Electrónica, Volumen bajo).
- Margen de volumen automático que compensa los refuerzos para evitar la saturación.
- Los cambios de banda no producen chasquidos, y los valores se limitan a los rangos reales del motor.
- Asistencia de ecualización con **Musex Sense**.

### Descargas (escritorio)

- Descarga de audio desde YouTube y, cuando la fuente lo permite, desde Newgrounds, con conversión automática a MP3.
- **Varios enlaces a la vez**: pega uno por línea.
- **Listas de reproducción de YouTube**: se expanden en sus videos y se descargan en cola.
- Las descargas se procesan **una por una**, y se pueden cancelar también las que ya están en curso.
- Integración de `yt-dlp` y FFmpeg incluida con la aplicación.
- Las descargas terminadas o fallidas se pueden **eliminar de la cola**.
- Las notificaciones ya no bloquean los botones de la pantalla (ver *Notificaciones*).

### Notificaciones

- Tres modos: **normal**, **transparente** o **esquivar**, que se vuelven transparentes cuando el cursor se acerca.
- Máximo de notificaciones visibles configurable; el resto espera en cola.
- Botón para **quitarlas todas** de una vez.

### Auto-picker

- Al terminar una canción elige la siguiente según tu biblioteca y tu historial, con un tiempo de gracia para confirmarla o cancelarla.
- Cada decisión queda registrada en el historial: reproducida, adelantada, cancelada o reemplazada.
- En Android, la elección se confirma desde una **notificación propia** con las acciones *Reproducir ahora* y *Cancelar*, y la app se mantiene activa mientras se espera.

### Explore y Musex Sense

- **Musex Sense** es el sistema de asistencia inteligente de Musex y usa **Google Gemini** con tu propia API Key. Sus capacidades se activan y desactivan por separado: recomendaciones y asistencia para el ecualizador.
- **Explore** guarda las recomendaciones, que ya no se pierden al cambiar de página, y se pueden filtrar por día, semana, mes, año o siempre.
- **Recomendar algo nuevo** pide a Sense canciones basadas en tu historial **sin repetir** las anteriores. Sin historial de escucha no genera nada.
- **Enlaces verificados**: añade enlaces de YouTube y Newgrounds. Los de YouTube se comprueban en línea (existencia y título); los de Newgrounds solo se valida el formato.
- Las sugerencias de Sense son generadas por un modelo de IA y **no están verificadas**: pueden contener errores.

### Windows: segundo plano y controles del sistema

- Controles multimedia de Windows con título, artista, portada y barra de progreso (superposición de volumen, pantalla de bloqueo y teclas multimedia).
- Icono en la **bandeja del sistema** con *Reproducir/Pausar*, *Anterior*, *Siguiente* y *Salir*.
- **Cierre configurable** en los ajustes: con música sonando, Musex puede **seguir en segundo plano** o **cerrarse siempre** al cerrar la ventana, con una advertencia opcional antes de cerrar del todo. Con la música en pausa, se cierra normalmente.
- **Servidor de streaming por red local** para tus teléfonos vinculados (ver *Conectar móvil*).

### Conectar móvil

- En el escritorio abre **Conectar móvil** y escanea el **código QR** desde Android. El código es de un solo uso y caduca a los 5 minutos.
- Cada teléfono recibe **su propio acceso**: puedes vincular **varios dispositivos** sin que se repitan y revocar uno sin afectar a los demás.
- Desde el teléfono puedes escuchar la biblioteca del escritorio, con búsqueda dentro de la canción, portadas, playlists y favoritos.

## Musex para Android

<div align="center">

  <!-- Sustituir por la captura real de Android -->
  <img src="./musex-android-preview.jpg" alt="Musex en Android" width="320">

</div>

La versión Android conserva la identidad visual de la de escritorio y se centra en la biblioteca, la reproducción y las listas de reproducción, con una interfaz adaptada a pantallas táctiles.

- **Conexión con el escritorio** por QR: recuerda todos los equipos vinculados, reconecta con el último que usaste y prueba otras direcciones si la red cambia.
- **Archivos locales**: pide acceso a los archivos, busca carpetas del teléfono con música y las copia o mueve a Musex. Todo lo que mueve o borra pide confirmación.
- Notificación de reproducción con controles y pantalla de bloqueo.
- Confirmación del auto-picker desde una notificación especial.
- Estadísticas, historial y editor de metadatos adaptados al móvil.
- Sincronización de playlists y favoritos con el escritorio, de forma automática y también manual.

Las herramientas de descarga y procesamiento son propias de Windows y no están disponibles en Android.

## Tecnologías

* Angular
* Tauri
* Rust
* TypeScript
* Tailwind CSS
* Axum (streaming por red local)
* `yt-dlp` y FFmpeg (descargas y conversión)
* Google Gemini (Musex Sense)
* LRCLIB (letras)
* Deezer e iTunes (imágenes de categorías)

## Privacidad

- La biblioteca, el historial, las estadísticas y las recomendaciones se guardan **en tu dispositivo**.
- Musex Sense envía a Gemini información de tu biblioteca y de tu historial reciente solo cuando usas sus capacidades, con la API Key que tú configuras.
- Las letras se buscan en LRCLIB enviando el título, el artista, el álbum y la duración de la canción.
- La verificación de enlaces de YouTube consulta el servicio *oEmbed* de YouTube.
- Las imágenes de artistas y álbumes se buscan en Deezer e iTunes enviando solo el nombre del artista o del álbum.
- El streaming a tus teléfonos funciona **solo en tu red local** y cada teléfono usa su propio token, que puedes revocar.

## Configuración recomendada del entorno

[VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) + [Angular Language Service](https://marketplace.visualstudio.com/items?itemName=Angular.ng-template)

---

**Musex — Tu música, tu biblioteca, tu espacio.**