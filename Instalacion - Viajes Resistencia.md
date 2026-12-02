# Viajes Resistencia: instalación

Guía para una PC nueva. No hace falta crear cuentas ni claves.

## 1. Instalar los programas (una sola vez)

- **Node.js 22 LTS**: https://nodejs.org/en/download
- **Docker Desktop**: https://www.docker.com/products/docker-desktop/ (si pide WSL 2, aceptar y reiniciar)
- **Git**: https://git-scm.com/downloads

Abrir **Docker Desktop**, esperar a que diga **"Engine running"** y dejarlo abierto.

Los comandos van en el **Símbolo del sistema** (Inicio → `cmd`), uno por línea.

## 2. Descargar el proyecto

```
git clone https://github.com/LautaroRodriguez54/Viajes-Resistencia.git
cd Viajes-Resistencia
```

## 3. Backend (terminal 1)

```
cd viajes-backend
copy .env.example .env
npm install
docker compose up -d --wait
npm run setup
npm run dev
```

En Mac o Linux, `cp` en lugar de `copy`. No cerrar esta terminal.

**Comprobar:** http://localhost:3000/ready tiene que mostrar `{"ok":true}`.

## 4. Web (terminal 2)

Abrir otra terminal en la carpeta `Viajes-Resistencia`:

```
cd viajes-web
npm install
npm run dev
```

No cerrar esta terminal.

## 5. Entrar

Abrir **http://localhost:5173**. Los usuarios ya están creados:

| Rol | Email | Contraseña |
|---|---|---|
| Administrador | `admin@demo.local` | `AdminDemo123!` |
| Operador | `operador@demo.local` | `OperadorDemo123!` |
| Pasajeros | `pasajero@demo.local`, `pasajero2@demo.local`, `pasajero3@demo.local` | `PasajeroDemo123!` |
| Choferes | `chofer@demo.local`, `chofer2@demo.local` a `chofer5@demo.local` (el 4, sin habilitar) | `ChoferDemo123!` |

Usar una pestaña por usuario. Para cargar saldo: **Billetera → + Cargar saldo**.

## Apagar y volver a arrancar

- **Apagar:** `Ctrl + C` en las dos terminales y, en `viajes-backend`, `docker compose stop`.
- **Volver a arrancar:** abrir Docker Desktop; en `viajes-backend`, `docker compose up -d --wait` y `npm run dev`; en `viajes-web`, `npm run dev`.

## Si algo falla

- **`docker` no conecta:** abrir Docker Desktop y esperar "Engine running".
- **Falla `npm run setup`:** repetir `docker compose up -d --wait` y después `npm run setup`.
- **Puerto ocupado:** cerrar lo que use los puertos 3000, 5173 o 5433.
