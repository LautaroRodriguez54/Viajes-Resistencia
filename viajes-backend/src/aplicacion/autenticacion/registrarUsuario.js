import { ErrorDeDominio } from '../../dominio/errores.js';
import { Rol } from '../../dominio/usuarios/roles.js';

// Una sola forma de escribir cada patente ("ab 123-cd" es "AB123CD"): así la restricción única de la base
// también rechaza el mismo auto escrito con minúsculas, espacios o guiones.
export function normalizarPatente(patente) {
  return patente.toUpperCase().replace(/[\s-]/g, '');
}

export function crearRegistrarUsuario({ usuarios, hasheador, tokens }) {
  return async function registrarUsuario(datos) {
    if (![Rol.PASAJERO, Rol.CHOFER].includes(datos.rol)) {
      throw new ErrorDeDominio('ROL_NO_REGISTRABLE', 'El rol indicado no puede registrarse públicamente.');
    }

    const vehiculo = datos.vehiculo && { ...datos.vehiculo, patente: normalizarPatente(datos.vehiculo.patente) };
    if (vehiculo && vehiculo.patente.length < 4) {
      throw new ErrorDeDominio('ENTRADA_INVALIDA', 'La patente tiene que tener al menos 4 caracteres.');
    }

    const passwordHash = await hasheador.hashear(datos.password);
    const usuario = await usuarios.crear({ ...datos, vehiculo, email: datos.email.toLowerCase(), passwordHash });
    return { usuario, accessToken: tokens.crearTokenDeAcceso({ usuarioId: usuario.id, rol: usuario.rol }) };
  };
}

