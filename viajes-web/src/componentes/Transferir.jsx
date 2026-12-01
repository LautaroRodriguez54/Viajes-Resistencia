import { useState } from 'react';
import { api } from '../api/cliente.js';
import { conClave, usarClaveIdempotente } from '../ganchos.js';
import { formatearPesos, parsearImporte } from '../formato.js';

// Transferencia de saldo a otro pasajero (ADR 012): datos → confirmación → POST /billetera/me/transferencias.
// La web sólo avisa antes de tiempo; quien decide si el saldo alcanza y si hay deuda es el servidor.
// La Idempotency-Key se mantiene si se corta la conexión: el reintento no transfiere dos veces.
const MINIMO = 100;
const MAXIMO = 10_000_000;

const mensajes = {
  SALDO_INSUFICIENTE: 'El saldo no alcanza para esta transferencia. No se movió nada.',
  BILLETERA_NO_ENCONTRADA: 'Tu billetera todavía se está creando. Probá de nuevo en un momento.',
};

export default function Transferir({ saldoCentavos, deuda, alTransferir }) {
  const [paso, setPaso] = useState('cerrado'); // cerrado | datos | confirmar | listo
  const [email, setEmail] = useState('');
  const [importe, setImporte] = useState('');
  const [hecha, setHecha] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [sinRespuesta, setSinRespuesta] = useState(false);
  const [error, setError] = useState(null);
  const clave = usarClaveIdempotente();

  const centavos = importe.trim() ? parsearImporte(importe) : null;
  const enRango = Number.isSafeInteger(centavos) && centavos >= MINIMO && centavos <= MAXIMO;
  const alcanza = saldoCentavos === undefined || !enRango || centavos <= saldoCentavos;
  const valido = enRango && alcanza && email.trim() !== '';

  function cerrar() {
    setPaso('cerrado');
    setEmail('');
    setImporte('');
    setHecha(null);
    setError(null);
    setSinRespuesta(false);
    clave.renovar();
  }

  async function confirmar() {
    setOcupado(true);
    setError(null);
    try {
      const { transferencia } = await conClave(clave, (c) => api.transferir(email.trim(), centavos, c));
      setHecha(transferencia);
      setPaso('listo');
      alTransferir?.();
    } catch (e) {
      setError(mensajes[e.codigo] ?? e.message);
      // Sin respuesta no se sabe si se hizo: se queda acá y el reintento manda la misma clave.
      setSinRespuesta(e.status === 0);
      if (e.status !== 0) setPaso('datos');
    } finally {
      setOcupado(false);
    }
  }

  if (paso === 'cerrado') {
    return (
      <button type="button" className="boton boton--secundario" onClick={() => setPaso('datos')} disabled={deuda}
        title={deuda ? 'Primero pagá el viaje pendiente' : undefined} data-testid="transferir-abrir">
        Transferir a otro pasajero
      </button>
    );
  }

  if (paso === 'listo') {
    return (
      <div className="carga" data-testid="transferir-listo">
        <p role="status" className="aviso aviso--exito">
          Listo: le transferiste <strong>{formatearPesos(hecha.importeCentavos)}</strong> a {hecha.destinatarioEmail}.
        </p>
        <button type="button" className="boton boton--secundario" onClick={cerrar}>Cerrar</button>
      </div>
    );
  }

  if (paso === 'confirmar') {
    return (
      <div className="carga" data-testid="transferir-confirmar">
        <div className="carga__pasarela">
          <span className="pedir__detalle">Vas a transferir</span>
          <span className="carga__monto">{formatearPesos(centavos)}</span>
          <span className="transferir__destino">a {email.trim()}</span>
          <p className="ayuda">Revisá el email: una transferencia no se puede deshacer.</p>
        </div>
        {error && <p role="alert" className="aviso aviso--peligro">{error}</p>}
        <button type="button" className="boton boton--principal" onClick={confirmar} disabled={ocupado} data-testid="transferir-enviar">
          {ocupado ? 'Transfiriendo…' : sinRespuesta ? 'Reintentar' : 'Confirmar transferencia'}
        </button>
        {/* Sin respuesta no se vuelve a los datos: con otro importe, la misma clave no serviría. */}
        <button type="button" className="boton boton--secundario" onClick={sinRespuesta ? cerrar : () => setPaso('datos')} disabled={ocupado}>
          {sinRespuesta ? 'Cerrar y revisar los movimientos' : 'Volver'}
        </button>
      </div>
    );
  }

  return (
    <form className="carga" onSubmit={(e) => { e.preventDefault(); if (valido) { setError(null); setPaso('confirmar'); } }} data-testid="transferir-datos">
      <div className="campo">
        <label htmlFor="transferir-email">Email del pasajero que recibe</label>
        <input id="transferir-email" className="input" type="email" required maxLength={254} autoComplete="off"
          placeholder="pasajero@ejemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="transferir-email" />
      </div>
      <div className="campo">
        <label htmlFor="transferir-importe">Importe</label>
        <input id="transferir-importe" className="input" inputMode="decimal" placeholder="Por ejemplo, 5.000"
          value={importe} onChange={(e) => setImporte(e.target.value)} data-testid="transferir-importe" />
        <span className="ayuda">De $ 1 a $ 100.000, hasta tu saldo disponible.</span>
      </div>
      {importe.trim() && !enRango && <p role="alert" className="aviso aviso--advertencia">Ingresá un importe de $ 1 a $ 100.000.</p>}
      {!alcanza && <p role="alert" className="aviso aviso--advertencia">Tu saldo es de {formatearPesos(saldoCentavos)}: no alcanza.</p>}
      {error && <p role="alert" className="aviso aviso--peligro" data-testid="transferir-error">{error}</p>}
      <button type="submit" className="boton boton--principal" disabled={!valido} data-testid="transferir-continuar">Continuar</button>
      <button type="button" className="boton boton--secundario" onClick={cerrar}>Cancelar</button>
    </form>
  );
}
