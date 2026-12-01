import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { crearRepositorioBilleteraEnMemoria } from '../../src/infra/memoria/repositorioBilleteraEnMemoria.js';
import { crearTransferirSaldo } from '../../src/aplicacion/billetera/transferirSaldo.js';
import { Rol } from '../../src/dominio/usuarios/roles.js';

// El caso de uso sin Postgres, con el adaptador en memoria de la billetera.
async function escenario() {
  const billeteras = crearRepositorioBilleteraEnMemoria();
  const usuarios = new Map();
  const deudores = new Set();
  async function nuevo(saldoCentavos = 0, rol = Rol.PASAJERO) {
    const usuario = { id: crypto.randomUUID(), email: `${crypto.randomUUID()}@example.com`, rol };
    usuarios.set(usuario.id, usuario);
    if (rol === Rol.PASAJERO) billeteras.crearBilletera(usuario.id);
    if (saldoCentavos) await billeteras.registrarCargaDesdeWebhook({ eventoExternoId: crypto.randomUUID(), pasajeroId: usuario.id, importeCentavos: saldoCentavos });
    return usuario;
  }
  const transferirSaldo = crearTransferirSaldo({
    usuarios: {
      buscarPorId: async (id) => usuarios.get(id) ?? null,
      buscarPorEmail: async (email) => [...usuarios.values()].find((u) => u.email === email) ?? null,
    },
    tieneDeuda: async (id) => deudores.has(id),
    billeteras,
  });
  const transferir = (de, a, importeCentavos, clave = crypto.randomUUID()) => (
    transferirSaldo({ pasajeroId: de.id, destinatarioEmail: a.email, importeCentavos, clave })
  );
  const saldo = async (u) => (await billeteras.consultarSaldoPorPasajero(u.id)).saldoCentavos;
  return { billeteras, deudores, nuevo, transferir, saldo };
}

const conCodigo = (codigo) => (error) => error.codigo === codigo;

test('transferirSaldo mueve la plata y conserva el total', async () => {
  const { billeteras, nuevo, transferir, saldo } = await escenario();
  const ana = await nuevo(5_000);
  const beto = await nuevo();
  await transferir(ana, beto, 2_000);
  assert.deepEqual([await saldo(ana), await saldo(beto)], [3_000, 2_000]);
  const [movimiento] = await billeteras.listarMovimientosPorPasajero(beto.id, { limite: 1 });
  assert.deepEqual([movimiento.tipo, movimiento.contraparte], ['transferencia_recibida', ana.email]);
});

test('transferirSaldo rechaza deuda, saldo insuficiente, destinatario inválido y a uno mismo', async () => {
  const { deudores, nuevo, transferir, saldo } = await escenario();
  const ana = await nuevo(5_000);
  const beto = await nuevo();
  const chofer = await nuevo(0, Rol.CHOFER);
  await assert.rejects(transferir(ana, beto, 5_001), conCodigo('SALDO_INSUFICIENTE'));
  await assert.rejects(transferir(ana, chofer, 1_000), conCodigo('DESTINATARIO_NO_ENCONTRADO'));
  await assert.rejects(transferir(ana, { email: 'nadie@example.com' }, 1_000), conCodigo('DESTINATARIO_NO_ENCONTRADO'));
  await assert.rejects(transferir(ana, ana, 1_000), conCodigo('TRANSFERENCIA_A_SI_MISMO'));
  await assert.rejects(transferir(ana, beto, 99), conCodigo('ENTRADA_INVALIDA'));
  await assert.rejects(transferir(ana, beto, 10_000_001), conCodigo('ENTRADA_INVALIDA'));
  deudores.add(ana.id);
  await assert.rejects(transferir(ana, beto, 1_000), conCodigo('DEUDA_PENDIENTE'));
  assert.deepEqual([await saldo(ana), await saldo(beto)], [5_000, 0]);
});

test('transferirSaldo es idempotente por clave', async () => {
  const { nuevo, transferir, saldo } = await escenario();
  const ana = await nuevo(5_000);
  const beto = await nuevo();
  const clave = crypto.randomUUID();
  const primera = await transferir(ana, beto, 2_000, clave);
  assert.equal((await transferir(ana, beto, 2_000, clave)).id, primera.id);
  await assert.rejects(transferir(ana, beto, 2_001, clave), conCodigo('CLAVE_IDEMPOTENCIA_REUTILIZADA'));
  assert.deepEqual([await saldo(ana), await saldo(beto)], [3_000, 2_000]);
});

test('transferirSaldo concurrente: cruzadas y contra el mismo saldo', async () => {
  const { nuevo, transferir, saldo } = await escenario();
  const ana = await nuevo(3_000);
  const beto = await nuevo(3_000);
  await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? transferir(ana, beto, 500) : transferir(beto, ana, 500))));
  assert.deepEqual([await saldo(ana), await saldo(beto)], [3_000, 3_000]);

  const caro = await nuevo();
  const resultados = await Promise.allSettled(Array.from({ length: 5 }, () => transferir(ana, caro, 2_000)));
  assert.equal(resultados.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(await saldo(ana), 1_000);
});
