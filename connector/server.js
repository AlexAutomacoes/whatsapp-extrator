const fs = require("fs");
const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");
const QRImage = require("qrcode");
const archiver = require("archiver");
const { spawn } = require("child_process");
const { Client, LocalAuth } = require("whatsapp-web.js");

// Evita que erros assincronos do Puppeteer derrubem o servidor inteiro.
process.on("unhandledRejection", (reason) => {
  console.error("unhandledRejection:", reason && reason.message ? reason.message : reason);
});
process.on("uncaughtException", (err) => {
  console.error("uncaughtException:", err && err.message ? err.message : err);
});

const PORT = process.env.PORT || 3000;
const PROJECT_ROOT = path.resolve(__dirname, "..");
const RAW_DIR = path.join(PROJECT_ROOT, "export", "raw");
const OUTPUT_DIR = path.join(PROJECT_ROOT, "output");

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sanitizeNumber(value) {
  return String(value || "").replace(/[^0-9]/g, "");
}

// Procura um Chrome/Edge ja instalado (evita o download do Chromium do Puppeteer).
function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["ProgramFiles(x86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || undefined;
}

// ---------------------------------------------------------------------------
// Servidor web
// ---------------------------------------------------------------------------
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));
// Permite baixar os .txt gerados em /files/<numero>.txt
app.use("/files", express.static(OUTPUT_DIR));

// Baixa todas as conversas em um unico arquivo .zip.
app.get("/download-zip", (req, res) => {
  if (!fs.existsSync(OUTPUT_DIR) || fs.readdirSync(OUTPUT_DIR).length === 0) {
    return res.status(404).send("Nenhum arquivo gerado ainda.");
  }
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", 'attachment; filename="conversas-whatsapp.zip"');
  const archive = archiver("zip", { zlib: { level: 9 } });
  archive.on("error", (err) => {
    console.error("Erro ao gerar zip:", err.message);
    res.status(500).end();
  });
  archive.pipe(res);
  archive.directory(OUTPUT_DIR, false);
  archive.finalize();
});

// Estado mais recente, reenviado a quem abrir a pagina no meio do processo.
let state = { phase: "connecting", message: "Inicializando..." };
let lastQr = null;

function setState(phase, message, extra = {}) {
  state = { phase, message, ...extra };
  io.emit("state", state);
}

io.on("connection", (socket) => {
  socket.emit("state", state);
  if (lastQr && state.phase === "qr") socket.emit("qr", lastQr);
  // A pagina pede um novo QR Code (ex.: depois de desconectar).
  socket.on("regenerate", () => restartClient());
});

// ---------------------------------------------------------------------------
// Cliente WhatsApp (recriavel, para conseguir gerar um novo QR sob demanda)
// ---------------------------------------------------------------------------
let client = null;
let exporting = false;

function buildClient() {
  const c = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
      headless: true,
      executablePath: findBrowser(),
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    },
  });

  c.on("qr", async (qr) => {
    try {
      lastQr = await QRImage.toDataURL(qr, { width: 320 });
      setState("qr", "Escaneie o QR Code com o WhatsApp.");
      io.emit("qr", lastQr);
    } catch (err) {
      console.error("Erro ao gerar QR:", err.message);
    }
  });

  c.on("authenticated", () => setState("authenticated", "Autenticado! Conectando..."));
  c.on("auth_failure", (m) => setState("error", `Falha de autenticacao: ${m}`));
  c.on("disconnected", (r) => {
    // Sessao caiu (ex.: aparelho desconectado pelo celular). Oferece novo QR.
    lastQr = null;
    setState("disconnected", `Desconectado (${r}). Gere um novo QR Code para reconectar.`);
  });

  c.on("ready", async () => {
    lastQr = null;
    setState("connected", "Conectado! Carregando conversas...");
    // Pequeno respiro: o WhatsApp Web as vezes recarrega logo apos o "ready",
    // o que destruiria o contexto do Puppeteer no meio da exportacao.
    setTimeout(() => exportAll(), 3000);
  });

  return c;
}

