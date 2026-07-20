const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason
} = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const qrcodeTerminal = require('qrcode-terminal');
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

// Config - only these values need to change (set via .env, see .env.example)
const CONFIG = {
  phone: process.env.WA_PHONE || '',
  port: parseInt(process.env.PORT || '3889'),
  opencodePath: process.env.OPENCODE_PATH || 'opencode',
  workDir: process.env.WORK_DIR || __dirname,
  skipPermissions: process.env.SKIP_PERMISSIONS !== 'false'
};

const SESSION_PATH = path.join(__dirname, '.session');
const LOG_FILE = path.join(__dirname, 'whatsapp.log');

// State
let sock = null;
let commandSession = false;
let registeredUserLid = null;
let currentQR = null;

// Logging
function log(level, msg) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level}] ${msg}`;
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + '\n');
}

// HTTP server for QR and health
const server = http.createServer((req, res) => {
  if (req.url === '/qr' || req.url === '/qr-image') {
    if (currentQR) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.writeHead(200);
      QRCode.toString(currentQR, { type: 'svg' }, (err, svg) => {
        res.end(err ? 'Error' : svg);
      });
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'No QR available' }));
    }
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      ready: sock?.user ? true : false,
      phone: CONFIG.phone,
      session: commandSession
    }));
  }
});

// Execute opencode command (AI)
function runOpencode(message) {
  return new Promise((resolve) => {
    log('INFO', `Running opencode: "${message}"`);
    
    const outputFile = path.join('/tmp', `opencode-${Date.now()}.log`);
    const escapedMessage = message.replace(/"/g, '\\"');
    const permFlag = CONFIG.skipPermissions ? '--dangerously-skip-permissions' : '';
    const cmd = `${CONFIG.opencodePath} run "${escapedMessage}" --format json ${permFlag} < /dev/null 2>&1 | tee "${outputFile}"`;
    
    const child = spawn('bash', ['-c', cmd], {
      timeout: 120000,
      env: process.env,
      cwd: CONFIG.workDir
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      log('WARN', 'Opencode timed out after 120s');
    }, 120000);

    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });

    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      
      // Try to read from output file first (more reliable)
      let rawOutput = '';
      try {
        rawOutput = fs.readFileSync(outputFile, 'utf8');
        fs.unlinkSync(outputFile);
      } catch (e) {
        rawOutput = stdout || stderr;
      }

      let output = '';
      let toolErrors = [];
      let toolCalls = [];
      
      // Parse JSON lines
      if (rawOutput) {
        const lines = rawOutput.trim().split('\n');
        for (const line of lines) {
          try {
            const event = JSON.parse(line);
            
            if (event.type === 'text' && event.part?.text) {
              output += event.part.text;
            }
            
            // Track tool calls for debugging
            if (event.type === 'tool_use' && event.part) {
              const tool = event.part;
              if (tool.tool) {
                toolCalls.push({ tool: tool.tool, callId: tool.callId });
              }
              
              if (tool.state?.status === 'error') {
                const err = tool.state.error || 'Unknown error';
                const input = tool.state.input || {};
                toolErrors.push({
                  tool: tool.tool,
                  command: input.command,
                  error: err,
                  isPermission: err.includes('permission') || err.includes('reject') || err.includes('NotFound')
                });
                log('WARN', `Tool error [${tool.tool}]: ${err}`);
              }
            }
            
            if (event.type === 'error') {
              log('ERROR', `Opencode error event: ${JSON.stringify(event)}`);
            }
          } catch (e) {
            // Skip non-JSON (like permission messages)
            if (line.includes('permission') || line.includes('auto-rejecting')) {
              toolErrors.push({ tool: 'system', error: line.trim(), isPermission: true });
            }
          }
        }
      }

      // If no text output but we have tool errors, format them nicely
      if (!output && toolErrors.length > 0) {
        const permErrors = toolErrors.filter(e => e.isPermission);
        const otherErrors = toolErrors.filter(e => !e.isPermission);
        
        let msg = '';
        
        if (permErrors.length > 0) {
          msg += '🔒 **Permisos denegados**\n\n';
          msg += 'OpenCode intentó ejecutar comandos pero no tiene permisos.\n\n';
          msg += 'Para habilitar permisos:\n';
          msg += '1. Ejecutá: `opencode serve` en otra terminal\n';
          msg += '2. Aceptá los permisos manualmente\n';
          msg += '3. O configurá `SKIP_PERMISSIONS=true` en .env\n\n';
          msg += 'Comandos bloqueados:\n';
          permErrors.forEach(e => {
            msg += e.command ? `• \`${e.command}\`\n` : `• ${e.error}\n`;
          });
        }
        
        if (otherErrors.length > 0) {
          msg += '\n❌ **Errores**:\n';
          otherErrors.forEach(e => {
            msg += `• ${e.error}\n`;
          });
        }
        
        output = msg.trim();
        log('ERROR', `No text output, ${toolErrors.length} tool errors`);
      }

      // If still no output, use raw
      if (!output && rawOutput) {
        output = rawOutput.replace(/\x1b\[[0-9;]*m/g, '').trim();
      }

      // Build detailed error info if failed
      if (!output) {
        const errorDetails = [];
        if (code !== null && code !== 0) errorDetails.push(`Exit code: ${code}`);
        if (signal) errorDetails.push(`Signal: ${signal}`);
        if (timedOut) errorDetails.push('Timed out after 120s');
        if (stderr.trim()) errorDetails.push(`Stderr: ${stderr.trim().substring(0, 500)}`);
        if (rawOutput.trim()) errorDetails.push(`Raw output: ${rawOutput.trim().substring(0, 500)}`);
        
        output = `Opencode failed. Details:\n${errorDetails.join('\n') || 'No details available'}`;
        log('ERROR', `Opencode failed for message "${message}": ${errorDetails.join(' | ')}`);
      }

      // Truncate for WhatsApp
      if (output.length > 4000) {
        output = output.substring(0, 3990) + '\n...[truncado]';
      }

      log('INFO', `Opencode response (${output.length} chars): ${output.substring(0, 100)}...`);
      resolve(output);
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      log('ERROR', `Opencode spawn error: ${err.message}`);
      resolve(`Error launching opencode: ${err.message}`);
    });
  });
}

