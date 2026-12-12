#!/usr/bin/env node
/**
 * Backup do GestarCar: banco principal + banco de cada lava-jato + fotos.
 *
 * Uso na VPS (lê o mesmo .env do sistema):
 *   node --env-file=/opt/gestarcar/.env backup/backup.js
 *
 * O que faz:
 *  1. Copia cada banco para um arquivo SQLite comum (abre em qualquer programa de SQLite).
 *     No Turso usa um token SOMENTE LEITURA, válido por 1 dia: o backup não altera nada.
 *  2. Confere a cópia: compara a quantidade de linhas de cada tabela e roda integrity_check.
 *  3. Junta tudo (bancos + fotos + resumo.json) num arquivo gestarcar-AAAA-MM-DD_HHMM.tar.gz
 *  4. Apaga backups com mais de BACKUP_DIAS dias (padrão 14).
 *  5. Opcional: copia para fora da VPS (Google Drive via rclone e/ou Telegram).
 *
 * Variáveis (todas opcionais além das do sistema):
 *   BACKUP_DIR           pasta dos backups (padrão /opt/backups/gestarcar)
 *   BACKUP_DIAS          quantos dias guardar na VPS (padrão 14)
 *   BACKUP_RCLONE_DEST   destino do rclone, ex.: gdrive:Backups/GestarCar
 *   BACKUP_RCLONE_DIAS   quantos dias guardar no destino (padrão 60)
 *   BACKUP_TELEGRAM_TOKEN e BACKUP_TELEGRAM_CHAT  envia só os bancos (sem fotos) pelo bot
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const TURSO = {
    org: process.env.TURSO_ORG,
    apiToken: process.env.TURSO_API_TOKEN,
    group: process.env.TURSO_GROUP || 'default',
    masterUrl: process.env.TURSO_MASTER_URL,
    apiBase: process.env.TURSO_API_BASE || 'https://api.turso.tech'
};
const MODO_TURSO = Boolean(TURSO.org && TURSO.apiToken && TURSO.masterUrl);
const APP_DIR = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(APP_DIR, 'data');
const FOTOS_DIR = process.env.FOTOS_DIR || path.join(DATA_DIR, 'fotos');
const BACKUP_DIR = process.env.BACKUP_DIR || '/opt/backups/gestarcar';
const BACKUP_DIAS = Number(process.env.BACKUP_DIAS || 14);

const log = (...a) => console.log(new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 19).replace('T', ' '), ...a);

/* ---------- Leitura do Turso (HTTP, protocolo Hrana) ---------- */

function valorLocal(c) {
    if (!c || c.type === 'null') return null;
    if (c.type === 'integer') {
        const n = BigInt(c.value);
        return n >= BigInt(Number.MIN_SAFE_INTEGER) && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
    }
    if (c.type === 'float') return Number(c.value);
    if (c.type === 'blob') return Buffer.from(c.base64 || '', 'base64');
    return c.value;
}

class LeitorTurso {
    constructor(url, token) {
        const host = url.replace(/^libsql:\/\//, '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
        this.endpoint = /^http:\/\//.test(url) ? `${url.replace(/\/+$/, '')}/v2/pipeline` : `https://${host}/v2/pipeline`;
        this.token = token;
    }
    async consulta(sql, args = []) {
        const arg = v => v === null ? { type: 'null' }
            : Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'text', value: String(v) };
        for (let tentativa = 1; ; tentativa++) {
            try {
                const res = await fetch(this.endpoint, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ requests: [{ type: 'execute', stmt: { sql, args: args.map(arg) } }, { type: 'close' }] })
                });
                if (!res.ok) throw new Error(`Turso respondeu ${res.status}: ${(await res.text()).slice(0, 200)}`);
                const r = (await res.json()).results[0];
                if (r.type !== 'ok') throw new Error(r.error?.message || 'erro no Turso');
                const result = r.response.result;
                return { cols: result.cols.map(c => c.name), rows: result.rows.map(row => row.map(valorLocal)) };
            } catch (e) {
                if (tentativa >= 4) throw e;
                await new Promise(ok => setTimeout(ok, 1500 * tentativa));
            }
        }
    }
}

async function tursoApi(metodo, rota) {
    const res = await fetch(`${TURSO.apiBase}/v1/organizations/${TURSO.org}${rota}`, {
        method: metodo, headers: { Authorization: `Bearer ${TURSO.apiToken}` }
    });
    const texto = await res.text();
    if (!res.ok) throw new Error(`API do Turso (${res.status}): ${texto.slice(0, 200)}`);
    return texto ? JSON.parse(texto) : {};
}

