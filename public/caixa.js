/* =========================================================
   GestarCar — caixa, pátio e venda de produtos
   Carregado antes do script.js: aqui só há funções. Quem liga
   os eventos é iniciarCaixa(), chamada depois do login.
   ========================================================= */

const FORMAS = { pix: 'Pix', dinheiro: 'Dinheiro', debito: 'Débito', credito: 'Crédito', a_receber: 'A receber', nao_informado: 'Não informado' };
const FORMAS_PAGAS = ['pix', 'dinheiro', 'debito', 'credito'];

let caixaDia = null;          // AAAA-MM-DD mostrado na aba Caixa
let caixaDados = null;
let patioLista = [];
let produtosLista = [];
let carrinho = new Map();     // id do produto -> quantidade
let receberDepois = null;     // o que fazer depois de receber (ex.: entregar o carro)

const chipsForma = (nome, formas) => formas.map(f =>
    `<label class="chip"><input type="radio" name="${nome}" value="${f}"><span>${f === 'a_receber' ? 'Paga na saída' : FORMAS[f]}</span></label>`).join('');
const formaMarcada = (nome) => document.querySelector(`input[name="${nome}"]:checked`)?.value || '';
const numero = (v) => v === '' ? '' : Number(String(v).replace(',', '.'));

function seloPagamento(os) {
    if (os.cancelada_em) return '<span class="selo-pg cancelada">Cancelada</span>';
    if (os.forma_pagamento === 'a_receber') return '<span class="selo-pg aberto">A receber</span>';
    return os.forma_pagamento ? `<span class="selo-pg">${esc(FORMAS[os.forma_pagamento] || '')}</span>` : '';
}

function iniciarCaixa() {
    if ($('osPagamento')) $('osPagamento').innerHTML = chipsForma('osForma', ['a_receber', ...FORMAS_PAGAS]);
    $('receberFormas').innerHTML = chipsForma('receberForma', FORMAS_PAGAS);
    $('vendaFormas').innerHTML = chipsForma('vendaForma', FORMAS_PAGAS);
    aplicarProdutos();

    $('caixaData').addEventListener('change', (e) => { if (e.target.value) { caixaDia = e.target.value; carregarCaixa(); } });
    $('receberForm').addEventListener('submit', confirmarReceber);
    $('cancelarForm').addEventListener('submit', confirmarCancelamento);
    $('despesaForm').addEventListener('submit', salvarDespesa);
    $('fecharCaixaForm').addEventListener('submit', fecharCaixa);
    $('fcFundo').addEventListener('input', mostrarDiferenca);
    $('fcContado').addEventListener('input', mostrarDiferenca);
    $('produtoForm').addEventListener('submit', salvarProduto);

    // O pátio fica aberto na parede do lava-jato: atualiza sozinho
    setInterval(() => { if (!$('view-patio').hidden && !document.hidden) carregarPatio(); }, 20000);
}

// A aba Vendas só aparece para quem ligou a venda de produtos
function aplicarProdutos() {
    $('abaVendas').hidden = !(empresa.vende_produtos && pode('os'));
}

// Depois de qualquer mudança em dinheiro ou etapa, atualiza o que estiver na tela
function atualizarTelas() {
    if (pode('os')) carregarListaOS();
    if (pode('relatorios')) atualizarCaixaHoje();
    if (!$('view-patio').hidden) carregarPatio();
    if (!$('view-caixa').hidden) carregarCaixa();
    if (!$('view-vendas').hidden) carregarVendas();
}

/* ---------- Receber ---------- */

function abrirReceber(id, resumo, valor, depois = null) {
    receberDepois = depois;
    $('receberForm').reset();
    $('rId').value = id;
    $('receberResumo').textContent = resumo;
    $('receberValor').textContent = fmtValor(valor);
    $('btnEntregarSemPagar').hidden = !depois;
    abrirModal('modalReceber');
}

function receberOS(id) {
    const os = [...listaCompleta, ...patioLista, ...(caixaDados?.a_receber || [])].find(o => o.id === id);
    if (os) abrirReceber(id, `OS #${id} · ${os.cliente_nome} · ${os.marca} ${os.modelo}`, os.valor);
}

