import { ErrorDeDominio } from '../../dominio/errores.js';
import { Rol } from '../../dominio/usuarios/roles.js';
import { validarImporteTransferencia } from '../../dominio/billetera/transferencia.js';

// Transferencia de saldo entre pasajeros (ADR 012). El email se traduce a un id en la base de
// viajes; la plata se mueve en una sola transacción de la base `billetera`, que es la que decide
// si el saldo alcanza.
// - Si el email no existe o no es de un pasajero, el error es el mismo: no se revela cuál de los dos.
// - Con un viaje en `pago_pendiente` no se puede transferir: primero se paga la deuda. La consulta
//   va en otra base, así que no es atómica con el débito: si la deuda nace justo en el medio, el
//   viaje queda en `pago_pendiente` como cualquier otro, y el saldo nunca queda negativo.
export function crearTransferirSaldo({ usuarios, tieneDeuda, billeteras }) {
  return async function transferirSaldo({ pasajeroId, destinatarioEmail, importeCentavos, clave }) {
    validarImporteTransferencia(importeCentavos);

    const destinatario = await usuarios.buscarPorEmail(destinatarioEmail);
    if (!destinatario || destinatario.rol !== Rol.PASAJERO) {
      throw new ErrorDeDominio('DESTINATARIO_NO_ENCONTRADO', 'No hay un pasajero con ese email.');
    }
    if (destinatario.id === pasajeroId) {
      throw new ErrorDeDominio('TRANSFERENCIA_A_SI_MISMO', 'No se puede transferir a la propia billetera.');
    }
    if (await tieneDeuda(pasajeroId)) {
      throw new ErrorDeDominio('DEUDA_PENDIENTE', 'Hay un viaje sin pagar: se paga antes de transferir.');
    }

    const emisor = await usuarios.buscarPorId(pasajeroId);
    if (!emisor) throw new ErrorDeDominio('TOKEN_INVALIDO', 'El usuario ya no existe.');
    return billeteras.transferir({
      emisorId: pasajeroId,
      emisorEmail: emisor.email,
      destinatarioId: destinatario.id,
      destinatarioEmail: destinatario.email,
      importeCentavos,
      clave,
    });
  };
}
