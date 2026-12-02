# Viajes Resistencia

Plataforma de viajes bajo demanda para Resistencia (Chaco): los pasajeros piden un viaje, los choferes cercanos lo aceptan y el cobro se hace con una billetera digital. El foco está en que el sistema sea correcto ante concurrencia: un viaje nunca queda asignado a dos choferes y un cobro nunca se hace dos veces ni a medias.

## Materia

Trabajo práctico final de **Programación IV**, Universidad Tecnológica Nacional, Facultad Regional Resistencia (UTN FRRe), 2026.

- **Grupo 4, variante D: billetera y pagos.**
- Docentes: Puljiz (enunciado del TP) y Fernández (temas de arquitectura y TP integrador).
- Integrantes: Escobar Lucas, Valussi Agustín, Rodríguez Lautaro.

El mismo proyecto cumple las consignas de los dos docentes. Además del enunciado base, implementa tres temas de arquitectura: **base de datos por servicio**, **CQRS** e **idempotencia y deduplicación**.

## Qué hace

- **Pasajero:** se registra, busca la dirección de origen y de destino en el mapa, pide el viaje y lo sigue: ve el auto del chofer moverse, el vehículo, la patente y los minutos. Lo puede cancelar y paga con su billetera, con comprobante. Ve su historial de viajes y los movimientos de la billetera.
- **Chofer:** se pone disponible, envía su ubicación, recibe la oferta con cuenta regresiva y la ruta en el mapa, la acepta o la rechaza, avanza el viaje, lo puede cancelar antes de que suba el pasajero y lo finaliza (ahí se cobra).
- **Operador:** ve los viajes activos, los cancela con motivo y reintenta el cobro de un pago pendiente.
- **Administrador:** ve el estado del sistema en vivo (viajes activos, choferes disponibles, lag del event loop y memoria), habilita a los choferes que esperan y cambia la tarifa (se crea una nueva y la anterior queda en el historial).

Todas las pantallas están conectadas al backend: ninguna usa datos de ejemplo.

Reglas que el sistema garantiza en la base de datos:

- Un viaje se asigna a un solo chofer, aunque varios acepten a la vez.
- Un chofer tiene como máximo un viaje activo.
- Un viaje se cobra una sola vez y nunca de forma parcial: si el saldo no alcanza, no se debita nada y queda como pago pendiente.
- Una carga de saldo repetida no se acredita dos veces.
- Un pasajero le puede transferir saldo a otro, hasta lo que tiene: se debita y acredita en la misma transacción y el saldo nunca queda negativo.
- El dinero se guarda siempre en centavos enteros.
- Repetir un pedido con la misma `Idempotency-Key` no repite la operación.

## Estructura del repositorio

| Carpeta | Contenido |
|---|---|
| [`viajes-backend/`](viajes-backend/) | API REST en Node.js 22 + Express 5, PostgreSQL 16 + PostGIS, SQL directo, JWT y Argon2id. Arquitectura hexagonal, con tres bases (`viajes`, `billetera`, `lectura`) en el mismo contenedor. |
| [`viajes-web/`](viajes-web/) | Interfaz web en React + Vite, conectada al backend y responsiva para el celular. Mapa de OpenStreetMap (Leaflet), búsqueda de direcciones (Photon) y ruta por calles (OSRM), sin claves. |
| [`e2e/`](e2e/) | Suite de 6 pruebas de punta a punta con Playwright sobre la web y el backend reales (autenticación, viaje y cobro tras carga, ofertas y cancelación; corre en CI en cada PR). |
| [`carga/`](carga/) | Scripts de k6 (`viajes.js` y rampa gradual `estres-viajes.js`) con corridas documentadas en [`RESULTADOS_PRUEBAS.md`](carga/RESULTADOS_PRUEBAS.md). La carga de 500 choferes del bloque 7 es `npm run carga:ubicaciones` en el backend. |
| [`observabilidad/`](observabilidad/) | Colector de logs HTTP filtrados (`capturar-logs.mjs` + Grafana Alloy hacia Loki en Grafana Cloud) y tablero importable (`dashboard-backend.json`). |

## Cómo correrlo