// Destroi o cliente atual e cria um novo, forcando a geracao de um novo QR.
async function restartClient() {
  if (exporting) return; // nao reinicia no meio de uma exportacao
  setState("connecting", "Gerando novo QR Code...");
  lastQr = null;
  try {
    if (client) await client.destroy();
  } catch (err) {
    console.error("Erro ao destruir cliente:", err.message);
  }
  client = buildClient();
  client.initialize();
}

// Resolve o numero de telefone real do contato. O chat.id pode ser um "LID"
// (id interno novo do WhatsApp) em vez do telefone, entao buscamos pelo contato.
async function resolveNumber(chat) {
  try {
    const contact = await chat.getContact();
    const fromContact = sanitizeNumber(contact && (contact.number || (contact.id && contact.id.user)));
    if (fromContact) return fromContact;
  } catch (_) {
    /* ignora e usa o fallback abaixo */
  }
  return sanitizeNumber(chat.id && chat.id.user);
}

// Indica que o contexto do navegador morreu (pagina recarregou/navegou). Quando
// isso acontece nao adianta continuar: todas as chamadas seguintes falham.
function isFatalContextError(message) {
  return /Execution context was destroyed|Cannot read properties of undefined|Session closed|Target closed|Protocol error/i.test(
    message || ""
  );
}

async function exportAll() {
  if (exporting) return;
  exporting = true;
  ensureDir(RAW_DIR);
  try {
    const owner = (client.info && client.info.pushname) || null;
    const chats = await client.getChats();
    const individuais = chats.filter((c) => !c.isGroup);
    const total = individuais.length;
    setState("exporting", `Exportando ${total} conversas...`, { current: 0, total });

    let ok = 0;
    for (let i = 0; i < total; i++) {
      const chat = individuais[i];
      const numero = await resolveNumber(chat);
      if (!numero) continue;

      try {
        const messages = await chat.fetchMessages({ limit: Infinity });
        const payload = {
          number: numero,
          name: chat.name || null,
          owner,
          messageCount: messages.length,
          messages: messages.map((m) => ({
            timestamp: m.timestamp,
            fromMe: m.fromMe,
            author: m.author || m.from || null,
            type: m.type,
            body: m.body || "",
            hasMedia: m.hasMedia || false,
          })),
        };
        fs.writeFileSync(path.join(RAW_DIR, `${numero}.json`), JSON.stringify(payload, null, 2), "utf-8");
        ok++;
      } catch (err) {
        // Se a sessao do navegador caiu, aborta cedo em vez de logar 1 erro por conversa.
        if (isFatalContextError(err.message)) {
          setState("error", "A sessao do WhatsApp Web recarregou e perdeu a conexao. Pare o servidor e rode 'npm run web' de novo.");
          exporting = false;
          return;
        }
        console.error(`Erro na conversa ${numero}:`, err.message);
      }

      io.emit("progress", {
        current: i + 1,
        total,
        number: numero,
        name: chat.name || numero,
      });
    }

    setState("extracting", `Exportadas ${ok} conversas. Gerando arquivos .txt...`, { current: ok, total });
    await runExtractor();
  } catch (err) {
    setState("error", `Erro ao exportar: ${err.message}`);
  } finally {
    exporting = false;
  }
}

// Roda o extractor.py e, ao final, lista os .txt disponiveis para download.
function runExtractor() {
  return new Promise((resolve) => {
    const py = spawn(process.platform === "win32" ? "python" : "python3", ["extractor.py"], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    py.stdout.on("data", (d) => io.emit("log", d.toString()));
    py.stderr.on("data", (d) => io.emit("log", d.toString()));
    py.on("close", () => {
      const files = fs.existsSync(OUTPUT_DIR)
        ? fs.readdirSync(OUTPUT_DIR).filter((f) => f.endsWith(".txt"))
        : [];
      setState("done", `Concluido! ${files.length} arquivos gerados.`, { files });
      resolve();
    });
    py.on("error", (err) => {
      setState("error", `Falha ao rodar o extractor Python: ${err.message}`);
      resolve();
    });
  });
}

server.listen(PORT, () => {
  console.log(`\nServidor rodando em: http://localhost:${PORT}`);
  console.log("Abra esse endereco no navegador para escanear o QR e acompanhar a extracao.\n");
  client = buildClient();
  client.initialize();
});
