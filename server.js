const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const bancos = require('./lib/db');
const { gerarReciboPDF } = require('./lib/pdf');
const assinatura = require('./lib/assinatura');
const email = require('./lib/email');
const { limpaAvarias, lerAvarias } = require('./lib/avarias');
const caixa = require('./lib/caixa');

const app = express();
const PORT = process.env.PORT || 3000;
const TZ = 'America/Fortaleza';            // horário do Ceará (UTC-3, sem horário de verão)
const OFFSET_MS = -3 * 3600 * 1000;
const SESSAO_DIAS = 30;

app.set('trust proxy', true);
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* =========================================================
   Permissões
   ========================================================= */

const PERMISSOES = {
    os: 'Registrar atendimentos e emitir recibos',
    clientes: 'Cadastrar e editar clientes',
    relatorios: 'Ver caixa e relatórios',
    usuarios: 'Criar e editar usuários',
    config: 'Alterar dados do lava-jato e produtos',
    caixa: 'Lançar despesas e fechar o caixa',
    cancelar: 'Cancelar atendimentos e vendas'
};
const TODAS = Object.keys(PERMISSOES);

function permissoesDe(u) {
    if (u.perfil === 'admin') return TODAS;
    try { return JSON.parse(u.permissoes || '[]').filter(p => TODAS.includes(p)); } catch { return []; }
}

/* =========================================================
   Utilidades
   ========================================================= */

const agoraISO = () => new Date().toISOString();
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const so = (v) => String(v ?? '').trim();
const digitos = (v) => String(v ?? '').replace(/\D/g, '');
const normPlaca = (p) => so(p).toUpperCase().replace(/[^A-Z0-9]/g, '');
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function fmtPlaca(p) {
    const n = normPlaca(p);
    return /^[A-Z]{3}\d{4}$/.test(n) ? n.slice(0, 3) + '-' + n.slice(3) : n;
}