Guía para una **computadora nueva**, desde cero. No hace falta crear cuentas, claves ni configurar nada a mano. La primera vez lleva unos 15 minutos (casi todo es esperar descargas).

Resumen: se instalan tres programas, se descarga el repo, se arranca la **base de datos** (Docker), después el **backend** y por último la **web**.

### Paso 1. Instalar los programas (una sola vez)

| Programa | Descarga | Nota |
|---|---|---|
| **Node.js 22 LTS** | https://nodejs.org/en/download (elegir la versión **22**) | Incluye `npm`. Dejar las opciones por defecto. |
| **Docker Desktop** | https://www.docker.com/products/docker-desktop/ | En Windows usa WSL 2: si el instalador lo pide, aceptar y **reiniciar la PC**. |
| **Git** | https://git-scm.com/downloads | Opcional: sin Git se puede bajar el ZIP (paso 2). |

Después de instalar:

1. **Abrir Docker Desktop** y esperar a que abajo a la izquierda diga **"Engine running"**. Tiene que quedar abierto mientras se usa la aplicación.
2. Abrir una terminal **nueva**. En Windows: menú Inicio → escribir `cmd` → **Símbolo del sistema**. Todos los comandos de esta guía van ahí, **uno por línea** (en Windows PowerShell 5.1 no existe `&&`).
3. Comprobar que quedó todo instalado (cada comando tiene que mostrar un número de versión):

```
node -v
npm -v
docker version
```

### Paso 2. Descargar el proyecto

Con Git:

```
git clone https://github.com/LautaroRodriguez54/Viajes-Resistencia.git
cd Viajes-Resistencia
```

Sin Git: en la página del repo, botón verde **Code → Download ZIP**, descomprimirlo y entrar con `cd` a la carpeta que contiene `viajes-backend` y `viajes-web`.

### Paso 3. Preparar y arrancar el backend (terminal 1)

```
cd viajes-backend
copy .env.example .env
npm install
docker compose up -d --wait
npm run setup
npm run dev
```

En Mac o Linux, usar `cp .env.example .env` en lugar de `copy`.

| Comando | Qué hace |
|---|---|
| `copy .env.example .env` | Crea la configuración local. No hay que editarla. |
| `npm install` | Descarga las dependencias. |
| `docker compose up -d --wait` | Arranca PostgreSQL + PostGIS y **espera a que esté listo**. La primera vez descarga la imagen. Tiene que terminar en `Healthy`. |
| `npm run setup` | Crea las 3 bases con sus roles, aplica las migraciones y carga los usuarios de prueba. Tiene que terminar en `Parámetros de tarifa y usuarios de desarrollo cargados.` |
| `npm run dev` | Arranca el backend en http://localhost:3000. La terminal queda ocupada: **no cerrarla**. |

**Comprobar:** abrir http://localhost:3000/ready en el navegador. Tiene que mostrar `{"ok":true}` (las 3 bases y las migraciones están bien). `http://localhost:3000/health` comprueba sólo el proceso. Es normal que http://localhost:3000 a secas no muestre ninguna página: es sólo API, se prueba con `curl`, REST Client o Postman, o desde la web.

### Paso 4. Arrancar la web (terminal 2)

Abrir **otra** terminal, sin cerrar la primera, e ir a la carpeta `Viajes-Resistencia`. Si se clonó en la carpeta donde abre la terminal:

```
cd Viajes-Resistencia
cd viajes-web
npm install
npm run dev
```

La web no necesita `.env`. Esta terminal también queda abierta.

### Paso 5. Entrar a la aplicación

Abrir **http://localhost:5173** e ingresar con cualquiera de los [accesos de prueba](#accesos-de-prueba). Para ver un viaje completo, seguir el [recorrido de la demo](#recorrido-de-la-demo).

Con internet se ve el mapa real (OpenStreetMap, sin claves); si no carga, la web muestra un mapa dibujado.

### Correr los tests (opcional, terminal 3)

En **otra** terminal, dentro de `viajes-backend`. Los que no necesitan base:

```
npm test
```

