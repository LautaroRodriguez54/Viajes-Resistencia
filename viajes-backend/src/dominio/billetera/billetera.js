import { ErrorDeDominio } from '../errores.js';
import { validarCentavos } from './dinero.js';

export const TipoMovimientoBilletera = Object.freeze({
  CARGA: 'carga',
  CONSUMO: 'consumo',
  TRANSFERENCIA_ENVIADA: 'transferencia_enviada',
  TRANSFERENCIA_RECIBIDA: 'transferencia_recibida',
});

const SUMAN = [TipoMovimientoBilletera.CARGA, TipoMovimientoBilletera.TRANSFERENCIA_RECIBIDA];
const RESTAN = [TipoMovimientoBilletera.CONSUMO, TipoMovimientoBilletera.TRANSFERENCIA_ENVIADA];

// Los importes se guardan positivos; el tipo determina el signo. Lo usan el saldo y la proyección.
export function variacionDeSaldo({ tipo, importeCentavos }) {
  const importe = validarCentavos(importeCentavos);
  if (SUMAN.includes(tipo)) return importe;
  if (RESTAN.includes(tipo)) return -importe;
  throw new ErrorDeDominio('MOVIMIENTO_INVALIDO', 'Tipo de movimiento de billetera desconocido.');
}

// El saldo se deriva de movimientos confirmados; no es un campo mutable del dominio.
export function calcularSaldo(movimientos) {
  return movimientos.reduce((saldo, movimiento) => saldo + variacionDeSaldo(movimiento), 0);
}

// Regla del cobro, la misma para todos los adaptadores de la billetera:
// - nunca parcial: si el saldo no alcanza, no se debita nada;
// - importe 0 (viaje gratis): se da por cobrado sin consumo, porque un movimiento de 0 no tiene sentido
//   (y la base lo rechaza con CHECK importe_centavos > 0).
export function decidirCobro({ saldoCentavos, importeCentavos }) {
  const importe = validarCentavos(importeCentavos);
  if (importe === 0) return { cobrado: true, generaConsumo: false };
  if (saldoCentavos < importe) return { cobrado: false, generaConsumo: false };
  return { cobrado: true, generaConsumo: true };
}

