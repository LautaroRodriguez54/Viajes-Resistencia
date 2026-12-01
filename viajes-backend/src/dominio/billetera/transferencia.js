import { ErrorDeDominio } from '../errores.js';
import { validarCentavos } from './dinero.js';

// Límites de una transferencia entre pasajeros: de $ 1 a $ 100.000.
export const TRANSFERENCIA_MINIMA_CENTAVOS = 100;
export const TRANSFERENCIA_MAXIMA_CENTAVOS = 10_000_000;

export function validarImporteTransferencia(importeCentavos) {
  validarCentavos(importeCentavos);
  if (importeCentavos < TRANSFERENCIA_MINIMA_CENTAVOS || importeCentavos > TRANSFERENCIA_MAXIMA_CENTAVOS) {
    throw new ErrorDeDominio('ENTRADA_INVALIDA', 'La transferencia tiene que ser de $ 1 a $ 100.000.');
  }
  return importeCentavos;
}

// Nunca parcial ni en descubierto: el saldo tiene que cubrir todo el importe.
export function exigirSaldoParaTransferir({ saldoCentavos, importeCentavos }) {
  if (saldoCentavos < importeCentavos) {
    throw new ErrorDeDominio('SALDO_INSUFICIENTE', 'El saldo no alcanza para la transferencia.');
  }
}

// La misma clave sólo puede repetir la misma transferencia.
export function exigirMismaTransferencia(previa, { billeteraDestinoId, importeCentavos }) {
  if (previa.billeteraDestinoId !== billeteraDestinoId || previa.importeCentavos !== importeCentavos) {
    throw new ErrorDeDominio('CLAVE_IDEMPOTENCIA_REUTILIZADA', 'La Idempotency-Key ya se usó con otra transferencia.');
  }
}