Así, los de integración y concurrencia aparecen como `skipped`. Para correr **todos** (los datos de la aplicación no se tocan, usan bases `*_test` aparte), en el Símbolo del sistema:

```
npm run setup:test
set DATABASE_URL=postgres://viajes:viajes@localhost:5433/viajes_test
npm test
```

En PowerShell, la segunda línea es `$env:DATABASE_URL='postgres://viajes:viajes@localhost:5433/viajes_test'`; en Mac o Linux, `export DATABASE_URL=postgres://viajes:viajes@localhost:5433/viajes_test`. Al terminar, **cerrar esa terminal** para no usar la base de tests con la aplicación. Más detalle en el [README del backend](viajes-backend/README.md).

### Apagar y volver a arrancar

- **Apagar:** `Ctrl + C` en las terminales del backend y de la web, y `docker compose stop` en `viajes-backend`. Los datos se conservan.
- **Volver a arrancar** (ya no hace falta instalar ni correr `setup`): abrir Docker Desktop y después

  | Terminal 1 (`viajes-backend`) | Terminal 2 (`viajes-web`) |
  |---|---|
  | `docker compose up -d --wait` y luego `npm run dev` | `npm run dev` |

### Si algo falla

| Mensaje o síntoma | Solución |
|---|---|
| `failed to connect to the docker API` / `Cannot connect to the Docker daemon` | Docker Desktop está cerrado o todavía arrancando: abrirlo, esperar "Engine running" y repetir el comando. |
| `Connection terminated unexpectedly` o `ECONNREFUSED` en `npm run setup` | La base todavía no estaba lista: correr `docker compose up -d --wait` y repetir `npm run setup` (se puede repetir sin problema). |
| `Configuración inválida: ...` | Falta el archivo `.env`: repetir `copy .env.example .env` dentro de `viajes-backend`. |
| `npm.ps1 ... la ejecución de scripts está deshabilitada` | Se está usando PowerShell: usar el Símbolo del sistema (`cmd`), o escribir `npm.cmd` en lugar de `npm`. |
| `node` o `docker` "no se reconoce como un comando" | Cerrar la terminal y abrir una nueva; si sigue, reiniciar la PC. |
| `EADDRINUSE` o `Port 5173 is already in use` | Otro programa usa el puerto 3000 o 5173: cerrarlo (suele ser otra terminal con la aplicación ya abierta). |
| `port is already allocated` con el 5433 | Otro contenedor usa ese puerto: detenerlo desde Docker Desktop y repetir `docker compose up -d --wait`. |
| `EBADENGINE` al instalar | Es un aviso por tener otra versión de Node. Lo recomendado es la 22 LTS. |
| La web abre pero no deja ingresar | El backend no está corriendo: revisar la terminal 1 y http://localhost:3000/ready. |
| "Demasiados intentos" al ingresar | Es el límite de seguridad (10 ingresos cada 15 minutos): reiniciar el backend con `Ctrl + C` y `npm run dev`. |
| Empezar de cero con la base | En `viajes-backend`: `docker compose down -v` (**borra todos los datos**), `docker compose up -d --wait` y `npm run setup`. |

### Accesos de prueba

Los crea `npm run setup` (seed, **sólo para desarrollo**; no son secretos, son datos de demo):

| Rol | Email | Contraseña | Qué puede hacer |
|---|---|---|---|
| Pasajero | `pasajero@demo.local` | `PasajeroDemo123!` | Pedir viajes, billetera, historial. Arranca con saldo 0 |
| Segundo pasajero | `pasajero2@demo.local` | `PasajeroDemo123!` | Para mostrar las transferencias entre pasajeros |
| Tercer pasajero | `pasajero3@demo.local` | `PasajeroDemo123!` | Sin saldo: para mostrar el pago pendiente |
| Chofer | `chofer@demo.local` | `ChoferDemo123!` | Ya habilitado (Fiat Cronos, `DEMO001`): prender "Disponible", aceptar ofertas, avanzar y finalizar. Sale de la plaza |
| Chofer 2 | `chofer2@demo.local` | `ChoferDemo123!` | Habilitado (Toyota Etios, `AB123CD`). Sale de la UTN, a 0,8 km de la plaza |
| Chofer 3 | `chofer3@demo.local` | `ChoferDemo123!` | Habilitado (Volkswagen Gol, `AC456EF`). Sale de la Terminal, a 3,6 km |
| Chofer 4 | `chofer4@demo.local` | `ChoferDemo123!` | **Sin habilitar** (Renault Logan, `AD789GH`), para mostrar el alta del administrador. Sale del Domo, a 1,7 km |
| Chofer 5 | `chofer5@demo.local` | `ChoferDemo123!` | Habilitado (Chevrolet Onix, `AE012JK`). Sale junto al aeropuerto, a 6,9 km: fuera del radio de 5 km |
| Operador | `operador@demo.local` | `OperadorDemo123!` | Ver viajes activos, cancelar con motivo, reintentar cobros pendientes |
| Administrador | `admin@demo.local` | `AdminDemo123!` | Habilitar choferes, cambiar la tarifa, métricas del proceso |