// Handle incoming messages
async function handleMessage(msg) {
  try {
    const targetJid = CONFIG.phone + '@s.whatsapp.net';
    const text = msg.message?.conversation || 
                 msg.message?.extendedTextMessage?.text ||
                 msg.message?.imageMessage?.caption ||
                 msg.message?.videoMessage?.caption ||
                 msg.message?.documentMessage?.caption ||
                 msg.message?.buttonsResponseMessage?.selectedButtonId ||
                 msg.message?.listResponseMessage?.title ||
                 '';

    if (!text) return;

    log('INFO', `Processing: "${text}"`);

    if (text === '/start') {
      commandSession = true;
      log('INFO', 'Command session ACTIVATED');
      await sock.sendMessage(targetJid, { text: '✅ Sesión activada. Envíame tareas en lenguaje natural.' });
      return;
    }

    if (text === '/stop') {
      commandSession = false;
      log('INFO', 'Command session DEACTIVATED');
      await sock.sendMessage(targetJid, { text: '🔴 Sesión finalizada. Envía /start para reiniciar.' });
      return;
    }

    if (!commandSession) {
      log('INFO', 'Ignoring (no active session)');
      return;
    }

    await sock.sendMessage(targetJid, { text: '⏳ Procesando...' });

    const response = await runOpencode(text);

    await sock.sendMessage(targetJid, { text: response });

  } catch (err) {
    log('ERROR', `Handle message error: ${err.stack}`);
  }
}

// Connect to WhatsApp
async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(SESSION_PATH);

  sock = makeWASocket({
    version: [2, 3000, 1035194821],
    auth: state,
    printQRInTerminal: true,
    logger: require('pino')({ level: 'silent' })
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      log('INFO', 'QR code received - scan now!');
      qrcodeTerminal.generate(qr, { small: true });
      currentQR = qr;
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      log('WARN', `Connection closed: ${statusCode}`);
      if (statusCode === DisconnectReason.loggedOut) {
        log('ERROR', 'Logged out, deleting session');
        fs.rmSync(SESSION_PATH, { recursive: true, force: true });
      }
      setTimeout(connect, 5000);
    } else if (connection === 'open') {
      log('INFO', `Connected! User: ${sock.user?.id}, LID: ${sock.user?.lid}`);
      registeredUserLid = sock.user?.lid;
    }
  });

  sock.ev.on('messages.upsert', async (m) => {
    const msg = m.messages[0];
    const from = msg.key.remoteJid;
    
    if (from?.includes('@g.us')) return; // Skip groups
    
    // Only accept from registered user
    const isFromRegistered = from?.includes(CONFIG.phone) || 
                             (registeredUserLid && from?.replace(/:\d+@lid$/, '@lid') === registeredUserLid?.replace(/:\d+@lid$/, '@lid'));
    
    if (!isFromRegistered) {
      log('DEBUG', `Ignoring message from ${from}`);
      return;
    }

    if (m.type === 'notify') {
      await handleMessage(msg);
    }
  });
}

// Start
log('INFO', '=== WhatsApp + Opencode Service Starting ===');
log('INFO', `Phone: ${CONFIG.phone}`);
log('INFO', `Port: ${CONFIG.port}`);
log('INFO', `Opencode: ${CONFIG.opencodePath}`);
log('INFO', `Work dir: ${CONFIG.workDir}`);
log('INFO', `Skip permissions: ${CONFIG.skipPermissions}`);

server.listen(CONFIG.port, () => {
  log('INFO', `HTTP server on port ${CONFIG.port}`);
  log('INFO', `QR: http://localhost:${CONFIG.port}/qr`);
  log('INFO', `Health: http://localhost:${CONFIG.port}/`);
});

connect().catch(err => {
  log('ERROR', `Failed to connect: ${err.stack}`);
  process.exit(1);
});
