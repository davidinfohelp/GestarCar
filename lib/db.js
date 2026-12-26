/*
 * Camada de banco de dados do GestarCar.
 *
 * Multibancos: existe um banco "master" (empresas, usuários e sessões) e
 * UM BANCO SEPARADO PARA CADA LAVA-JATO (clientes, veículos, OS, config).
 * Nenhuma consulta de uma empresa consegue tocar o banco de outra.
 *
 * Dois modos, escolhidos pelas variáveis de ambiente:
 *  - Turso (produção): TURSO_ORG, TURSO_API_TOKEN, TURSO_GROUP_TOKEN e
 *    TURSO_MASTER_URL. Cada empresa nova ganha um banco criado pela API do Turso.
 *  - Local (desenvolvimento): arquivos SQLite em ./data usando o node:sqlite
 *    nativo do Node 22+. Nada para instalar.
 */

const fs = require('fs');
const path = require('path');

const TURSO = {
    org: process.env.TURSO_ORG,
    apiToken: process.env.TURSO_API_TOKEN,
    groupToken: process.env.TURSO_GROUP_TOKEN,
    group: process.env.TURSO_GROUP || 'default',
    masterUrl: process.env.TURSO_MASTER_URL
};

// O token do grupo é opcional: sem ele, o servidor gera um pela API do Turso ao iniciar
const MODO_TURSO = Boolean(TURSO.org && TURSO.apiToken && TURSO.masterUrl);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

/* ---------------- Drivers ---------------- */

// Converte valores JS para o formato do protocolo Hrana (Turso HTTP)
function paraHrana(v) {
    if (v === null || v === undefined) return { type: 'null' };
    if (typeof v === 'boolean') return { type: 'integer', value: v ? '1' : '0' };
    if (typeof v === 'number') {
        return Number.isInteger(v) ? { type: 'integer', value: String(v) } : { type: 'float', value: v };
    }
    return { type: 'text', value: String(v) };
}

function deHrana(c) {
    if (!c || c.type === 'null') return null;
    if (c.type === 'integer') return Number(c.value);
    if (c.type === 'float') return Number(c.value);
    if (c.type === 'blob') return c.base64;
    return c.value;
}

class TursoDriver {
    constructor(url, token) {
        // aceita libsql://, https:// ou só o hostname
        const host = url.replace(/^libsql:\/\//, '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
        this.endpoint = `https://${host}/v2/pipeline`;
        this.token = token;
    }

    async _pipeline(stmts) {
        const requests = stmts.map(s => ({
            type: 'execute',
            stmt: { sql: s.sql, args: (s.args || []).map(paraHrana) }
        }));
        requests.push({ type: 'close' });

        const res = await fetch(this.endpoint, {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ requests })
        });
        if (!res.ok) throw new Error(`Turso respondeu ${res.status}: ${await res.text()}`);
        const data = await res.json();

        return data.results.slice(0, stmts.length).map(r => {
            if (r.type !== 'ok') throw new Error(r.error?.message || 'Erro no banco Turso');
            const result = r.response.result;
            const cols = result.cols.map(c => c.name);
            return {
                rows: result.rows.map(row => Object.fromEntries(row.map((c, i) => [cols[i], deHrana(c)]))),
                lastId: result.last_insert_rowid != null ? Number(result.last_insert_rowid) : null,
                changes: result.affected_row_count
            };
        });
    }

    async all(sql, args = []) { return (await this._pipeline([{ sql, args }]))[0].rows; }
    async get(sql, args = []) { return (await this.all(sql, args))[0] || null; }
    async run(sql, args = []) {
        const r = (await this._pipeline([{ sql, args }]))[0];
        return { lastId: r.lastId, changes: r.changes };
    }
    async batch(stmts) { return this._pipeline(stmts); }
}

