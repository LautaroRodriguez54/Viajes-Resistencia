import crypto from 'node:crypto';
import { ErrorDeDominio } from '../../dominio/errores.js';
import { calcularSaldo, decidirCobro, TipoMovimientoBilletera } from '../../dominio/billetera/billetera.js';
import { exigirMismaTransferencia, exigirSaldoParaTransferir } from '../../dominio/billetera/transferencia.js';
import { crearCandados } from './candados.js';

// Mismo contrato que repositorioBilleterasPostgres (puerto repositorioBilletera), sin base.
// - El saldo se deriva de los movimientos, igual que en Postgres: no hay campo "saldo".
// - El candado por pasajero hace el papel del FOR UPDATE sobre billeteras.
// - Cada operación es su propia "transacción": toma el candado, decide, escribe y lo suelta.
// - `eventos` hace de outbox_billetera (lo usan los tests de la proyección).
export function crearRepositorioBilleteraEnMemoria() {
  const billeteras = new Map(); // pasajeroId → { id, movimientos: [{ tipo, importeCentavos, viajeId, referenciaExterna }] }
  const eventosWebhook = new Set();
  const eventosConsumidos = new Set();
  const transferencias = new Map(); // `billeteraOrigenId:clave` → { transferencia, billeteraDestinoId }
  const eventos = [];
  const tomarCandado = crearCandados();

  function buscar(pasajeroId) {
    const billetera = billeteras.get(pasajeroId);
    if (!billetera) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
    return billetera;
  }

  async function conCandado(pasajeroId, trabajo) {
    const soltar = await tomarCandado(`billetera:${pasajeroId}`);
    try {
      return trabajo();
    } finally {
      soltar();
    }
  }

  function crear(pasajeroId) {
    if (billeteras.has(pasajeroId)) return false;
    billeteras.set(pasajeroId, { id: crypto.randomUUID(), movimientos: [] });
    eventos.push({ id: crypto.randomUUID(), tipo: 'BilleteraCreada', datos: { pasajeroId } });
    return true;
  }

  return {
    billeteras,
    eventos,
    // En Postgres la crea el evento UsuarioRegistrado; los tests la crean directo.
    crearBilletera(pasajeroId) {
      crear(pasajeroId);
      return billeteras.get(pasajeroId).id;
    },

    async registrarCargaDesdeWebhook({ eventoExternoId, pasajeroId, importeCentavos }) {
      return conCandado(pasajeroId, () => {
        if (eventosWebhook.has(eventoExternoId)) return { procesado: false, duplicado: true, estado: 'procesado' };
        buscar(pasajeroId).movimientos.push({ id: crypto.randomUUID(), tipo: TipoMovimientoBilletera.CARGA, importeCentavos, referenciaExterna: eventoExternoId, creadoAt: new Date() });
        eventosWebhook.add(eventoExternoId);
        eventos.push({ id: crypto.randomUUID(), tipo: 'MovimientoRegistrado', datos: { pasajeroId, tipo: 'carga', importeCentavos } });
        return { procesado: true, duplicado: false };
      });
    },

    async consultarSaldoPorPasajero(pasajeroId) {
      return { saldoCentavos: calcularSaldo(buscar(pasajeroId).movimientos) };
    },

    async listarMovimientosPorPasajero(pasajeroId, { limite }) {
      return buscar(pasajeroId).movimientos.slice().reverse().slice(0, limite)
        .map(({ id, tipo, importeCentavos, viajeId, contraparte, creadoAt }) => ({ id, tipo, importeCentavos, viajeId: viajeId ?? null, contraparte: contraparte ?? null, creadoAt }));
    },

    async cobrar({ pasajeroId, viajeId, importeCentavos }) {
      return conCandado(pasajeroId, () => {
        const billetera = buscar(pasajeroId);
        // Idempotente por viajeId, como ux_un_consumo_por_viaje + la consulta previa en Postgres.
        if (billetera.movimientos.some((m) => m.tipo === TipoMovimientoBilletera.CONSUMO && m.viajeId === viajeId)) {
          return { cobrado: true };
        }
        const decision = decidirCobro({ saldoCentavos: calcularSaldo(billetera.movimientos), importeCentavos });
        if (decision.generaConsumo) {
          billetera.movimientos.push({ id: crypto.randomUUID(), tipo: TipoMovimientoBilletera.CONSUMO, importeCentavos, viajeId, creadoAt: new Date() });
          eventos.push({ id: crypto.randomUUID(), tipo: 'MovimientoRegistrado', datos: { pasajeroId, tipo: 'consumo', importeCentavos, viajeId } });
        }
        return { cobrado: decision.cobrado };
      });
    },

    async transferir({ emisorId, emisorEmail, destinatarioId, destinatarioEmail, importeCentavos, clave }) {
      // Los dos candados en orden fijo, como el ORDER BY id ... FOR UPDATE de Postgres.
      const [primero, segundo] = [emisorId, destinatarioId].sort();
      const soltarPrimero = await tomarCandado(`billetera:${primero}`);
      const soltarSegundo = await tomarCandado(`billetera:${segundo}`);
      try {
        const origen = buscar(emisorId);
        const destino = billeteras.get(destinatarioId);
        if (!destino) throw new ErrorDeDominio('DESTINATARIO_NO_ENCONTRADO', 'El destinatario no tiene billetera.');
        const previa = transferencias.get(`${origen.id}:${clave}`);
        if (previa) {
          exigirMismaTransferencia(
            { billeteraDestinoId: previa.billeteraDestinoId, importeCentavos: previa.transferencia.importeCentavos },
            { billeteraDestinoId: destino.id, importeCentavos },
          );
          return previa.transferencia;
        }
        exigirSaldoParaTransferir({ saldoCentavos: calcularSaldo(origen.movimientos), importeCentavos });
        const creadoAt = new Date();
        const transferencia = { id: crypto.randomUUID(), importeCentavos, destinatarioEmail, creadaAt: creadoAt };
        const lados = [
          [emisorId, origen, TipoMovimientoBilletera.TRANSFERENCIA_ENVIADA, destinatarioEmail],
          [destinatarioId, destino, TipoMovimientoBilletera.TRANSFERENCIA_RECIBIDA, emisorEmail],
        ];
        for (const [pasajeroId, billetera, tipo, contraparte] of lados) {
          billetera.movimientos.push({ id: crypto.randomUUID(), tipo, importeCentavos, contraparte, creadoAt });
          eventos.push({ id: crypto.randomUUID(), tipo: 'MovimientoRegistrado', datos: { pasajeroId, tipo, importeCentavos, transferenciaId: transferencia.id } });
        }
        transferencias.set(`${origen.id}:${clave}`, { transferencia, billeteraDestinoId: destino.id });
        return transferencia;
      } finally {
        soltarSegundo();
        soltarPrimero();
      }
    },

    async crearBilleteraPorEvento({ eventoId, pasajeroId }) {
      if (eventosConsumidos.has(eventoId)) return { creada: false, duplicado: true };
      eventosConsumidos.add(eventoId);
      return { creada: crear(pasajeroId), duplicado: false };
    },
  };
}
