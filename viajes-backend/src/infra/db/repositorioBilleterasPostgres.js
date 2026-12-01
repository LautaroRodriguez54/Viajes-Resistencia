import crypto from 'node:crypto';
import { ErrorDeDominio } from '../../dominio/errores.js';
import { decidirCobro } from '../../dominio/billetera/billetera.js';
import { exigirMismaTransferencia, exigirSaldoParaTransferir } from '../../dominio/billetera/transferencia.js';

// Adaptador Postgres del puerto repositorioBilletera, sobre el pool de la base `billetera` (tema 12):
// ninguna consulta toca `usuarios` ni `viajes`, que viven en otra base.
// Cada operación que registra un movimiento deja su evento en `outbox_billetera` en la misma
// transacción; de ahí lo toma el proyector de saldos (tema 13).
export function crearRepositorioBilleterasPostgres(pool) {
  async function enTransaccion(trabajo) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const resultado = await trabajo(client);
      await client.query('COMMIT');
      return resultado;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function bloquearBilletera(client, pasajeroId) {
    const { rows } = await client.query('SELECT id FROM billeteras WHERE pasajero_id = $1 FOR UPDATE', [pasajeroId]);
    if (!rows[0]) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
    return rows[0].id;
  }

  // Se llama con la billetera ya bloqueada: nadie puede sumar ni restar hasta el COMMIT.
  async function sumarSaldo(client, billeteraId) {
    const { rows } = await client.query(
      `SELECT COALESCE(SUM(CASE WHEN tipo IN ('carga', 'transferencia_recibida') THEN importe_centavos ELSE -importe_centavos END), 0) AS centavos
       FROM movimientos_billetera WHERE billetera_id = $1`,
      [billeteraId],
    );
    return Number(rows[0].centavos);
  }

  async function registrarEvento(client, tipo, datos) {
    await client.query('INSERT INTO outbox_billetera (tipo, datos) VALUES ($1, $2::jsonb)', [tipo, JSON.stringify(datos)]);
  }

  return {
    async registrarCargaDesdeWebhook({ eventoExternoId, pasajeroId, importeCentavos }, cuerpoCrudo) {
      return enTransaccion(async (client) => {
        const payloadSha256 = crypto.createHash('sha256').update(cuerpoCrudo).digest('hex');
        const evento = await client.query(
          `INSERT INTO eventos_webhook_pago
             (proveedor_evento_id, payload, payload_sha256, firma_valida, estado, procesado_at)
           VALUES ($1, $2::jsonb, $3, TRUE, 'recibido', NULL)
           ON CONFLICT (proveedor_evento_id) DO NOTHING
           RETURNING id`,
          [eventoExternoId, cuerpoCrudo.toString('utf8'), payloadSha256],
        );

        if (evento.rowCount === 0) {
          const existente = await client.query(
            'SELECT estado FROM eventos_webhook_pago WHERE proveedor_evento_id = $1',
            [eventoExternoId],
          );
          return { procesado: false, duplicado: true, estado: existente.rows[0].estado };
        }

        const billeteraId = await bloquearBilletera(client, pasajeroId);
        await client.query(
          `INSERT INTO movimientos_billetera (billetera_id, tipo, importe_centavos, referencia_externa)
           VALUES ($1, 'carga', $2, $3)`,
          [billeteraId, importeCentavos, eventoExternoId],
        );
        await registrarEvento(client, 'MovimientoRegistrado', { pasajeroId, tipo: 'carga', importeCentavos });
        await client.query(
          `UPDATE eventos_webhook_pago
           SET estado = 'procesado', procesado_at = now()
           WHERE id = $1`,
          [evento.rows[0].id],
        );
        return { procesado: true, duplicado: false };
      });
    },

    // Saldo del modelo de escritura (suma de movimientos). La pantalla lee la proyección de la base
    // `lectura`; esto queda para verificar que la proyección coincide.
    async consultarSaldoPorPasajero(pasajeroId) {
      const { rows } = await pool.query(
        `SELECT b.id,
                COALESCE(SUM(CASE WHEN m.tipo IN ('carga', 'transferencia_recibida') THEN m.importe_centavos ELSE -m.importe_centavos END), 0) AS saldo_centavos
         FROM billeteras b
         LEFT JOIN movimientos_billetera m ON m.billetera_id = b.id
         WHERE b.pasajero_id = $1
         GROUP BY b.id`,
        [pasajeroId],
      );
      if (!rows[0]) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
      return { saldoCentavos: Number(rows[0].saldo_centavos) };
    },

    // Movimientos del pasajero, del más nuevo al más viejo (GET /billetera/me/movimientos). Se leen
    // de la base `billetera`, que es la fuente de verdad del dinero: sin proyección y sin atraso.
    async listarMovimientosPorPasajero(pasajeroId, { limite }) {
      const billetera = await pool.query('SELECT id FROM billeteras WHERE pasajero_id = $1', [pasajeroId]);
      if (!billetera.rows[0]) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
      const { rows } = await pool.query(
        `SELECT m.id, m.tipo, m.importe_centavos AS "importeCentavos", m.viaje_id AS "viajeId",
                CASE m.tipo WHEN 'transferencia_enviada' THEN t.destinatario_email
                            WHEN 'transferencia_recibida' THEN t.emisor_email END AS contraparte,
                m.created_at AS "creadoAt"
         FROM movimientos_billetera m
         LEFT JOIN transferencias t ON t.id = m.transferencia_id
         WHERE m.billetera_id = $1
         ORDER BY m.created_at DESC, m.id
         LIMIT $2`,
        [billetera.rows[0].id, limite],
      );
      return rows;
    },

    // Cobro con su propia transacción en la base `billetera`.
    // - FOR UPDATE sobre la billetera: dos cobros del mismo pasajero van de a uno y el segundo ve el
    //   consumo del primero (la carrera de la variante D se sigue resolviendo dentro de una sola base).
    // - Idempotente por viajeId (tema 3): si el viaje ya tiene su consumo, devuelve cobrado sin
    //   debitar otra vez. Es lo que hace seguro reintentar después de una caída.
    async cobrar({ pasajeroId, viajeId, importeCentavos }) {
      return enTransaccion(async (client) => {
        const billeteraId = await bloquearBilletera(client, pasajeroId);
        const previo = await client.query(
          "SELECT 1 FROM movimientos_billetera WHERE viaje_id = $1 AND tipo = 'consumo'",
          [viajeId],
        );
        if (previo.rowCount > 0) return { cobrado: true };

        const decision = decidirCobro({ saldoCentavos: await sumarSaldo(client, billeteraId), importeCentavos });
        if (decision.generaConsumo) {
          await client.query(
            "INSERT INTO movimientos_billetera (billetera_id, viaje_id, tipo, importe_centavos) VALUES ($1, $2, 'consumo', $3)",
            [billeteraId, viajeId, importeCentavos],
          );
          await registrarEvento(client, 'MovimientoRegistrado', { pasajeroId, tipo: 'consumo', importeCentavos, viajeId });
        }
        return { cobrado: decision.cobrado };
      });
    },

    // Transferencia entre pasajeros (ADR 012), en una sola transacción de esta base.
    // - Las dos billeteras se bloquean en orden de id: si A le transfiere a B y B a A a la vez, las
    //   dos transacciones piden los bloqueos en el mismo orden y no hay interbloqueo. El bloqueo es
    //   el mismo que toma `cobrar`: un cobro y una transferencia del mismo pasajero van de a uno.
    // - Idempotente por (billetera de origen, clave): si el COMMIT llegó pero la respuesta no, el
    //   reintento devuelve la transferencia ya hecha en vez de debitar otra vez.
    async transferir({ emisorId, emisorEmail, destinatarioId, destinatarioEmail, importeCentavos, clave }) {
      return enTransaccion(async (client) => {
        const { rows: bloqueadas } = await client.query(
          'SELECT id, pasajero_id FROM billeteras WHERE pasajero_id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
          [[emisorId, destinatarioId]],
        );
        const origenId = bloqueadas.find((b) => b.pasajero_id === emisorId)?.id;
        const destinoId = bloqueadas.find((b) => b.pasajero_id === destinatarioId)?.id;
        if (!origenId) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
        if (!destinoId) throw new ErrorDeDominio('DESTINATARIO_NO_ENCONTRADO', 'El destinatario no tiene billetera.');

        const { rows: previas } = await client.query(
          `SELECT id, importe_centavos AS "importeCentavos", destinatario_email AS "destinatarioEmail",
                  created_at AS "creadaAt", billetera_destino_id AS "billeteraDestinoId"
           FROM transferencias WHERE billetera_origen_id = $1 AND clave = $2`,
          [origenId, clave],
        );
        if (previas[0]) {
          const { billeteraDestinoId, ...transferencia } = previas[0];
          exigirMismaTransferencia(
            { billeteraDestinoId, importeCentavos: transferencia.importeCentavos },
            { billeteraDestinoId: destinoId, importeCentavos },
          );
          return transferencia;
        }

        exigirSaldoParaTransferir({ saldoCentavos: await sumarSaldo(client, origenId), importeCentavos });
        const { rows } = await client.query(
          `INSERT INTO transferencias
             (billetera_origen_id, billetera_destino_id, importe_centavos, emisor_email, destinatario_email, clave)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, importe_centavos AS "importeCentavos", destinatario_email AS "destinatarioEmail", created_at AS "creadaAt"`,
          [origenId, destinoId, importeCentavos, emisorEmail, destinatarioEmail, clave],
        );
        const transferencia = rows[0];
        await client.query(
          `INSERT INTO movimientos_billetera (billetera_id, transferencia_id, tipo, importe_centavos)
           VALUES ($1, $3, 'transferencia_enviada', $4), ($2, $3, 'transferencia_recibida', $4)`,
          [origenId, destinoId, transferencia.id, importeCentavos],
        );
        const datos = { importeCentavos, transferenciaId: transferencia.id };
        await registrarEvento(client, 'MovimientoRegistrado', { ...datos, pasajeroId: emisorId, tipo: 'transferencia_enviada' });
        await registrarEvento(client, 'MovimientoRegistrado', { ...datos, pasajeroId: destinatarioId, tipo: 'transferencia_recibida' });
        return transferencia;
      });
    },

    // Carga desde la web: la intención sólo anota cuánto quiere cargar el pasajero. No mueve plata.
    async crearIntencionCarga({ pasajeroId, importeCentavos }) {
      const billetera = await pool.query('SELECT 1 FROM billeteras WHERE pasajero_id = $1', [pasajeroId]);
      if (billetera.rowCount === 0) throw new ErrorDeDominio('BILLETERA_NO_ENCONTRADA', 'El pasajero no tiene billetera.');
      const { rows } = await pool.query(
        `INSERT INTO intenciones_carga (pasajero_id, importe_centavos) VALUES ($1, $2)
         RETURNING id, importe_centavos AS "importeCentavos", estado, created_at AS "creadaAt"`,
        [pasajeroId, importeCentavos],
      );
      return rows[0];
    },

    // Confirmar el pago: bloquea la intención (FOR UPDATE) para que dos "Pagar" a la vez vayan de a
    // uno. Si está pendiente, `acreditar` manda el webhook (que acredita en su propia transacción y
    // deduplica por eventoExternoId) y recién después se marca pagada. Si el proceso se cae entre
    // los dos pasos, la intención sigue pendiente y el próximo "Pagar" reenvía el mismo evento:
    // el webhook lo reconoce como duplicado y no acredita dos veces.
    async pagarIntencionCarga({ intencionId, pasajeroId }, acreditar) {
      return enTransaccion(async (client) => {
        const { rows } = await client.query(
          `SELECT id, pasajero_id AS "pasajeroId", importe_centavos AS "importeCentavos", estado
           FROM intenciones_carga WHERE id = $1 AND pasajero_id = $2 FOR UPDATE`,
          [intencionId, pasajeroId],
        );
        const intencion = rows[0];
        if (!intencion) throw new ErrorDeDominio('RECURSO_NO_ENCONTRADO', 'La carga no existe.');
        if (intencion.estado === 'pendiente') {
          await acreditar(intencion);
          await client.query("UPDATE intenciones_carga SET estado = 'pagada', pagada_at = now() WHERE id = $1", [intencionId]);
        }
        return { id: intencion.id, importeCentavos: intencion.importeCentavos, estado: 'pagada' };
      });
    },

    // Consumidor del evento UsuarioRegistrado (outbox de Viajes). Deduplicado por id de evento:
    // si el despachador lo entrega dos veces, la segunda no hace nada.
    async crearBilleteraPorEvento({ eventoId, pasajeroId }) {
      return enTransaccion(async (client) => {
        const nuevo = await client.query(
          "INSERT INTO eventos_consumidos (evento_id, tipo) VALUES ($1, 'UsuarioRegistrado') ON CONFLICT DO NOTHING RETURNING evento_id",
          [eventoId],
        );
        if (nuevo.rowCount === 0) return { creada: false, duplicado: true };
        const billetera = await client.query(
          'INSERT INTO billeteras (pasajero_id) VALUES ($1) ON CONFLICT (pasajero_id) DO NOTHING RETURNING id',
          [pasajeroId],
        );
        if (billetera.rowCount > 0) await registrarEvento(client, 'BilleteraCreada', { pasajeroId });
        return { creada: billetera.rowCount > 0, duplicado: false };
      });
    },
  };
}
