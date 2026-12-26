/*
 * Caixa, pátio e venda de produtos.
 *
 * Regras do dinheiro:
 *  - Uma OS só entra no "recebido" quando tem forma de pagamento diferente de "a_receber",
 *    no dia em que foi PAGA (pago_em), não no dia em que foi aberta.
 *  - OS antigas (antes desta versão) não têm forma de pagamento: contam como recebidas no
 *    dia em que foram abertas, em "Não informado", para o histórico não mudar.
 *  - OS e vendas canceladas não contam em nada, mas continuam registradas com motivo e autor.
 */

const FORMAS = {
    pix: 'Pix',
    dinheiro: 'Dinheiro',
    debito: 'Cartão de débito',
    credito: 'Cartão de crédito',
    a_receber: 'A receber'
};
const FORMAS_PAGAS = ['pix', 'dinheiro', 'debito', 'credito'];
const FORMAS_DESPESA = ['dinheiro', 'pix', 'debito', 'credito'];
const ETAPAS = ['aguardando', 'lavando', 'pronto', 'entregue'];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const OS_PAGA = `cancelada_em IS NULL AND COALESCE(forma_pagamento, '') <> 'a_receber'`;
const OS_ABERTA = `cancelada_em IS NULL AND forma_pagamento = 'a_receber'`;

