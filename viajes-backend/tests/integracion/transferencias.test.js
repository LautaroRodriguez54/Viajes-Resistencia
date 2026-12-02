import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { urlsDePrueba, crearPoolsDePrueba, cerrarPools } from '../ayudas/basesDePrueba.js';
import { crearRepositorioBilleterasPostgres } from '../../src/infra/db/repositorioBilleterasPostgres.js';
import { crearRepositorioIdempotenciaPostgres } from '../../src/infra/db/repositorioIdempotenciaPostgres.js';
import { crearRepositorioUsuariosPostgres } from '../../src/infra/db/repositorioUsuariosPostgres.js';
import { crearRepositorioViajesPostgres } from '../../src/infra/db/repositorioViajesPostgres.js';
import { crearProyectorSaldosPostgres } from '../../src/infra/db/proyectorSaldosPostgres.js';
import { crearTransferirSaldo } from '../../src/aplicacion/billetera/transferirSaldo.js';
import { crearServicioJwt } from '../../src/infra/autenticacion/tokensJwt.js';
import { crearApp } from '../../src/infra/http/app.js';
import { Rol } from '../../src/dominio/usuarios/roles.js';

// Transferencia de saldo entre pasajeros (ADR 012), con la app real sobre Postgres.

const loggerMudo = { info() {}, warn() {}, error() {} };

async function conApp(t, ejecutar, { maximoTransferencias = 1000 } = {}) {
  const urls = urlsDePrueba();
  if (!urls) {
    t.skip('Definir DATABASE_URL para ejecutar las pruebas de integración');
    return;
  }
  const pools = crearPoolsDePrueba(urls);
  try {
    const billeteras = crearRepositorioBilleterasPostgres(pools.billetera);
    const viajes = crearRepositorioViajesPostgres(pools.viajes);
    const config = {
      CORS_ORIGINS: ['http://localhost:5173'],
      JWT_SECRET: 'un-secreto-de-prueba-muy-largo-de-al-menos-32-chars',
      JWT_ACCESS_TOKEN_TTL: '15m',
      RATE_LIMIT_TRANSFERENCIA_VENTANA_MS: 60_000,
      RATE_LIMIT_TRANSFERENCIA_MAX: maximoTransferencias,
      IDEMPOTENCIA_TTL_SEGUNDOS: 86_400,
    };
    const tokens = crearServicioJwt(config);
    const noUsado = async () => { throw new Error('no usado en este test'); };
    const app = crearApp({
      config,
      logger: loggerMudo,
      verificarDisponibilidad: async () => true,
      autenticacion: { registrarUsuario: noUsado, iniciarSesion: noUsado, buscarUsuarioPorId: noUsado, tokens },
      billetera: {
        procesarCargaWebhook: noUsado,
        consultarSaldoPorPasajero: billeteras.consultarSaldoPorPasajero,
        listarMovimientosPorPasajero: billeteras.listarMovimientosPorPasajero,
        transferirSaldo: crearTransferirSaldo({
          usuarios: crearRepositorioUsuariosPostgres(pools.viajes), tieneDeuda: viajes.tieneDeuda, billeteras,
        }),
        tokens,
      },
      viajes: { tokens },
      ofertas: { tokens },
      choferes: { tokens },
      administracion: { tokens },
      operador: { tokens },
      idempotencia: crearRepositorioIdempotenciaPostgres(pools.viajes),
    });
    const servidor = await new Promise((resolver) => {
      const instancia = app.listen(0, '127.0.0.1', () => resolver(instancia));
    });
    const base = `http://127.0.0.1:${servidor.address().port}`;

    async function nuevoPasajero(saldoCentavos = 0, rol = Rol.PASAJERO) {
      const id = crypto.randomUUID();
      const email = `${rol}-${id}@example.com`;
      await pools.viajes.query('INSERT INTO usuarios (id, email, password_hash, rol) VALUES ($1, $2, $3, $4)', [id, email, 'hash-de-prueba', rol]);
      if (rol === Rol.PASAJERO) {
        await billeteras.crearBilleteraPorEvento({ eventoId: crypto.randomUUID(), pasajeroId: id });
        if (saldoCentavos > 0) {
          const evento = `prueba-${crypto.randomUUID()}`;
          await billeteras.registrarCargaDesdeWebhook(
            { eventoExternoId: evento, pasajeroId: id, importeCentavos: saldoCentavos }, Buffer.from(JSON.stringify({ evento })),
          );
        }
      }
      return { id, email, token: tokens.crearTokenDeAcceso({ usuarioId: id, rol }) };
    }
    async function pedir(token, cuerpo, { clave = crypto.randomUUID() } = {}) {
      const r = await fetch(`${base}/billetera/me/transferencias`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': clave, ...(token && { authorization: `Bearer ${token}` }) },
        body: JSON.stringify(cuerpo),
      });
      return { status: r.status, repetida: r.headers.get('idempotency-replayed'), cuerpo: await r.json() };
    }
    const transferir = (de, a, importeCentavos, opciones) => pedir(de.token, { destinatarioEmail: a.email, importeCentavos }, opciones);
    const saldo = async (p) => (await billeteras.consultarSaldoPorPasajero(p.id)).saldoCentavos;

    try {
      await ejecutar({ pools, billeteras, nuevoPasajero, pedir, transferir, saldo });
    } finally {
      await new Promise((r) => servidor.close(r));
    }
  } finally {
    await cerrarPools(pools);
  }
}