const ident = n => '"' + String(n).replace(/"/g, '""') + '"';

// Copia um banco do Turso para um arquivo SQLite local e devolve as contagens por tabela
async function copiarTurso(leitor, arquivo) {
    const esquema = (await leitor.consulta(
        `SELECT type, name, sql FROM sqlite_master
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_litestream%' AND name NOT LIKE 'libsql_%'
         ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`)).rows;
    const db = new DatabaseSync(arquivo);
    const contagens = {};
    try {
        const tabelas = esquema.filter(e => e[0] === 'table');
        for (const [, , sql] of tabelas) db.exec(sql);
        for (const [, nome] of tabelas) {
            const semRowid = /WITHOUT\s+ROWID/i.test(esquema.find(e => e[1] === nome)[2]);
            let total = 0, ultimo = null;
            db.exec('BEGIN');
            for (;;) {
                // páginas de 500 linhas para não estourar o limite de resposta do Turso
                const r = semRowid
                    ? await leitor.consulta(`SELECT * FROM ${ident(nome)} LIMIT 500 OFFSET ?`, [total])
                    : await leitor.consulta(
                        `SELECT rowid AS __rowid__, * FROM ${ident(nome)} ${ultimo === null ? '' : 'WHERE rowid > ?'} ORDER BY rowid LIMIT 500`,
                        ultimo === null ? [] : [ultimo]);
                if (!r.rows.length) break;
                const cols = semRowid ? r.cols : ['rowid', ...r.cols.slice(1)];
                const ins = db.prepare(`INSERT INTO ${ident(nome)} (${cols.map(ident).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
                for (const linha of r.rows) ins.run(...linha);
                total += r.rows.length;
                if (!semRowid) ultimo = r.rows[r.rows.length - 1][0];
                if (r.rows.length < 500) break;
            }
            db.exec('COMMIT');
            contagens[nome] = total;
        }
        for (const [, , sql] of esquema.filter(e => e[0] !== 'table')) db.exec(sql);
    } finally { db.close(); }
    // confere: o Turso precisa ter a mesma contagem de linhas (as linhas novas de agora são toleradas)
    const conf = new DatabaseSync(arquivo, { readOnly: true });
    try {
        const ok = conf.prepare('PRAGMA integrity_check').get();
        if (Object.values(ok)[0] !== 'ok') throw new Error('integrity_check falhou em ' + path.basename(arquivo));
        for (const [nome, n] of Object.entries(contagens)) {
            const local = conf.prepare(`SELECT COUNT(*) AS n FROM ${ident(nome)}`).get().n;
            if (local !== n) throw new Error(`${path.basename(arquivo)}: ${nome} tem ${local} linhas na cópia e ${n} lidas`);
        }
    } finally { conf.close(); }
    return contagens;
}

// Modo local (ambiente de teste): VACUUM INTO gera uma cópia consistente mesmo com o sistema rodando
function copiarLocal(origem, arquivo) {
    const db = new DatabaseSync(origem, { readOnly: true });
    try { db.exec(`VACUUM INTO '${arquivo.replace(/'/g, "''")}'`); } finally { db.close(); }
    const c = new DatabaseSync(arquivo, { readOnly: true });
    try {
        const contagens = {};
        for (const { name } of c.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all())
            contagens[name] = c.prepare(`SELECT COUNT(*) AS n FROM ${ident(name)}`).get().n;
        return contagens;
    } finally { c.close(); }
}

/* ---------- Envio para fora da VPS ---------- */

function enviarRclone(arquivoTgz) {
    const dest = process.env.BACKUP_RCLONE_DEST;
    if (!dest) return null;
    const dias = Number(process.env.BACKUP_RCLONE_DIAS || 60);
    execFileSync('rclone', ['copy', arquivoTgz, dest, '--retries', '5'], { stdio: 'inherit' });
    execFileSync('rclone', ['delete', dest, '--min-age', `${dias}d`, '--include', 'gestarcar-*.tar.gz'], { stdio: 'inherit' });
    return dest;
}

async function enviarTelegram(arquivo, legenda) {
    const token = process.env.BACKUP_TELEGRAM_TOKEN, chat = process.env.BACKUP_TELEGRAM_CHAT;
    if (!token || !chat) return null;
    if (fs.statSync(arquivo).size > 49 * 1024 * 1024) throw new Error('arquivo dos bancos passou de 49 MB; o Telegram não aceita');
    const form = new FormData();
    form.append('chat_id', chat);
    form.append('caption', legenda);
    form.append('document', new Blob([fs.readFileSync(arquivo)]), path.basename(arquivo));
    const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form });
    if (!res.ok) throw new Error('Telegram respondeu ' + res.status + ': ' + (await res.text()).slice(0, 200));
    return 'telegram';
}

async function avisarFalha(msg) {
    const token = process.env.BACKUP_TELEGRAM_TOKEN, chat = process.env.BACKUP_TELEGRAM_CHAT;
    if (!token || !chat) return;
    try {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chat, text: '⚠️ Backup do GestarCar FALHOU: ' + msg })
        });
    } catch { /* sem aviso, o erro já fica no log */ }
}

/* ---------- Principal ---------- */

