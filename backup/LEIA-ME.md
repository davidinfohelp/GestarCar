# Backup do GestarCar

Todo dia às 03:17 (Fortaleza) a VPS copia:
- o banco principal (empresas, usuários, pagamentos);
- o banco de cada lava-jato (OS, clientes, agenda, vistorias…);
- as fotos de antes/depois.

Cada cópia é conferida (mesma quantidade de linhas em todas as tabelas e `integrity_check`).
O token usado no Turso é **somente leitura** e vale 1 dia: o backup não altera nada.

Onde fica:
- VPS: `/opt/backups/gestarcar` — últimos 14 dias
- Google Drive: pasta `Backups/GestarCar` — últimos 60 dias
- Turso (grátis): voltar a qualquer momento das últimas 24 h

## 1. Instalar na VPS

```bash
cd /opt/gestarcar && git pull && bash backup/instalar-backup.sh
```

## 2. Ligar o Google Drive

No **PC (PowerShell)**:
```powershell
winget install Rclone.Rclone
rclone authorize "drive" "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ=="
```
O navegador abre: entre na conta Google e permita. O rclone só enxerga os arquivos que ele mesmo criar no Drive.
Ele mostra um código entre `--->` e `<---End paste`. Copie só o `{...}`.

Na **VPS**:
```bash
rclone config create gdrive drive scope=drive.file token='COLE_AQUI_O_{...}'
sed -i 's/^#BACKUP_RCLONE_DEST/BACKUP_RCLONE_DEST/' /etc/gestarcar-backup.env
systemctl start gestarcar-backup && journalctl -u gestarcar-backup -n 12 --no-pager -o cat
```

## Comandos úteis

```bash
systemctl start gestarcar-backup                     # fazer um backup agora
journalctl -u gestarcar-backup -n 30 --no-pager      # ver como foram os últimos
systemctl list-timers gestarcar-backup.timer         # próximo horário
ls -lh /opt/backups/gestarcar                        # backups na VPS
rclone ls gdrive:Backups/GestarCar                   # backups no Drive
```

## Restaurar

Cada `.tar.gz` tem `bancos/master.db`, `bancos/empresas/<id>-<nome>.db`, `fotos/` e `resumo.json`.
Os `.db` são SQLite comuns (abrem no DB Browser for SQLite).

- **Um lava-jato apagou algo hoje:** use o ponto no tempo do Turso (últimas 24 h), no painel do Turso.
- **Mais antigo, ou a VPS caiu:** pegue o arquivo do dia, extraia, e suba o banco no Turso com
  `turso db import bancos/empresas/<arquivo>.db` (cria um banco novo); depois aponte o `db_url`
  da empresa no `master` para ele. Fotos: extraia `fotos/` em `/opt/gestarcar/data/fotos`.
  Faça isso com calma, de preferência com ajuda — o backup original nunca é alterado.