async function confirmarReceber(e) {
    e.preventDefault();
    const forma = formaMarcada('receberForma');
    if (!forma) return toast('Escolha como o cliente pagou.', 'erro');
    const btn = $('btnReceber');
    btn.disabled = true;
    try {
        await api(`/os/${$('rId').value}/receber`, { method: 'POST', body: { forma_pagamento: forma } });
        toast('Pagamento registrado.');
        fecharModal('modalReceber');
        if (receberDepois) await receberDepois();
        atualizarTelas();
    } catch (err) { toast(err.message, 'erro'); }
    finally { btn.disabled = false; }
}

async function entregarSemPagar() {
    fecharModal('modalReceber');
    if (receberDepois) await receberDepois();
    atualizarTelas();
}

/* ---------- Cancelar OS ou venda ---------- */

function abrirCancelar(tipo, id) {
    $('cancelarForm').reset();
    $('xTipo').value = tipo;
    $('xId').value = id;
    $('tituloCancelar').textContent = tipo === 'os' ? `Cancelar atendimento · OS #${id}` : `Cancelar venda #${id}`;
    $('subCancelar').textContent = tipo === 'os'
        ? 'O valor sai do caixa e dos relatórios. O registro continua na lista, com o motivo e o seu nome.'
        : 'O valor sai do caixa e os produtos voltam para o estoque.';
    fecharModal('modalEditarOS');
    abrirModal('modalCancelar');
}

async function confirmarCancelamento(e) {
    e.preventDefault();
    const tipo = $('xTipo').value;
    try {
        await api(`/${tipo}/${$('xId').value}/cancelar`, { method: 'POST', body: { motivo: $('xMotivo').value } });
        toast(tipo === 'os' ? 'Atendimento cancelado.' : 'Venda cancelada.');
        fecharModal('modalCancelar');
        atualizarTelas();
    } catch (err) { toast(err.message, 'erro'); }
}

async function reativarOS(id) {
    if (!confirm(`Reativar a OS #${id}? O valor volta para o caixa e os relatórios.`)) return;
    try {
        await api(`/os/${id}/reativar`, { method: 'POST' });
        toast(`OS #${id} reativada.`);
        atualizarTelas();
    } catch (err) { toast(err.message, 'erro'); }
}

/* ---------- Pátio ---------- */

const COLUNAS_PATIO = [
    { etapa: 'aguardando', titulo: 'Aguardando', acao: 'Começar a lavar', proxima: 'lavando', vazio: 'Nenhum carro na fila.' },
    { etapa: 'lavando', titulo: 'Lavando', acao: 'Está pronto', proxima: 'pronto', volta: 'aguardando', vazio: 'Nenhum carro lavando.' },
    { etapa: 'pronto', titulo: 'Pronto', acao: 'Entregar', proxima: 'entregue', volta: 'lavando', vazio: 'Nenhum carro para entregar.' }
];

function tempoDesde(iso) {
    const min = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 60000));
    if (min < 60) return `${min} min`;
    if (min < 1440) return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
    const d = Math.floor(min / 1440);
    return `${d} dia${d === 1 ? '' : 's'}`;
}

function msgPronto(os) {
    return `Olá, ${primeiroNome(os.cliente_nome)}! Seu ${`${os.marca} ${os.modelo}`.trim()}${os.placa ? ` (${os.placa})` : ''} está pronto no ${empresa.nome_lavajato}. Pode vir buscar!` +
        (os.forma_pagamento === 'a_receber' ? `\n\nTotal: ${fmtValor(os.valor)}` : '');
}