test('transferencia: debita a uno, acredita al otro y deja la contraparte en los movimientos', async (t) => {
  await conApp(t, async ({ billeteras, nuevoPasajero, pedir, saldo }) => {
    const ana = await nuevoPasajero(500_000);
    const beto = await nuevoPasajero();

    const r = await pedir(ana.token, { destinatarioEmail: ` ${beto.email.toUpperCase()} `, importeCentavos: 120_050 });
    assert.equal(r.status, 201);
    assert.equal(r.cuerpo.transferencia.importeCentavos, 120_050);
    assert.equal(r.cuerpo.transferencia.destinatarioEmail, beto.email);
    assert.equal(await saldo(ana), 379_950);
    assert.equal(await saldo(beto), 120_050);

    const [enviada] = await billeteras.listarMovimientosPorPasajero(ana.id, { limite: 1 });
    const [recibida] = await billeteras.listarMovimientosPorPasajero(beto.id, { limite: 1 });
    assert.deepEqual([enviada.tipo, enviada.contraparte], ['transferencia_enviada', beto.email]);
    assert.deepEqual([recibida.tipo, recibida.contraparte], ['transferencia_recibida', ana.email]);
  });
});

test('transferencia: se puede pasar todo el saldo pero ni un centavo más', async (t) => {
  await conApp(t, async ({ nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(10_000);
    const beto = await nuevoPasajero();

    const excedida = await transferir(ana, beto, 10_001);
    assert.equal(excedida.status, 409);
    assert.equal(excedida.cuerpo.error.codigo, 'SALDO_INSUFICIENTE');
    assert.equal(await saldo(ana), 10_000);

    assert.equal((await transferir(ana, beto, 10_000)).status, 201);
    assert.equal(await saldo(ana), 0);
    assert.equal((await transferir(ana, beto, 100)).cuerpo.error.codigo, 'SALDO_INSUFICIENTE');
    // Lo recibido se puede volver a transferir.
    assert.equal((await transferir(beto, ana, 10_000)).status, 201);
    assert.equal(await saldo(ana), 10_000);
  });
});

test('carrera: diez transferencias a la vez contra un saldo que alcanza para tres', async (t) => {
  await conApp(t, async ({ nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(3_000);
    const destinatarios = [await nuevoPasajero(), await nuevoPasajero()];

    const respuestas = await Promise.all(Array.from({ length: 10 }, (_, i) => transferir(ana, destinatarios.at(i % 2), 1_000)));
    assert.equal(respuestas.filter((r) => r.status === 201).length, 3);
    assert.equal(respuestas.filter((r) => r.cuerpo.error?.codigo === 'SALDO_INSUFICIENTE').length, 7);
    assert.equal(await saldo(ana), 0);
    assert.equal(await saldo(destinatarios[0]) + await saldo(destinatarios[1]), 3_000);
  });
});

test('carrera: transferencias cruzadas entre los mismos dos pasajeros no se interbloquean', async (t) => {
  await conApp(t, async ({ nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(100_000);
    const beto = await nuevoPasajero(100_000);

    const respuestas = await Promise.all(Array.from({ length: 20 }, (_, i) => (
      i % 2 === 0 ? transferir(ana, beto, 1_000) : transferir(beto, ana, 1_000)
    )));
    assert.ok(respuestas.every((r) => r.status === 201), JSON.stringify(respuestas.map((r) => r.status)));
    assert.equal(await saldo(ana), 100_000);
    assert.equal(await saldo(beto), 100_000);
  });
});

test('carrera: un cobro de viaje y una transferencia no gastan el mismo saldo', async (t) => {
  await conApp(t, async ({ billeteras, nuevoPasajero, transferir, saldo }) => {
    for (let i = 0; i < 5; i += 1) {
      const ana = await nuevoPasajero(5_000);
      const beto = await nuevoPasajero();
      const [cobro, transferencia] = await Promise.all([
        billeteras.cobrar({ pasajeroId: ana.id, viajeId: crypto.randomUUID(), importeCentavos: 5_000 }),
        transferir(ana, beto, 5_000),
      ]);
      assert.notEqual(cobro.cobrado, transferencia.status === 201, 'gana exactamente uno');
      assert.equal(await saldo(ana), 0);
    }
  });
});

test('idempotencia: repetir la clave no transfiere dos veces, ni por HTTP ni si sólo queda la base billetera', async (t) => {
  await conApp(t, async ({ pools, nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(10_000);
    const beto = await nuevoPasajero();
    const clave = crypto.randomUUID();

    const primera = await transferir(ana, beto, 2_000, { clave });
    const repetida = await transferir(ana, beto, 2_000, { clave });
    assert.equal(repetida.repetida, 'true');
    assert.deepEqual(repetida.cuerpo, primera.cuerpo);
    assert.equal((await transferir(ana, beto, 2_001, { clave })).cuerpo.error.codigo, 'CLAVE_IDEMPOTENCIA_REUTILIZADA');

    // Simula que la respuesta no quedó guardada (5xx después del COMMIT): la clave HTTP se liberó.
    await pools.viajes.query('DELETE FROM claves_idempotencia WHERE actor_id = $1', [ana.id]);
    const reintento = await transferir(ana, beto, 2_000, { clave });
    assert.equal(reintento.status, 201);
    assert.equal(reintento.repetida, null);
    assert.equal(reintento.cuerpo.transferencia.id, primera.cuerpo.transferencia.id);

    await pools.viajes.query('DELETE FROM claves_idempotencia WHERE actor_id = $1', [ana.id]);
    assert.equal((await transferir(ana, beto, 2_001, { clave })).status, 422);
    assert.equal(await saldo(ana), 8_000);
    assert.equal(await saldo(beto), 2_000);
  });
});

test('transferencia: con un viaje sin pagar se rechaza; con uno en curso se permite', async (t) => {
  await conApp(t, async ({ pools, nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(10_000);
    const beto = await nuevoPasajero();
    const { rows } = await pools.viajes.query(
      `INSERT INTO viajes (pasajero_id, origen, destino, estado, estimacion_centavos)
       VALUES ($1, ST_SetSRID(ST_MakePoint(-58.98, -27.45), 4326)::geography, ST_SetSRID(ST_MakePoint(-58.99, -27.46), 4326)::geography, 'solicitado', 50000)
       RETURNING id`,
      [ana.id],
    );
    assert.equal((await transferir(ana, beto, 1_000)).status, 201);

    await pools.viajes.query("UPDATE viajes SET estado = 'pago_pendiente', tarifa_final_centavos = 50000 WHERE id = $1", [rows[0].id]);
    const conDeuda = await transferir(ana, beto, 1_000);
    assert.equal(conDeuda.status, 409);
    assert.equal(conDeuda.cuerpo.error.codigo, 'DEUDA_PENDIENTE');
    assert.equal(await saldo(ana), 9_000);
  });
});

test('transferencia: destinatario inválido, a uno mismo, roles, importes y campos de más', async (t) => {
  await conApp(t, async ({ nuevoPasajero, pedir, transferir, saldo }) => {
    const ana = await nuevoPasajero(50_000_000);
    const beto = await nuevoPasajero();
    const chofer = await nuevoPasajero(0, Rol.CHOFER);

    const inexistente = await pedir(ana.token, { destinatarioEmail: `nadie-${crypto.randomUUID()}@example.com`, importeCentavos: 1_000 });
    const aChofer = await transferir(ana, chofer, 1_000);
    for (const r of [inexistente, aChofer]) {
      assert.equal(r.status, 404);
      assert.equal(r.cuerpo.error.codigo, 'DESTINATARIO_NO_ENCONTRADO');
    }
    const propia = await transferir(ana, ana, 1_000);
    assert.equal(propia.status, 422);
    assert.equal(propia.cuerpo.error.codigo, 'TRANSFERENCIA_A_SI_MISMO');

    for (const importeCentavos of [0, -1, 99, 10.5, 10_000_001, '1000', null]) {
      assert.equal((await transferir(ana, beto, importeCentavos)).status, 400, `importe ${importeCentavos}`);
    }
    // El emisor sale del token: mandarlo en el cuerpo es un campo de más.
    assert.equal((await pedir(beto.token, { destinatarioEmail: beto.email, importeCentavos: 1_000, pasajeroId: ana.id })).status, 400);
    assert.equal((await transferir(chofer, ana, 1_000)).status, 403);
    assert.equal((await pedir(null, { destinatarioEmail: beto.email, importeCentavos: 1_000 })).status, 401);

    assert.equal((await transferir(ana, beto, 10_000_000)).status, 201);
    assert.equal(await saldo(ana), 40_000_000);
  });
});

test('transferencia: tiene límite de tasa por pasajero', async (t) => {
  await conApp(t, async ({ nuevoPasajero, transferir }) => {
    const ana = await nuevoPasajero(10_000);
    const beto = await nuevoPasajero(10_000);
    assert.equal((await transferir(ana, beto, 100)).status, 201);
    assert.equal((await transferir(ana, beto, 100)).status, 201);
    assert.equal((await transferir(ana, beto, 100)).status, 429);
    assert.equal((await transferir(beto, ana, 100)).status, 201, 'el límite es de cada pasajero');
  }, { maximoTransferencias: 2 });
});

test('proyección: los eventos de la transferencia dejan los dos saldos al día', async (t) => {
  await conApp(t, async ({ pools, nuevoPasajero, transferir, saldo }) => {
    const ana = await nuevoPasajero(10_000);
    const beto = await nuevoPasajero();
    assert.equal((await transferir(ana, beto, 4_000)).status, 201);

    const { rows: eventos } = await pools.billetera.query(
      "SELECT id, tipo, datos FROM outbox_billetera WHERE datos->>'pasajeroId' = ANY($1)", [[ana.id, beto.id]],
    );
    const proyector = crearProyectorSaldosPostgres(pools.lectura);
    // En desorden y repetidos: el resultado tiene que ser el mismo.
    for (const evento of [...eventos.toReversed(), ...eventos]) await proyector.aplicar(evento);
    for (const p of [ana, beto]) {
      assert.equal((await proyector.consultarSaldoPorPasajero(p.id)).saldoCentavos, await saldo(p));
    }
  });
});