function fmtDataBR(iso) {
    return new Date(iso).toLocaleString('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
}

function hashSenha(senha) {
    const sal = crypto.randomBytes(16).toString('hex');
    const h = crypto.scryptSync(senha, sal, 64).toString('hex');
    return `scrypt$${sal}$${h}`;
}

function confereSenha(senha, guardado) {
    const [alg, sal, h] = String(guardado).split('$');
    if (alg !== 'scrypt' || !sal || !h) return false;
    const teste = crypto.scryptSync(senha, sal, 64);
    const esperado = Buffer.from(h, 'hex');
    return esperado.length === teste.length && crypto.timingSafeEqual(teste, esperado);
}

function validaUsuario(u) {
    return /^[a-z0-9._-]{3,30}$/.test(u);
}

// Código de acesso (gerado pelo suporte no painel master): uso único, vale CODIGO_HORAS horas.
// 12 letras/números sem os parecidos (O/0, I/1, L), ex.: K7QM-2XTR-9HPA
const CODIGO_HORAS = 7 * 24; // 7 dias
const LETRAS_CODIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function novoCodigoRecuperacao() {
    const c = Array.from(crypto.randomBytes(12), b => LETRAS_CODIGO[b % LETRAS_CODIGO.length]).join('');
    return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
}
const normCodigo = (c) => String(c ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function gravarCodigoRecuperacao(usuarioId) {
    const codigo = novoCodigoRecuperacao();
    await bancos.master().run('UPDATE usuarios SET codigo_rec_hash = ?, codigo_rec_expira = ? WHERE id = ?',
        [hashSenha(normCodigo(codigo)), Date.now() + CODIGO_HORAS * 3600000, usuarioId]);
    return codigo;
}

function validaEmail(e) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 120;
}

function validaSenha(s) {
    return typeof s === 'string' && s.length >= 6;
}

// Número de WhatsApp no formato internacional (Brasil)
function foneWhatsApp(fone) {
    let d = digitos(fone);
    if (!d) return null;
    if (d.startsWith('0')) d = d.replace(/^0+/, '');
    if (d.length === 10 || d.length === 11) d = '55' + d;
    if (d.length < 12 || d.length > 13) return null;
    return d;
}

function urlBase(req) {
    return (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

function linkRecibo(req, empresaId, token) {
    return `${urlBase(req)}/recibo/${empresaId}/${token}.pdf`;
}

// Início do período no fuso do Ceará, convertido para ISO UTC
function inicioPeriodo(tipo) {
    const agoraLocal = new Date(Date.now() + OFFSET_MS);
    const meiaNoiteLocal = Date.UTC(agoraLocal.getUTCFullYear(), agoraLocal.getUTCMonth(), agoraLocal.getUTCDate());
    const dias = tipo === 'semanal' ? 6 : tipo === 'mensal' ? 29 : 0;
    return new Date(meiaNoiteLocal - dias * 86400000 - OFFSET_MS).toISOString();
}

// Data e hora atuais no fuso do Ceará: { data: 'AAAA-MM-DD', hora: 'HH:MM' }
function agoraLocal() {
    const iso = new Date(Date.now() + OFFSET_MS).toISOString();
    return { data: iso.slice(0, 10), hora: iso.slice(11, 16) };
}
// Meia-noite local do dia, em ISO UTC
const inicioDoDia = (data) => new Date(Date.parse(data + 'T00:00:00Z') - OFFSET_MS).toISOString();
function somarDias(data, n) {
    return new Date(Date.parse(data + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
const diaDaSemana = (data) => new Date(data + 'T12:00:00Z').getUTCDay(); // 0 = domingo
const dataValida = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T12:00:00Z'));
const horaValida = (h) => /^([01]\d|2[0-3]):[0-5]\d$/.test(h);
const minutos = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

/* ---------- Vistoria de entrada ---------- */

const CHECKLIST_ITENS = [
    'Batido', 'Arranhado', 'Amassado', 'Vidro trincado', 'Farol ou lanterna quebrado',
    'Retrovisor danificado', 'Roda ou pneu danificado', 'Para-choque solto', 'Pintura queimada ou manchada',
    'Objetos de valor no carro'
];

function limpaChecklist(lista) {
    if (!Array.isArray(lista)) return [];
    return [...new Set(lista.map(so).filter(i => CHECKLIST_ITENS.includes(i)))];
}

function lerChecklist(texto) {
    try { return limpaChecklist(JSON.parse(texto || '[]')); } catch { return []; }
}

/* ---------- Fotos (arquivos no disco, fora do banco) ---------- */

const FOTOS_DIR = process.env.FOTOS_DIR || path.join(bancos.DATA_DIR, 'fotos');
const FOTOS_DIAS = Number(process.env.FOTOS_DIAS || 90);      // apagadas depois disso
const FOTOS_MAX = Number(process.env.FOTOS_MAX || 4);         // por tipo (antes / depois) em cada OS
const FOTO_MAX_BYTES = 2.5 * 1024 * 1024;

const pastaFotos = (empresaId) => path.join(FOTOS_DIR, String(Number(empresaId)));
function caminhoFoto(empresaId, arquivo) {
    if (!/^[a-z0-9-]+\.jpg$/.test(arquivo)) throw new ErroHttp(404, 'Foto não encontrada.');
    return path.join(pastaFotos(empresaId), arquivo);
}

async function fotosDaOS(db, osId) {
    return db.all('SELECT id, tipo, arquivo, criado_em FROM fotos WHERE os_id = ? ORDER BY tipo, id', [osId]);
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

class ErroHttp extends Error {
    constructor(status, msg) { super(msg); this.status = status; }
}

/* =========================================================
   Limite simples de tentativas de login (por IP)
   ========================================================= */

const tentativas = new Map();
function checaTentativas(ip) {
    const t = tentativas.get(ip);
    if (t && t.bloqueadoAte > Date.now()) {
        throw new ErroHttp(429, 'Muitas tentativas de login. Espere alguns minutos e tente de novo.');
    }
}
function registraFalha(ip) {
    const t = tentativas.get(ip) || { n: 0, bloqueadoAte: 0 };
    t.n += 1;
    if (t.n >= 8) { t.bloqueadoAte = Date.now() + 5 * 60 * 1000; t.n = 0; }
    tentativas.set(ip, t);
}

/* =========================================================
   Sessão e autenticação
   ========================================================= */

async function criarSessao(usuarioId) {
    const token = crypto.randomBytes(32).toString('hex');
    const expira = Date.now() + SESSAO_DIAS * 86400000;
    await bancos.master().run('INSERT INTO sessoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)',
        [sha256(token), usuarioId, expira]);
    return token;
}

function dadosPublicosUsuario(u) {
    return {
        id: u.id,
        usuario: u.usuario,
        nome: u.nome,
        perfil: u.perfil,
        email: u.email || null,
        permissoes: permissoesDe(u),
        ativo: !!u.ativo
    };
}

const autenticar = wrap(async (req, res, next) => {
    const cab = req.get('authorization') || '';
    const token = cab.startsWith('Bearer ') ? cab.slice(7) : null;
    if (!token) throw new ErroHttp(401, 'Faça login para continuar.');

    const u = await bancos.master().get(
        `SELECT u.*, s.expira_em FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
         WHERE s.token_hash = ?`, [sha256(token)]);
    if (!u || u.expira_em < Date.now() || !u.ativo) {
        throw new ErroHttp(401, 'Sua sessão expirou. Entre de novo.');
    }
    req.usuario = u;
    req.permissoes = permissoesDe(u);
    req.tokenHash = sha256(token);
    req.empresa = await bancos.master().get('SELECT * FROM empresas WHERE id = ?', [u.empresa_id]);
    req.assinatura = assinatura.situacao(req.empresa);

    // Assinatura vencida: só deixa ver a situação, pagar, sair, trocar senha e exportar os dados
    const livres = ['/me', '/logout', '/me/senha'];
    if (!req.assinatura.liberada && !livres.includes(req.path) && !req.path.startsWith('/assinatura') && !req.path.startsWith('/exportar')) {
        throw new ErroHttp(402, req.assinatura.status === 'bloqueada_manual'
            ? 'O acesso deste lava-jato está suspenso. Fale com a Concordia Informática.'
            : 'A assinatura do GestarCar venceu. Renove para continuar usando; seus dados estão guardados.');
    }
    req.db = await bancos.bancoDaEmpresa(u.empresa_id); // banco exclusivo da empresa
    next();
});

const soAdmin = (req, res, next) => req.usuario.perfil === 'admin' ? next()
    : next(new ErroHttp(403, 'Só o administrador do lava-jato pode fazer isso.'));

const exige = (perm) => (req, res, next) => {
    if (!req.permissoes.includes(perm)) {
        return next(new ErroHttp(403, `Seu usuário não tem permissão para: ${PERMISSOES[perm].toLowerCase()}.`));
    }
    next();
};

/* =========================================================
   Rotas públicas
   ========================================================= */

app.get('/health', (req, res) => res.json({ ok: true, banco: bancos.MODO_TURSO ? 'turso' : 'local' }));

// Cadastro aberto: cria a empresa, o banco dela e o administrador
app.post('/api/cadastro', wrap(async (req, res) => {
    const empresaNome = so(req.body.empresa_nome);
    const nome = so(req.body.nome);
    const usuario = so(req.body.usuario).toLowerCase();
    const senha = req.body.senha;
    const telefone = so(req.body.telefone);
    const emailAdm = so(req.body.email).toLowerCase();

    if (empresaNome.length < 2) throw new ErroHttp(400, 'Informe o nome do lava-jato.');
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o seu nome.');
    if (!validaUsuario(usuario)) throw new ErroHttp(400, 'O usuário deve ter de 3 a 30 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado.');
    if (!validaEmail(emailAdm)) throw new ErroHttp(400, 'Informe um e-mail válido. Ele serve para recuperar a senha se você esquecer.');
    if (!validaSenha(senha)) throw new ErroHttp(400, 'A senha precisa ter pelo menos 6 caracteres.');
    if (req.body.aceite_termos !== true) throw new ErroHttp(400, 'Para criar a conta, leia e aceite os Termos de uso e a Política de privacidade.');

    const m = bancos.master();
    if (await m.get('SELECT id FROM usuarios WHERE usuario = ?', [usuario])) {
        throw new ErroHttp(409, `O usuário "${usuario}" já existe. Escolha outro, por exemplo "${usuario}.${digitos(Date.now()).slice(-3)}".`);
    }

    const agora = agoraISO();
    const testeAte = new Date(Date.now() + assinatura.CONFIG.diasTeste * 86400000).toISOString();
    const emp = await m.run('INSERT INTO empresas (nome, criado_em, teste_ate, aceite_termos_em) VALUES (?, ?, ?, ?)',
        [empresaNome, agora, testeAte, agora]);
    let banco;
    try {
        banco = await bancos.criarBancoEmpresa(emp.lastId);
        await m.run('UPDATE empresas SET db_nome = ?, db_url = ? WHERE id = ?', [banco.db_nome, banco.db_url, emp.lastId]);
        const db = await bancos.bancoDaEmpresa(emp.lastId);
        await db.run('INSERT INTO config (id, nome_lavajato, telefone) VALUES (1, ?, ?)', [empresaNome, telefone || null]);
        const u = await m.run(
            `INSERT INTO usuarios (empresa_id, usuario, nome, senha_hash, perfil, permissoes, ativo, criado_em, email)
             VALUES (?, ?, ?, ?, 'admin', ?, 1, ?, ?)`,
            [emp.lastId, usuario, nome, hashSenha(senha), JSON.stringify(TODAS), agoraISO(), emailAdm]);
        const token = await criarSessao(u.lastId);
        const novo = await m.get('SELECT * FROM usuarios WHERE id = ?', [u.lastId]);
        res.status(201).json({ token, usuario: dadosPublicosUsuario(novo) });
    } catch (e) {
        // desfaz o que deu para criar
        await m.run('DELETE FROM usuarios WHERE empresa_id = ?', [emp.lastId]).catch(() => {});
        await m.run('DELETE FROM empresas WHERE id = ?', [emp.lastId]).catch(() => {});
        if (banco) await bancos.removerBancoEmpresa(banco.db_nome, banco.db_url);
        throw e;
    }
}));

app.post('/api/login', wrap(async (req, res) => {
    checaTentativas(req.ip);
    const usuario = so(req.body.usuario).toLowerCase();
    const u = await bancos.master().get('SELECT * FROM usuarios WHERE usuario = ?', [usuario]);
    if (!u || !confereSenha(String(req.body.senha || ''), u.senha_hash)) {
        registraFalha(req.ip);
        throw new ErroHttp(401, 'Usuário ou senha incorretos.');
    }
    if (!u.ativo) throw new ErroHttp(403, 'Este usuário foi desativado. Fale com o administrador do lava-jato.');
    tentativas.delete(req.ip);
    // limpa sessões vencidas de vez em quando
    bancos.master().run('DELETE FROM sessoes WHERE expira_em < ?', [Date.now()]).catch(() => {});
    const token = await criarSessao(u.id);
    res.json({ token, usuario: dadosPublicosUsuario(u) });
}));

// Recibo em PDF (link enviado ao cliente pelo WhatsApp). O token é aleatório e impossível de adivinhar.
app.get('/recibo/:empresaId/:token', wrap(async (req, res) => {
    const empresaId = Number(req.params.empresaId);
    const token = String(req.params.token).replace(/\.pdf$/i, '');
    if (!Number.isInteger(empresaId) || !/^[a-f0-9]{24,64}$/.test(token)) throw new ErroHttp(404, 'Recibo não encontrado.');
    const empresa = await bancos.master().get('SELECT id FROM empresas WHERE id = ?', [empresaId]);
    if (!empresa) throw new ErroHttp(404, 'Recibo não encontrado.');
    const db = await bancos.bancoDaEmpresa(empresaId);
    const os = await db.get('SELECT * FROM os WHERE recibo_token = ?', [token]);
    if (!os) throw new ErroHttp(404, 'Recibo não encontrado.');
    const cfg = await db.get('SELECT * FROM config WHERE id = 1');

    // Fotos de antes e depois vão dentro do PDF (o cliente não precisa de outro link)
    const fotos = [];
    for (const f of await fotosDaOS(db, os.id)) {
        try { fotos.push({ tipo: f.tipo, jpeg: fs.readFileSync(caminhoFoto(empresaId, f.arquivo)) }); }
        catch { /* foto apagada ou expirada */ }
    }

    const pdf = gerarReciboPDF({
        empresa: cfg?.nome_lavajato || 'Lava-jato',
        telefoneEmpresa: cfg?.telefone || '',
        logo: cfg?.logo_url || null,
        valorFormatado: moeda.format(os.valor),
        os: { ...os, data: fmtDataBR(os.data_criacao) },
        checklist: lerChecklist(os.checklist),
        avarias: lerAvarias(os.avarias),
        observacaoEntrada: os.observacao_entrada || '',
        fotos,
        pagamento: os.forma_pagamento === 'a_receber' ? 'A pagar' : caixa.FORMAS[os.forma_pagamento] || '',
        cancelada: !!os.cancelada_em
    });
    res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="recibo-os-${os.id}.pdf"`,
        'Cache-Control': 'no-store', // o recibo pode ser corrigido depois
        'X-Robots-Tag': 'noindex'
    });
    res.send(pdf);
}));

/* =========================================================
   Agendamento online (link público do lava-jato)
   ========================================================= */

const STATUS_OCUPA = ['pedido', 'marcado', 'chegou'];   // ocupam a vaga do horário
const AGENDA_DIAS_FRENTE = 30;

function lerServicos(texto) {
    try { return (JSON.parse(texto || '[]') || []).map(so).filter(Boolean).slice(0, 30); } catch { return []; }
}

function configAgenda(cfg) {
    return {
        online: !!cfg?.agenda_online,
        abre: cfg?.agenda_abre || '07:00',
        fecha: cfg?.agenda_fecha || '17:00',
        intervalo: Number(cfg?.agenda_intervalo) || 60,
        vagas: Number(cfg?.agenda_vagas) || 1,
        dias: String(cfg?.agenda_dias ?? '1,2,3,4,5,6').split(',').filter(d => d !== '').map(Number),
        servicos: lerServicos(cfg?.agenda_servicos)
    };
}

// Horários do dia com a quantidade de vagas livres
async function horariosDoDia(db, ag, data) {
    if (!ag.dias.includes(diaDaSemana(data))) return [];
    const ocupados = await db.all(
        `SELECT hora, COUNT(*) AS n FROM agendamentos WHERE data = ? AND status IN (${STATUS_OCUPA.map(() => '?').join(',')}) GROUP BY hora`,
        [data, ...STATUS_OCUPA]);
    const mapa = Object.fromEntries(ocupados.map(o => [o.hora, o.n]));
    const agora = agoraLocal();
    const lista = [];
    for (let m = minutos(ag.abre); m < minutos(ag.fecha); m += ag.intervalo) {
        const hora = hhmm(m);
        if (data === agora.data && hora <= agora.hora) continue;   // já passou
        lista.push({ hora, livres: Math.max(0, ag.vagas - (mapa[hora] || 0)) });
    }
    return lista;
}

// Acha o lava-jato pelo endereço do link; só responde se a agenda online estiver ligada e a assinatura em dia
async function empresaDoLink(slug) {
    const s = so(slug).toLowerCase();
    if (!/^[a-z0-9-]{3,40}$/.test(s)) throw new ErroHttp(404, 'Link de agendamento não encontrado.');
    const emp = await bancos.master().get('SELECT * FROM empresas WHERE agenda_slug = ?', [s]);
    if (!emp) throw new ErroHttp(404, 'Link de agendamento não encontrado.');
    const db = await bancos.bancoDaEmpresa(emp.id);
    const cfg = await db.get('SELECT * FROM config WHERE id = 1');
    const ag = configAgenda(cfg);
    if (!ag.online || !assinatura.situacao(emp).liberada) {
        throw new ErroHttp(404, 'O agendamento online deste lava-jato está desligado no momento. Chame pelo WhatsApp.');
    }
    return { emp, db, cfg, ag };
}

// Limite de pedidos por IP (evita robôs enchendo a agenda)
const pedidosPorIp = new Map();
function checaPedidos(ip) {
    const agora = Date.now();
    const lista = (pedidosPorIp.get(ip) || []).filter(t => agora - t < 3600000);
    if (lista.length >= 5) throw new ErroHttp(429, 'Você já fez vários pedidos agora há pouco. Tente de novo mais tarde ou chame o lava-jato no WhatsApp.');
    lista.push(agora);
    pedidosPorIp.set(ip, lista);
}

// WhatsApp do suporte (usado no "Esqueci minha senha" da tela de login)
app.get('/api-publica/suporte', (req, res) => res.json({ whatsapp: assinatura.CONFIG.contatoWhatsApp, email_ativo: email.ativo() }));

/* ---------- Esqueci minha senha (link por e-mail) ---------- */

const LINK_MINUTOS = 30;
const pedidosSenha = new Map(); // ip -> horários dos pedidos (limite: 5 por hora)

// Pede o link. A resposta é sempre a mesma, para não revelar quais usuários ou e-mails existem.
app.post('/api-publica/esqueci-senha', wrap(async (req, res) => {
    if (!email.ativo()) throw new ErroHttp(503, 'A recuperação por e-mail ainda não está ligada. Fale com o suporte pelo WhatsApp.');
    const agora = Date.now();
    const lista = (pedidosSenha.get(req.ip) || []).filter(t => t > agora - 3600000);
    if (lista.length >= 5) throw new ErroHttp(429, 'Muitos pedidos seguidos. Espere um pouco e tente de novo.');
    lista.push(agora); pedidosSenha.set(req.ip, lista);

    const login = so(req.body.login).toLowerCase();
    const resposta = { ok: true, mensagem: 'Se o usuário tiver um e-mail cadastrado, enviamos um link para criar a senha nova. Veja a caixa de entrada e o spam.' };
    if (login.length < 3) return res.json(resposta);

    const m = bancos.master();
    const achados = login.includes('@')
        ? await m.all('SELECT * FROM usuarios WHERE lower(email) = ? AND ativo = 1', [login])
        : await m.all('SELECT * FROM usuarios WHERE usuario = ? AND ativo = 1', [login]);

    for (const u of achados.slice(0, 5)) {
        if (!u.email) continue;
        const token = crypto.randomBytes(32).toString('hex');
        await m.run('DELETE FROM redefinicoes WHERE usuario_id = ? OR expira_em < ?', [u.id, agora]);
        await m.run('INSERT INTO redefinicoes (token_hash, usuario_id, expira_em) VALUES (?, ?, ?)',
            [sha256(token), u.id, agora + LINK_MINUTOS * 60000]);
        try {
            await email.enviarRedefinicao({ para: u.email, nome: u.nome, usuario: u.usuario, minutos: LINK_MINUTOS,
                link: `${urlBase(req)}/redefinir.html#${token}` });
        } catch (e) {
            console.error('Falha ao enviar e-mail de senha:', e.message);
            throw new ErroHttp(502, 'Não foi possível enviar o e-mail agora. Tente de novo em instantes ou fale com o suporte.');
        }
    }
    res.json(resposta);
}));

// Sem e-mail: cria a senha nova com o código de acesso que o suporte gerou (usuário + código, uso único)
app.post('/api-publica/recuperar-com-codigo', wrap(async (req, res) => {
    const chave = 'codigo:' + req.ip;
    checaTentativas(chave);
    const m = bancos.master();
    const usuario = so(req.body.usuario).toLowerCase();
    const codigo = normCodigo(req.body.codigo);
    const u = usuario ? await m.get('SELECT * FROM usuarios WHERE usuario = ?', [usuario]) : null;
    if (!u || !u.codigo_rec_hash || codigo.length !== 12 || !confereSenha(codigo, u.codigo_rec_hash)) {
        registraFalha(chave);
        throw new ErroHttp(400, 'Usuário ou código incorretos. Confira e tente de novo.');
    }
    if (!u.codigo_rec_expira || u.codigo_rec_expira < Date.now()) {
        throw new ErroHttp(400, 'Este código venceu. Peça um novo ao suporte.');
    }
    if (!u.ativo) throw new ErroHttp(403, 'Este usuário foi desativado. Fale com o administrador do lava-jato.');
    if (!validaSenha(req.body.nova_senha)) throw new ErroHttp(400, 'A senha nova precisa ter pelo menos 6 caracteres.');
    tentativas.delete(chave);
    await m.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(req.body.nova_senha), u.id]);
    await m.run('DELETE FROM sessoes WHERE usuario_id = ?', [u.id]);   // tira quem estava conectado
    await m.run('DELETE FROM redefinicoes WHERE usuario_id = ?', [u.id]);
    await m.run('UPDATE usuarios SET codigo_rec_hash = NULL, codigo_rec_expira = NULL WHERE id = ?', [u.id]); // uso único
    const token = await criarSessao(u.id);
    res.json({ token, usuario: dadosPublicosUsuario(u), pedir_email: !u.email });
}));

// Confere se o link ainda vale (para a tela mostrar o usuário)
app.post('/api-publica/redefinir-senha/conferir', wrap(async (req, res) => {
    const r = await bancos.master().get(
        `SELECT u.usuario, u.nome FROM redefinicoes r JOIN usuarios u ON u.id = r.usuario_id
         WHERE r.token_hash = ? AND r.expira_em > ? AND u.ativo = 1`, [sha256(so(req.body.token)), Date.now()]);
    if (!r) throw new ErroHttp(400, 'Este link venceu ou já foi usado. Peça um novo em "Esqueci minha senha".');
    res.json(r);
}));

// Cria a senha nova e já entra no sistema
app.post('/api-publica/redefinir-senha', wrap(async (req, res) => {
    const m = bancos.master();
    const th = sha256(so(req.body.token));
    const r = await m.get('SELECT * FROM redefinicoes WHERE token_hash = ? AND expira_em > ?', [th, Date.now()]);
    if (!r) throw new ErroHttp(400, 'Este link venceu ou já foi usado. Peça um novo em "Esqueci minha senha".');
    if (!validaSenha(req.body.nova_senha)) throw new ErroHttp(400, 'A senha nova precisa ter pelo menos 6 caracteres.');
    const u = await m.get('SELECT * FROM usuarios WHERE id = ? AND ativo = 1', [r.usuario_id]);
    if (!u) throw new ErroHttp(400, 'Este usuário está desativado. Fale com o administrador do lava-jato.');
    await m.run('DELETE FROM redefinicoes WHERE usuario_id = ?', [u.id]);          // link só vale uma vez
    await m.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(req.body.nova_senha), u.id]);
    await m.run('DELETE FROM sessoes WHERE usuario_id = ?', [u.id]);               // tira quem estava conectado
    const token = await criarSessao(u.id);
    res.json({ token, usuario: dadosPublicosUsuario(u) });
}));

app.get('/agendar/:slug', (req, res) => res.sendFile(path.join(__dirname, 'public', 'agendar.html')));

app.get('/api-publica/agenda/:slug', wrap(async (req, res) => {
    const { cfg, ag } = await empresaDoLink(req.params.slug);
    const hoje = agoraLocal().data;
    res.json({
        nome: cfg.nome_lavajato,
        logo_url: cfg.logo_url || null,
        telefone: cfg.telefone || null,
        whatsapp: foneWhatsApp(cfg.telefone),
        servicos: ag.servicos,
        dias: ag.dias,
        hoje,
        ate: somarDias(hoje, AGENDA_DIAS_FRENTE)
    });
}));

app.get('/api-publica/agenda/:slug/horarios', wrap(async (req, res) => {
    const { db, ag } = await empresaDoLink(req.params.slug);
    const data = so(req.query.data);
    const hoje = agoraLocal().data;
    if (!dataValida(data) || data < hoje || data > somarDias(hoje, AGENDA_DIAS_FRENTE)) return res.json([]);
    res.json(await horariosDoDia(db, ag, data));
}));

app.post('/api-publica/agenda/:slug', wrap(async (req, res) => {
    const { db, cfg, ag } = await empresaDoLink(req.params.slug);
    const b = req.body || {};
    if (so(b.site)) return res.status(201).json({ ok: true });   // campo invisível: só robô preenche
    const nome = so(b.nome).slice(0, 80);
    const fone = so(b.telefone).slice(0, 20);
    const data = so(b.data), hora = so(b.hora);
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o seu nome.');
    if (digitos(fone).length < 10) throw new ErroHttp(400, 'Informe o seu WhatsApp com DDD.');
    if (!dataValida(data) || !horaValida(hora)) throw new ErroHttp(400, 'Escolha o dia e o horário.');
    // Vários serviços da lista e/ou um pedido escrito pelo cliente
    const marcados = (Array.isArray(b.servicos) ? b.servicos : (b.servico ? [b.servico] : []))
        .map(so).filter(Boolean).slice(0, 10);
    if (marcados.some(s => !ag.servicos.includes(s))) throw new ErroHttp(400, 'Escolha os serviços da lista.');
    const outro = so(b.outro_servico).slice(0, 150);
    if (!marcados.length && !outro) throw new ErroHttp(400, 'Escolha um serviço ou escreva o que precisa ser feito.');
    const servico = [...new Set(marcados), ...(outro ? [outro] : [])].join(' + ').slice(0, 300);

    const hoje = agoraLocal().data;
    if (data < hoje || data > somarDias(hoje, AGENDA_DIAS_FRENTE)) throw new ErroHttp(400, 'Escolha um dia dentro dos próximos 30 dias.');
    const slot = (await horariosDoDia(db, ag, data)).find(h => h.hora === hora);
    if (!slot) throw new ErroHttp(400, 'Esse horário não está disponível. Escolha outro.');
    if (slot.livres < 1) throw new ErroHttp(409, 'Esse horário acabou de ser ocupado. Escolha outro.');

    checaPedidos(req.ip);
    const placa = normPlaca(b.placa).slice(0, 8);
    const v = placa ? await db.get('SELECT cliente_id FROM veiculos WHERE placa = ? ORDER BY id DESC LIMIT 1', [placa]) : null;
    await db.run(
        `INSERT INTO agendamentos (cliente_id, cliente_nome, cliente_fone, placa, marca, modelo, servico, data, hora, observacao, status, origem, criado_em, criado_por)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pedido', 'online', ?, 'Link de agendamento')`,
        [v?.cliente_id || null, nome, fone, placa || null, so(b.marca).slice(0, 40) || null, so(b.modelo).slice(0, 40) || null,
         servico || null, data, hora, so(b.observacao).slice(0, 300) || null, agoraISO()]);
    res.status(201).json({ ok: true, nome_lavajato: cfg.nome_lavajato, whatsapp: foneWhatsApp(cfg.telefone) });
}));

app.use('/api-publica', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

/* =========================================================
   Rotas autenticadas
   ========================================================= */

const api = express.Router();
api.use(autenticar);

api.get('/me', wrap(async (req, res) => {
    const cfg = await req.db.get('SELECT nome_lavajato, logo_url, telefone, vende_produtos FROM config WHERE id = 1');
    res.json({
        usuario: dadosPublicosUsuario(req.usuario),
        empresa: cfg || { nome_lavajato: 'Lava-jato' },
        assinatura: req.assinatura,
        permissoes_disponiveis: PERMISSOES
    });
}));

api.post('/logout', wrap(async (req, res) => {
    await bancos.master().run('DELETE FROM sessoes WHERE token_hash = ?', [req.tokenHash]);
    res.json({ ok: true });
}));

// Trocar a própria senha
api.post('/me/senha', wrap(async (req, res) => {
    const { senha_atual, nova_senha, nao_lembro } = req.body;
    // "Não lembro a senha atual": quem já está conectado pode criar uma nova sem digitar a antiga
    if (!nao_lembro && !confereSenha(String(senha_atual || ''), req.usuario.senha_hash)) throw new ErroHttp(400, 'A senha atual está incorreta.');
    if (!validaSenha(nova_senha)) throw new ErroHttp(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
    const m = bancos.master();
    await m.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(nova_senha), req.usuario.id]);
    // encerra as outras sessões deste usuário
    await m.run('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?', [req.usuario.id, req.tokenHash]);
    res.json({ ok: true });
}));

// Cadastrar ou trocar o próprio e-mail (usado para recuperar a senha)
api.post('/me/email', wrap(async (req, res) => {
    const novo = so(req.body.email).toLowerCase();
    if (novo && !validaEmail(novo)) throw new ErroHttp(400, 'Informe um e-mail válido.');
    if (!novo && req.usuario.perfil === 'admin') throw new ErroHttp(400, 'O administrador precisa ter um e-mail para recuperar a senha.');
    await bancos.master().run('UPDATE usuarios SET email = ? WHERE id = ?', [novo || null, req.usuario.id]);
    res.json({ ok: true, email: novo || null });
}));

/* ---------- Configurações da empresa ---------- */

api.put('/config', exige('config'), wrap(async (req, res) => {
    const nome = so(req.body.nome_lavajato);
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o nome do lava-jato.');
    const logo = req.body.logo_url ? String(req.body.logo_url) : null;
    if (logo && (!logo.startsWith('data:image/') || logo.length > 1_500_000)) {
        throw new ErroHttp(400, 'A logo precisa ser uma imagem de até 1 MB.');
    }
    await req.db.run('UPDATE config SET nome_lavajato = ?, logo_url = ?, telefone = ? WHERE id = 1',
        [nome, logo, so(req.body.telefone) || null]);
    if (req.body.vende_produtos !== undefined) {
        await req.db.run('UPDATE config SET vende_produtos = ? WHERE id = 1', [req.body.vende_produtos ? 1 : 0]);
    }
    await bancos.master().run('UPDATE empresas SET nome = ? WHERE id = ?', [nome, req.usuario.empresa_id]);
    res.json({ ok: true });
}));

/* ---------- Usuários (só da própria empresa) ---------- */

api.get('/usuarios', exige('usuarios'), wrap(async (req, res) => {
    const lista = await bancos.master().all(
        'SELECT * FROM usuarios WHERE empresa_id = ? ORDER BY perfil, nome', [req.usuario.empresa_id]);
    res.json(lista.map(dadosPublicosUsuario));
}));

function limpaPermissoes(lista) {
    return Array.isArray(lista) ? [...new Set(lista.filter(p => TODAS.includes(p)))] : [];
}

api.post('/usuarios', exige('usuarios'), wrap(async (req, res) => {
    const nome = so(req.body.nome);
    const usuario = so(req.body.usuario).toLowerCase();
    const senha = req.body.senha;
    const admin = req.body.perfil === 'admin';
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o nome da pessoa.');
    if (!validaUsuario(usuario)) throw new ErroHttp(400, 'O usuário deve ter de 3 a 30 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado.');
    if (!validaSenha(senha)) throw new ErroHttp(400, 'A senha precisa ter pelo menos 6 caracteres.');
    if (admin && req.usuario.perfil !== 'admin') throw new ErroHttp(403, 'Só um administrador pode criar outro administrador.');
    const emailU = so(req.body.email).toLowerCase();
    if (emailU && !validaEmail(emailU)) throw new ErroHttp(400, 'O e-mail informado não é válido.');

    const m = bancos.master();
    if (await m.get('SELECT id FROM usuarios WHERE usuario = ?', [usuario])) {
        throw new ErroHttp(409, `O usuário "${usuario}" já existe no GestarCar. Tente outro, como "${usuario}.${digitos(req.usuario.empresa_id)}".`);
    }
    const perms = admin ? TODAS : limpaPermissoes(req.body.permissoes);
    const r = await m.run(
        `INSERT INTO usuarios (empresa_id, usuario, nome, senha_hash, perfil, permissoes, ativo, criado_em, email)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [req.usuario.empresa_id, usuario, nome, hashSenha(senha), admin ? 'admin' : 'usuario', JSON.stringify(perms), agoraISO(), emailU || null]);
    res.status(201).json(dadosPublicosUsuario(await m.get('SELECT * FROM usuarios WHERE id = ?', [r.lastId])));
}));

api.put('/usuarios/:id', exige('usuarios'), wrap(async (req, res) => {
    const m = bancos.master();
    const alvo = await m.get('SELECT * FROM usuarios WHERE id = ? AND empresa_id = ?', [Number(req.params.id), req.usuario.empresa_id]);
    if (!alvo) throw new ErroHttp(404, 'Usuário não encontrado.');

    const ehVoce = alvo.id === req.usuario.id;
    if (alvo.perfil === 'admin' && req.usuario.perfil !== 'admin') {
        throw new ErroHttp(403, 'Só um administrador pode alterar outro administrador.');
    }

    const nome = req.body.nome !== undefined ? so(req.body.nome) : alvo.nome;
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o nome da pessoa.');

    let perfil = alvo.perfil;
    if (req.body.perfil && req.usuario.perfil === 'admin' && !ehVoce) perfil = req.body.perfil === 'admin' ? 'admin' : 'usuario';

    let ativo = alvo.ativo;
    if (req.body.ativo !== undefined) {
        if (ehVoce && !req.body.ativo) throw new ErroHttp(400, 'Você não pode desativar o seu próprio usuário.');
        ativo = req.body.ativo ? 1 : 0;
    }

    // Garante que a empresa nunca fique sem um administrador ativo
    if (alvo.perfil === 'admin' && (perfil !== 'admin' || !ativo)) {
        const admins = await m.get(`SELECT COUNT(*) AS n FROM usuarios WHERE empresa_id = ? AND perfil = 'admin' AND ativo = 1 AND id <> ?`,
            [req.usuario.empresa_id, alvo.id]);
        if (!admins || admins.n === 0) throw new ErroHttp(400, 'A empresa precisa ter pelo menos um administrador ativo.');
    }

    const perms = perfil === 'admin' ? TODAS
        : (req.body.permissoes !== undefined ? limpaPermissoes(req.body.permissoes) : permissoesDe(alvo));

    let emailU = alvo.email;
    if (req.body.email !== undefined) {
        emailU = so(req.body.email).toLowerCase() || null;
        if (emailU && !validaEmail(emailU)) throw new ErroHttp(400, 'O e-mail informado não é válido.');
    }

    await m.run('UPDATE usuarios SET nome = ?, perfil = ?, permissoes = ?, ativo = ?, email = ? WHERE id = ?',
        [nome, perfil, JSON.stringify(perms), ativo, emailU, alvo.id]);

    if (req.body.nova_senha) {
        if (!validaSenha(req.body.nova_senha)) throw new ErroHttp(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
        await m.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(req.body.nova_senha), alvo.id]);
        if (!ehVoce) await m.run('DELETE FROM sessoes WHERE usuario_id = ?', [alvo.id]);
    }
    if (!ativo) await m.run('DELETE FROM sessoes WHERE usuario_id = ?', [alvo.id]);

    res.json(dadosPublicosUsuario(await m.get('SELECT * FROM usuarios WHERE id = ?', [alvo.id])));
}));

/* ---------- Clientes ---------- */

const podeVerClientes = (req, res, next) =>
    (req.permissoes.includes('clientes') || req.permissoes.includes('os')) ? next()
        : next(new ErroHttp(403, 'Seu usuário não tem acesso aos clientes.'));

api.get('/clientes', podeVerClientes, wrap(async (req, res) => {
    const q = so(req.query.q);
    const lim = Math.min(Number(req.query.limite) || 200, 500);
    let lista;
    if (q) {
        const termo = `%${q.toLowerCase()}%`;
        const tel = digitos(q);
        const placa = normPlaca(q);
        lista = await req.db.all(
            `SELECT DISTINCT c.* FROM clientes c LEFT JOIN veiculos v ON v.cliente_id = c.id
             WHERE lower(c.nome) LIKE ? ${tel.length >= 3 ? `OR replace(replace(replace(replace(replace(c.telefone,'(',''),')',''),'-',''),' ',''),'+','') LIKE ?` : ''}
                ${placa.length >= 3 ? 'OR v.placa LIKE ?' : ''}
             ORDER BY c.nome LIMIT ?`,
            [termo, ...(tel.length >= 3 ? [`%${tel}%`] : []), ...(placa.length >= 3 ? [`%${placa}%`] : []), lim]);
    } else {
        lista = await req.db.all('SELECT * FROM clientes ORDER BY nome LIMIT ?', [lim]);
    }
    // anexa veículos e resumo
    if (lista.length) {
        const ids = lista.map(c => c.id);
        const marc = ids.map(() => '?').join(',');
        const veic = await req.db.all(`SELECT * FROM veiculos WHERE cliente_id IN (${marc}) ORDER BY id`, ids);
        const resumo = await req.db.all(
            `SELECT cliente_id, COUNT(*) AS visitas, SUM(valor) AS total, MAX(data_criacao) AS ultima
             FROM os WHERE cancelada_em IS NULL AND cliente_id IN (${marc}) GROUP BY cliente_id`, ids);
        const rmap = Object.fromEntries(resumo.map(r => [r.cliente_id, r]));
        for (const c of lista) {
            c.veiculos = veic.filter(v => v.cliente_id === c.id).map(v => ({ ...v, placa: fmtPlaca(v.placa) }));
            c.visitas = rmap[c.id]?.visitas || 0;
            c.total_gasto = rmap[c.id]?.total || 0;
            c.ultima_visita = rmap[c.id]?.ultima || null;
        }
    }
    res.json(lista);
}));

api.get('/clientes/:id', podeVerClientes, wrap(async (req, res) => {
    const c = await req.db.get('SELECT * FROM clientes WHERE id = ?', [Number(req.params.id)]);
    if (!c) throw new ErroHttp(404, 'Cliente não encontrado.');
    c.veiculos = (await req.db.all('SELECT * FROM veiculos WHERE cliente_id = ? ORDER BY id', [c.id]))
        .map(v => ({ ...v, placa: fmtPlaca(v.placa) }));
    c.historico = await req.db.all(
        'SELECT id, placa, marca, modelo, servico, valor, data_criacao FROM os WHERE cliente_id = ? AND cancelada_em IS NULL ORDER BY id DESC LIMIT 50', [c.id]);
    res.json(c);
}));

function dadosCliente(body) {
    const nome = so(body.nome);
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o nome do cliente.');
    return [nome, so(body.telefone) || null, so(body.documento) || null, so(body.observacoes) || null];
}

async function salvarVeiculos(db, clienteId, veiculos) {
    if (!Array.isArray(veiculos)) return;
    const atuais = await db.all('SELECT id FROM veiculos WHERE cliente_id = ?', [clienteId]);
    const manter = new Set();
    for (const v of veiculos) {
        const placa = normPlaca(v.placa);
        const marca = so(v.marca), modelo = so(v.modelo);
        if (!placa && !marca && !modelo) continue;
        if (v.id && atuais.some(a => a.id === Number(v.id))) {
            await db.run('UPDATE veiculos SET placa = ?, marca = ?, modelo = ? WHERE id = ? AND cliente_id = ?',
                [placa || null, marca || null, modelo || null, Number(v.id), clienteId]);
            manter.add(Number(v.id));
        } else {
            const r = await db.run('INSERT INTO veiculos (cliente_id, placa, marca, modelo) VALUES (?, ?, ?, ?)',
                [clienteId, placa || null, marca || null, modelo || null]);
            manter.add(r.lastId);
        }
    }
    for (const a of atuais) if (!manter.has(a.id)) await db.run('DELETE FROM veiculos WHERE id = ?', [a.id]);
}

api.post('/clientes', exige('clientes'), wrap(async (req, res) => {
    const r = await req.db.run(
        'INSERT INTO clientes (nome, telefone, documento, observacoes, criado_em) VALUES (?, ?, ?, ?, ?)',
        [...dadosCliente(req.body), agoraISO()]);
    await salvarVeiculos(req.db, r.lastId, req.body.veiculos);
    res.status(201).json({ id: r.lastId });
}));

api.put('/clientes/:id', exige('clientes'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const r = await req.db.run('UPDATE clientes SET nome = ?, telefone = ?, documento = ?, observacoes = ? WHERE id = ?',
        [...dadosCliente(req.body), id]);
    if (!r.changes) throw new ErroHttp(404, 'Cliente não encontrado.');
    await salvarVeiculos(req.db, id, req.body.veiculos);
    res.json({ ok: true });
}));

api.delete('/clientes/:id', exige('clientes'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    await req.db.run('DELETE FROM veiculos WHERE cliente_id = ?', [id]);
    const r = await req.db.run('DELETE FROM clientes WHERE id = ?', [id]);
    if (!r.changes) throw new ErroHttp(404, 'Cliente não encontrado.');
    // o histórico de OS continua, só perde o vínculo
    await req.db.run('UPDATE os SET cliente_id = NULL, veiculo_id = NULL WHERE cliente_id = ?', [id]);
    res.json({ ok: true });
}));

// Busca rápida pela placa para preencher a OS
api.get('/veiculos/placa/:placa', podeVerClientes, wrap(async (req, res) => {
    const placa = normPlaca(req.params.placa);
    const v = await req.db.get(
        `SELECT v.*, c.nome AS cliente_nome, c.telefone AS cliente_fone FROM veiculos v
         JOIN clientes c ON c.id = v.cliente_id WHERE v.placa = ? ORDER BY v.id DESC LIMIT 1`, [placa]);
    if (!v) return res.json({ encontrado: false });
    res.json({ encontrado: true, ...v, placa: fmtPlaca(v.placa) });
}));

/* ---------- Ordens de serviço ---------- */

function respostaOS(req, os, fotos) {
    const fone = foneWhatsApp(os.cliente_fone);
    return {
        ...os,
        placa: fmtPlaca(os.placa),
        checklist: lerChecklist(os.checklist),
        avarias: lerAvarias(os.avarias),
        recibo_url: linkRecibo(req, req.usuario.empresa_id, os.recibo_token),
        whatsapp: fone,
        ...(fotos ? { fotos: fotos.map(f => ({ id: f.id, tipo: f.tipo })) } : {})
    };
}

api.get('/checklist-itens', (req, res) => res.json(CHECKLIST_ITENS));

api.post('/os', exige('os'), wrap(async (req, res) => {
    const b = req.body;
    const cliente_nome = so(b.cliente_nome);
    let cliente_fone = so(b.cliente_fone);
    const marca = so(b.marca), modelo = so(b.modelo);
    const placa = normPlaca(b.placa);
    const servico = so(b.servico);
    const valor = Number(b.valor);
    if (!cliente_nome || !marca || !modelo || !servico) throw new ErroHttp(400, 'Preencha cliente, marca, modelo e serviço.');
    if (!Number.isFinite(valor) || valor < 0) throw new ErroHttp(400, 'Informe um valor válido.');

    // Sem forma de pagamento só passa quem ainda está com a página antiga aberta no navegador
    const forma = b.forma_pagamento ? so(b.forma_pagamento) : null;
    if (forma && !caixa.FORMAS[forma]) throw new ErroHttp(400, 'Forma de pagamento inválida.');
    const pagoAgora = caixa.FORMAS_PAGAS.includes(forma);

    const db = req.db;

    // 1) Cliente: usa o escolhido, ou acha pelo telefone, ou cadastra automaticamente
    let clienteId = b.cliente_id ? Number(b.cliente_id) : null;
    if (clienteId && !(await db.get('SELECT id FROM clientes WHERE id = ?', [clienteId]))) clienteId = null;
    const tel = digitos(cliente_fone);
    if (!clienteId && tel.length >= 8) {
        const achado = await db.get(
            `SELECT id FROM clientes WHERE replace(replace(replace(replace(replace(telefone,'(',''),')',''),'-',''),' ',''),'+','') LIKE ? ORDER BY id LIMIT 1`,
            [`%${tel.slice(-8)}`]);
        if (achado) clienteId = achado.id;
    }
    if (!clienteId && placa) {
        const v = await db.get('SELECT cliente_id FROM veiculos WHERE placa = ? ORDER BY id DESC LIMIT 1', [placa]);
        if (v) clienteId = v.cliente_id;
    }
    if (!clienteId) {
        const r = await db.run('INSERT INTO clientes (nome, telefone, criado_em) VALUES (?, ?, ?)',
            [cliente_nome, cliente_fone || null, agoraISO()]);
        clienteId = r.lastId;
    } else if (cliente_fone) {
        await db.run(`UPDATE clientes SET telefone = COALESCE(NULLIF(telefone, ''), ?) WHERE id = ?`, [cliente_fone, clienteId]);
    } else {
        // sem telefone digitado: usa o do cadastro, para o recibo poder ir pelo WhatsApp
        const c = await db.get('SELECT telefone FROM clientes WHERE id = ?', [clienteId]);
        if (c?.telefone) cliente_fone = c.telefone;
    }

    // 2) Veículo: acha pela placa dentro do cliente, ou cadastra
    let veiculoId = null;
    if (placa) {
        const v = await db.get('SELECT id FROM veiculos WHERE cliente_id = ? AND placa = ?', [clienteId, placa]);
        if (v) {
            veiculoId = v.id;
            await db.run('UPDATE veiculos SET marca = ?, modelo = ? WHERE id = ?', [marca, modelo, v.id]);
        } else {
            veiculoId = (await db.run('INSERT INTO veiculos (cliente_id, placa, marca, modelo) VALUES (?, ?, ?, ?)',
                [clienteId, placa, marca, modelo])).lastId;
        }
    }

    // 3) Agendamento de origem (o carro chegou)
    let agendamentoId = b.agendamento_id ? Number(b.agendamento_id) : null;
    if (agendamentoId && !(await db.get('SELECT id FROM agendamentos WHERE id = ?', [agendamentoId]))) agendamentoId = null;

    // 4) OS com token secreto do recibo e a vistoria de entrada
    const token = crypto.randomBytes(16).toString('hex');
    const checklist = limpaChecklist(b.checklist);
    const avarias = limpaAvarias(b.avarias);
    const r = await db.run(
        `INSERT INTO os (cliente_id, veiculo_id, cliente_nome, cliente_fone, marca, modelo, placa, servico, valor, operador, recibo_token, data_criacao,
                         checklist, observacao_entrada, agendamento_id, avarias, forma_pagamento, pago_em, recebido_por, etapa, etapa_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'aguardando', ?)`,
        [clienteId, veiculoId, cliente_nome, cliente_fone || null, marca, modelo, placa || null, servico, valor,
         req.usuario.nome, token, agoraISO(),
         checklist.length ? JSON.stringify(checklist) : null, so(b.observacao_entrada).slice(0, 500) || null, agendamentoId,
         avarias.length ? JSON.stringify(avarias) : null,
         forma, pagoAgora ? agoraISO() : null, pagoAgora ? req.usuario.nome : null, agoraISO()]);
    if (agendamentoId) {
        await db.run(`UPDATE agendamentos SET status = 'chegou', os_id = ?, cliente_id = COALESCE(cliente_id, ?) WHERE id = ?`,
            [r.lastId, clienteId, agendamentoId]);
    }
    const os = await db.get('SELECT * FROM os WHERE id = ?', [r.lastId]);
    res.status(201).json(respostaOS(req, os, []));
}));

api.get('/os', exige('os'), wrap(async (req, res) => {
    // Com ?q= a busca vai em todo o histórico, não só nos últimos 300
    const q = so(req.query.q).toLowerCase();
    const filtros = [], args = [];
    if (q) {
        for (const c of ['cliente_nome', "marca || ' ' || modelo", 'servico']) { filtros.push(`instr(lower(${c}), ?) > 0`); args.push(q); }
        const placa = normPlaca(q);
        if (placa.length >= 3) { filtros.push('instr(placa, ?) > 0'); args.push(placa); }
        const numero = /^#?(\d{1,9})$/.exec(q);
        if (numero) { filtros.push('os.id = ?'); args.push(Number(numero[1])); }
    }
    const lista = await req.db.all(
        `SELECT os.*, (SELECT COUNT(*) FROM fotos f WHERE f.os_id = os.id) AS n_fotos FROM os
         ${filtros.length ? 'WHERE ' + filtros.join(' OR ') : ''} ORDER BY id DESC LIMIT 300`, args);
    res.json(lista.map(o => respostaOS(req, o)));
}));

api.get('/os/:id', exige('os'), wrap(async (req, res) => {
    const os = await req.db.get('SELECT * FROM os WHERE id = ?', [Number(req.params.id)]);
    if (!os) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');
    res.json(respostaOS(req, os, await fotosDaOS(req.db, os.id)));
}));

/* ---------- Fotos de antes e depois ---------- */

api.post('/os/:id/fotos', exige('os'), wrap(async (req, res) => {
    const osId = Number(req.params.id);
    const os = await req.db.get('SELECT id FROM os WHERE id = ?', [osId]);
    if (!os) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');
    const tipo = req.body.tipo === 'depois' ? 'depois' : 'antes';
    const n = await req.db.get('SELECT COUNT(*) AS n FROM fotos WHERE os_id = ? AND tipo = ?', [osId, tipo]);
    if (n.n >= FOTOS_MAX) throw new ErroHttp(400, `Cada OS aceita até ${FOTOS_MAX} fotos de ${tipo}. Apague uma para trocar.`);

    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.imagem || ''));
    if (!m) throw new ErroHttp(400, 'Envie a foto em JPEG.');
    const buf = Buffer.from(m[1], 'base64');
    if (buf.length < 1000 || buf[0] !== 0xFF || buf[1] !== 0xD8) throw new ErroHttp(400, 'Arquivo de foto inválido.');
    if (buf.length > FOTO_MAX_BYTES) throw new ErroHttp(400, 'A foto ficou grande demais. Tente de novo.');

    const arquivo = `${osId}-${tipo}-${crypto.randomBytes(8).toString('hex')}.jpg`;
    fs.mkdirSync(pastaFotos(req.usuario.empresa_id), { recursive: true });
    fs.writeFileSync(caminhoFoto(req.usuario.empresa_id, arquivo), buf);
    const r = await req.db.run('INSERT INTO fotos (os_id, tipo, arquivo, criado_em) VALUES (?, ?, ?, ?)', [osId, tipo, arquivo, agoraISO()]);
    res.status(201).json({ id: r.lastId, tipo });
}));

api.get('/fotos/:id', exige('os'), wrap(async (req, res) => {
    const f = await req.db.get('SELECT * FROM fotos WHERE id = ?', [Number(req.params.id)]);
    if (!f) throw new ErroHttp(404, 'Foto não encontrada.');
    const arq = caminhoFoto(req.usuario.empresa_id, f.arquivo);
    if (!fs.existsSync(arq)) throw new ErroHttp(404, 'Foto não encontrada.');
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('jpg').send(fs.readFileSync(arq));
}));

api.delete('/fotos/:id', exige('os'), wrap(async (req, res) => {
    const f = await req.db.get('SELECT * FROM fotos WHERE id = ?', [Number(req.params.id)]);
    if (!f) throw new ErroHttp(404, 'Foto não encontrada.');
    fs.rmSync(caminhoFoto(req.usuario.empresa_id, f.arquivo), { force: true });
    await req.db.run('DELETE FROM fotos WHERE id = ?', [f.id]);
    res.json({ ok: true });
}));

// Corrigir uma OS / recibo (o link do PDF continua o mesmo e já mostra os dados novos)
api.put('/os/:id', exige('os'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const atual = await req.db.get('SELECT * FROM os WHERE id = ?', [id]);
    if (!atual) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');
    if (atual.cancelada_em) throw new ErroHttp(400, 'Esta OS está cancelada. Reative antes de corrigir.');

    const b = req.body;
    const cliente_nome = so(b.cliente_nome);
    const cliente_fone = so(b.cliente_fone);
    const marca = so(b.marca), modelo = so(b.modelo);
    const placa = normPlaca(b.placa);
    const servico = so(b.servico);
    const valor = Number(b.valor);
    if (!cliente_nome || !marca || !modelo || !servico) throw new ErroHttp(400, 'Preencha cliente, marca, modelo e serviço.');
    if (!Number.isFinite(valor) || valor < 0) throw new ErroHttp(400, 'Informe um valor válido.');

    // Vistoria: só muda se veio no pedido
    const checklist = b.checklist !== undefined ? limpaChecklist(b.checklist) : lerChecklist(atual.checklist);
    const obsEntrada = b.observacao_entrada !== undefined ? so(b.observacao_entrada).slice(0, 500) : (atual.observacao_entrada || '');
    const avarias = b.avarias !== undefined ? limpaAvarias(b.avarias) : lerAvarias(atual.avarias);

    // Pagamento: só muda se veio no pedido
    let { forma_pagamento: forma, pago_em, recebido_por } = atual;
    const novaForma = so(b.forma_pagamento);
    if (novaForma && novaForma !== forma) {
        if (!caixa.FORMAS[novaForma]) throw new ErroHttp(400, 'Forma de pagamento inválida.');
        if (novaForma === 'a_receber') { pago_em = null; recebido_por = null; }
        else if (forma === 'a_receber') { pago_em = agoraISO(); recebido_por = req.usuario.nome; }
        else pago_em = pago_em || atual.data_criacao;   // trocar Pix por dinheiro não muda o dia do pagamento
        forma = novaForma;
    }

    await req.db.run(
        `UPDATE os SET forma_pagamento = ?, pago_em = ?, recebido_por = ?, cliente_nome = ?, cliente_fone = ?, marca = ?, modelo = ?, placa = ?, servico = ?, valor = ?,
         checklist = ?, observacao_entrada = ?, avarias = ?, editado_em = ?, editado_por = ? WHERE id = ?`,
        [forma, pago_em, recebido_por, cliente_nome, cliente_fone || null, marca, modelo, placa || null, servico, valor,
         checklist.length ? JSON.stringify(checklist) : null, obsEntrada || null,
         avarias.length ? JSON.stringify(avarias) : null,
         agoraISO(), req.usuario.nome, id]);

    // Se a OS está ligada a um cliente sem telefone, aproveita o número corrigido
    if (atual.cliente_id && cliente_fone) {
        await req.db.run(`UPDATE clientes SET telefone = COALESCE(NULLIF(telefone, ''), ?) WHERE id = ?`, [cliente_fone, atual.cliente_id]);
    }

    const os = await req.db.get('SELECT * FROM os WHERE id = ?', [id]);
    res.json(respostaOS(req, os, await fotosDaOS(req.db, id)));
}));

/* ---------- Agenda ---------- */

function respostaAgenda(a) {
    return { ...a, placa: fmtPlaca(a.placa), whatsapp: foneWhatsApp(a.cliente_fone) };
}

function dadosAgendamento(b) {
    const cliente_nome = so(b.cliente_nome).slice(0, 80);
    const data = so(b.data), hora = so(b.hora);
    if (cliente_nome.length < 2) throw new ErroHttp(400, 'Informe o nome do cliente.');
    if (!dataValida(data)) throw new ErroHttp(400, 'Escolha a data.');
    if (!horaValida(hora)) throw new ErroHttp(400, 'Escolha o horário.');
    return {
        cliente_id: b.cliente_id ? Number(b.cliente_id) : null,
        cliente_nome, cliente_fone: so(b.cliente_fone).slice(0, 20) || null,
        placa: normPlaca(b.placa).slice(0, 8) || null,
        marca: so(b.marca).slice(0, 40) || null, modelo: so(b.modelo).slice(0, 40) || null,
        servico: so(b.servico).slice(0, 200) || null, data, hora,
        observacao: so(b.observacao).slice(0, 300) || null
    };
}

api.get('/agenda', exige('os'), wrap(async (req, res) => {
    const de = dataValida(so(req.query.de)) ? so(req.query.de) : agoraLocal().data;
    const ate = dataValida(so(req.query.ate)) && so(req.query.ate) >= de ? so(req.query.ate) : de;
    const itens = await req.db.all(
        'SELECT * FROM agendamentos WHERE data >= ? AND data <= ? ORDER BY data, hora, id', [de, ate]);
    const pedidos = await req.db.all(
        `SELECT * FROM agendamentos WHERE status = 'pedido' AND data >= ? ORDER BY data, hora`, [agoraLocal().data]);
    const cfg = await req.db.get('SELECT * FROM config WHERE id = 1');
    res.json({ de, ate, hoje: agoraLocal().data, itens: itens.map(respostaAgenda), pedidos: pedidos.map(respostaAgenda), vagas: configAgenda(cfg).vagas });
}));

api.get('/agenda/pendentes', exige('os'), wrap(async (req, res) => {
    const r = await req.db.get(`SELECT COUNT(*) AS n FROM agendamentos WHERE status = 'pedido' AND data >= ?`, [agoraLocal().data]);
    res.json({ pedidos: r.n });
}));

api.post('/agenda', exige('os'), wrap(async (req, res) => {
    const a = dadosAgendamento(req.body);
    if (!a.cliente_id && a.placa) {
        const v = await req.db.get('SELECT cliente_id FROM veiculos WHERE placa = ? ORDER BY id DESC LIMIT 1', [a.placa]);
        if (v) a.cliente_id = v.cliente_id;
    }
    const r = await req.db.run(
        `INSERT INTO agendamentos (cliente_id, cliente_nome, cliente_fone, placa, marca, modelo, servico, data, hora, observacao, status, origem, criado_em, criado_por)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'marcado', 'interno', ?, ?)`,
        [a.cliente_id, a.cliente_nome, a.cliente_fone, a.placa, a.marca, a.modelo, a.servico, a.data, a.hora, a.observacao, agoraISO(), req.usuario.nome]);
    res.status(201).json(respostaAgenda(await req.db.get('SELECT * FROM agendamentos WHERE id = ?', [r.lastId])));
}));

api.put('/agenda/:id', exige('os'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const a = dadosAgendamento(req.body);
    const r = await req.db.run(
        `UPDATE agendamentos SET cliente_nome = ?, cliente_fone = ?, placa = ?, marca = ?, modelo = ?, servico = ?, data = ?, hora = ?, observacao = ?
         WHERE id = ?`,
        [a.cliente_nome, a.cliente_fone, a.placa, a.marca, a.modelo, a.servico, a.data, a.hora, a.observacao, id]);
    if (!r.changes) throw new ErroHttp(404, 'Agendamento não encontrado.');
    res.json(respostaAgenda(await req.db.get('SELECT * FROM agendamentos WHERE id = ?', [id])));
}));

const STATUS_AGENDA = ['pedido', 'marcado', 'chegou', 'concluido', 'faltou', 'cancelado'];

api.post('/agenda/:id/status', exige('os'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const status = so(req.body.status);
    if (!STATUS_AGENDA.includes(status)) throw new ErroHttp(400, 'Situação inválida.');
    const r = await req.db.run('UPDATE agendamentos SET status = ? WHERE id = ?', [status, id]);
    if (!r.changes) throw new ErroHttp(404, 'Agendamento não encontrado.');
    res.json(respostaAgenda(await req.db.get('SELECT * FROM agendamentos WHERE id = ?', [id])));
}));

/* ---------- Configuração do link de agendamento ---------- */

function sugerirSlug(nome) {
    return so(nome).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'meu-lavajato';
}

api.get('/agenda-config', exige('config'), wrap(async (req, res) => {
    const cfg = await req.db.get('SELECT * FROM config WHERE id = 1');
    const slug = req.empresa.agenda_slug || null;
    res.json({
        ...configAgenda(cfg),
        slug,
        slug_sugerido: slug || sugerirSlug(cfg?.nome_lavajato),
        link: slug ? `${urlBase(req)}/agendar/${slug}` : null
    });
}));

api.put('/agenda-config', exige('config'), wrap(async (req, res) => {
    const b = req.body;
    const abre = so(b.abre), fecha = so(b.fecha);
    if (!horaValida(abre) || !horaValida(fecha) || minutos(fecha) <= minutos(abre)) throw new ErroHttp(400, 'Confira o horário de abrir e fechar.');
    const intervalo = Math.round(Number(b.intervalo));
    if (![15, 20, 30, 40, 45, 60, 90, 120].includes(intervalo)) throw new ErroHttp(400, 'Escolha o intervalo entre horários.');
    const vagas = Math.round(Number(b.vagas));
    if (!(vagas >= 1 && vagas <= 20)) throw new ErroHttp(400, 'Informe de 1 a 20 carros por horário.');
    const dias = [...new Set((Array.isArray(b.dias) ? b.dias : []).map(Number).filter(d => d >= 0 && d <= 6))].sort();
    if (!dias.length) throw new ErroHttp(400, 'Marque pelo menos um dia de funcionamento.');
    const servicos = (Array.isArray(b.servicos) ? b.servicos : []).map(s => so(s).slice(0, 80)).filter(Boolean).slice(0, 30);
    const online = !!b.online;

    const slug = sugerirSlug(b.slug);
    if (online || b.slug) {
        if (slug.length < 3) throw new ErroHttp(400, 'O endereço do link precisa ter pelo menos 3 letras.');
        const dono = await bancos.master().get('SELECT id FROM empresas WHERE agenda_slug = ?', [slug]);
        if (dono && dono.id !== req.empresa.id) throw new ErroHttp(409, `O endereço "${slug}" já é usado por outro lava-jato. Escolha outro.`);
        await bancos.master().run('UPDATE empresas SET agenda_slug = ? WHERE id = ?', [slug, req.empresa.id]);
    }

    await req.db.run(
        `UPDATE config SET agenda_online = ?, agenda_abre = ?, agenda_fecha = ?, agenda_intervalo = ?, agenda_vagas = ?, agenda_dias = ?, agenda_servicos = ?
         WHERE id = 1`,
        [online ? 1 : 0, abre, fecha, intervalo, vagas, dias.join(','), JSON.stringify(servicos)]);
    const salvo = (await bancos.master().get('SELECT agenda_slug FROM empresas WHERE id = ?', [req.empresa.id]))?.agenda_slug || null;
    res.json({ ok: true, slug: salvo, link: salvo ? `${urlBase(req)}/agendar/${salvo}` : null });
}));

/* ---------- Relatórios ---------- */

api.get('/relatorio/:tipo', exige('relatorios'), wrap(async (req, res) => {
    const tipo = ['diario', 'semanal', 'mensal'].includes(req.params.tipo) ? req.params.tipo : 'diario';
    const desde = inicioPeriodo(tipo);
    const hoje = agoraLocal().data;
    const resumo = await caixa.resumoPeriodo(req.db, {
        ini: desde, fim: inicioDoDia(somarDias(hoje, 1)),
        dIni: somarDias(hoje, tipo === 'semanal' ? -6 : tipo === 'mensal' ? -29 : 0), dFim: hoje
    });
    const itens = await req.db.all(
        'SELECT id, cliente_nome, marca, modelo, placa, servico, valor, data_criacao, forma_pagamento FROM os WHERE cancelada_em IS NULL AND data_criacao >= ? ORDER BY id DESC', [desde]);
    res.json({ resumo, itens: itens.map(i => ({ ...i, placa: fmtPlaca(i.placa) })) });
}));

/* ---------- Caixa, pátio e produtos ---------- */

caixa.registrarRotas(api, { wrap, exige, ErroHttp, so, agoraISO, agoraLocal, dataValida, somarDias, inicioDoDia, fmtPlaca, respostaOS });

/* ---------- Assinatura ---------- */

api.get('/assinatura', wrap(async (req, res) => {
    const pagamentos = req.usuario.perfil === 'admin'
        ? await bancos.master().all('SELECT id, valor, status, vencimento, link FROM pagamentos WHERE empresa_id = ? ORDER BY vencimento DESC LIMIT 24', [req.empresa.id])
        : [];
    res.json({ ...req.assinatura, cpf_cnpj: req.usuario.perfil === 'admin' ? req.empresa.cpf_cnpj : null, email: req.usuario.perfil === 'admin' ? req.empresa.email : null, pagamentos });
}));

api.post('/assinatura/assinar', soAdmin, wrap(async (req, res) => {
    const cfg = await req.db.get('SELECT telefone FROM config WHERE id = 1');
    const r = await assinatura.assinar(req.empresa, {
        plano: req.body.plano,
        cpfCnpj: req.body.cpf_cnpj,
        email: so(req.body.email),
        nome: so(req.body.nome_cobranca) || req.empresa.nome,
        telefone: cfg?.telefone
    });
    res.json(r);
}));

api.post('/assinatura/sincronizar', wrap(async (req, res) => {
    await assinatura.sincronizar(req.empresa);
    const emp = await bancos.master().get('SELECT * FROM empresas WHERE id = ?', [req.empresa.id]);
    res.json(assinatura.situacao(emp));
}));

api.post('/assinatura/cancelar', soAdmin, wrap(async (req, res) => {
    await assinatura.cancelar(req.empresa);
    res.json({ ok: true });
}));

/* ---------- Exportar dados (LGPD: portabilidade) ---------- */

function csv(linhas, colunas) {
    const cel = (v) => {
        const t = v === null || v === undefined ? '' : String(v);
        return /[";\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
    };
    return '\uFEFF' + [colunas.map(c => c[1]).join(';'), ...linhas.map(l => colunas.map(c => cel(l[c[0]])).join(';'))].join('\r\n');
}

api.get('/exportar/clientes.csv', soAdmin, wrap(async (req, res) => {
    const db = await bancos.bancoDaEmpresa(req.empresa.id);
    const linhas = await db.all(`SELECT c.id, c.nome, c.telefone, c.documento, c.observacoes, c.criado_em,
        (SELECT group_concat(COALESCE(v.placa,'') || ' ' || COALESCE(v.marca,'') || ' ' || COALESCE(v.modelo,''), ' | ') FROM veiculos v WHERE v.cliente_id = c.id) AS veiculos
        FROM clientes c ORDER BY c.nome`);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="clientes.csv"' });
    res.send(csv(linhas, [['id','ID'],['nome','Nome'],['telefone','Telefone'],['documento','CPF/CNPJ'],['veiculos','Veículos'],['observacoes','Observações'],['criado_em','Cadastrado em']]));
}));

api.get('/exportar/os.csv', soAdmin, wrap(async (req, res) => {
    const db = await bancos.bancoDaEmpresa(req.empresa.id);
    const linhas = (await db.all('SELECT * FROM os ORDER BY id')).map(o => ({ ...o, data: fmtDataBR(o.data_criacao), valor_br: String(o.valor).replace('.', ','),
        pagamento: caixa.FORMAS[o.forma_pagamento] || '', situacao: o.cancelada_em ? 'Cancelada: ' + o.motivo_cancelamento : '' }));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ordens-de-servico.csv"' });
    res.send(csv(linhas, [['id','OS'],['data','Data'],['cliente_nome','Cliente'],['cliente_fone','Telefone'],['placa','Placa'],['marca','Marca'],['modelo','Modelo'],['servico','Serviço'],['valor_br','Valor'],['pagamento','Pagamento'],['operador','Atendente'],['situacao','Situação']]));
}));

app.use('/api', api);

/* =========================================================
   Webhook do Asaas (pagamentos)
   ========================================================= */

app.post('/webhooks/asaas', wrap(async (req, res) => {
    const esperado = assinatura.CONFIG.asaasWebhookToken;
    const recebido = req.get('asaas-access-token') || '';
    const a = crypto.createHash('sha256').update(recebido).digest();
    const b = crypto.createHash('sha256').update(esperado).digest();
    if (!esperado || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Token inválido.' });
    try {
        const r = await assinatura.processarWebhook(req.body);
        if (r.creditou) console.log(`Pagamento confirmado para a empresa ${r.empresaId}.`);
    } catch (e) {
        console.error('Erro ao processar webhook do Asaas:', e.message);
        return res.status(500).json({ error: 'Falha ao processar.' }); // o Asaas tenta de novo
    }
    res.json({ received: true });
}));

/* =========================================================
   Painel master (dono do GestarCar)
   ========================================================= */

const MASTER_SENHA = process.env.MASTER_SENHA || '';

function tokenMaster(exp) {
    return crypto.createHmac('sha256', MASTER_SENHA).update('master:' + exp).digest('hex');
}

const autenticarMaster = (req, res, next) => {
    if (!MASTER_SENHA) return next(new ErroHttp(503, 'Configure a variável MASTER_SENHA no Render para usar o painel master.'));
    const t = (req.get('authorization') || '').replace(/^Bearer /, '');
    const [exp, sig] = t.split('.');
    if (!exp || !sig || Number(exp) < Date.now()) return next(new ErroHttp(401, 'Entre no painel master.'));
    const ok = Buffer.from(sig, 'hex');
    const esperado = Buffer.from(tokenMaster(exp), 'hex');
    if (ok.length !== esperado.length || !crypto.timingSafeEqual(ok, esperado)) return next(new ErroHttp(401, 'Entre no painel master.'));
    next();
};

app.post('/api-master/login', wrap(async (req, res) => {
    if (!MASTER_SENHA) throw new ErroHttp(503, 'Configure a variável MASTER_SENHA no Render para usar o painel master.');
    checaTentativas('master:' + req.ip);
    const dada = Buffer.from(sha256(String(req.body.senha || '')), 'hex');
    const certa = Buffer.from(sha256(MASTER_SENHA), 'hex');
    if (!crypto.timingSafeEqual(dada, certa)) { registraFalha('master:' + req.ip); throw new ErroHttp(401, 'Senha incorreta.'); }
    const exp = Date.now() + 12 * 3600000;
    res.json({ token: `${exp}.${tokenMaster(exp)}` });
}));

app.get('/api-master/empresas', autenticarMaster, wrap(async (req, res) => {
    const m = bancos.master();
    const empresas = await m.all('SELECT * FROM empresas ORDER BY id DESC');
    const usuarios = await m.all(`SELECT empresa_id, COUNT(*) AS n, MAX(CASE WHEN perfil = 'admin' THEN usuario END) AS admin FROM usuarios GROUP BY empresa_id`);
    const umap = Object.fromEntries(usuarios.map(u => [u.empresa_id, u]));
    const lista = await Promise.all(empresas.map(async (e) => {
        let os = null, ultima = null, telefone = null;
        try {
            const db = await bancos.bancoDaEmpresa(e.id);
            const r = await db.get('SELECT COUNT(*) AS n, MAX(data_criacao) AS ultima FROM os');
            const cfg = await db.get('SELECT telefone FROM config WHERE id = 1');
            os = r?.n ?? 0; ultima = r?.ultima ?? null; telefone = cfg?.telefone || null;
        } catch { /* banco indisponível */ }
        return {
            id: e.id, nome: e.nome, criado_em: e.criado_em, telefone, email: e.email,
            usuarios: umap[e.id]?.n || 0, admin: umap[e.id]?.admin || null,
            os, ultima_os: ultima, bloqueada: !!e.bloqueada,
            assinatura_asaas: !!e.asaas_subscription_id,
            ...assinatura.situacao(e)
        };
    }));
    const receitaMes = await m.get(`SELECT COALESCE(SUM(valor), 0) AS total FROM pagamentos WHERE creditado = 1 AND vencimento >= ?`,
        [new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)]);
    res.json({ empresas: lista, cobranca_automatica: assinatura.asaasAtivo(), receita_30_dias: receitaMes.total, planos: assinatura.PLANOS });
}));

app.put('/api-master/empresas/:id', autenticarMaster, wrap(async (req, res) => {
    const m = bancos.master();
    const e = await m.get('SELECT * FROM empresas WHERE id = ?', [Number(req.params.id)]);
    if (!e) throw new ErroHttp(404, 'Empresa não encontrada.');
    const { acao } = req.body;
    if (acao === 'liberar_meses') {
        const meses = Math.max(1, Math.min(24, Number(req.body.meses) || 1));
        const base = [e.pago_ate, new Date().toISOString()].sort().pop();
        await m.run('UPDATE empresas SET pago_ate = ?, bloqueada = 0 WHERE id = ?', [assinatura.somarMeses(base, meses), e.id]);
        if (req.body.valor) {
            await m.run('INSERT INTO pagamentos (id, empresa_id, valor, status, vencimento, creditado, atualizado_em) VALUES (?, ?, ?, ?, ?, 1, ?)',
                ['manual-' + crypto.randomBytes(6).toString('hex'), e.id, Number(req.body.valor), 'RECEIVED_IN_CASH', new Date().toISOString().slice(0, 10), new Date().toISOString()]);
        }
    } else if (acao === 'estender_teste') {
        const dias = Math.max(1, Math.min(90, Number(req.body.dias) || 7));
        const base = [e.teste_ate, new Date().toISOString()].sort().pop();
        await m.run('UPDATE empresas SET teste_ate = ?, bloqueada = 0 WHERE id = ?', [new Date(new Date(base).getTime() + dias * 86400000).toISOString(), e.id]);
    } else if (acao === 'bloquear') {
        await m.run('UPDATE empresas SET bloqueada = 1 WHERE id = ?', [e.id]);
    } else if (acao === 'excluir') {
        // LGPD: exclusão definitiva (ex.: 90 dias após o cancelamento). Exige digitar o nome.
        if (so(req.body.confirmar_nome) !== e.nome) throw new ErroHttp(400, 'Para excluir, digite o nome exato do lava-jato.');
        if (e.asaas_subscription_id) await assinatura.cancelar(e).catch(() => {});
        const ids = (await m.all('SELECT id FROM usuarios WHERE empresa_id = ?', [e.id])).map(u => u.id);
        for (const id of ids) await m.run('DELETE FROM sessoes WHERE usuario_id = ?', [id]);
        await m.run('DELETE FROM usuarios WHERE empresa_id = ?', [e.id]);
        await m.run('DELETE FROM pagamentos WHERE empresa_id = ?', [e.id]);
        await m.run('DELETE FROM empresas WHERE id = ?', [e.id]);
        bancos.esquecerEmpresa(e.id);
        await bancos.removerBancoEmpresa(e.db_nome, e.db_url);
        fs.rmSync(pastaFotos(e.id), { recursive: true, force: true });
        return res.json({ excluida: true });
    } else if (acao === 'redefinir_senha') {
        // Senha esquecida: gera um código de acesso para o usuário (padrão: o admin do lava-jato)
        const nomeUsuario = so(req.body.usuario).toLowerCase();
        const alvo = nomeUsuario
            ? await m.get('SELECT * FROM usuarios WHERE empresa_id = ? AND usuario = ?', [e.id, nomeUsuario])
            : await m.get(`SELECT * FROM usuarios WHERE empresa_id = ? AND perfil = 'admin' ORDER BY id LIMIT 1`, [e.id]);
        if (!alvo) throw new ErroHttp(404, 'Usuário não encontrado neste lava-jato.');
        // Código de acesso de uso único: a pessoa cria a senha nova com ele na tela de login
        const codigo = await gravarCodigoRecuperacao(alvo.id);
        return res.json({ usuario: alvo.usuario, nome: alvo.nome, codigo, horas: CODIGO_HORAS, tem_email: !!alvo.email });
    } else if (acao === 'usuarios') {
        const lista = await m.all(
            `SELECT u.id, u.usuario, u.nome, u.perfil, u.ativo, u.email, MAX(s.expira_em) AS sessao_expira
             FROM usuarios u LEFT JOIN sessoes s ON s.usuario_id = u.id
             WHERE u.empresa_id = ? GROUP BY u.id ORDER BY u.perfil, u.nome`, [e.id]);
        // OS feitas por cada um (a OS guarda o nome de quem atendeu) e último login
        let porOperador = {};
        try {
            const db = await bancos.bancoDaEmpresa(e.id);
            const linhas = await db.all('SELECT operador, COUNT(*) AS n, MAX(data_criacao) AS ultima FROM os GROUP BY operador');
            porOperador = Object.fromEntries(linhas.map(l => [l.operador, l]));
        } catch { /* banco indisponível */ }
        return res.json({ usuarios: lista.map(u => ({
            usuario: u.usuario, nome: u.nome, perfil: u.perfil, ativo: u.ativo, tem_email: !!u.email,
            os: porOperador[u.nome]?.n || 0,
            ultima_os: porOperador[u.nome]?.ultima || null,
            ultimo_login: u.sessao_expira ? new Date(u.sessao_expira - SESSAO_DIAS * 86400000).toISOString() : null
        })) });
    } else if (acao === 'desbloquear') {
        await m.run('UPDATE empresas SET bloqueada = 0 WHERE id = ?', [e.id]);
    } else {
        throw new ErroHttp(400, 'Ação desconhecida.');
    }
    const atual = await m.get('SELECT * FROM empresas WHERE id = ?', [e.id]);
    res.json(assinatura.situacao(atual));
}));

app.use('/api-master', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

/* =========================================================
   Erros
   ========================================================= */

app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    const msg = (status >= 500 && !err.status) ? 'Erro interno no servidor. Tente de novo em instantes.' : err.message;
    if (req.path.startsWith('/recibo/')) return res.status(status).type('text/plain').send(msg);
    res.status(status).json({ error: msg });
});

/* =========================================================
   Limpeza diária: fotos com mais de FOTOS_DIAS dias são apagadas
   (o checklist em texto continua guardado na OS)
   ========================================================= */

async function limparFotosAntigas() {
    const limite = new Date(Date.now() - FOTOS_DIAS * 86400000).toISOString();
    let apagadas = 0;
    const empresas = await bancos.master().all('SELECT id FROM empresas WHERE db_url IS NOT NULL');
    for (const e of empresas) {
        try {
            const db = await bancos.bancoDaEmpresa(e.id);
            const velhas = await db.all('SELECT id, arquivo FROM fotos WHERE criado_em < ?', [limite]);
            for (const f of velhas) {
                fs.rmSync(caminhoFoto(e.id, f.arquivo), { force: true });
                await db.run('DELETE FROM fotos WHERE id = ?', [f.id]);
                apagadas++;
            }
        } catch (err) { console.error(`Limpeza de fotos da empresa ${e.id}:`, err.message); }
    }
    if (apagadas) console.log(`Limpeza: ${apagadas} foto(s) com mais de ${FOTOS_DIAS} dias apagada(s).`);
}

bancos.iniciar()
    .then(() => {
        app.listen(PORT, () => console.log(`GestarCar rodando na porta ${PORT}`));
        setTimeout(() => limparFotosAntigas().catch(() => {}), 60 * 1000);
        setInterval(() => limparFotosAntigas().catch(() => {}), 24 * 3600 * 1000);
    })
    .catch((e) => { console.error('Não foi possível iniciar o banco:', e); process.exit(1); });