async function carregarPatio() {
    try { patioLista = await api('/patio'); }
    catch (err) { $('patioResumo').textContent = err.message; return; }
    const antigos = patioLista.filter(o => o.de_antes).length;
    $('patioResumo').textContent = patioLista.length ? `${patioLista.length} carro${patioLista.length === 1 ? '' : 's'} no pátio` : 'Pátio vazio';
    $('patioAntigos').hidden = !antigos;
    $('patioAntigosTexto').textContent = antigos === 1
        ? '1 carro de outro dia ainda está no pátio.' : `${antigos} carros de outros dias ainda estão no pátio.`;

    $('patioColunas').innerHTML = COLUNAS_PATIO.map(c => {
        const carros = patioLista.filter(o => o.etapa === c.etapa);
        return `<section class="patio-coluna et-${c.etapa}" aria-label="${c.titulo}">
            <h3>${c.titulo} <span>${carros.length}</span></h3>
            ${carros.length ? carros.map(os => `
                <article class="patio-carro">
                    <div class="patio-topo">${placaMini(os.placa)}<span class="patio-tempo">há ${tempoDesde(os.etapa_em || os.data_criacao)}</span></div>
                    <strong>${esc(os.marca)} ${esc(os.modelo)}</strong>
                    <small>${esc(os.cliente_nome)} · OS #${os.id}</small>
                    <div class="os-servico">${esc(os.servico)}</div>
                    <div class="patio-pg">${fmtValor(os.valor)} ${seloPagamento(os)}</div>
                    ${c.etapa === 'pronto' && os.whatsapp ? `<a class="btn-recibo btn-wa" target="_blank" rel="noopener"
                        href="https://wa.me/${os.whatsapp}?text=${encodeURIComponent(msgPronto(os))}">Avisar que está pronto</a>` : ''}
                    <div class="patio-acoes">
                        ${c.volta ? `<button class="btn-recibo" onclick="moverCarro(${os.id}, '${c.volta}')" aria-label="Voltar etapa da OS #${os.id}">Voltar</button>` : ''}
                        <button class="btn-recibo destaque" onclick="moverCarro(${os.id}, '${c.proxima}')">${c.acao}</button>
                    </div>
                </article>`).join('') : `<p class="patio-vazio">${c.vazio}</p>`}
        </section>`;
    }).join('');
}

async function moverCarro(id, etapa) {
    const os = patioLista.find(o => o.id === id);
    const mover = async () => {
        try {
            await api(`/os/${id}/etapa`, { method: 'POST', body: { etapa } });
            if (etapa === 'entregue') toast('Carro entregue.');
        } catch (err) { toast(err.message, 'erro'); }
        await carregarPatio();
    };
    // Na entrega de um carro que ainda não foi pago, pergunta como o cliente pagou
    if (etapa === 'entregue' && os?.forma_pagamento === 'a_receber') {
        return abrirReceber(id, `OS #${id} · ${os.cliente_nome} · ${os.marca} ${os.modelo}`, os.valor, mover);
    }
    await mover();
}

async function limparPatio() {
    if (!confirm('Marcar como entregues os carros de dias anteriores? Os que não foram pagos continuam em "A receber".')) return;
    try {
        const r = await api('/patio/limpar', { method: 'POST' });
        toast(`${r.quantidade} carro${r.quantidade === 1 ? ' marcado como entregue' : 's marcados como entregues'}.`);
        carregarPatio();
    } catch (err) { toast(err.message, 'erro'); }
}

/* ---------- Caixa ---------- */

function mudarDiaCaixa(n) {
    const novo = somarDiasISO(caixaDia || hojeISO(), n);
    if (novo > hojeISO()) return;
    caixaDia = novo;
    carregarCaixa();
}
function irHojeCaixa() { caixaDia = hojeISO(); carregarCaixa(); }

const horaDe = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const itensVenda = (itens) => itens.map(i => `${i.quantidade}x ${i.nome}`).join(', ');

