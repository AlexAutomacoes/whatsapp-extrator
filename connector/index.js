const fs = require("fs");
const path = require("path");
const qrcode = require("qrcode-terminal");
const QRImage = require("qrcode");
const { Client, LocalAuth } = require("whatsapp-web.js");

// Caminho do PNG do QR Code (salvo ao lado deste arquivo) para o caso de o
// terminal nao renderizar bem os blocos do QR em ASCII.
const QR_PNG = path.resolve(__dirname, "qrcode.png");

// Pasta de saida do JSON bruto (../export/raw relativo a este arquivo).
const RAW_DIR = path.resolve(__dirname, "..", "export", "raw");

// Procura um Chrome/Edge ja instalado no Windows para evitar o download do
// Chromium do Puppeteer (que costuma ser removido por antivirus). Pode ser
// sobrescrito pela variavel de ambiente CHROME_PATH.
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

const browserPath = findBrowser();

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function sanitizeNumber(value) {
  // Mantem apenas digitos para garantir um nome de arquivo valido.
  return String(value || "").replace(/[^0-9]/g, "");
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

const client = new Client({
  authStrategy: new LocalAuth(),
  puppeteer: {
    headless: true,
    executablePath: browserPath,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  },
});

client.on("qr", (qr) => {
  console.log("\nEscaneie o QR Code no WhatsApp (Aparelhos conectados):\n");
  qrcode.generate(qr, { small: true });
  // Salva tambem como PNG, caso o terminal nao renderize bem o QR em ASCII.
  QRImage.toFile(QR_PNG, qr, { width: 400 }, (err) => {
    if (err) {
      console.error("Nao foi possivel salvar o PNG do QR:", err.message);
    } else {
      console.log(`\nQR Code tambem salvo em: ${QR_PNG}`);
    }
  });
});

client.on("authenticated", () => {
  console.log("Autenticado. Sessao salva localmente.");
});

client.on("auth_failure", (msg) => {
  console.error("Falha de autenticacao:", msg);
});

client.on("ready", async () => {
  console.log("Conectado! Carregando conversas...");
  ensureDir(RAW_DIR);

  try {
    const owner = (client.info && client.info.pushname) || null;
    const chats = await client.getChats();
    const individuais = chats.filter((c) => !c.isGroup);
    console.log(`Encontradas ${individuais.length} conversas individuais.`);

    let ok = 0;
    for (let i = 0; i < individuais.length; i++) {
      const chat = individuais[i];
      const numero = await resolveNumber(chat);
      const rotulo = `${i + 1}/${individuais.length} (${numero || "sem-numero"})`;

      if (!numero) {
        console.warn(`  - Pulando conversa sem numero: ${rotulo}`);
        continue;
      }

      try {
        // limit: Infinity tenta carregar o maximo de historico disponivel.
        const messages = await chat.fetchMessages({ limit: Infinity });

        const payload = {
          number: numero,
          name: chat.name || null,
          owner,
          messageCount: messages.length,
          messages: messages.map((m) => ({
            timestamp: m.timestamp, // segundos
            fromMe: m.fromMe,
            author: m.author || m.from || null,
            type: m.type,
            body: m.body || "",
            hasMedia: m.hasMedia || false,
          })),
        };

        const file = path.join(RAW_DIR, `${numero}.json`);
        fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf-8");
        ok++;
        console.log(`  ok ${rotulo} -> ${messages.length} mensagens`);
      } catch (err) {
        console.error(`  ERRO ${rotulo}:`, err.message);
      }
    }

    console.log(`\nConcluido: ${ok}/${individuais.length} conversas exportadas em ${RAW_DIR}`);
  } catch (err) {
    console.error("Erro ao carregar conversas:", err);
  } finally {
    await client.destroy();
    process.exit(0);
  }
});

console.log("Inicializando cliente do WhatsApp...");
client.initialize();
