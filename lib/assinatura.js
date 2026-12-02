/*
 * Assinatura do GestarCar: teste grátis, planos, bloqueio e cobrança pelo Asaas.
 *
 * Regras:
 *  - Toda empresa nova ganha DIAS_TESTE dias grátis (padrão 15).
 *  - A empresa fica liberada enquanto estiver no teste ou com a mensalidade em dia,
 *    mais TOLERANCIA_DIAS de carência (padrão 3). Depois disso, fica bloqueada.
 *  - Bloquear nunca apaga dados: basta pagar para voltar a usar.
 *  - Com ASAAS_API_KEY configurada, a cobrança é automática (Pix, boleto ou cartão).
 *    Sem ela, o dono do sistema libera os pagamentos pelo painel master.
 */

const bancos = require('./db');

const CONFIG = {
    diasTeste: Number(process.env.DIAS_TESTE || 15),
    toleranciaDias: Number(process.env.TOLERANCIA_DIAS || 3),
    asaasKey: process.env.ASAAS_API_KEY || '',
    asaasWebhookToken: process.env.ASAAS_WEBHOOK_TOKEN || '',
    asaasUrl: (process.env.ASAAS_AMBIENTE || 'producao') === 'sandbox'
        ? 'https://api-sandbox.asaas.com/v3'
        : 'https://api.asaas.com/v3',
    contatoWhatsApp: process.env.CONTATO_WHATSAPP || '5585991498043'
};

const PLANOS = {
    mensal: {
        nome: 'Mensal',
        valor: Number(process.env.PRECO_MENSAL || 49.90),
        ciclo: 'MONTHLY',
        meses: 1,
        descricao: 'GestarCar - plano mensal'
    },
    anual: {
        nome: 'Anual',
        valor: Number(process.env.PRECO_ANUAL || 499),
        ciclo: 'YEARLY',
        meses: 12,
        descricao: 'GestarCar - plano anual'
    }
};

const asaasAtivo = () => Boolean(CONFIG.asaasKey);
const DIA = 86400000;

function somarMeses(dataISO, meses) {
    const d = new Date(dataISO);
    const dia = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + meses);
    if (d.getUTCDate() < dia) d.setUTCDate(0); // 31/01 + 1 mês = 28/02
    return d.toISOString();
}

const maior = (...datas) => datas.filter(Boolean).sort().pop();

/* ---------------- Situação ---------------- */

function situacao(empresa, agora = Date.now()) {
    const fimTeste = empresa.teste_ate ? new Date(empresa.teste_ate).getTime() : 0;
    const fimPago = empresa.pago_ate ? new Date(empresa.pago_ate).getTime() : 0;
    const tolerancia = CONFIG.toleranciaDias * DIA;
    const plano = PLANOS[empresa.plano] ? empresa.plano : null;

    let status, liberada, ate;
    if (empresa.bloqueada) {
        status = 'bloqueada_manual'; liberada = false; ate = null;
    } else if (fimPago >= agora) {
        status = 'ativa'; liberada = true; ate = empresa.pago_ate;
    } else if (fimTeste >= agora) {
        status = 'teste'; liberada = true; ate = empresa.teste_ate;
    } else if (Math.max(fimPago, fimTeste) + tolerancia >= agora) {
        status = 'carencia'; liberada = true; ate = new Date(Math.max(fimPago, fimTeste) + tolerancia).toISOString();
    } else {
        status = 'vencida'; liberada = false; ate = null;
    }
    const diasRestantes = ate ? Math.max(0, Math.ceil((new Date(ate).getTime() - agora) / DIA)) : 0;

    return {
        status,
        liberada,
        ate,
        dias_restantes: diasRestantes,
        teste_ate: empresa.teste_ate,
        pago_ate: empresa.pago_ate,
        plano,
        assinatura_ativa: Boolean(empresa.asaas_subscription_id),
        cobranca_automatica: asaasAtivo(),
        contato_whatsapp: CONFIG.contatoWhatsApp,
        planos: Object.fromEntries(Object.entries(PLANOS).map(([k, p]) => [k, { nome: p.nome, valor: p.valor, meses: p.meses }]))
    };
}