async function carregarCaixa() {
    if (!caixaDia) caixaDia = hojeISO();
    $('caixaData').value = caixaDia;
    $('caixaData').max = hojeISO();
    let d;
    try { d = await api('/caixa?data=' + caixaDia); }
    catch (err) { toast(err.message, 'erro'); return; }
    caixaDados = d;
    const r = d.resumo, f = d.fechamento;
    $('caixaResumo').textContent = `${r.total_atendimentos} atendimento${r.total_atendimentos === 1 ? '' : 's'} no dia`;

    const entradas = [
        ...d.recebidas.map(o => ({ quando: o.quando, titulo: o.cliente_nome, sub: `OS #${o.id} · ${o.marca} ${o.modelo}${o.placa ? ' · ' + o.placa : ''}`, valor: o.valor, forma: o.forma_pagamento || 'nao_informado' })),
        ...d.vendas.map(v => ({ quando: v.quando, titulo: 'Venda de produtos', sub: itensVenda(v.itens), valor: v.total, forma: v.forma_pagamento }))
    ].sort((a, b) => b.quando.localeCompare(a.quando));
    const formas = Object.keys(FORMAS).filter(k => r.por_forma[k]);

    $('caixaConteudo').innerHTML = `
        <div class="caixa-cartoes">
            <div class="entra"><span>Recebido</span><strong>${fmtValor(r.recebido)}</strong></div>
            <div class="sai"><span>Despesas</span><strong>${fmtValor(r.despesas)}</strong></div>
            <div><span>Saldo do dia</span><strong>${fmtValor(r.saldo)}</strong></div>
        </div>
        ${formas.length ? `<ul class="caixa-formas">${formas.map(k => `<li><span>${FORMAS[k]}</span><strong>${fmtValor(r.por_forma[k])}</strong></li>`).join('')}</ul>` : ''}

        <div class="caixa-fechamento ${f && !f.mudou ? 'ok' : ''}">
            ${f ? `<div><strong>${f.mudou ? 'O caixa mudou depois de fechado' : 'Caixa fechado'}</strong>
                    <p>Por ${esc(f.fechado_por || '—')} em ${fmtData(f.fechado_em)}. Na gaveta: ${fmtValor(f.contado)}. ${textoDiferenca(f.diferenca)}</p>
                    ${f.observacao ? `<p>${esc(f.observacao)}</p>` : ''}</div>`
                : '<div><strong>Caixa aberto</strong><p>No fim do dia, conte o dinheiro da gaveta e feche o caixa.</p></div>'}
            ${pode('caixa') ? `<button class="btn-acao" onclick="abrirFecharCaixa()">${f ? 'Fechar de novo' : 'Fechar o caixa'}</button>` : ''}
        </div>

        <div class="caixa-duas">
            <section>
                <h3>Entradas</h3>
                ${entradas.length ? `<ul class="caixa-lista">${entradas.map(e => `
                    <li><time>${horaDe(e.quando)}</time><div><strong>${esc(e.titulo)}</strong><small>${esc(e.sub)}</small></div>
                    <div class="num"><strong>${fmtValor(e.valor)}</strong><small>${FORMAS[e.forma] || ''}</small></div></li>`).join('')}</ul>`
                : '<p class="patio-vazio">Nada recebido neste dia.</p>'}
            </section>
            <section>
                <div class="linha-titulo"><h3>Despesas</h3>${pode('caixa') ? '<button class="btn-linha pequeno" onclick="abrirDespesa()">Lançar despesa</button>' : ''}</div>
                ${d.despesas.length ? `<ul class="caixa-lista">${d.despesas.map(x => `
                    <li><time>${horaDe(x.criado_em)}</time><div><strong>${esc(x.descricao)}</strong><small>${esc(x.criado_por || '')}</small></div>
                    <div class="num"><strong>${fmtValor(x.valor)}</strong><small>${FORMAS[x.forma] || ''}</small></div>
                    ${pode('caixa') ? `<button class="btn-remover" onclick="excluirDespesa(${x.id})" aria-label="Excluir despesa ${esc(x.descricao)}">&times;</button>` : ''}</li>`).join('')}</ul>`
                : '<p class="patio-vazio">Nenhuma despesa neste dia.</p>'}

                <h3 class="caixa-h3">A receber <small>de todos os dias: ${fmtValor(r.a_receber.total)}</small></h3>
                ${d.a_receber.length ? `<ul class="caixa-lista">${d.a_receber.map(o => `
                    <li><time>${new Date(o.data_criacao).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}</time>
                    <div><strong>${esc(o.cliente_nome)}</strong><small>OS #${o.id} · ${esc(o.marca)} ${esc(o.modelo)}</small></div>
                    <div class="num"><strong>${fmtValor(o.valor)}</strong></div>
                    ${pode('os') ? `<button class="btn-recibo destaque" onclick="receberOS(${o.id})">Receber</button>` : ''}</li>`).join('')}</ul>`
                : '<p class="patio-vazio">Ninguém devendo.</p>'}
            </section>
        </div>`;
}

