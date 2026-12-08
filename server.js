const express = require('express');
const crypto = require('crypto');
const path = require('path');
const bancos = require('./lib/db');
const { gerarReciboPDF } = require('./lib/pdf');
const assinatura = require('./lib/assinatura');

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
    config: 'Alterar nome, telefone e logo'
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

    if (empresaNome.length < 2) throw new ErroHttp(400, 'Informe o nome do lava-jato.');
    if (nome.length < 2) throw new ErroHttp(400, 'Informe o seu nome.');
    if (!validaUsuario(usuario)) throw new ErroHttp(400, 'O usuário deve ter de 3 a 30 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado.');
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
            `INSERT INTO usuarios (empresa_id, usuario, nome, senha_hash, perfil, permissoes, ativo, criado_em)
             VALUES (?, ?, ?, ?, 'admin', ?, 1, ?)`,
            [emp.lastId, usuario, nome, hashSenha(senha), JSON.stringify(TODAS), agoraISO()]);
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

    const pdf = gerarReciboPDF({
        empresa: cfg?.nome_lavajato || 'Lava-jato',
        telefoneEmpresa: cfg?.telefone || '',
        logo: cfg?.logo_url || null,
        valorFormatado: moeda.format(os.valor),
        os: { ...os, data: fmtDataBR(os.data_criacao) }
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
   Rotas autenticadas
   ========================================================= */

const api = express.Router();
api.use(autenticar);

api.get('/me', wrap(async (req, res) => {
    const cfg = await req.db.get('SELECT nome_lavajato, logo_url, telefone FROM config WHERE id = 1');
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
    const { senha_atual, nova_senha } = req.body;
    if (!confereSenha(String(senha_atual || ''), req.usuario.senha_hash)) throw new ErroHttp(400, 'A senha atual está incorreta.');
    if (!validaSenha(nova_senha)) throw new ErroHttp(400, 'A nova senha precisa ter pelo menos 6 caracteres.');
    const m = bancos.master();
    await m.run('UPDATE usuarios SET senha_hash = ? WHERE id = ?', [hashSenha(nova_senha), req.usuario.id]);
    // encerra as outras sessões deste usuário
    await m.run('DELETE FROM sessoes WHERE usuario_id = ? AND token_hash <> ?', [req.usuario.id, req.tokenHash]);
    res.json({ ok: true });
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

    const m = bancos.master();
    if (await m.get('SELECT id FROM usuarios WHERE usuario = ?', [usuario])) {
        throw new ErroHttp(409, `O usuário "${usuario}" já existe no GestarCar. Tente outro, como "${usuario}.${digitos(req.usuario.empresa_id)}".`);
    }
    const perms = admin ? TODAS : limpaPermissoes(req.body.permissoes);
    const r = await m.run(
        `INSERT INTO usuarios (empresa_id, usuario, nome, senha_hash, perfil, permissoes, ativo, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        [req.usuario.empresa_id, usuario, nome, hashSenha(senha), admin ? 'admin' : 'usuario', JSON.stringify(perms), agoraISO()]);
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

    await m.run('UPDATE usuarios SET nome = ?, perfil = ?, permissoes = ?, ativo = ? WHERE id = ?',
        [nome, perfil, JSON.stringify(perms), ativo, alvo.id]);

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
             FROM os WHERE cliente_id IN (${marc}) GROUP BY cliente_id`, ids);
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
        'SELECT id, placa, marca, modelo, servico, valor, data_criacao FROM os WHERE cliente_id = ? ORDER BY id DESC LIMIT 50', [c.id]);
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

function respostaOS(req, os) {
    const fone = foneWhatsApp(os.cliente_fone);
    return {
        ...os,
        placa: fmtPlaca(os.placa),
        recibo_url: linkRecibo(req, req.usuario.empresa_id, os.recibo_token),
        whatsapp: fone
    };
}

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

    // 3) OS com token secreto do recibo
    const token = crypto.randomBytes(16).toString('hex');
    const r = await db.run(
        `INSERT INTO os (cliente_id, veiculo_id, cliente_nome, cliente_fone, marca, modelo, placa, servico, valor, operador, recibo_token, data_criacao)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [clienteId, veiculoId, cliente_nome, cliente_fone || null, marca, modelo, placa || null, servico, valor,
         req.usuario.nome, token, agoraISO()]);
    const os = await db.get('SELECT * FROM os WHERE id = ?', [r.lastId]);
    res.status(201).json(respostaOS(req, os));
}));

api.get('/os', exige('os'), wrap(async (req, res) => {
    const lista = await req.db.all('SELECT * FROM os ORDER BY id DESC LIMIT 300');
    res.json(lista.map(o => respostaOS(req, o)));
}));

api.get('/os/:id', exige('os'), wrap(async (req, res) => {
    const os = await req.db.get('SELECT * FROM os WHERE id = ?', [Number(req.params.id)]);
    if (!os) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');
    res.json(respostaOS(req, os));
}));

// Corrigir uma OS / recibo (o link do PDF continua o mesmo e já mostra os dados novos)
api.put('/os/:id', exige('os'), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const atual = await req.db.get('SELECT * FROM os WHERE id = ?', [id]);
    if (!atual) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');

    const b = req.body;
    const cliente_nome = so(b.cliente_nome);
    const cliente_fone = so(b.cliente_fone);
    const marca = so(b.marca), modelo = so(b.modelo);
    const placa = normPlaca(b.placa);
    const servico = so(b.servico);
    const valor = Number(b.valor);
    if (!cliente_nome || !marca || !modelo || !servico) throw new ErroHttp(400, 'Preencha cliente, marca, modelo e serviço.');
    if (!Number.isFinite(valor) || valor < 0) throw new ErroHttp(400, 'Informe um valor válido.');

    await req.db.run(
        `UPDATE os SET cliente_nome = ?, cliente_fone = ?, marca = ?, modelo = ?, placa = ?, servico = ?, valor = ?,
         editado_em = ?, editado_por = ? WHERE id = ?`,
        [cliente_nome, cliente_fone || null, marca, modelo, placa || null, servico, valor,
         agoraISO(), req.usuario.nome, id]);

    // Se a OS está ligada a um cliente sem telefone, aproveita o número corrigido
    if (atual.cliente_id && cliente_fone) {
        await req.db.run(`UPDATE clientes SET telefone = COALESCE(NULLIF(telefone, ''), ?) WHERE id = ?`, [cliente_fone, atual.cliente_id]);
    }

    const os = await req.db.get('SELECT * FROM os WHERE id = ?', [id]);
    res.json(respostaOS(req, os));
}));

/* ---------- Relatórios ---------- */

api.get('/relatorio/:tipo', exige('relatorios'), wrap(async (req, res) => {
    const tipo = ['diario', 'semanal', 'mensal'].includes(req.params.tipo) ? req.params.tipo : 'diario';
    const desde = inicioPeriodo(tipo);
    const resumo = await req.db.get(
        'SELECT COUNT(*) AS total_atendimentos, COALESCE(SUM(valor), 0) AS faturamento_total FROM os WHERE data_criacao >= ?', [desde]);
    const itens = await req.db.all(
        'SELECT id, cliente_nome, marca, modelo, placa, servico, valor, data_criacao FROM os WHERE data_criacao >= ? ORDER BY id DESC', [desde]);
    res.json({ resumo, itens: itens.map(i => ({ ...i, placa: fmtPlaca(i.placa) })) });
}));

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
    const linhas = (await db.all('SELECT * FROM os ORDER BY id')).map(o => ({ ...o, data: fmtDataBR(o.data_criacao), valor_br: String(o.valor).replace('.', ',') }));
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ordens-de-servico.csv"' });
    res.send(csv(linhas, [['id','OS'],['data','Data'],['cliente_nome','Cliente'],['cliente_fone','Telefone'],['placa','Placa'],['marca','Marca'],['modelo','Modelo'],['servico','Serviço'],['valor_br','Valor'],['operador','Atendente']]));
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
        return res.json({ excluida: true });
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

bancos.iniciar()
    .then(() => app.listen(PORT, () => console.log(`GestarCar rodando na porta ${PORT}`)))
    .catch((e) => { console.error('Não foi possível iniciar o banco:', e); process.exit(1); });
