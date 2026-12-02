-- Transferencias de saldo entre pasajeros (ADR 012). Cada transferencia son dos movimientos del
-- libro, insertados en la misma transacción: uno que resta al emisor y otro que suma al destinatario.
-- Los emails se copian por valor para mostrar la contraparte: los usuarios viven en otra base (tema 12).
CREATE TABLE IF NOT EXISTS transferencias (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  billetera_origen_id UUID NOT NULL REFERENCES billeteras(id),
  billetera_destino_id UUID NOT NULL REFERENCES billeteras(id),
  importe_centavos INTEGER NOT NULL CHECK (importe_centavos > 0),
  emisor_email TEXT NOT NULL,
  destinatario_email TEXT NOT NULL,
  -- Idempotency-Key del pedido: segunda barrera además de claves_idempotencia, que vive en `viajes`.
  clave TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (billetera_origen_id <> billetera_destino_id),
  UNIQUE (billetera_origen_id, clave)
);

ALTER TABLE movimientos_billetera ADD COLUMN IF NOT EXISTS transferencia_id UUID REFERENCES transferencias(id);

ALTER TABLE movimientos_billetera DROP CONSTRAINT IF EXISTS movimientos_billetera_tipo_check;
ALTER TABLE movimientos_billetera ADD CONSTRAINT movimientos_billetera_tipo_check
  CHECK (tipo IN ('carga', 'consumo', 'transferencia_enviada', 'transferencia_recibida'));

ALTER TABLE movimientos_billetera DROP CONSTRAINT IF EXISTS movimientos_billetera_check;
ALTER TABLE movimientos_billetera ADD CONSTRAINT movimientos_billetera_check
  CHECK (
    (tipo = 'carga' AND transferencia_id IS NULL)
    OR (tipo = 'consumo' AND viaje_id IS NOT NULL AND transferencia_id IS NULL)
    OR (tipo IN ('transferencia_enviada', 'transferencia_recibida') AND transferencia_id IS NOT NULL AND viaje_id IS NULL)
  );

-- Una transferencia tiene a lo sumo un débito y un crédito.
CREATE UNIQUE INDEX IF NOT EXISTS ux_un_movimiento_por_lado_de_transferencia
  ON movimientos_billetera (transferencia_id, tipo) WHERE transferencia_id IS NOT NULL;