function textoDiferenca(n) {
    if (Math.abs(n) < 0.005) return 'Bateu certinho.';
    return n > 0 ? `Sobrou ${fmtValor(n)}.` : `Faltou ${fmtValor(-n)}.`;
}

function abrirDespesa() {
    $('despesaForm').reset();
    abrirModal('modalDespesa');
}

async function salvarDespesa(e) {
    e.preventDefault();
    try {
        await api('/caixa/despesas', {
            method: 'POST',
            body: { data: caixaDia, descricao: $('dDescricao').value, valor: numero($('dValor').value), forma: $('dForma').value }
        });
        toast('Despesa lançada.');
        fecharModal('modalDespesa');
        atualizarTelas();
    } catch (err) { toast(err.message, 'erro'); }
}

async function excluirDespesa(id) {
    if (!confirm('Excluir esta despesa do caixa?')) return;
    try { await api('/caixa/despesas/' + id, { method: 'DELETE' }); atualizarTelas(); }
    catch (err) { toast(err.message, 'erro'); }
}

function abrirFecharCaixa() {
    const f = caixaDados.fechamento;
    $('fecharCaixaForm').reset();
    $('fcFundo').value = f ? f.fundo : '';
    $('fcObs').value = f?.observacao || '';
    $('tituloFecharCaixa').textContent = `Fechar o caixa de ${caixaDia.split('-').reverse().join('/')}`;
    mostrarDiferenca();
    abrirModal('modalFecharCaixa');
}

function mostrarDiferenca() {
    const r = caixaDados.resumo;
    const fundo = Number($('fcFundo').value) || 0, din = r.por_forma.dinheiro || 0;
    const esperado = fundo + din - r.despesas_dinheiro;
    $('fcConta').innerHTML = `
        <li><span>Troco inicial</span><b>${fmtValor(fundo)}</b></li>
        <li><span>Recebido em dinheiro</span><b>+ ${fmtValor(din)}</b></li>
        <li><span>Despesas em dinheiro</span><b>− ${fmtValor(r.despesas_dinheiro)}</b></li>
        <li class="total"><span>Deve ter na gaveta</span><b>${fmtValor(esperado)}</b></li>`;
    const c = $('fcContado').value;
    const dif = Math.round((Number(c) - esperado) * 100) / 100;
    $('fcDiferenca').textContent = c === '' ? '' : textoDiferenca(dif);
    $('fcDiferenca').classList.toggle('falta', c !== '' && dif < 0);
}

async function fecharCaixa(e) {
    e.preventDefault();
    try {
        await api('/caixa/fechar', {
            method: 'POST',
            body: { data: caixaDia, fundo: numero($('fcFundo').value) || 0, contado: numero($('fcContado').value), observacao: $('fcObs').value }
        });
        toast('Caixa fechado.');
        fecharModal('modalFecharCaixa');
        carregarCaixa();
    } catch (err) { toast(err.message, 'erro'); }
}

/* ---------- Venda de produtos ---------- */

async function carregarVendas() {
    let vendas;
    try { [produtosLista, vendas] = await Promise.all([api('/produtos'), api('/vendas')]); }
    catch (err) { toast(err.message, 'erro'); return; }
    for (const id of [...carrinho.keys()]) if (!produtosLista.some(p => p.id === id)) carrinho.delete(id);
    renderProdutos();

    const validas = vendas.filter(v => !v.cancelada_em);
    $('vendasResumo').textContent = validas.length
        ? `${validas.length} venda${validas.length === 1 ? '' : 's'} hoje, ${fmtValor(validas.reduce((s, v) => s + v.total, 0))}` : 'Nenhuma venda hoje';
    $('listaVendas').innerHTML = vendas.map(v => `
        <li class="${v.cancelada_em ? 'cancelada' : ''}"><time>${horaDe(v.data_criacao)}</time>
            <div><strong>${esc(itensVenda(v.itens))}</strong><small>${v.cancelada_em ? `Cancelada por ${esc(v.cancelada_por)}: ${esc(v.motivo_cancelamento)}` : esc(v.operador || '')}</small></div>
            <div class="num"><strong>${fmtValor(v.total)}</strong><small>${FORMAS[v.forma_pagamento] || ''}</small></div>
            ${!v.cancelada_em && pode('cancelar') ? `<button class="btn-recibo" onclick="abrirCancelar('vendas', ${v.id})">Cancelar</button>` : ''}</li>`).join('')
        || '<li class="vazio"><strong>Nenhuma venda hoje</strong>As vendas aparecem aqui e entram no caixa do dia.</li>';
}

