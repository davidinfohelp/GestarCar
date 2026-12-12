#!/usr/bin/env bash
# Instala o backup diário do GestarCar na VPS (rode como root).
#   bash /opt/gestarcar/backup/instalar-backup.sh
# Roda todo dia às 03:17 (horário de Fortaleza). Se a VPS estiver desligada nesse horário,
# roda assim que ligar. Não mexe no sistema que está no ar: só lê os bancos.
set -euo pipefail

APP=/opt/gestarcar
NODE=$(command -v node)
[ -n "$NODE" ] || { echo "Node não encontrado"; exit 1; }
[ -f "$APP/.env" ] || { echo "Não achei $APP/.env"; exit 1; }

mkdir -p /opt/backups/gestarcar && chmod 700 /opt/backups /opt/backups/gestarcar

# rclone (cópia para o Google Drive)
if ! command -v rclone >/dev/null; then
  apt-get update -qq && apt-get install -y -qq rclone unzip
fi

# Variáveis do backup, separadas do .env do sistema
if [ ! -f /etc/gestarcar-backup.env ]; then
  cat > /etc/gestarcar-backup.env <<'EOF'
BACKUP_DIR=/opt/backups/gestarcar
BACKUP_DIAS=14
# Descomente depois de configurar o Drive (passo 2 do LEIA-ME):
#BACKUP_RCLONE_DEST=gdrive:Backups/GestarCar
BACKUP_RCLONE_DIAS=60
EOF
  chmod 600 /etc/gestarcar-backup.env
fi

cat > /etc/systemd/system/gestarcar-backup.service <<EOF
[Unit]
Description=Backup do GestarCar (bancos + fotos)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=$APP
EnvironmentFile=$APP/.env
EnvironmentFile=/etc/gestarcar-backup.env
ExecStart=$NODE --no-warnings $APP/backup/backup.js
Nice=10
EOF

cat > /etc/systemd/system/gestarcar-backup.timer <<'EOF'
[Unit]
Description=Backup diário do GestarCar

[Timer]
OnCalendar=*-*-* 03:17:00 America/Fortaleza
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now gestarcar-backup.timer
echo
echo "Rodando o primeiro backup agora..."
systemctl start gestarcar-backup.service || true
journalctl -u gestarcar-backup.service -n 15 --no-pager -o cat
echo
systemctl list-timers gestarcar-backup.timer --no-pager | head -2
ls -lh /opt/backups/gestarcar
