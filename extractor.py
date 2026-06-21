"""Le os JSON brutos exportados pelo conector e gera um .txt por numero,
no mesmo formato do "Exportar conversa" do WhatsApp:

    DD/MM/AAAA HH:MM - Remetente: mensagem

Mensagens de sistema (aviso de criptografia, chamadas, etc.) saem sem remetente.
O nome do dono (mensagens enviadas por voce) vem do campo `owner` do JSON; se
ausente, usa a variavel de ambiente OWNER_NAME ou "Eu".

Uso:
    python extractor.py
"""

import json
import os
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
RAW_DIR = BASE_DIR / "export" / "raw"
OUTPUT_DIR = BASE_DIR / "output"

DEFAULT_OWNER = os.environ.get("OWNER_NAME", "Eu")

# Tipos de mensagem que sao de sistema/notificacao (sem remetente nominal).
SYSTEM_TYPES = {
    "e2e_notification", "notification", "notification_template", "gp2",
    "group_notification", "call_log", "protocol", "ciphertext", "revoked",
}


def format_timestamp(ts):
    """Converte timestamp do WhatsApp (segundos) em DD/MM/AAAA HH:MM."""
    try:
        return datetime.fromtimestamp(int(ts)).strftime("%d/%m/%Y %H:%M")
    except (TypeError, ValueError, OSError):
        return "00/00/0000 00:00"


def message_text(msg):
    """Texto da mensagem; mídia sem legenda vira marcador padrão do WhatsApp."""
    body = (msg.get("body") or "").strip()
    if not body and msg.get("hasMedia"):
        return "<Mídia oculta>"
    return body


def format_message(msg, contact_name, owner_name):
    quando = format_timestamp(msg.get("timestamp"))
    texto = message_text(msg)

    # Mensagens de sistema: sem remetente.
    if msg.get("type") in SYSTEM_TYPES:
        return f"{quando} - {texto}" if texto else None

    if not texto:
        return None  # ignora mensagens vazias (ex.: apagadas)

    remetente = owner_name if msg.get("fromMe") else contact_name
    return f"{quando} - {remetente}: {texto}"


def process_file(json_path):
    data = json.loads(json_path.read_text(encoding="utf-8"))
    numero = str(data.get("number") or json_path.stem)
    contact_name = data.get("name") or numero
    owner_name = data.get("owner") or DEFAULT_OWNER
    messages = data.get("messages") or []

    messages.sort(key=lambda m: m.get("timestamp") or 0)

    linhas = []
    for m in messages:
        linha = format_message(m, contact_name, owner_name)
        if linha is not None:
            linhas.append(linha)

    out_path = OUTPUT_DIR / f"{numero}.txt"
    out_path.write_text(("\n".join(linhas) + "\n") if linhas else "", encoding="utf-8")
    return out_path, len(linhas)


def main():
    if not RAW_DIR.exists():
        print(f"Pasta nao encontrada: {RAW_DIR}")
        print("Rode primeiro o conector (cd connector && npm start  ou  npm run web).")
        return

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    arquivos = sorted(RAW_DIR.glob("*.json"))
    if not arquivos:
        print(f"Nenhum JSON encontrado em {RAW_DIR}.")
        return

    total = 0
    for json_path in arquivos:
        try:
            out_path, n = process_file(json_path)
            total += 1
            print(f"ok {out_path.name} ({n} linhas)")
        except Exception as err:  # noqa: BLE001
            print(f"ERRO em {json_path.name}: {err}")

    print(f"\nConcluido: {total} arquivo(s) gerado(s) em {OUTPUT_DIR}")


if __name__ == "__main__":
    main()