class LocalDriver {
    constructor(arquivo) {
        const { DatabaseSync } = require('node:sqlite');
        fs.mkdirSync(path.dirname(arquivo), { recursive: true });
        this.db = new DatabaseSync(arquivo);
        this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    }
    _args(args) { return (args || []).map(v => (typeof v === 'boolean' ? (v ? 1 : 0) : v ?? null)); }
    _obj(r) { return r ? { ...r } : null; }
    async all(sql, args) { return this.db.prepare(sql).all(...this._args(args)).map(r => ({ ...r })); }
    async get(sql, args) { return this._obj(this.db.prepare(sql).get(...this._args(args))); }
    async run(sql, args) {
        const r = this.db.prepare(sql).run(...this._args(args));
        return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) };
    }
    async batch(stmts) {
        const out = [];
        for (const s of stmts) {
            const st = this.db.prepare(s.sql);
            if (/^\s*select/i.test(s.sql)) out.push({ rows: st.all(...this._args(s.args)).map(r => ({ ...r })) });
            else {
                const r = st.run(...this._args(s.args));
                out.push({ rows: [], lastId: Number(r.lastInsertRowid), changes: Number(r.changes) });
            }
        }
        return out;
    }
}

/* ---------------- Esquemas ---------------- */

const SCHEMA_MASTER = [
    `CREATE TABLE IF NOT EXISTS empresas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        db_nome TEXT,
        db_url TEXT,
        criado_em TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS usuarios (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        usuario TEXT NOT NULL UNIQUE,
        nome TEXT NOT NULL,
        senha_hash TEXT NOT NULL,
        perfil TEXT NOT NULL DEFAULT 'usuario',
        permissoes TEXT NOT NULL DEFAULT '[]',
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_usuarios_empresa ON usuarios(empresa_id)`,
    `CREATE TABLE IF NOT EXISTS pagamentos (
        id TEXT PRIMARY KEY,
        empresa_id INTEGER NOT NULL REFERENCES empresas(id),
        valor REAL,
        status TEXT,
        vencimento TEXT,
        creditado INTEGER NOT NULL DEFAULT 0,
        link TEXT,
        atualizado_em TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_pagamentos_empresa ON pagamentos(empresa_id)`,
    `CREATE TABLE IF NOT EXISTS sessoes (
        token_hash TEXT PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
        expira_em INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS redefinicoes (
        token_hash TEXT PRIMARY KEY,
        usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
        expira_em INTEGER NOT NULL
    )`
];

