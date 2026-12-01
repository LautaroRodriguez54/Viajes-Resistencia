# ADR 012 - Transferencias entre pasajeros: dos movimientos en una transacción, con las billeteras bloqueadas en orden fijo

- Estado: aceptado
- Fecha: 2026-11-30
- Participantes: Agustín Valussi (decisión e implementación); revisor del PR: Lucas Escobar

## Contexto

Fernández pidió que los pasajeros puedan compartir plata entre sí, siempre que tengan saldo. Pregunta: **¿cómo mover plata de una billetera a otra sin perderla, duplicarla ni dejar un saldo negativo, aunque haya operaciones simultáneas y reintentos?**

Es la primera operación que toca **dos** billeteras a la vez. Hasta ahora cada una bloqueaba una sola.

## Decisión

`POST /billetera/me/transferencias` con `{ destinatarioEmail, importeCentavos }` (sólo pasajeros, `Idempotency-Key` obligatoria). El emisor sale del JWT, nunca del cuerpo.

1. **Doble movimiento.** Una transferencia inserta `transferencia_enviada` (resta) y `transferencia_recibida` (suma) en el libro inmutable, más una fila en `transferencias` (migración `003` de `billetera`). Todo en **una** transacción de una sola base: o pasan las dos cosas o ninguna, y la suma de los saldos no cambia.
2. **Bloqueo en orden fijo.** `SELECT ... ORDER BY id FOR UPDATE` sobre las dos billeteras. Si A le transfiere a B y B a A a la vez, las dos transacciones piden los bloqueos en el mismo orden, así que no hay interbloqueo. Es el mismo bloqueo del cobro: un cobro y una transferencia del mismo pasajero van de a uno.
3. **Saldo suficiente, nunca parcial.** Con las billeteras bloqueadas se suman los movimientos. Si no alcanza, `409 SALDO_INSUFICIENTE` y no se mueve nada. La proyección de saldos no participa de la decisión (ADR 009).
4. **Importe**: de $ 1 a $ 100.000.
5. **Destinatario por email**, sin distinguir mayúsculas. El caso de uso lo traduce a un id en la base `viajes`; la billetera sólo recibe ids y guarda los dos emails **por valor** para mostrar la contraparte (no hay consulta entre bases, tema 12).
6. **Deuda.** Con un viaje en `pago_pendiente` responde `409 DEUDA_PENDIENTE`: primero se paga. Con un viaje en curso sí se puede.
7. **Idempotencia en dos niveles** (ADR 010): `claves_idempotencia` (base `viajes`) repite la respuesta, y `UNIQUE (billetera_origen_id, clave)` (base `billetera`) evita el segundo débito si el COMMIT llegó pero la respuesta no se pudo guardar.
8. **Eventos.** Un `MovimientoRegistrado` por lado en `outbox_billetera`, en la misma transacción. El proyector los suma igual que a los demás.
9. **Límite de tasa** por pasajero (10 por minuto): frena el abuso y el sondeo de emails. Además, un email inexistente y uno que no es de un pasajero dan el mismo `404 DESTINATARIO_NO_ENCONTRADO`.

## Alternativas descartadas

- **Alias propio estilo CVU**: no expone el email y deja a la billetera más independiente, pero hay que generarlo, migrarlo y mostrarlo. Para el alcance del TP el email alcanza.
- **Buscar al destinatario en un paso previo**: suma un endpoint que sirve para averiguar qué emails están registrados. La confirmación la muestra la web con el email escrito.
- **Bloquear primero al emisor**: es lo intuitivo y produce interbloqueo en transferencias cruzadas (verificado: el test falla).
- **Débito y crédito en transacciones separadas (saga)**: hace falta si las billeteras estuvieran en bases distintas. Acá están en la misma y sería complejidad sin beneficio.
- **Permitir transferir con deuda**: se podría vaciar la billetera y dejar el viaje impago.

## Consecuencias

- La verificación de deuda lee `viajes` y el débito ocurre en `billetera`: **no es atómico**. Si el viaje termina justo en el medio, puede quedar en `pago_pendiente`, como cualquier viaje sin saldo. El saldo nunca queda negativo.
- Durante un viaje en curso el pasajero puede transferir su saldo y quedar debiendo. Es una decisión: reservar el importe al pedir el viaje sería otra funcionalidad (autorización y captura, RF-7.3).
- No hay anulación: se devuelve con otra transferencia.
- Cada parte ve el email de la otra en sus movimientos.

## Cómo se verifica

`tests/integracion/transferencias.test.js` (app real sobre Postgres) y `tests/aplicacion/transferirSaldo.test.js` (en memoria): diez transferencias contra un saldo que alcanza para tres (falla sin `FOR UPDATE`), cruzadas sin interbloqueo (falla si se bloquea primero al emisor), cobro contra transferencia, repetición con la misma clave en los dos niveles, deuda, roles, importes, límite de tasa y proyección con eventos repetidos y en desorden.