- Saldo para el pasajero: desde la web, en Billetera → **"+ Cargar saldo"** (pasarela de pagos simulada), o por comando: `npm run cargar-saldo -- pasajero@demo.local 5000000` ($ 50.000; un viaje en la ciudad cuesta entre $ 3.000 y $ 8.000) (en `viajes-backend/`, con el servidor levantado). La billetera se crea unos milisegundos después de que arranca el servidor (evento `UsuarioRegistrado`).
- Se pueden registrar más pasajeros y choferes desde la web (`/registro`). Un chofer nuevo no recibe viajes hasta que el administrador lo habilita desde su pantalla.

### Recorrido de la demo

1. Abrir el pasajero y el chofer en **pestañas distintas** (la sesión es por pestaña).
2. **Chofer:** prender "Disponible".
3. **Pasajero:** elegir "Desde" y "Hasta" (se marca la ruta) y tocar "Pedir viaje".
4. **Chofer:** aparece la oferta con la cuenta regresiva de 30 s. Aceptar y avanzar: "Voy en camino" → "Pasajero a bordo: iniciar viaje" → "Finalizar y cobrar".
5. **Sin saldo** el viaje queda en `pago_pendiente` y no se cobra nada. Cargar saldo desde la billetera ("+ Cargar saldo") y tocar "Pagar ahora".
   Con saldo, **"Transferir a otro pasajero"** le pasa plata a `pasajero2@demo.local`.
6. **Operador** (`operador@demo.local`): ve los viajes activos, cancela con motivo o reintenta un cobro pendiente.
7. **Administrador** (`admin@demo.local`): habilita a un chofer recién registrado y cambia la tarifa; el próximo viaje que se pida ya usa la nueva.

El detalle de cada pantalla y sus endpoints está en el [README de la web](viajes-web/README.md).

### Comandos útiles (en `viajes-backend/`)

| Comando | Para qué |
|---|---|
| `npm run cargar-saldo -- <email> <centavos>` | Carga saldo por el webhook real, firmado con HMAC. Desde la web se hace con "+ Cargar saldo" (pasarela simulada). |
| `npm run demo:propiedad-datos` | Muestra que el módulo Viajes no puede leer la base de la billetera (`permission denied`, tema 12). |
| `npm run proyecciones:reconstruir` | Rearma las proyecciones de lectura (saldos e historial) desde los outbox (tema 13). |
| `npm run carga:ubicaciones -- --escenario=ubicaciones --duracion-s=30` | 500 choferes mandando ubicación cada 2 s mientras se piden viajes (bloque 7). Resultados en [mediciones](viajes-backend/docs/mediciones.md). |
| `npm run demo:reiniciar -- --confirmar` | Deja la base de desarrollo como recién instalada (sólo los 5 usuarios de demo y la tarifa), para mostrar la demo prolija. Después: reiniciar el servidor y `cargar-saldo`. Sólo local. |
| `npm run lint` | ESLint con reglas de seguridad. |
| `docker compose --profile docs up -d docs` | Swagger UI con el contrato en http://localhost:8080. |

## Dónde se defiende cada tema

