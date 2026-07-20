# WhatsApp + OpenCode Bridge

Un solo proceso Node.js que conecta WhatsApp con [OpenCode](https://opencode.ai) (agente de IA para tareas de desarrollo) usando [Baileys](https://github.com/WhiskeySockets/Baileys) como cliente de WhatsApp Web, sin depender de ninguna API oficial de pago.

Permite mandarle tareas en lenguaje natural a un agente de IA desde el celular y recibir la respuesta por WhatsApp.

## Cómo funciona

```
WhatsApp (celular) ⇄ Baileys (WhatsApp Web API) ⇄ HTTP Server (QR + health) ⇄ OpenCode (child process)
```

Un solo proceso, sin Docker, sin servicios adicionales. El servidor mantiene la sesión de WhatsApp Web autenticada por QR, escucha mensajes del número autorizado, y por cada mensaje lanza `opencode` como proceso hijo, parsea su salida (streaming JSON) y responde por WhatsApp.

## Requisitos

- Node.js 22+
- [OpenCode](https://opencode.ai) instalado
- WhatsApp para escanear el QR de vinculación

## Instalación

```bash
npm install
cp .env.example .env
```

## Configuración

Editá `.env`:

```env
WA_PHONE=5491122334455           # Tu número de WhatsApp (sin +), único autorizado a usar el bot
PORT=3889                        # Puerto del servidor HTTP
OPENCODE_PATH=opencode           # Ruta al binario de opencode (`which opencode`)
WORK_DIR=                        # Directorio de trabajo para opencode (default: esta carpeta)
SKIP_PERMISSIONS=true            # true=auto-aprobar acciones de la IA, false=pedir permiso
```

### Permisos

- `SKIP_PERMISSIONS=true` (default): OpenCode ejecuta sus acciones sin pedir permiso interactivo.
- `SKIP_PERMISSIONS=false`: OpenCode pedirá permiso para cada acción. Para aprobar/denegar hay que correr `opencode serve` en otra terminal y responder ahí.

> ⚠️ El bot solo acepta mensajes del número configurado en `WA_PHONE`; cualquier otro remitente es ignorado. Aun así, `SKIP_PERMISSIONS=true` le da a la IA la capacidad de actuar sobre `WORK_DIR` sin supervisión — pensado para uso personal en una máquina propia, no para exponerlo a terceros.

## Uso

### Iniciar

```bash
./start.sh
```

### Vincular WhatsApp

Abrí en el navegador: **http://localhost:3889/qr** y escaneá el QR desde WhatsApp → Dispositivos vinculados. La sesión se guarda localmente en `.session/` (no versionada).

### Comandos por WhatsApp

| Comando | Descripción |
|---------|-------------|
| `/start` | Activa la sesión de comandos |
| `/stop` | Desactiva la sesión |
| Cualquier otro texto | Se envía a OpenCode para procesar con IA |

## Logs

- Consola: output en tiempo real
- Archivo: `whatsapp.log` (con timestamps, no versionado)

## Health check

```bash
curl http://localhost:3889/
```

```json
{"status":"ok","ready":true,"phone":"5491122334455","session":true}
```

## Troubleshooting

**`opencode not found`**
```bash
which opencode
# Actualizá OPENCODE_PATH en .env
```

**Error de conexión / sesión corrupta**
```bash
rm -rf .session
./start.sh
# Escaneá el QR de nuevo
```

**`unknown error`**: revisá `whatsapp.log` para el detalle completo del error de opencode.

---

*Desarrollado con asistencia de IA (Claude Code / OpenCode) como par de programación, con diseño, revisión y decisiones técnicas propias.*