// Números de um período. ini/fim em ISO UTC (fim exclusivo); dIni/dFim são as datas locais (inclusive)
async function resumoPeriodo(db, { ini, fim, dIni, dFim }) {
    const [feitos, osPagas, vendas, abertos, despesas] = await Promise.all([
        db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(valor), 0) AS total FROM os
                WHERE cancelada_em IS NULL AND data_criacao >= ? AND data_criacao < ?`, [ini, fim]),
        db.all(`SELECT COALESCE(forma_pagamento, 'nao_informado') AS forma, SUM(valor) AS total FROM os
                WHERE ${OS_PAGA} AND COALESCE(pago_em, data_criacao) >= ? AND COALESCE(pago_em, data_criacao) < ?
                GROUP BY 1`, [ini, fim]),
        db.all(`SELECT forma_pagamento AS forma, SUM(total) AS total FROM vendas
                WHERE cancelada_em IS NULL AND data_criacao >= ? AND data_criacao < ? GROUP BY 1`, [ini, fim]),
        db.get(`SELECT COUNT(*) AS n, COALESCE(SUM(valor), 0) AS total FROM os WHERE ${OS_ABERTA}`),
        db.all(`SELECT forma, SUM(valor) AS total FROM despesas
                WHERE cancelada_em IS NULL AND data >= ? AND data <= ? GROUP BY 1`, [dIni, dFim])
    ]);
    const porForma = {};
    for (const l of [...osPagas, ...vendas]) porForma[l.forma] = r2((porForma[l.forma] || 0) + l.total);
    const recebido = r2(Object.values(porForma).reduce((s, v) => s + v, 0));
    const totalDespesas = r2(despesas.reduce((s, d) => s + d.total, 0));
    return {
        total_atendimentos: feitos.n,
        faturamento_total: r2(feitos.total),
        recebido,
        por_forma: porForma,
        vendas_produtos: r2(vendas.reduce((s, v) => s + v.total, 0)),
        a_receber: { quantidade: abertos.n, total: r2(abertos.total) },   // tudo o que está em aberto, de qualquer dia
        despesas: totalDespesas,
        despesas_dinheiro: r2(despesas.find(d => d.forma === 'dinheiro')?.total),
        saldo: r2(recebido - totalDespesas)
    };
}

function registrarRotas(api, u) {
    const { wrap, exige, ErroHttp, so, agoraISO, agoraLocal, dataValida, somarDias, inicioDoDia, fmtPlaca, respostaOS } = u;

    const valorPositivo = (v, msg) => {
        const n = r2(v);
        if (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) || n <= 0) throw new ErroHttp(400, msg);
        return n;
    };
    const lerMotivo = (m) => {
        const t = so(m).slice(0, 200);
        if (t.length < 3) throw new ErroHttp(400, 'Escreva o motivo do cancelamento.');
        return t;
    };
    const lerForma = (f) => {
        if (!FORMAS_PAGAS.includes(f)) throw new ErroHttp(400, 'Escolha Pix, dinheiro, débito ou crédito.');
        return f;
    };
    const lerDia = (d) => {
        const hoje = agoraLocal().data;
        const dia = so(d) || hoje;
        if (!dataValida(dia)) throw new ErroHttp(400, 'Data inválida.');
        if (dia > hoje) throw new ErroHttp(400, 'Este dia ainda não chegou.');
        return dia;
    };
    const periodoDoDia = (dia) => ({ ini: inicioDoDia(dia), fim: inicioDoDia(somarDias(dia, 1)), dIni: dia, dFim: dia });

    const acharOS = async (req) => {
        const os = await req.db.get('SELECT * FROM os WHERE id = ?', [Number(req.params.id)]);
        if (!os) throw new ErroHttp(404, 'Ordem de serviço não encontrada.');
        return os;
    };
    const devolveOS = async (req, res, id) =>
        res.json(respostaOS(req, await req.db.get('SELECT * FROM os WHERE id = ?', [id])));

    /* ---------- OS: receber, cancelar e reativar ---------- */

    api.post('/os/:id/receber', exige('os'), wrap(async (req, res) => {
        const os = await acharOS(req);
        const forma = lerForma(req.body.forma_pagamento);
        // A condição no UPDATE evita receber duas vezes se dois aparelhos clicarem juntos
        const r = await req.db.run(
            `UPDATE os SET forma_pagamento = ?, pago_em = ?, recebido_por = ? WHERE id = ? AND ${OS_ABERTA}`,
            [forma, agoraISO(), req.usuario.nome, os.id]);
        if (!r.changes) throw new ErroHttp(409, os.cancelada_em ? 'Esta OS está cancelada.' : 'Esta OS já está paga.');
        await devolveOS(req, res, os.id);
    }));

    api.post('/os/:id/cancelar', exige('cancelar'), wrap(async (req, res) => {
        const os = await acharOS(req);
        const motivo = lerMotivo(req.body.motivo);
        const r = await req.db.run(
            'UPDATE os SET cancelada_em = ?, cancelada_por = ?, motivo_cancelamento = ? WHERE id = ? AND cancelada_em IS NULL',
            [agoraISO(), req.usuario.nome, motivo, os.id]);
        if (!r.changes) throw new ErroHttp(409, 'Esta OS já estava cancelada.');
        await devolveOS(req, res, os.id);
    }));

    api.post('/os/:id/reativar', exige('cancelar'), wrap(async (req, res) => {
        const os = await acharOS(req);
        await req.db.run('UPDATE os SET cancelada_em = NULL, cancelada_por = NULL, motivo_cancelamento = NULL WHERE id = ?', [os.id]);
        await devolveOS(req, res, os.id);
    }));

    /* ---------- Pátio ---------- */

    api.get('/patio', exige('os'), wrap(async (req, res) => {
        const lista = await req.db.all(
            `SELECT * FROM os WHERE etapa IN ('aguardando', 'lavando', 'pronto') AND cancelada_em IS NULL ORDER BY id`);
        const hoje = inicioDoDia(agoraLocal().data);
        res.json(lista.map(o => ({ ...respostaOS(req, o), de_antes: o.data_criacao < hoje })));
    }));

    api.post('/os/:id/etapa', exige('os'), wrap(async (req, res) => {
        const os = await acharOS(req);
        const etapa = so(req.body.etapa);
        if (!ETAPAS.includes(etapa)) throw new ErroHttp(400, 'Etapa inválida.');
        if (os.cancelada_em) throw new ErroHttp(400, 'Esta OS está cancelada.');
        await req.db.run('UPDATE os SET etapa = ?, etapa_em = ? WHERE id = ?', [etapa, agoraISO(), os.id]);
        await devolveOS(req, res, os.id);
    }));

    // Carros de dias anteriores que ninguém marcou como entregues
    api.post('/patio/limpar', exige('os'), wrap(async (req, res) => {
        const r = await req.db.run(
            `UPDATE os SET etapa = 'entregue', etapa_em = ? WHERE etapa IN ('aguardando', 'lavando', 'pronto') AND data_criacao < ?`,
            [agoraISO(), inicioDoDia(agoraLocal().data)]);
        res.json({ ok: true, quantidade: r.changes });
    }));

    /* ---------- Caixa do dia ---------- */

    api.get('/caixa', exige('relatorios'), wrap(async (req, res) => {
        const dia = lerDia(req.query.data);
        const p = periodoDoDia(dia);
        const [resumo, recebidas, vendas, abertas, despesas, fechamento] = await Promise.all([
            resumoPeriodo(req.db, p),
            req.db.all(`SELECT id, cliente_nome, marca, modelo, placa, servico, valor, forma_pagamento, data_criacao,
                               COALESCE(pago_em, data_criacao) AS quando FROM os
                        WHERE ${OS_PAGA} AND COALESCE(pago_em, data_criacao) >= ? AND COALESCE(pago_em, data_criacao) < ?
                        ORDER BY quando DESC`, [p.ini, p.fim]),
            req.db.all(`SELECT id, itens, total, forma_pagamento, data_criacao AS quando FROM vendas
                        WHERE cancelada_em IS NULL AND data_criacao >= ? AND data_criacao < ? ORDER BY id DESC`, [p.ini, p.fim]),
            req.db.all(`SELECT id, cliente_nome, marca, modelo, placa, valor, data_criacao FROM os
                        WHERE ${OS_ABERTA} ORDER BY id DESC LIMIT 200`),
            req.db.all('SELECT * FROM despesas WHERE data = ? AND cancelada_em IS NULL ORDER BY id DESC', [dia]),
            req.db.get('SELECT * FROM fechamentos WHERE data = ?', [dia])
        ]);
        const comPlaca = (o) => ({ ...o, placa: fmtPlaca(o.placa) });
        let fech = null;
        if (fechamento) {
            const esperadoAgora = r2(fechamento.fundo + (resumo.por_forma.dinheiro || 0) - resumo.despesas_dinheiro);
            // Alguém lançou, cancelou ou recebeu alguma coisa depois de fechar?
            fech = { ...fechamento, mudou: esperadoAgora !== r2(fechamento.esperado) || resumo.saldo !== r2(fechamento.saldo) };
        }
        res.json({
            data: dia, resumo, recebidas: recebidas.map(comPlaca), a_receber: abertas.map(comPlaca), despesas,
            vendas: vendas.map(v => ({ ...v, itens: JSON.parse(v.itens) })), fechamento: fech
        });
    }));

    api.post('/caixa/despesas', exige('caixa'), wrap(async (req, res) => {
        const dia = lerDia(req.body.data);
        const descricao = so(req.body.descricao).slice(0, 120);
        if (descricao.length < 2) throw new ErroHttp(400, 'Escreva o que foi pago.');
        const valor = valorPositivo(req.body.valor, 'Informe o valor da despesa.');
        const forma = so(req.body.forma);
        if (!FORMAS_DESPESA.includes(forma)) throw new ErroHttp(400, 'Escolha como a despesa foi paga.');
        const r = await req.db.run('INSERT INTO despesas (data, descricao, valor, forma, criado_em, criado_por) VALUES (?, ?, ?, ?, ?, ?)',
            [dia, descricao, valor, forma, agoraISO(), req.usuario.nome]);
        res.status(201).json({ id: r.lastId });
    }));

    api.delete('/caixa/despesas/:id', exige('caixa'), wrap(async (req, res) => {
        const r = await req.db.run('UPDATE despesas SET cancelada_em = ?, cancelada_por = ? WHERE id = ? AND cancelada_em IS NULL',
            [agoraISO(), req.usuario.nome, Number(req.params.id)]);
        if (!r.changes) throw new ErroHttp(404, 'Despesa não encontrada.');
        res.json({ ok: true });
    }));

    api.post('/caixa/fechar', exige('caixa'), wrap(async (req, res) => {
        const dia = lerDia(req.body.data);
        const fundo = r2(req.body.fundo);
        const contado = Number(req.body.contado);
        if (fundo < 0) throw new ErroHttp(400, 'O troco inicial não pode ser negativo.');
        if (req.body.contado === '' || req.body.contado == null || !Number.isFinite(contado) || contado < 0) {
            throw new ErroHttp(400, 'Informe quanto dinheiro tem na gaveta.');
        }
        const s = await resumoPeriodo(req.db, periodoDoDia(dia));
        const esperado = r2(fundo + (s.por_forma.dinheiro || 0) - s.despesas_dinheiro);
        await req.db.run(
            `INSERT OR REPLACE INTO fechamentos (data, fundo, esperado, contado, diferenca, recebido, despesas, saldo, observacao, fechado_em, fechado_por)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [dia, fundo, esperado, r2(contado), r2(contado - esperado), s.recebido, s.despesas, s.saldo,
             so(req.body.observacao).slice(0, 300) || null, agoraISO(), req.usuario.nome]);
        res.json(await req.db.get('SELECT * FROM fechamentos WHERE data = ?', [dia]));
    }));

    /* ---------- Produtos e vendas (só para quem ligou nas configurações) ---------- */

    const comProdutos = wrap(async (req, res, next) => {
        const cfg = await req.db.get('SELECT vende_produtos FROM config WHERE id = 1');
        if (!cfg?.vende_produtos) throw new ErroHttp(403, 'A venda de produtos está desligada. Ligue em Dados do lava-jato.');
        next();
    });

    function dadosProduto(b) {
        const nome = so(b.nome).slice(0, 80);
        if (nome.length < 2) throw new ErroHttp(400, 'Informe o nome do produto.');
        const preco = valorPositivo(b.preco, 'Informe o preço do produto.');
        let estoque = null;                         // vazio = não controla estoque
        if (b.estoque !== '' && b.estoque != null) {
            estoque = Number(b.estoque);
            if (!Number.isInteger(estoque) || estoque < 0) throw new ErroHttp(400, 'O estoque precisa ser um número inteiro.');
        }
        return [nome, preco, estoque];
    }

    api.get('/produtos', exige('os'), comProdutos, wrap(async (req, res) => {
        res.json(await req.db.all('SELECT id, nome, preco, estoque FROM produtos WHERE ativo = 1 ORDER BY nome COLLATE NOCASE'));
    }));

    api.post('/produtos', exige('config'), comProdutos, wrap(async (req, res) => {
        const r = await req.db.run('INSERT INTO produtos (nome, preco, estoque, criado_em) VALUES (?, ?, ?, ?)',
            [...dadosProduto(req.body), agoraISO()]);
        res.status(201).json({ id: r.lastId });
    }));

    api.put('/produtos/:id', exige('config'), comProdutos, wrap(async (req, res) => {
        const r = await req.db.run('UPDATE produtos SET nome = ?, preco = ?, estoque = ? WHERE id = ? AND ativo = 1',
            [...dadosProduto(req.body), Number(req.params.id)]);
        if (!r.changes) throw new ErroHttp(404, 'Produto não encontrado.');
        res.json({ ok: true });
    }));

    api.delete('/produtos/:id', exige('config'), comProdutos, wrap(async (req, res) => {
        const r = await req.db.run('UPDATE produtos SET ativo = 0 WHERE id = ? AND ativo = 1', [Number(req.params.id)]);
        if (!r.changes) throw new ErroHttp(404, 'Produto não encontrado.');
        res.json({ ok: true });
    }));

    const devolverEstoque = async (db, itens) => {
        for (const i of itens) await db.run('UPDATE produtos SET estoque = estoque + ? WHERE id = ? AND estoque IS NOT NULL', [i.quantidade, i.id]);
    };

    api.get('/vendas', exige('os'), comProdutos, wrap(async (req, res) => {
        const lista = await req.db.all('SELECT * FROM vendas WHERE data_criacao >= ? ORDER BY id DESC', [inicioDoDia(agoraLocal().data)]);
        res.json(lista.map(v => ({ ...v, itens: JSON.parse(v.itens) })));
    }));

    api.post('/vendas', exige('os'), comProdutos, wrap(async (req, res) => {
        const forma = lerForma(req.body.forma_pagamento);
        const qtds = new Map();
        for (const i of (Array.isArray(req.body.itens) ? req.body.itens : [])) {
            const id = Number(i?.id), q = Number(i?.quantidade);
            if (!Number.isInteger(id) || !Number.isInteger(q) || q < 1 || q > 999) throw new ErroHttp(400, 'Confira as quantidades.');
            qtds.set(id, (qtds.get(id) || 0) + q);
        }
        if (!qtds.size) throw new ErroHttp(400, 'Escolha pelo menos um produto.');

        // Preço sempre do cadastro, nunca do navegador. O estoque baixa com trava para não ficar negativo.
        const itens = [];
        try {
            for (const [id, quantidade] of qtds) {
                const p = await req.db.get('SELECT id, nome, preco FROM produtos WHERE id = ? AND ativo = 1', [id]);
                if (!p) throw new ErroHttp(404, 'Um dos produtos não existe mais. Atualize a página.');
                const r = await req.db.run(
                    'UPDATE produtos SET estoque = CASE WHEN estoque IS NULL THEN NULL ELSE estoque - ? END WHERE id = ? AND (estoque IS NULL OR estoque >= ?)',
                    [quantidade, id, quantidade]);
                if (!r.changes) throw new ErroHttp(409, `Não tem ${quantidade} de "${p.nome}" no estoque.`);
                itens.push({ id, nome: p.nome, preco: p.preco, quantidade });
            }
            const total = r2(itens.reduce((s, i) => s + i.preco * i.quantidade, 0));
            const r = await req.db.run('INSERT INTO vendas (itens, total, forma_pagamento, operador, data_criacao) VALUES (?, ?, ?, ?, ?)',
                [JSON.stringify(itens), total, forma, req.usuario.nome, agoraISO()]);
            res.status(201).json({ id: r.lastId, total });
        } catch (e) {
            await devolverEstoque(req.db, itens);
            throw e;
        }
    }));

    api.post('/vendas/:id/cancelar', exige('cancelar'), comProdutos, wrap(async (req, res) => {
        const motivo = lerMotivo(req.body.motivo);
        const v = await req.db.get('SELECT * FROM vendas WHERE id = ?', [Number(req.params.id)]);
        if (!v) throw new ErroHttp(404, 'Venda não encontrada.');
        const r = await req.db.run(
            'UPDATE vendas SET cancelada_em = ?, cancelada_por = ?, motivo_cancelamento = ? WHERE id = ? AND cancelada_em IS NULL',
            [agoraISO(), req.usuario.nome, motivo, v.id]);
        if (!r.changes) throw new ErroHttp(409, 'Esta venda já estava cancelada.');
        await devolverEstoque(req.db, JSON.parse(v.itens));
        res.json({ ok: true });
    }));
}

module.exports = { FORMAS, FORMAS_PAGAS, resumoPeriodo, registrarRotas };