const SCHEMA_EMPRESA = [
    `CREATE TABLE IF NOT EXISTS config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        nome_lavajato TEXT NOT NULL,
        logo_url TEXT,
        telefone TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS clientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        telefone TEXT,
        documento TEXT,
        observacoes TEXT,
        criado_em TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_clientes_nome ON clientes(nome)`,
    `CREATE INDEX IF NOT EXISTS idx_clientes_tel ON clientes(telefone)`,
    `CREATE TABLE IF NOT EXISTS veiculos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE CASCADE,
        placa TEXT,
        marca TEXT,
        modelo TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_veiculos_placa ON veiculos(placa)`,
    `CREATE TABLE IF NOT EXISTS os (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER,
        veiculo_id INTEGER,
        cliente_nome TEXT NOT NULL,
        cliente_fone TEXT,
        marca TEXT NOT NULL,
        modelo TEXT NOT NULL,
        placa TEXT,
        servico TEXT NOT NULL,
        valor REAL NOT NULL,
        operador TEXT,
        recibo_token TEXT NOT NULL,
        data_criacao TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_os_data ON os(data_criacao)`,
    `CREATE INDEX IF NOT EXISTS idx_os_cliente ON os(cliente_id)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_os_token ON os(recibo_token)`,
    // Fotos de antes e depois da OS (o arquivo fica no disco; aqui só o nome)
    `CREATE TABLE IF NOT EXISTS fotos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        os_id INTEGER NOT NULL,
        tipo TEXT NOT NULL,
        arquivo TEXT NOT NULL,
        criado_em TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_fotos_os ON fotos(os_id)`,
    `CREATE INDEX IF NOT EXISTS idx_fotos_data ON fotos(criado_em)`,
    // Agenda: horários marcados pelo lava-jato ou pedidos pelo link público
    `CREATE TABLE IF NOT EXISTS agendamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cliente_id INTEGER,
        cliente_nome TEXT NOT NULL,
        cliente_fone TEXT,
        placa TEXT,
        marca TEXT,
        modelo TEXT,
        servico TEXT,
        data TEXT NOT NULL,
        hora TEXT NOT NULL,
        observacao TEXT,
        status TEXT NOT NULL DEFAULT 'marcado',
        origem TEXT NOT NULL DEFAULT 'interno',
        os_id INTEGER,
        criado_em TEXT NOT NULL,
        criado_por TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_agenda_data ON agendamentos(data, hora)`,
    `CREATE INDEX IF NOT EXISTS idx_agenda_status ON agendamentos(status)`,
    // Caixa: despesas do dia e fechamento (um por dia; fechar de novo substitui)
    `CREATE TABLE IF NOT EXISTS despesas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        data TEXT NOT NULL,
        descricao TEXT NOT NULL,
        valor REAL NOT NULL,
        forma TEXT NOT NULL,
        criado_em TEXT NOT NULL,
        criado_por TEXT,
        cancelada_em TEXT,
        cancelada_por TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_despesas_data ON despesas(data)`,
    `CREATE TABLE IF NOT EXISTS fechamentos (
        data TEXT PRIMARY KEY,
        fundo REAL NOT NULL,
        esperado REAL NOT NULL,
        contado REAL NOT NULL,
        diferenca REAL NOT NULL,
        recebido REAL NOT NULL,
        despesas REAL NOT NULL,
        saldo REAL NOT NULL,
        observacao TEXT,
        fechado_em TEXT NOT NULL,
        fechado_por TEXT
    )`,
    // Venda de produtos (água, cerveja, tapete…)
    `CREATE TABLE IF NOT EXISTS produtos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nome TEXT NOT NULL,
        preco REAL NOT NULL,
        estoque INTEGER,
        ativo INTEGER NOT NULL DEFAULT 1,
        criado_em TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS vendas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        itens TEXT NOT NULL,
        total REAL NOT NULL,
        forma_pagamento TEXT NOT NULL,
        operador TEXT,
        data_criacao TEXT NOT NULL,
        cancelada_em TEXT,
        cancelada_por TEXT,
        motivo_cancelamento TEXT
    )`,
    `CREATE INDEX IF NOT EXISTS idx_vendas_data ON vendas(data_criacao)`
];

/* ---------------- Gerenciador ---------------- */

let master = null;
const cacheEmpresas = new Map(); // empresa_id -> driver

// Gera um token de acesso válido para todos os bancos do grupo (renovado a cada início do servidor)
async function garantirTokenGrupo() {
    if (TURSO.groupToken) return;
    const r = await tursoApi('POST', `/groups/${encodeURIComponent(TURSO.group)}/auth/tokens?expiration=60d&authorization=full-access`);
    if (!r.jwt) throw new Error('O Turso não devolveu o token do grupo.');
    TURSO.groupToken = r.jwt;
}

async function iniciar() {
    if (MODO_TURSO) {
        await garantirTokenGrupo();
        master = new TursoDriver(TURSO.masterUrl, TURSO.groupToken);
        console.log('Banco: Turso (multibancos na nuvem).');
    } else {
        master = new LocalDriver(path.join(DATA_DIR, 'master.db'));
        console.warn('Banco: arquivos locais em ' + DATA_DIR +
            '. No Render gratuito eles SÃO APAGADOS a cada deploy; configure o Turso para produção.');
    }
    await master.batch(SCHEMA_MASTER.map(sql => ({ sql })));
    await migrarMaster();
}

// Colunas adicionadas depois da primeira versão (assinatura e LGPD)
const COLUNAS_EMPRESA = {
    plano: 'TEXT',
    teste_ate: 'TEXT',
    pago_ate: 'TEXT',
    bloqueada: 'INTEGER NOT NULL DEFAULT 0',
    cpf_cnpj: 'TEXT',
    email: 'TEXT',
    asaas_customer_id: 'TEXT',
    asaas_subscription_id: 'TEXT',
    aceite_termos_em: 'TEXT',
    agenda_slug: 'TEXT'          // endereço do link público de agendamento
};

