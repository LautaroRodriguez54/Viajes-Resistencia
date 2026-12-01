import test from 'node:test';
import assert from 'node:assert/strict';
import { crearRegistrarUsuario } from '../../src/aplicacion/autenticacion/registrarUsuario.js';
import { crearRepositorioUsuariosPostgres } from '../../src/infra/db/repositorioUsuariosPostgres.js';
import { urlsDePrueba, crearPoolsDePrueba, cerrarPools } from '../ayudas/basesDePrueba.js';

const hasheador = { hashear: async () => 'hash' };
const tokens = { crearTokenDeAcceso: () => 'token' };
const alta = (patente, email = `c-${crypto.randomUUID()}@test.local`) => ({
  email, password: 'ClaveLarga12345', rol: 'chofer', vehiculo: { patente, marca: 'Fiat', modelo: 'Cronos' },
});

test('registro: la patente se guarda en mayúsculas, sin espacios ni guiones', async () => {
  const guardados = [];
  const registrar = crearRegistrarUsuario({
    usuarios: { crear: async (u) => { guardados.push(u); return { id: '1', email: u.email, rol: u.rol }; } }, hasheador, tokens,
  });
  for (const patente of ['ab123cd', 'AB 123 CD', 'ab-123-cd']) await registrar(alta(patente));
  assert.deepEqual(guardados.map((u) => u.vehiculo.patente), ['AB123CD', 'AB123CD', 'AB123CD']);
  await assert.rejects(registrar(alta('A - 1')), { codigo: 'ENTRADA_INVALIDA' });
  await registrar({ email: 'p@test.local', password: 'ClaveLarga12345', rol: 'pasajero' });
  assert.equal(guardados.at(-1).vehiculo, undefined);
});

test('registro: el mismo auto escrito de otra forma se rechaza y no deja la cuenta creada', async (t) => {
  const urls = urlsDePrueba();
  if (!urls) {
    t.skip('Definir DATABASE_URL para ejecutar las pruebas de integración');
    return;
  }
  const pools = crearPoolsDePrueba(urls);
  try {
    const usuarios = crearRepositorioUsuariosPostgres(pools.viajes);
    const registrar = crearRegistrarUsuario({ usuarios, hasheador, tokens });
    const base = `T${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`.toUpperCase();
    await registrar(alta(base));
    for (const variante of [base, base.toLowerCase(), `${base.slice(0, 3)} ${base.slice(3)}`, `${base.slice(0, 3)}-${base.slice(3)}`]) {
      const datos = alta(variante);
      await assert.rejects(registrar(datos), { codigo: 'EMAIL_O_PATENTE_EXISTENTE' });
      assert.equal(await usuarios.buscarPorEmail(datos.email), null);
    }
  } finally {
    await cerrarPools(pools);
  }
});