/* ---------------- Asaas ---------------- */

async function asaas(metodo, rota, corpo) {
    const res = await fetch(CONFIG.asaasUrl + rota, {
        method: metodo,
        headers: {
            'access_token': CONFIG.asaasKey,
            'Content-Type': 'application/json',
            'User-Agent': 'GestarCar'
        },
        body: corpo ? JSON.stringify(corpo) : undefined
    });
    const texto = await res.text();
    let data = {};
    try { data = texto ? JSON.parse(texto) : {}; } catch { data = { bruto: texto }; }
    if (!res.ok) {
        const msg = data.errors?.map(e => e.description).join(' ') || `Asaas respondeu ${res.status}`;
        const err = new Error(msg);
        err.status = res.status >= 500 ? 502 : 400;
        throw err;
    }
    return data;
}

function hojeBR() {
    // data de hoje no fuso de Fortaleza (UTC-3), no formato AAAA-MM-DD
    return new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
}

/**
 * Cria (ou troca) a assinatura da empresa no Asaas e devolve o link da primeira cobrança.
 */
async function assinar(empresa, { plano, cpfCnpj, email, nome, telefone }) {
    if (!asaasAtivo()) throw Object.assign(new Error('A cobrança automática ainda não foi configurada.'), { status: 400 });
    const p = PLANOS[plano];
    if (!p) throw Object.assign(new Error('Escolha o plano mensal ou anual.'), { status: 400 });
    const doc = String(cpfCnpj || '').replace(/\D/g, '');
    if (doc.length !== 11 && doc.length !== 14) throw Object.assign(new Error('Informe um CPF (11 dígitos) ou CNPJ (14 dígitos) válido.'), { status: 400 });
    if (!/^\S+@\S+\.\S+$/.test(String(email || ''))) throw Object.assign(new Error('Informe um e-mail válido para receber as cobranças.'), { status: 400 });

    const m = bancos.master();

    // Cliente no Asaas (cria uma vez, atualiza se mudou)
    let customerId = empresa.asaas_customer_id;
    const dadosCliente = {
        name: nome,
        cpfCnpj: doc,
        email,
        mobilePhone: String(telefone || '').replace(/\D/g, '') || undefined,
        externalReference: `empresa-${empresa.id}`,
        notificationDisabled: false
    };
    if (customerId) await asaas('PUT', `/customers/${customerId}`, dadosCliente);
    else customerId = (await asaas('POST', '/customers', dadosCliente)).id;

    // Se já havia assinatura, encerra para trocar de plano
    if (empresa.asaas_subscription_id) {
        await asaas('DELETE', `/subscriptions/${empresa.asaas_subscription_id}`).catch(() => {});
    }

    // Primeira cobrança vence quando o período atual (teste ou pago) acaba, ou hoje
    const fimAtual = maior(empresa.teste_ate, empresa.pago_ate);
    const hoje = hojeBR();
    const venc = fimAtual && fimAtual.slice(0, 10) > hoje ? fimAtual.slice(0, 10) : hoje;

    const assinatura = await asaas('POST', '/subscriptions', {
        customer: customerId,
        billingType: 'UNDEFINED', // o cliente escolhe: Pix, boleto ou cartão
        value: p.valor,
        nextDueDate: venc,
        cycle: p.ciclo,
        description: p.descricao,
        externalReference: `empresa-${empresa.id}`
    });

    await m.run(
        'UPDATE empresas SET plano = ?, cpf_cnpj = ?, email = ?, asaas_customer_id = ?, asaas_subscription_id = ? WHERE id = ?',
        [plano, doc, email, customerId, assinatura.id, empresa.id]);

    const cobrancas = await asaas('GET', `/subscriptions/${assinatura.id}/payments`);
    const primeira = (cobrancas.data || [])[0];
    if (primeira) await registrarPagamento(empresa.id, primeira);
    return { link: primeira?.invoiceUrl || null, vencimento: venc };
}

