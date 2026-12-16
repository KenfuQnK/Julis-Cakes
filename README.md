# Julis Cakes

Recetario para Android, iOS y web. Incluye recetas de muestra, recetas propias,
favoritos, fotos y un asistente de cocina. La app usa Expo SDK 57, React Native
0.86, React 19, Expo Router, NativeWind y cuatro idiomas.

## Desarrollo local

1. Instala las dependencias con `npm install`.
2. Copia `.env.example` a `.env` y conecta una base de datos de desarrollo.
3. Ejecuta `npm run server:start` y, en otra terminal, `npm run start`. Usa
   `npm run web` para abrir la app en el navegador. Si la web y la API tienen
   orígenes diferentes, indica el origen de la web en `JULIS_CORS_ORIGINS`.

La API usa PostgreSQL. Al arrancar aplica las migraciones pendientes y actualiza
el catálogo de muestra cuando cambia. El asistente funciona en modo local cuando
no hay clave de OpenAI. Las subidas requieren un bucket de Neon privado separado
del que sirve las fotos del catálogo. La aplicación obtiene enlaces temporales
para leer las fotos privadas. Configura CORS en el bucket de subidas para permitir
las solicitudes PUT de la web con los encabezados de la subida.

## Colecciones existentes

Las instalaciones nuevas reciben una credencial propia y tienen su propia
colección. Borrar los datos de la app o cambiar de dispositivo requiere volver a
vincular la colección. El identificador anterior era público y nunca sirve como
prueba de identidad. Las recetas y favoritos antiguos se conservan en su
colección original.

Antes de publicar una actualización sobre una instalación existente, ensaya la
transición en una copia de la base de datos y prepara las vinculaciones con
usuarios verificados. En producción, actualiza el cliente y la API de forma
coordinada. Las versiones anteriores del cliente son incompatibles con la nueva
API. Si el servidor anterior usaba `JULIS_RECIPES_SCOPE_KEY`, ese valor identifica
la colección antigua compartida. En los demás casos, usa el identificador de
instalación antiguo, o `default` si la solicitud anterior carecía de uno.

Registra una instalación actualizada y vacía, confirma por un canal de confianza
qué colección pertenece a su dueño y cierra la app mientras hagas la vinculación.
Con la credencial nueva en `JULIS_INSTALLATION_CREDENTIAL` (guardada localmente
como `@julis_cakes_installation_credential`), ejecuta
`npx tsx scripts/link-recipe-installation.ts <colección-antigua>`.
La credencial equivale a acceso a las recetas. Trátala como contraseña. La app
debe abrirse de nuevo y comprobar que aparecen las recetas y los favoritos.

Las fotos subidas antes de esta actualización siguen en sus enlaces públicos.
Para cerrar ese acceso, copia cada foto antigua al bucket privado con su colección
verificada (clave `uploads/<colección>/<uuid>.<jpg|png|webp>`), cambia sus
referencias en la base de datos, verifica su visualización y retira después los
originales públicos. Las imágenes del catálogo de muestra deben seguir públicas.

## Organización y comprobaciones

- `app/` y `src/` contienen pantallas, recetas, traducciones y servicios del cliente.
- `server/` y `api/` contienen la API, el acceso a datos y el adaptador de despliegue.
- `docs/development/` y `.ai/` contienen guías para trabajar en el proyecto.

Usa `npm run check` para comprobar los tipos, `npm test -- --runInBand` para
ejecutar las pruebas, `npm run validate` para revisar los idiomas y
`npm run server:build` para compilar la API. Las pruebas HTTP con PostgreSQL
aceptan `JULIS_TEST_DATABASE_URL`, que debe apuntar a una base local vacía
llamada `julis_cakes_test`.