async function migrarMaster() {
    const cols = (await master.all('PRAGMA table_info(empresas)')).map(c => c.name);
    for (const [nome, tipo] of Object.entries(COLUNAS_EMPRESA)) {
        if (!cols.includes(nome)) await master.run(`ALTER TABLE empresas ADD COLUMN ${nome} ${tipo}`);
    }
    await master.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_empresas_slug ON empresas(agenda_slug)');
    // E-mail de cada usuário, para recuperar a senha
    const colsU = (await master.all('PRAGMA table_info(usuarios)')).map(c => c.name);
    if (!colsU.includes('codigo_rec_hash')) await master.run('ALTER TABLE usuarios ADD COLUMN codigo_rec_hash TEXT');
    if (!colsU.includes('codigo_rec_expira')) await master.run('ALTER TABLE usuarios ADD COLUMN codigo_rec_expira INTEGER');
    if (!colsU.includes('email')) {
        await master.run('ALTER TABLE usuarios ADD COLUMN email TEXT');
        // Admins antigos herdam o e-mail de cobrança do lava-jato, se houver
        await master.run(`UPDATE usuarios SET email = (SELECT e.email FROM empresas e WHERE e.id = usuarios.empresa_id)
            WHERE perfil = 'admin' AND email IS NULL`);
    }
    // Empresas antigas ganham o teste de 15 dias contado da criação
    const dias = Number(process.env.DIAS_TESTE || 15);
    const semTeste = await master.all('SELECT id, criado_em FROM empresas WHERE teste_ate IS NULL');
    for (const e of semTeste) {
        const fim = new Date(new Date(e.criado_em).getTime() + dias * 86400000).toISOString();
        await master.run('UPDATE empresas SET teste_ate = ? WHERE id = ?', [fim, e.id]);
    }
}

async function tursoApi(metodo, rota, corpo) {
    const res = await fetch(`https://api.turso.tech/v1/organizations/${TURSO.org}${rota}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${TURSO.apiToken}`, 'Content-Type': 'application/json' },
        body: corpo ? JSON.stringify(corpo) : undefined
    });
    const texto = await res.text();
    if (!res.ok) throw new Error(`API do Turso (${res.status}): ${texto}`);
    return texto ? JSON.parse(texto) : {};
}

// Cria o banco de uma nova empresa e devolve { db_nome, db_url }
async function criarBancoEmpresa(empresaId) {
    const dbNome = `gestarcar-e${empresaId}-${Date.now().toString(36)}`;
    let dbUrl;
    if (MODO_TURSO) {
        const r = await tursoApi('POST', '/databases', { name: dbNome, group: TURSO.group });
        const db = r.database || r;
        dbUrl = db.Hostname || db.hostname;
        if (!dbUrl) throw new Error('O Turso não devolveu o endereço do banco novo.');
    } else {
        dbUrl = path.join(DATA_DIR, 'empresas', `${dbNome}.db`);
    }
    const driver = abrirDriver(dbUrl);
    // O banco recém-criado no Turso pode levar alguns segundos para aceitar conexões
    await tentarVarias(() => driver.batch(SCHEMA_EMPRESA.map(sql => ({ sql }))));
    await migrarEmpresa(driver);
    esquemaGarantido.add(empresaId);
    cacheEmpresas.set(empresaId, driver);
    return { db_nome: dbNome, db_url: dbUrl };
}

async function tentarVarias(fn, tentativas = 6) {
    for (let i = 0; ; i++) {
        try { return await fn(); } catch (e) {
            if (i >= tentativas - 1) throw e;
            await new Promise(r => setTimeout(r, 1000 * (i + 1)));
        }
    }
}

function abrirDriver(dbUrl) {
    return MODO_TURSO ? new TursoDriver(dbUrl, TURSO.groupToken) : new LocalDriver(dbUrl);
}

const esquemaGarantido = new Set();

