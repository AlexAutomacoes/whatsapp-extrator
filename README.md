# Extrator de Conversas do WhatsApp

Conecta ao WhatsApp via **QR Code** e exporta o histórico de cada **conversa individual**
em arquivos `.txt`, um por número de contato.

Arquitetura híbrida:

- **`connector/`** (Node.js + `whatsapp-web.js`): faz o login por QR Code, lê as conversas
  e despeja cada uma em `export/raw/<numero>.json`.
- **`extractor.py`** (Python, só biblioteca padrão): lê os JSON e gera `output/<numero>.txt`.

Há **dois modos de uso** do conector:

- **Modo terminal** (`npm start`): mostra o QR no terminal e exporta os JSON. Depois você
  roda o `extractor.py` manualmente.
- **Modo web** (`npm run web`): sobe uma página em `http://localhost:3000` que exibe o QR,
  acompanha a **extração em tempo real** (barra de progresso) e, ao final, **roda o
  `extractor.py` automaticamente** e oferece os `.txt` para download.

---

## ⚠️ Aviso importante

Automação **não-oficial** do WhatsApp **viola os Termos de Uso** e pode resultar em
**banimento do número**. Use por sua conta e risco e, de preferência, com um **número
secundário** para testes.

> **Limitação de histórico:** o WhatsApp Web (multi-device) só sincroniza uma janela de
> mensagens recentes. "Tudo disponível" significa tudo o que o WhatsApp Web carregar — não
> há garantia de anos de histórico antigo.

---

## Pré-requisitos

- **Node.js 18+**
- **Python 3.9+**
- Um celular com WhatsApp para escanear o QR Code.

## Como usar — Modo web (recomendado)

```bash
cd connector
npm install
npm run web
```

Abra **http://localhost:3000** no navegador. Escaneie o QR exibido na página
(WhatsApp → Aparelhos conectados → Conectar um aparelho) e acompanhe a barra de
progresso. Ao concluir, os `.txt` ficam disponíveis para download na própria página
(e em `output/`), inclusive como **.zip**.

A página pode ficar rodando: se o WhatsApp for **desconectado** (aparelho removido pelo
celular), ela detecta e mostra o botão **"Gerar novo QR Code"** para reconectar — útil
para conectar outro número sem reiniciar o servidor.

---

## Como usar — Modo terminal

### 1. Conectar e exportar (Node)

```bash
cd connector
npm install
npm start
```

- Um QR Code aparece no terminal. No celular: **WhatsApp → Aparelhos conectados →
  Conectar um aparelho** e escaneie.
- A sessão fica salva (`connector/.wwebjs_auth/`), então nas próximas vezes não pede o QR
  de novo.
- Ao final, os JSON brutos estarão em `export/raw/`.

### 2. Gerar os .txt (Python)

```bash
cd ..
python extractor.py
```

Os arquivos finais ficam em `output/`, um por número (ex.: `output/5511999998888.txt`).

> No modo web, ao final há também o botão **"Baixar tudo (.zip)"**, que empacota
> todos os `.txt` em um único arquivo.

## Formato de cada `.txt`

Igual ao "Exportar conversa" do WhatsApp: `DD/MM/AAAA HH:MM - Remetente: mensagem`.

```
14/03/2025 09:12 - Você: Oi! Tudo bem?
14/03/2025 09:13 - João: Tudo e você?
14/03/2025 09:15 - João: Bora marcar aquele café?
14/03/2025 09:16 - João: <Mídia oculta>
```

- O nome do **dono** (mensagens enviadas por você) vem do seu perfil do WhatsApp.
  Se rodar o `extractor.py` sozinho sobre JSON antigos sem esse dado, defina o nome com
  a variável de ambiente `OWNER_NAME` (ex.: `OWNER_NAME="Seu Nome" python extractor.py`).
- Mensagens de sistema (aviso de criptografia, chamadas) aparecem sem remetente.
- Mídia (áudio, imagem, etc.) aparece como `<Mídia oculta>` — o conteúdo em si não é baixado.

## Estrutura

```
Extrator/
├── connector/
│   ├── index.js          # modo terminal (QR no terminal)
│   ├── server.js         # modo web (Express + Socket.IO + ZIP)
│   └── public/index.html # página: QR + progresso + download
├── export/raw/           # JSON bruto por conversa (gerado)
├── output/               # .txt finais por número (gerado)
├── extractor.py          # extrator Python
└── README.md
```