async function cancelar(empresa) {
    if (empresa.asaas_subscription_id && asaasAtivo()) {
        await asaas('DELETE', `/subscriptions/${empresa.asaas_subscription_id}`);
    }
    await bancos.master().run('UPDATE empresas SET asaas_subscription_id = NULL WHERE id = ?', [empresa.id]);
}

const PAGO = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

/**
 * Guarda a cobrança e, se estiver paga e ainda não creditada, estende o pago_ate.
 * É idempotente: o mesmo pagamento nunca credita duas vezes.
 */
async function registrarPagamento(empresaId, pg) {
    const m = bancos.master();
    const existente = await m.get('SELECT * FROM pagamentos WHERE id = ?', [pg.id]);
    const agora = new Date().toISOString();
    if (!existente) {
        await m.run('INSERT INTO pagamentos (id, empresa_id, valor, status, vencimento, creditado, link, atualizado_em) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
            [pg.id, empresaId, pg.value ?? null, pg.status ?? null, pg.dueDate ?? null, pg.invoiceUrl ?? null, agora]);
    } else {
        await m.run('UPDATE pagamentos SET status = ?, valor = COALESCE(?, valor), vencimento = COALESCE(?, vencimento), link = COALESCE(?, link), atualizado_em = ? WHERE id = ?',
            [pg.status ?? existente.status, pg.value ?? null, pg.dueDate ?? null, pg.invoiceUrl ?? null, agora, pg.id]);
    }

    if (!PAGO.includes(pg.status)) return false;

    // marca como creditado de forma atômica (só um processo consegue)
    const r = await m.run('UPDATE pagamentos SET creditado = 1 WHERE id = ? AND creditado = 0', [pg.id]);
    if (!r.changes) return false;

    const emp = await m.get('SELECT * FROM empresas WHERE id = ?', [empresaId]);
    const plano = PLANOS[emp.plano] || (Number(pg.value) >= PLANOS.anual.valor ? PLANOS.anual : PLANOS.mensal);
    const base = pg.dueDate ? new Date(pg.dueDate + 'T12:00:00-03:00').toISOString() : agora;
    const novoFim = maior(emp.pago_ate, somarMeses(base, plano.meses));
    await m.run('UPDATE empresas SET pago_ate = ? WHERE id = ?', [novoFim, empresaId]);
    return true;
}

// Acha a empresa de uma cobrança do Asaas
async function empresaDaCobranca(pg) {
    const m = bancos.master();
    if (pg.subscription) {
        const e = await m.get('SELECT id FROM empresas WHERE asaas_subscription_id = ?', [pg.subscription]);
        if (e) return e.id;
    }
    const ref = /^empresa-(\d+)$/.exec(pg.externalReference || '');
    if (ref) return Number(ref[1]);
    if (pg.customer) {
        const e = await m.get('SELECT id FROM empresas WHERE asaas_customer_id = ?', [pg.customer]);
        if (e) return e.id;
    }
    return null;
}

async function processarWebhook(evento) {
    const pg = evento?.payment;
    if (!pg || !String(evento.event || '').startsWith('PAYMENT_')) return { ignorado: true };
    const empresaId = await empresaDaCobranca(pg);
    if (!empresaId) return { ignorado: true };
    const creditou = await registrarPagamento(empresaId, pg);
    return { empresaId, creditou };
}

// Consulta o Asaas e atualiza (para quando o webhook ainda não chegou)
async function sincronizar(empresa) {
    if (!asaasAtivo() || !empresa.asaas_subscription_id) return;
    const r = await asaas('GET', `/subscriptions/${empresa.asaas_subscription_id}/payments`);
    for (const pg of r.data || []) await registrarPagamento(empresa.id, pg);
}

module.exports = {
    CONFIG, PLANOS, situacao, assinar, cancelar, sincronizar,
    processarWebhook, registrarPagamento, asaasAtivo, somarMeses
};