// Colunas adicionadas depois da primeira versão, por tabela
const COLUNAS_NOVAS = {
    os: {
        editado_em: 'TEXT',              // quem corrigiu o recibo e quando
        editado_por: 'TEXT',
        checklist: 'TEXT',               // vistoria de entrada (JSON com os itens marcados)
        observacao_entrada: 'TEXT',      // observação livre da vistoria
        avarias: 'TEXT',                 // marcas no desenho do carro (JSON [{x, y, t}])
        agendamento_id: 'INTEGER',       // OS aberta a partir de um agendamento
        forma_pagamento: 'TEXT',         // pix, dinheiro, debito, credito ou a_receber (vazio nas OS antigas)
        pago_em: 'TEXT',
        recebido_por: 'TEXT',
        cancelada_em: 'TEXT',
        cancelada_por: 'TEXT',
        motivo_cancelamento: 'TEXT',
        etapa: 'TEXT',                   // pátio: aguardando, lavando, pronto, entregue (vazio nas OS antigas)
        etapa_em: 'TEXT'
    },
    config: {
        agenda_online: 'INTEGER NOT NULL DEFAULT 0',
        agenda_abre: "TEXT NOT NULL DEFAULT '07:00'",
        agenda_fecha: "TEXT NOT NULL DEFAULT '17:00'",
        agenda_intervalo: 'INTEGER NOT NULL DEFAULT 60',   // minutos entre horários
        agenda_vagas: 'INTEGER NOT NULL DEFAULT 1',        // carros por horário
        agenda_dias: "TEXT NOT NULL DEFAULT '1,2,3,4,5,6'", // 0 = domingo
        agenda_servicos: 'TEXT',                           // lista (JSON) oferecida no link
        vende_produtos: 'INTEGER NOT NULL DEFAULT 0'       // liga a aba Vendas
    }
};

async function migrarEmpresa(driver) {
    for (const [tabela, colunas] of Object.entries(COLUNAS_NOVAS)) {
        const cols = (await driver.all(`PRAGMA table_info(${tabela})`)).map(c => c.name);
        for (const [nome, tipo] of Object.entries(colunas)) {
            if (!cols.includes(nome)) await driver.run(`ALTER TABLE ${tabela} ADD COLUMN ${nome} ${tipo}`);
        }
    }
}

// Devolve o banco exclusivo da empresa. Pedidos simultâneos esperam a mesma abertura:
// sem isso, dois deles tentariam criar a mesma coluna nova logo depois de uma atualização.
const abrindo = new Map();
async function bancoDaEmpresa(empresaId) {
    if (cacheEmpresas.has(empresaId)) return cacheEmpresas.get(empresaId);
    if (!abrindo.has(empresaId)) {
        abrindo.set(empresaId, abrirBancoEmpresa(empresaId).finally(() => abrindo.delete(empresaId)));
    }
    return abrindo.get(empresaId);
}

async function abrirBancoEmpresa(empresaId) {
    const emp = await master.get('SELECT db_url FROM empresas WHERE id = ?', [empresaId]);
    if (!emp || !emp.db_url) throw new Error('Empresa sem banco configurado.');
    const driver = abrirDriver(emp.db_url);
    if (!esquemaGarantido.has(empresaId)) {
        await driver.batch(SCHEMA_EMPRESA.map(sql => ({ sql })));
        await migrarEmpresa(driver);
        esquemaGarantido.add(empresaId);
    }
    cacheEmpresas.set(empresaId, driver);
    return driver;
}

async function removerBancoEmpresa(dbNome, dbUrl) {
    try {
        if (MODO_TURSO) await tursoApi('DELETE', `/databases/${dbNome}`);
        else fs.rmSync(dbUrl, { force: true });
    } catch (e) {
        console.error('Não consegui remover o banco órfão', dbNome, e.message);
    }
}

function esquecerEmpresa(id) { cacheEmpresas.delete(id); esquemaGarantido.delete(id); }

module.exports = {
    iniciar,
    esquecerEmpresa,
    master: () => master,
    bancoDaEmpresa,
    criarBancoEmpresa,
    removerBancoEmpresa,
    MODO_TURSO,
    DATA_DIR
};