async function principal() {
    const agora = new Date(Date.now() - 3 * 3600000);            // horário de Fortaleza
    const carimbo = agora.toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    const nome = `gestarcar-${carimbo}`;
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const trabalho = fs.mkdtempSync(path.join(BACKUP_DIR, '.tmp-'));
    const pastaBancos = path.join(trabalho, 'bancos');
    fs.mkdirSync(path.join(pastaBancos, 'empresas'), { recursive: true });
    const resumo = { criado_em: new Date().toISOString(), modo: MODO_TURSO ? 'turso' : 'local', master: null, empresas: [] };

    try {
        log(`Backup ${nome} (${resumo.modo})`);
        let abrir, empresas;
        if (MODO_TURSO) {
            const t = await tursoApi('POST', `/groups/${encodeURIComponent(TURSO.group)}/auth/tokens?expiration=1d&authorization=read-only`);
            if (!t.jwt) throw new Error('o Turso não devolveu o token de leitura');
            abrir = url => new LeitorTurso(url, t.jwt);
            resumo.master = await copiarTurso(abrir(TURSO.masterUrl), path.join(pastaBancos, 'master.db'));
            empresas = (await abrir(TURSO.masterUrl).consulta('SELECT id, nome, db_nome, db_url FROM empresas ORDER BY id')).rows
                .map(([id, nome, db_nome, db_url]) => ({ id, nome, db_nome, db_url }));
        } else {
            resumo.master = copiarLocal(path.join(DATA_DIR, 'master.db'), path.join(pastaBancos, 'master.db'));
            const m = new DatabaseSync(path.join(DATA_DIR, 'master.db'), { readOnly: true });
            empresas = m.prepare('SELECT id, nome, db_nome, db_url FROM empresas ORDER BY id').all().map(r => ({ ...r }));
            m.close();
        }
        log(`Banco principal OK: ${resumo.master.empresas || 0} empresas, ${resumo.master.usuarios || 0} usuários`);

        const falhas = [];
        for (const e of empresas) {
            if (!e.db_url) continue;
            const arq = path.join(pastaBancos, 'empresas', `${e.id}-${e.db_nome || 'empresa'}.db`);
            try {
                const c = MODO_TURSO ? await copiarTurso(abrir(e.db_url), arq) : copiarLocal(e.db_url, arq);
                resumo.empresas.push({ id: e.id, nome: e.nome, db_nome: e.db_nome, arquivo: path.basename(arq), linhas: c });
                log(`  ${e.id} ${e.nome}: ${c.os || 0} OS, ${c.clientes || 0} clientes, ${c.agendamentos || 0} agendamentos`);
            } catch (err) {
                falhas.push(`${e.id} ${e.nome}: ${err.message}`);
                log(`  ERRO ${e.id} ${e.nome}: ${err.message}`);
            }
        }
        if (falhas.length) throw new Error(`${falhas.length} banco(s) não copiados:\n` + falhas.join('\n'));

        fs.writeFileSync(path.join(trabalho, 'resumo.json'), JSON.stringify(resumo, null, 2));

        // arquivo só dos bancos (pequeno, para o Telegram) e o completo com as fotos
        const tgzBancos = path.join(BACKUP_DIR, `${nome}-bancos.tar.gz`);
        const tgz = path.join(BACKUP_DIR, `${nome}.tar.gz`);
        execFileSync('tar', ['czf', tgzBancos + '.parcial', '-C', trabalho, 'bancos', 'resumo.json']);
        const comFotos = fs.existsSync(FOTOS_DIR);
        execFileSync('tar', ['czf', tgz + '.parcial', '-C', trabalho, 'bancos', 'resumo.json',
            ...(comFotos ? ['-C', path.dirname(FOTOS_DIR), path.basename(FOTOS_DIR)] : [])]);
        execFileSync('tar', ['tzf', tgz + '.parcial'], { stdio: 'ignore' });   // confere se o arquivo abre
        fs.renameSync(tgzBancos + '.parcial', tgzBancos);
        fs.renameSync(tgz + '.parcial', tgz);
        fs.chmodSync(tgz, 0o600); fs.chmodSync(tgzBancos, 0o600);
        const mb = f => (fs.statSync(f).size / 1048576).toFixed(1) + ' MB';
        log(`Arquivo: ${tgz} (${mb(tgz)}; só bancos: ${mb(tgzBancos)})${comFotos ? '' : ' — sem pasta de fotos'}`);

        // limpeza dos antigos na VPS
        const limite = Date.now() - BACKUP_DIAS * 86400000;
        for (const f of fs.readdirSync(BACKUP_DIR)) {
            if (/^gestarcar-.*\.tar\.gz$/.test(f) && fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs < limite) {
                fs.unlinkSync(path.join(BACKUP_DIR, f));
                log('Apagado (antigo): ' + f);
            }
        }

        const destinos = [];
        const r = enviarRclone(tgz); if (r) { destinos.push(r); log('Copiado para ' + r); }
        const t = await enviarTelegram(tgzBancos, `Backup GestarCar ${carimbo.replace('_', ' ')} · ${resumo.empresas.length} lava-jatos`);
        if (t) { destinos.push(t); log('Enviado pelo Telegram'); }
        log('Backup concluído' + (destinos.length ? ' e copiado para fora da VPS.' : ' (só na VPS).'));
    } finally {
        fs.rmSync(trabalho, { recursive: true, force: true });
    }
}

principal().catch(async e => {
    log('FALHOU: ' + e.message);
    await avisarFalha(e.message);
    process.exit(1);
});