function renderProdutos() {
    $('listaProdutos').innerHTML = produtosLista.map(p => {
        const q = carrinho.get(p.id) || 0, acabou = p.estoque !== null && q >= p.estoque;
        return `<li class="${q ? 'escolhido' : ''}">
            <div><strong>${esc(p.nome)}</strong>
                <small>${fmtValor(p.preco)}${p.estoque === null ? '' : p.estoque === 0 ? ' · sem estoque' : ` · ${p.estoque} em estoque`}</small></div>
            ${pode('config') ? `<button class="link-acao" onclick="abrirProduto(${p.id})">Editar</button>` : ''}
            <div class="qtd">
                <button onclick="mudarQtd(${p.id}, -1)" ${q ? '' : 'disabled'} aria-label="Tirar um ${esc(p.nome)}">−</button>
                <output>${q}</output>
                <button onclick="mudarQtd(${p.id}, 1)" ${acabou ? 'disabled' : ''} aria-label="Colocar um ${esc(p.nome)}">+</button>
            </div></li>`;
    }).join('') || `<li class="vazio"><strong>Nenhum produto cadastrado</strong>${pode('config') ? 'Use "Novo produto" para cadastrar água, cerveja, tapete…' : 'Peça ao administrador para cadastrar.'}</li>`;
    const total = produtosLista.reduce((s, p) => s + p.preco * (carrinho.get(p.id) || 0), 0);
    $('vendaTotal').textContent = fmtValor(total);
    $('vendaRodape').hidden = !carrinho.size;
}

function mudarQtd(id, n) {
    const q = (carrinho.get(id) || 0) + n;
    if (q > 0) carrinho.set(id, q); else carrinho.delete(id);
    renderProdutos();
}

async function concluirVenda() {
    const forma = formaMarcada('vendaForma');
    if (!forma) return toast('Escolha como o cliente pagou.', 'erro');
    const btn = $('btnVender');
    btn.disabled = true;
    try {
        const v = await api('/vendas', {
            method: 'POST',
            body: { forma_pagamento: forma, itens: [...carrinho].map(([id, quantidade]) => ({ id, quantidade })) }
        });
        toast(`Venda de ${fmtValor(v.total)} registrada.`);
        carrinho.clear();
        document.querySelectorAll('input[name="vendaForma"]').forEach(i => { i.checked = false; });
        atualizarTelas();
    } catch (err) { toast(err.message, 'erro'); carregarVendas(); }
    finally { btn.disabled = false; }
}

function abrirProduto(id) {
    const p = id ? produtosLista.find(x => x.id === id) : null;
    $('produtoForm').reset();
    $('pId').value = p?.id || '';
    $('tituloProduto').textContent = p ? 'Editar produto' : 'Novo produto';
    $('pNome').value = p?.nome || '';
    $('pPreco').value = p ? p.preco.toFixed(2) : '';
    $('pEstoque').value = p?.estoque ?? '';
    $('btnExcluirProduto').hidden = !p;
    abrirModal('modalProduto');
}

async function salvarProduto(e) {
    e.preventDefault();
    const id = $('pId').value;
    try {
        await api('/produtos' + (id ? '/' + id : ''), {
            method: id ? 'PUT' : 'POST',
            body: { nome: $('pNome').value, preco: numero($('pPreco').value), estoque: $('pEstoque').value }
        });
        toast('Produto salvo.');
        fecharModal('modalProduto');
        carregarVendas();
    } catch (err) { toast(err.message, 'erro'); }
}

async function excluirProduto() {
    if (!confirm(`Excluir ${$('pNome').value}? As vendas antigas continuam no caixa.`)) return;
    try {
        await api('/produtos/' + $('pId').value, { method: 'DELETE' });
        fecharModal('modalProduto');
        carregarVendas();
    } catch (err) { toast(err.message, 'erro'); }
}