| Tema | Dónde está | ADR |
|---|---|---|
| Asignación única ante aceptaciones simultáneas | `SELECT ... FOR UPDATE` + índices únicos; test de 50 aceptaciones a la vez | [004](viajes-backend/docs/adr/004-concurrencia-asignacion-y-cobro.md) |
| Cobro sin duplicados y nunca parcial (variante D) | Bloqueo de la billetera, suma de movimientos, `pago_pendiente`; test de dos cobros contra un saldo | [004](viajes-backend/docs/adr/004-concurrencia-asignacion-y-cobro.md), [008](viajes-backend/docs/adr/008-base-de-datos-por-servicio.md) |
| Transferencias entre pasajeros | Dos movimientos en una transacción, billeteras bloqueadas en orden fijo, clave única; test de transferencias cruzadas y contra un mismo saldo | [012](viajes-backend/docs/adr/012-transferencias-entre-pasajeros.md) |
| Base de datos por servicio (tema 12) | Billetera en su propia base, con su rol y sin consultas cruzadas | [008](viajes-backend/docs/adr/008-base-de-datos-por-servicio.md) |
| CQRS (tema 13) | Outbox + proyecciones en la base `lectura` (saldos e historial) | [009](viajes-backend/docs/adr/009-cqrs-proyecciones.md) |
| Idempotencia y deduplicación (tema 3) | `Idempotency-Key` en los 11 endpoints que crean, cobran o cambian la tarifa; webhook y eventos deduplicados | [010](viajes-backend/docs/adr/010-idempotencia-y-deduplicacion.md) |
| Tarea pesada: 500 choferes cada 2 s (bloque 7) | Ubicación sin `FOR UPDATE` e historial por lotes; simulador y 3 corridas de 30 s por escenario | [005](viajes-backend/docs/adr/005-tarea-pesada-ubicaciones.md), [mediciones](viajes-backend/docs/mediciones.md) |
| Cambio de tarifa sin carreras | Fila nueva activa con `LOCK TABLE ... IN EXCLUSIVE MODE`; test de 5 administradores a la vez | [modelo](viajes-backend/docs/modelo.md) |
| Web mínima, consulta periódica y mapas | Consulta cada 2 s en lugar de SSE; OpenStreetMap en lugar de Google | [011](viajes-backend/docs/adr/011-web-minima-y-choques-de-consignas.md) |

## Calidad

- **Tests** (`node --test`) en cinco niveles: dominio, aplicación (con adaptadores en memoria, sin base), integración (Postgres real), seguridad y concurrencia.
- **E2E y carga**: 6 casos en Playwright (`e2e/`) y rampa gradual en k6 (`carga/estres-viajes.js`).
- **CI** en GitHub Actions en cada PR, obligatoria: lint, tests con PostGIS y auditoría del backend, build y auditoría de la web, análisis estático con Semgrep y los 6 E2E con Playwright.
- **Observabilidad**: métricas de event loop y negocio en `GET /admin/metricas`, logs JSON con `requestId` y envío opcional a Grafana Cloud vía Alloy (`observabilidad/`).
- Errores con forma estable (`{ error: { codigo, requestId } }`), límites de tasa con `429` y cabeceras de seguridad.

## Documentación

- [README del backend](viajes-backend/README.md) y [README de la web](viajes-web/README.md)
- [Guía de implementación](viajes-backend/docs/guia-implementacion.md): recorrido archivo por archivo
- [Modelo de dominio](viajes-backend/docs/modelo.md)
- [Contrato HTTP (OpenAPI 3.1)](viajes-backend/docs/openapi.yaml): resumen en [`api.md`](viajes-backend/docs/api.md)
- [Colección de pedidos](viajes-backend/docs/requests.http): el recorrido completo de un viaje para REST Client
- [Decisiones de arquitectura (ADR 001 a 011)](viajes-backend/docs/adr/)
- [Mediciones](viajes-backend/docs/mediciones.md)
- [Diseño de la interfaz web](viajes-backend/docs/diseno-web/README.md)

## Forma de trabajo

Una rama por tarea y pull request a `main` con revisión de otro integrante y la CI en verde. Las ramas que dependen de otra se apilan, y antes de fusionar la de abajo se cambia la base de la de arriba a `main`.
