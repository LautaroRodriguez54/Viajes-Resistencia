// Puerto de la billetera. Lo implementan repositorioBilleterasPostgres (base `billetera`) y
// repositorioBilleteraEnMemoria. Cada operación abre y cierra su propia transacción.
//
// - registrarCargaDesdeWebhook({ eventoExternoId, pasajeroId, importeCentavos }, cuerpoCrudo)
//     → { procesado, duplicado }. Un evento repetido no acredita dos veces.
// - consultarSaldoPorPasajero(pasajeroId) → { saldoCentavos }, sumando los movimientos.
//     Lanza BILLETERA_NO_ENCONTRADA. La pantalla lee la proyección (base `lectura`), no esto.
// - listarMovimientosPorPasajero(pasajeroId, { limite }) → [{ id, tipo, importeCentavos, viajeId, contraparte, creadoAt }],
//     (contraparte: email del otro pasajero en las transferencias; null en el resto) del más nuevo al más viejo. Lanza BILLETERA_NO_ENCONTRADA.
// - cobrar({ pasajeroId, viajeId, importeCentavos }) → { cobrado }.
//     Bloquea la billetera del pasajero, así dos cobros del mismo pasajero van de a uno. Aplica
//     decidirCobro (nunca parcial; importe 0 sin consumo). Idempotente por viajeId: si el viaje ya
//     tiene su consumo, devuelve cobrado sin debitar otra vez. Lanza BILLETERA_NO_ENCONTRADA.
// - transferir({ emisorId, emisorEmail, destinatarioId, destinatarioEmail, importeCentavos, clave })
//     → { id, importeCentavos, destinatarioEmail, creadaAt }. Debita y acredita en la misma
//     transacción, con las dos billeteras bloqueadas siempre en el mismo orden (sin interbloqueo).
//     Idempotente por (emisor, clave). Lanza SALDO_INSUFICIENTE, BILLETERA_NO_ENCONTRADA (emisor),
//     DESTINATARIO_NO_ENCONTRADO (sin billetera) o CLAVE_IDEMPOTENCIA_REUTILIZADA.
// - crearBilleteraPorEvento({ eventoId, pasajeroId }) → { creada, duplicado }: consumidor del
//     evento UsuarioRegistrado, deduplicado por eventoId.
export const repositorioBilletera = Object.freeze({
  registrarCargaDesdeWebhook: 'registrarCargaDesdeWebhook',
  consultarSaldoPorPasajero: 'consultarSaldoPorPasajero',
  listarMovimientosPorPasajero: 'listarMovimientosPorPasajero',
  cobrar: 'cobrar',
  transferir: 'transferir',
  crearBilleteraPorEvento: 'crearBilleteraPorEvento',
});
