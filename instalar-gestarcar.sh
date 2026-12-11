#!/usr/bin/env bash
# Instala o GestarCar na VPS (Ubuntu 24.04), com Node 22, PM2, Nginx e HTTPS.
# Uso (como root):  bash instalar-gestarcar.sh
# Pode rodar de novo quantas vezes quiser: ele só atualiza o que já existe.
set -euo pipefail

# ====== AJUSTE AQUI ======
DOMINIO="gestarcar.concordiainformatica.dev.br"
EMAIL_SSL="david@concordiainformatica.dev.br"
REPO="https://github.com/davidinfohelp/GestarCar.git"
PASTA="/opt/gestarcar"
PORTA=3000
# =========================

echo "==> Instalando pacotes do sistema"
apt-get update -y
apt-get install -y curl git nginx certbot python3-certbot-nginx ca-certificates

if ! command -v node >/dev/null || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 22 ]; then
  echo "==> Instalando Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
command -v pm2 >/dev/null || npm install -g pm2

echo "==> Baixando/atualizando o GestarCar"
if [ -d "$PASTA/.git" ]; then
  git -C "$PASTA" pull --ff-only
else
  git clone "$REPO" "$PASTA"
fi
cd "$PASTA"
npm install --omit=dev

if [ ! -f .env ]; then
  cat > .env <<EOF
PORT=$PORTA
PUBLIC_URL=https://$DOMINIO
# Copie os valores abaixo do Render (GestarCar > Environment)
TURSO_ORG=
TURSO_API_TOKEN=
TURSO_GROUP_TOKEN=
TURSO_MASTER_URL=
MASTER_SENHA=
ASAAS_API_KEY=
ASAAS_WEBHOOK_TOKEN=
ASAAS_AMBIENTE=producao
EOF
  chmod 600 .env
  echo
  echo "!! Criei o arquivo $PASTA/.env. Preencha com:  nano $PASTA/.env"
  echo "!! Depois rode este script de novo."
  exit 0
fi

echo "==> Iniciando com PM2"
pm2 delete gestarcar >/dev/null 2>&1 || true
pm2 start server.js --name gestarcar --node-args="--no-warnings --env-file=$PASTA/.env"
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null

echo "==> Configurando Nginx"
cat > /etc/nginx/sites-available/gestarcar <<EOF
server {
    listen 80;
    server_name $DOMINIO;
    client_max_body_size 10M;
    location / {
        proxy_pass http://127.0.0.1:$PORTA;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
ln -sf /etc/nginx/sites-available/gestarcar /etc/nginx/sites-enabled/gestarcar
nginx -t && systemctl reload nginx

# Libera 80/443 só se o firewall estiver ligado (não mexe no SSH nem no RustDesk)
if ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 80/tcp && ufw allow 443/tcp
fi

echo "==> Gerando certificado HTTPS"
certbot --nginx -d "$DOMINIO" -m "$EMAIL_SSL" --agree-tos --redirect -n || \
  echo "!! O HTTPS falhou. Confira se o DNS de $DOMINIO já aponta para este IP e rode o script de novo."

echo
sleep 2
curl -s "http://127.0.0.1:$PORTA/health" && echo
echo "Pronto. Abra https://$DOMINIO/health  (deve mostrar \"banco\":\"turso\")"
