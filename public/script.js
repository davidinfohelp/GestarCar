/* =========================================================
   GestarCar — painel
   ========================================================= */

const TOKEN_KEY = 'gestarcar_token';
const token = localStorage.getItem(TOKEN_KEY);
if (!token) window.location.replace('login.html');

let eu = null;                 // usuário logado
let empresa = { nome_lavajato: 'Lava-jato' };
let permsDisponiveis = {};
let listaCompleta = [];
let ultimoIdCriado = null;
let logoNova = undefined;      // undefined = não mexeu na logo
let assin = null;              // situação da assinatura

/* ---------- Utilidades ---------- */

const $ = (id) => document.getElementById(id);
const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtValor = (v) => moeda.format(Number(v) || 0);
const pode = (p) => eu && eu.permissoes.includes(p);

function esc(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

const fmtData = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const fmtDia = (iso) => new Date(iso).toLocaleDateString('pt-BR');

function fmtHoraCurta(iso) {
    const d = new Date(iso);
    if (d.toDateString() === new Date().toDateString()) {
        return 'hoje, ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function placaMini(placa) {
    const p = (placa || '').trim();
    const classe = !p ? 'vazia' : (p.length > 7 ? 'longa' : '');
    return `<span class="placa-mini ${classe}"><span>${p ? esc(p) : 'SEM PLACA'}</span></span>`;
}

function toast(msg, tipo = 'ok') {
    const el = document.createElement('div');
    el.className = 'toast' + (tipo === 'erro' ? ' erro' : '');
    el.textContent = msg;
    $('toastArea').appendChild(el);
    setTimeout(() => el.remove(), 4000);
}

function mascaraFone(input) {
    if (!input) return;
    input.addEventListener('input', () => {
        const d = input.value.replace(/\D/g, '').slice(0, 11);
        if (d.length > 10) input.value = `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
        else if (d.length > 6) input.value = `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
        else if (d.length > 2) input.value = `(${d.slice(0, 2)}) ${d.slice(2)}`;
        else input.value = d;
    });
}

// Chamada à API com o token do usuário
async function api(rota, opcoes = {}) {
    const res = await fetch('/api' + rota, {
        method: opcoes.method || 'GET',
        headers: {
            'Authorization': 'Bearer ' + token,
            ...(opcoes.body ? { 'Content-Type': 'application/json' } : {})
        },
        body: opcoes.body ? JSON.stringify(opcoes.body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch { /* sem corpo */ }
    if (res.status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        window.location.replace('login.html');
        throw new Error('Sessão encerrada');
    }
    if (res.status === 402) {
        mostrarBloqueio();
        throw new Error(data?.error || 'Assinatura vencida.');
    }
    if (!res.ok) throw new Error(data?.error || 'Algo deu errado. Tente de novo.');
    return data;
}

/* ---------- Início ---------- */

async function iniciar() {
    try {
        const me = await api('/me');
        eu = me.usuario;
        empresa = me.empresa;
        permsDisponiveis = me.permissoes_disponiveis;
        assin = me.assinatura;
    } catch (e) {
        if (e.message !== 'Sessão encerrada') toast(e.message, 'erro');
        return;
    }

    $('userInfo').textContent = eu.nome;
    $('userPerfil').textContent = eu.perfil === 'admin' ? 'Administrador' : 'Funcionário';
    aplicarEmpresa();
    aplicarPermissoes();
    iniciarCaixa();
    aplicarAssinatura();
    atualizarFaixaRecuperacao();
    // Entrou com o código de acesso e não tem e-mail: pede o e-mail na hora
    if (sessionStorage.getItem('gestarcar_pedir_email')) {
        sessionStorage.removeItem('gestarcar_pedir_email');
        if (!eu.email) abrirModalEmail(true);
    }
    if (assin && !assin.liberada) return mostrarBloqueio();

    if (pode('relatorios')) { $('adminPanel').style.display = 'block'; atualizarCaixaHoje(); }
    if (pode('os')) {
        carregarListaOS();
        carregarChecklist();
        atualizarPendentes();
        setInterval(atualizarPendentes, 60000);
    }
    else mostrarView(pode('clientes') ? 'clientes' : pode('usuarios') ? 'usuarios' : 'atendimentos');
}

const ICONE_PADRAO = $('marcaLogo').innerHTML;

function aplicarEmpresa() {
    $('tituloTopo').textContent = empresa.nome_lavajato;
    document.title = `${empresa.nome_lavajato} · GestarCar`;
    $('marcaLogo').innerHTML = empresa.logo_url ? `<img src="${esc(empresa.logo_url)}" alt="">` : ICONE_PADRAO;
}

function aplicarPermissoes() {
    document.querySelectorAll('[data-perm]').forEach(el => {
        el.hidden = !el.dataset.perm.split(',').some(pode);
    });
    if (!pode('os')) {
        $('view-atendimentos').innerHTML = `<section class="painel sem-acesso"><h2>Sem acesso aos atendimentos</h2>
            <p>Seu usuário não pode registrar atendimentos. Fale com o administrador do lava-jato se precisar.</p></section>`;
    }
}

function logout() {
    api('/logout', { method: 'POST' }).catch(() => {}).finally(() => {
        localStorage.removeItem(TOKEN_KEY);
        window.location.replace('login.html');
    });
}

/* ---------- Abas ---------- */

function mostrarView(nome) {
    document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== 'view-' + nome; });
    document.querySelectorAll('.aba').forEach(a => {
        a.classList.toggle('ativa', a.dataset.view === nome);
        if (a.dataset.view === nome) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    if (nome === 'clientes') carregarClientes();
    if (nome === 'usuarios') carregarUsuarios();
    if (nome === 'agenda') carregarAgenda();
    if (nome === 'patio') carregarPatio();
    if (nome === 'caixa') carregarCaixa();
    if (nome === 'vendas') carregarVendas();
}

$('abas').addEventListener('click', (e) => {
    const aba = e.target.closest('.aba');
    if (aba) mostrarView(aba.dataset.view);
});

// Menu do usuário
$('usuarioBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('menuUsuario');
    menu.hidden = !menu.hidden;
    $('usuarioBtn').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', () => {
    $('menuUsuario').hidden = true;
    $('usuarioBtn').setAttribute('aria-expanded', 'false');
});

/* ---------- Caixa do dia ---------- */

async function atualizarCaixaHoje() {
    try {
        const data = await api('/relatorio/diario');
        $('hojeQtd').textContent = data.resumo.total_atendimentos || 0;
        $('hojeValor').textContent = fmtValor(data.resumo.recebido);
        $('hojeAberto').textContent = fmtValor(data.resumo.a_receber.total);
        $('hojeAbertoBox').hidden = !data.resumo.a_receber.quantidade;
    } catch { /* silencioso */ }
}

/* =========================================================
   Nova entrada (OS)
   ========================================================= */

const inputPlaca = $('placa');
let timerPlaca = null;

if (inputPlaca) {
    inputPlaca.addEventListener('input', () => {
        let v = inputPlaca.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
        if (/^[A-Z]{3}\d{4}$/.test(v)) v = v.slice(0, 3) + '-' + v.slice(3);
        inputPlaca.value = v;
        $('placaDica').textContent = '';
        clearTimeout(timerPlaca);
        if (v.replace('-', '').length === 7) timerPlaca = setTimeout(() => buscarPlaca(v), 250);
    });
    mascaraFone($('cliente_fone'));
}

// Preenche carro e cliente quando a placa já é conhecida
async function buscarPlaca(placa) {
    try {
        const v = await api('/veiculos/placa/' + encodeURIComponent(placa));
        if (!v.encontrado) throw new Error('nova');
        if (!$('marca').value) $('marca').value = v.marca || '';
        if (!$('modelo').value) $('modelo').value = v.modelo || '';
        if (!$('cliente_id').value) escolherCliente({ id: v.cliente_id, nome: v.cliente_nome, telefone: v.cliente_fone });
        $('placaDica').textContent = `Carro conhecido: ${[v.marca, v.modelo].filter(Boolean).join(' ')} de ${v.cliente_nome}.`;
    } catch {
        $('placaDica').textContent = 'Placa nova. O carro é cadastrado junto com a OS.';
    }
}

function escolherCliente(c) {
    $('cliente_id').value = c.id;
    $('cliente_nome').value = c.nome;
    if (c.telefone) $('cliente_fone').value = c.telefone;
    $('seloCliente').hidden = false;
    fecharSugestoes();
}

function limparCliente() {
    $('cliente_id').value = '';
    $('seloCliente').hidden = true;
    $('cliente_nome').value = '';
    $('cliente_fone').value = '';
    $('cliente_nome').focus();
}

/* Sugestões de clientes enquanto digita o nome */
let timerSug = null;
let sugestoesAtuais = [];
let sugIndex = -1;

function fecharSugestoes() {
    if (!$('sugestoes')) return;
    $('sugestoes').hidden = true;
    $('cliente_nome').setAttribute('aria-expanded', 'false');
    $('cliente_nome').removeAttribute('aria-activedescendant');
    sugIndex = -1;
}

if ($('cliente_nome')) {
    $('cliente_nome').addEventListener('input', () => {
        if ($('cliente_id').value) { $('cliente_id').value = ''; $('seloCliente').hidden = true; }
        const q = $('cliente_nome').value.trim();
        clearTimeout(timerSug);
        if (q.length < 2) return fecharSugestoes();
        timerSug = setTimeout(async () => {
            try {
                sugestoesAtuais = (await api('/clientes?limite=6&q=' + encodeURIComponent(q))).slice(0, 6);
            } catch { sugestoesAtuais = []; }
            const ul = $('sugestoes');
            if (!sugestoesAtuais.length) return fecharSugestoes();
            ul.innerHTML = sugestoesAtuais.map((c, i) => `
                <li role="option" id="sug-${i}" data-i="${i}">
                    <strong>${esc(c.nome)}</strong>
                    <small>${esc(c.telefone || 'sem telefone')}${c.veiculos.length ? ' · ' + c.veiculos.map(v => esc(v.placa || v.modelo)).join(', ') : ''}</small>
                </li>`).join('');
            ul.hidden = false;
            $('cliente_nome').setAttribute('aria-expanded', 'true');
        }, 200);
    });

    $('cliente_nome').addEventListener('keydown', (e) => {
        const ul = $('sugestoes');
        if (ul.hidden) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            sugIndex = (sugIndex + (e.key === 'ArrowDown' ? 1 : -1) + sugestoesAtuais.length) % sugestoesAtuais.length;
            ul.querySelectorAll('li').forEach((li, i) => li.classList.toggle('ativa', i === sugIndex));
            $('cliente_nome').setAttribute('aria-activedescendant', 'sug-' + sugIndex);
        } else if (e.key === 'Enter' && sugIndex >= 0) {
            e.preventDefault();
            usarSugestao(sugestoesAtuais[sugIndex]);
        } else if (e.key === 'Escape') fecharSugestoes();
    });

    $('sugestoes').addEventListener('mousedown', (e) => {
        const li = e.target.closest('li');
        if (li) { e.preventDefault(); usarSugestao(sugestoesAtuais[li.dataset.i]); }
    });
    $('cliente_nome').addEventListener('blur', () => setTimeout(fecharSugestoes, 150));
}

function usarSugestao(c) {
    escolherCliente(c);
    // cliente com um carro só e placa vazia: preenche o carro também
    if (c.veiculos?.length === 1 && !$('placa').value) {
        const v = c.veiculos[0];
        $('placa').value = v.placa || '';
        $('marca').value = v.marca || '';
        $('modelo').value = v.modelo || '';
    }
}

const osForm = $('osForm');
if (osForm) {
    osForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const servicos = Array.from(document.querySelectorAll('input[name="servicoCheckbox"]:checked')).map(cb => cb.value);
        const extra = $('servicoPersonalizado').value.trim();
        if (extra) servicos.push(extra);
        if (servicos.length === 0) return toast('Escolha pelo menos um serviço ou escreva em "Outro serviço".', 'erro');
        const forma = formaMarcada('osForma');
        if (!forma) return toast('Escolha o pagamento. Se o cliente paga quando buscar o carro, marque "Paga na saída".', 'erro');

        const btn = $('btnGerar');
        btn.disabled = true;
        btn.textContent = 'Gerando…';
        try {
            const os = await api('/os', {
                method: 'POST',
                body: {
                    cliente_id: $('cliente_id').value || null,
                    cliente_nome: $('cliente_nome').value.trim(),
                    cliente_fone: $('cliente_fone').value.trim(),
                    marca: $('marca').value.trim(),
                    modelo: $('modelo').value.trim(),
                    placa: $('placa').value,
                    servico: servicos.join(' + '),
                    valor: parseFloat($('valor').value),
                    forma_pagamento: forma,
                    checklist: checklistMarcado('chkEntrada'),
                    avarias: carroEntrada.valor(),
                    observacao_entrada: $('obsEntrada').value.trim(),
                    agendamento_id: $('agendamento_id').value || null
                }
            });
            toast(`Ordem de serviço #${os.id} gerada.`);

            // Fotos de antes: enviadas depois que a OS existe
            const fotos = fotosAntesPendentes;
            fotosAntesPendentes = [];
            renderFotosPendentes();
            if (fotos.length) {
                btn.textContent = 'Enviando fotos…';
                for (const imagem of fotos) {
                    try { await api(`/os/${os.id}/fotos`, { method: 'POST', body: { tipo: 'antes', imagem } }); }
                    catch (err) { toast('Uma foto não foi enviada: ' + err.message, 'erro'); }
                }
            }

            osForm.reset();
            renderChecklist('checklistEntrada', 'chkEntrada', []);
            carroEntrada.definir([]);
            desligarAgendamento();
            $('cliente_id').value = '';
            $('seloCliente').hidden = true;
            $('placaDica').textContent = '';
            ultimoIdCriado = os.id;
            carregarListaOS();
            if (pode('relatorios')) atualizarCaixaHoje();
            mostrarRecibo(fotos.length ? await api('/os/' + os.id) : os);
        } catch (err) {
            toast(err.message, 'erro');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Gerar ordem de serviço';
        }
    });
}

/* ---------- Lista de atendimentos ---------- */

async function carregarListaOS() {
    try {
        listaCompleta = await api('/os');
        renderLista();
    } catch (err) {
        $('contagemOS').textContent = err.message;
    }
}

function renderLista() {
    const ul = $('listaOS');
    if (!ul) return;
    const termo = ($('buscaOS').value || '').trim().toLowerCase();
    const termoPlaca = termo.replace(/[^a-z0-9]/g, '');

    const base = termo && buscaServidor.termo === termo
        ? [...new Map([...listaCompleta, ...buscaServidor.lista].map(o => [o.id, o])).values()].sort((a, b) => b.id - a.id)
        : listaCompleta;
    const lista = !termo ? listaCompleta : base.filter(os => {
        const alvo = `${os.cliente_nome} ${os.marca} ${os.modelo} ${os.servico} #${os.id}`.toLowerCase();
        const placa = (os.placa || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return alvo.includes(termo) || (termoPlaca && placa.includes(termoPlaca));
    });

    const total = listaCompleta.length;
    $('contagemOS').textContent = termo
        ? `${lista.length} encontrado${lista.length === 1 ? '' : 's'}`
        : total >= 300 ? 'Últimos 300 atendimentos. A busca procura em todos.' : `${total} atendimento${total === 1 ? '' : 's'} registrado${total === 1 ? '' : 's'}`;

    if (lista.length === 0) {
        ul.innerHTML = termo
            ? `<li class="vazio"><strong>Nada encontrado para "${esc(termo)}"</strong>Tente pela placa, nome do cliente ou modelo.</li>`
            : `<li class="vazio"><strong>Nenhum carro registrado ainda</strong>Preencha a nova entrada ao lado para gerar a primeira ordem de serviço.</li>`;
        return;
    }

    ul.innerHTML = lista.map(os => `
        <li class="os-item ${os.id === ultimoIdCriado ? 'novo' : ''} ${os.cancelada_em ? 'cancelada' : ''}">
            ${placaMini(os.placa)}
            <div class="os-info">
                <strong>${esc(os.cliente_nome)}</strong>
                <small>${esc(os.marca)} ${esc(os.modelo)} · OS #${os.id}</small>
                <div class="os-servico">${esc(os.servico)}</div>
                ${os.cancelada_em ? `<small class="os-motivo">Cancelada por ${esc(os.cancelada_por)}: ${esc(os.motivo_cancelamento)}</small>` : ''}
            </div>
            <div class="os-valor">
                <strong>${fmtValor(os.valor)}</strong>
                ${seloPagamento(os)}
                <span>${fmtHoraCurta(os.data_criacao)}</span>
            </div>
            <div class="os-acoes">
            ${os.forma_pagamento === 'a_receber' && !os.cancelada_em ? `<button class="btn-recibo destaque" onclick="receberOS(${Number(os.id)})">Receber</button>` : ''}
            <button class="btn-recibo" onclick="abrirRecibo(${Number(os.id)})">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/></svg>
                Recibo
            </button>
            <button class="btn-recibo" onclick="abrirFotos(${Number(os.id)})" aria-label="Fotos da OS #${Number(os.id)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>
                Fotos${os.n_fotos ? ` (${Number(os.n_fotos)})` : ''}
            </button>
            ${os.cancelada_em ? (pode('cancelar') ? `<button class="btn-recibo" onclick="reativarOS(${Number(os.id)})">Reativar</button>` : '') : `
            <button class="btn-recibo btn-editar-os" onclick="abrirEditarOS(${Number(os.id)})" aria-label="Editar OS #${Number(os.id)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
                Editar
            </button>`}
            </div>
        </li>
    `).join('');
}

// Mostra na hora o que já está na tela e completa com a busca em todo o histórico
let buscaServidor = { termo: '', lista: [] };
let timerBuscaOS = null;
if ($('buscaOS')) $('buscaOS').addEventListener('input', () => {
    renderLista();
    clearTimeout(timerBuscaOS);
    const termo = $('buscaOS').value.trim().toLowerCase();
    if (termo.length < 2 || listaCompleta.length < 300) return;
    timerBuscaOS = setTimeout(async () => {
        try {
            const lista = await api('/os?q=' + encodeURIComponent(termo));
            if ($('buscaOS').value.trim().toLowerCase() !== termo) return;
            buscaServidor = { termo, lista };
            renderLista();
        } catch { /* fica com o que já está na tela */ }
    }, 300);
});

/* =========================================================
   Recibo + WhatsApp
   ========================================================= */

async function abrirRecibo(id) {
    try { mostrarRecibo(await api('/os/' + id)); }
    catch (err) { toast(err.message, 'erro'); }
}

function mensagemWhatsApp(os) {
    const primeiro = (os.cliente_nome || '').trim().split(/\s+/)[0] || '';
    const carro = `${os.marca} ${os.modelo}`.trim() + (os.placa ? ` (${os.placa})` : '');
    const extras = [
        os.checklist?.length || os.avarias?.length || os.observacao_entrada ? 'a vistoria de entrada' : null,
        os.fotos?.length ? 'as fotos de antes e depois' : null
    ].filter(Boolean);
    return `Olá, ${primeiro}! Aqui está o recibo do seu ${carro} no ${empresa.nome_lavajato}.\n\n` +
        `Serviço: ${os.servico}\nTotal: ${fmtValor(os.valor)}${os.forma_pagamento === 'a_receber' ? ' (a pagar)' : ''}\n\n` +
        `Recibo em PDF${extras.length ? ` (com ${extras.join(' e ')})` : ''}: ${os.recibo_url}\n\nObrigado pela preferência!`;
}

function mostrarRecibo(os) {
    $('reciboConteudo').innerHTML = `
        <div class="recibo-timbrado">
            <div class="recibo-header">
                ${empresa.logo_url ? `<img src="${esc(empresa.logo_url)}" alt="Logo"><br>` : ''}
                <h2>${esc(empresa.nome_lavajato)}</h2>
                ${empresa.telefone ? `<p>${esc(empresa.telefone)}</p>` : ''}
                <p>Recibo de serviço · OS #${os.id}</p>
            </div>
            <div class="recibo-placa">${placaMini(os.placa)}</div>
            <div class="recibo-body">
                <div class="info-group"><span>Data</span><span>${fmtData(os.data_criacao)}</span></div>
                <div class="info-group"><span>Cliente</span><span>${esc(os.cliente_nome)}</span></div>
                ${os.cliente_fone ? `<div class="info-group"><span>Telefone</span><span>${esc(os.cliente_fone)}</span></div>` : ''}
                <div class="info-group"><span>Veículo</span><span>${esc(os.marca)} ${esc(os.modelo)}</span></div>
                <div class="info-group"><span>Serviço</span><span>${esc(os.servico)}</span></div>
                ${os.forma_pagamento ? `<div class="info-group"><span>Pagamento</span><span>${os.forma_pagamento === 'a_receber' ? 'A pagar' : esc(FORMAS[os.forma_pagamento])}</span></div>` : ''}
                ${os.cancelada_em ? '<div class="info-group"><span>Situação</span><span>CANCELADO</span></div>' : ''}
                ${os.operador ? `<div class="info-group"><span>Atendente</span><span>${esc(os.operador)}</span></div>` : ''}
                ${os.checklist?.length ? `<div class="info-group"><span>Vistoria</span><span>${os.checklist.map(esc).join(', ')}</span></div>` : ''}
                ${os.observacao_entrada ? `<div class="info-group"><span>Observação</span><span>${esc(os.observacao_entrada)}</span></div>` : ''}
                ${os.avarias?.length ? `<div class="recibo-avarias"><span>Avarias marcadas na entrada</span><div id="reciboCarro"></div></div>` : ''}
                <div class="recibo-total"><span>Total</span><strong>${fmtValor(os.valor)}</strong></div>
            </div>
            <p class="recibo-rodape">Obrigado pela preferência!</p>
        </div>
        ${os.editado_em ? `<p class="recibo-editado no-print">Corrigido por ${esc(os.editado_por || '—')} em ${fmtData(os.editado_em)}</p>` : ''}`;

    const waLink = os.whatsapp
        ? `https://wa.me/${os.whatsapp}?text=${encodeURIComponent(mensagemWhatsApp(os))}`
        : null;
    const podeCompartilharArquivo = !!(navigator.canShare && window.File);

    $('reciboEnvio').innerHTML = `
        ${waLink
            ? `<a class="btn-whatsapp" href="${waLink}" target="_blank" rel="noopener" id="btnWhats">
                 <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
                 Enviar recibo no WhatsApp
               </a>
               <p class="envio-dica">Abre a conversa com ${esc(os.cliente_fone)} com a mensagem e o link do PDF prontos.</p>`
            : `<p class="envio-aviso">Esta OS não tem WhatsApp do cliente. Cadastre o número na aba Clientes para enviar os próximos recibos.</p>`}
        <div class="envio-secundario">
            ${podeCompartilharArquivo ? `<button class="btn-linha" onclick="compartilharPDF(${Number(os.id)}, '${esc(os.recibo_url)}')">Compartilhar arquivo PDF</button>` : ''}
            <a class="btn-linha" href="${esc(os.recibo_url)}" target="_blank" rel="noopener">Abrir PDF</a>
            <button class="btn-linha" onclick="window.print()">Imprimir</button>
            <button class="btn-linha" onclick="abrirFotos(${Number(os.id)})">Fotos de antes e depois${os.fotos?.length ? ` (${os.fotos.length})` : ''}</button>
            ${os.cancelada_em ? '' : `<button class="btn-linha" onclick="abrirEditarOS(${Number(os.id)})">Editar recibo</button>`}
        </div>`;

    if (os.avarias?.length && $('reciboCarro')) GCarro.montar($('reciboCarro'), { avarias: os.avarias, editavel: false });
    abrirModal('modalRecibo');
    const w = $('btnWhats');
    if (w) w.focus();
}

/* ---------- Corrigir OS / recibo ---------- */

async function abrirEditarOS(id) {
    try {
        const os = await api('/os/' + id);
        fecharModal('modalRecibo');
        $('eId').value = os.id;
        $('tituloEditarOS').textContent = `Corrigir recibo · OS #${os.id}`;
        $('eCliente').value = os.cliente_nome || '';
        $('eFone').value = os.cliente_fone || '';
        $('eMarca').value = os.marca || '';
        $('eModelo').value = os.modelo || '';
        $('ePlaca').value = os.placa || '';
        $('eServico').value = os.servico || '';
        $('eValor').value = Number(os.valor || 0).toFixed(2);
        $('ePagamentoVazio').hidden = !!os.forma_pagamento;
        $('ePagamento').value = os.forma_pagamento || '';
        renderChecklist('eChecklist', 'chkEditar', os.checklist || []);
        carroEditar.definir(os.avarias || []);
        $('eObsEntrada').value = os.observacao_entrada || '';
        abrirModal('modalEditarOS');
    } catch (err) { toast(err.message, 'erro'); }
}

if ($('editarOSForm')) {
    mascaraFone($('eFone'));
    $('ePlaca').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase(); });
    $('editarOSForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = Number($('eId').value);
        const btn = $('btnSalvarOS');
        btn.disabled = true;
        try {
            const os = await api('/os/' + id, {
                method: 'PUT',
                body: {
                    cliente_nome: $('eCliente').value,
                    cliente_fone: $('eFone').value,
                    marca: $('eMarca').value,
                    modelo: $('eModelo').value,
                    placa: $('ePlaca').value,
                    servico: $('eServico').value,
                    valor: $('eValor').value,
                    forma_pagamento: $('ePagamento').value,
                    checklist: checklistMarcado('chkEditar'),
                    avarias: carroEditar.valor(),
                    observacao_entrada: $('eObsEntrada').value
                }
            });
            toast(`Recibo da OS #${os.id} corrigido.`);
            fecharModal('modalEditarOS');
            carregarListaOS();
            if (pode('relatorios')) atualizarCaixaHoje();
            mostrarRecibo(os);
        } catch (err) { toast(err.message, 'erro'); }
        finally { btn.disabled = false; }
    });
}

// No celular: envia o próprio arquivo PDF (o atendente escolhe o contato no WhatsApp)
async function compartilharPDF(id, url) {
    try {
        const blob = await fetch(url).then(r => { if (!r.ok) throw new Error(); return r.blob(); });
        const arquivo = new File([blob], `recibo-os-${id}.pdf`, { type: 'application/pdf' });
        if (!navigator.canShare({ files: [arquivo] })) throw new Error('sem suporte');
        await navigator.share({ files: [arquivo], title: `Recibo OS #${id}` });
    } catch (e) {
        if (e?.name !== 'AbortError') toast('Este aparelho não permite compartilhar o arquivo. Use o botão do WhatsApp.', 'erro');
    }
}

/* =========================================================
   Relatórios
   ========================================================= */

async function abrirRelatorio(tipo) {
    try {
        const data = await api('/relatorio/' + tipo);
        const titulos = { diario: 'Hoje', semanal: 'Últimos 7 dias', mensal: 'Últimos 30 dias' };
        const linhas = data.itens.length === 0
            ? `<tr><td colspan="4" style="text-align:center; color:var(--texto-suave); padding:28px;">Nenhum atendimento neste período.</td></tr>`
            : data.itens.map(item => `
                <tr>
                    <td>#${item.id}<br><small>${fmtDia(item.data_criacao)}</small></td>
                    <td><strong>${esc(item.cliente_nome)}</strong><br><small>${esc(item.marca)} ${esc(item.modelo)} · ${esc(item.placa || 'sem placa')}</small></td>
                    <td>${esc(item.servico)}</td>
                    <td class="num"><strong>${fmtValor(item.valor)}</strong><br><small>${esc(FORMAS[item.forma_pagamento] || '')}</small></td>
                </tr>`).join('');

        $('relatorioConteudo').innerHTML = `
            <h3>${titulos[tipo]}</h3>
            <p class="sub">${esc(empresa.nome_lavajato)} · emitido em ${fmtData(new Date().toISOString())}</p>
            <div class="rel-resumo">
                <div><span>Atendimentos</span><strong>${data.resumo.total_atendimentos || 0}</strong></div>
                <div><span>Serviços feitos</span><strong>${fmtValor(data.resumo.faturamento_total)}</strong></div>
                <div class="fat"><span>Recebido</span><strong>${fmtValor(data.resumo.recebido)}</strong></div>
                <div><span>Despesas</span><strong>${fmtValor(data.resumo.despesas)}</strong></div>
                <div><span>Saldo</span><strong>${fmtValor(data.resumo.saldo)}</strong></div>
            </div>
            ${Object.keys(data.resumo.por_forma).length ? `<ul class="caixa-formas">${Object.keys(FORMAS).filter(k => data.resumo.por_forma[k]).map(k => `<li><span>${FORMAS[k]}</span><strong>${fmtValor(data.resumo.por_forma[k])}</strong></li>`).join('')}</ul>` : ''}
            <div class="rel-scroll">
                <table class="rel-tabela">
                    <thead><tr><th>OS</th><th>Cliente e veículo</th><th>Serviços</th><th class="num">Valor</th></tr></thead>
                    <tbody>${linhas}</tbody>
                </table>
            </div>`;
        abrirModal('modalRelatorio');
    } catch (err) {
        toast(err.message, 'erro');
    }
}

/* =========================================================
   Clientes
   ========================================================= */

let timerBuscaCli = null;
$('buscaClientes').addEventListener('input', () => {
    clearTimeout(timerBuscaCli);
    timerBuscaCli = setTimeout(carregarClientes, 250);
});

async function carregarClientes() {
    const q = $('buscaClientes').value.trim();
    try {
        const lista = await api('/clientes' + (q ? '?q=' + encodeURIComponent(q) : ''));
        $('contagemClientes').textContent = q
            ? `${lista.length} encontrado${lista.length === 1 ? '' : 's'}`
            : `${lista.length} cliente${lista.length === 1 ? '' : 's'} cadastrado${lista.length === 1 ? '' : 's'}`;
        const ul = $('listaClientes');
        if (!lista.length) {
            ul.innerHTML = q
                ? `<li class="vazio"><strong>Nenhum cliente encontrado</strong>Busque pelo nome, telefone ou placa.</li>`
                : `<li class="vazio"><strong>Nenhum cliente ainda</strong>Cada OS cadastra o cliente sozinha. Você também pode usar "Novo cliente".</li>`;
            return;
        }
        ul.innerHTML = lista.map(c => `
            <li class="cli-item" tabindex="0" role="button" onclick="abrirCliente(${c.id})" onkeydown="if(event.key==='Enter')abrirCliente(${c.id})">
                <div class="cli-avatar" aria-hidden="true">${esc((c.nome || '?').trim().charAt(0).toUpperCase())}</div>
                <div class="os-info">
                    <strong>${esc(c.nome)}</strong>
                    <small>${esc(c.telefone || 'sem telefone')}</small>
                </div>
                <div class="cli-placas">${c.veiculos.slice(0, 3).map(v => placaMini(v.placa)).join('')}</div>
                <div class="os-valor">
                    <strong>${fmtValor(c.total_gasto)}</strong>
                    <span>${c.visitas} visita${c.visitas === 1 ? '' : 's'}${c.ultima_visita ? ' · ' + fmtHoraCurta(c.ultima_visita) : ''}</span>
                </div>
            </li>`).join('');
    } catch (err) {
        $('contagemClientes').textContent = err.message;
    }
}

function linhaVeiculoHTML(v = {}) {
    return `<div class="veic-linha" data-id="${v.id || ''}">
        <input type="text" class="v-placa" placeholder="Placa" value="${esc(v.placa || '')}" maxlength="8" aria-label="Placa">
        <input type="text" class="v-marca" placeholder="Marca" value="${esc(v.marca || '')}" aria-label="Marca">
        <input type="text" class="v-modelo" placeholder="Modelo" value="${esc(v.modelo || '')}" aria-label="Modelo">
        <button type="button" class="btn-remover" onclick="this.parentElement.remove()" aria-label="Remover veículo">&times;</button>
    </div>`;
}

function adicionarLinhaVeiculo(v) {
    $('cVeiculos').insertAdjacentHTML('beforeend', linhaVeiculoHTML(v));
    const linhas = $('cVeiculos').querySelectorAll('.v-placa');
    const ultimo = linhas[linhas.length - 1];
    ultimo.addEventListener('input', () => { ultimo.value = ultimo.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''); });
    if (!v) ultimo.focus();
}

async function abrirCliente(id) {
    const editavel = pode('clientes');
    $('clienteForm').reset();
    $('cId').value = id || '';
    $('cVeiculos').innerHTML = '';
    $('cHistorico').innerHTML = '';
    $('btnExcluirCliente').hidden = !id || !editavel;
    $('btnSalvarCliente').hidden = !editavel;
    $('tituloCliente').textContent = id ? 'Cliente' : 'Novo cliente';
    $('subCliente').textContent = id ? 'Dados, carros e histórico de atendimentos.' : 'Cadastre o cliente e os carros dele.';

    if (id) {
        try {
            const c = await api('/clientes/' + id);
            $('tituloCliente').textContent = c.nome;
            $('cNome').value = c.nome;
            $('cTelefone').value = c.telefone || '';
            $('cDocumento').value = c.documento || '';
            $('cObs').value = c.observacoes || '';
            c.veiculos.forEach(v => adicionarLinhaVeiculo(v));
            const total = c.historico.reduce((s, o) => s + o.valor, 0);
            $('cHistorico').innerHTML = c.historico.length ? `
                <p class="bloco-titulo hist-titulo">Histórico: ${c.historico.length} atendimento${c.historico.length === 1 ? '' : 's'}, ${fmtValor(total)}</p>
                <div class="rel-scroll"><table class="rel-tabela">
                    <thead><tr><th>Data</th><th>Carro</th><th>Serviço</th><th class="num">Valor</th></tr></thead>
                    <tbody>${c.historico.map(o => `<tr>
                        <td>${fmtDia(o.data_criacao)}<br><small>OS #${o.id}</small></td>
                        <td>${esc(o.marca)} ${esc(o.modelo)}<br><small>${esc(o.placa || '')}</small></td>
                        <td>${esc(o.servico)}</td>
                        <td class="num">${fmtValor(o.valor)}</td></tr>`).join('')}</tbody>
                </table></div>` : '';
        } catch (err) { return toast(err.message, 'erro'); }
    } else {
        adicionarLinhaVeiculo({});
    }
    $('clienteForm').querySelectorAll('input:not([type=hidden]), .btn-remover').forEach(i => { i.disabled = !editavel; });
    document.querySelector('.veic-titulo .btn-linha').hidden = !editavel;
    abrirModal('modalCliente');
}

mascaraFone($('cTelefone'));
$('clienteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('cId').value;
    const veiculos = Array.from($('cVeiculos').querySelectorAll('.veic-linha')).map(l => ({
        id: l.dataset.id || null,
        placa: l.querySelector('.v-placa').value,
        marca: l.querySelector('.v-marca').value,
        modelo: l.querySelector('.v-modelo').value
    }));
    const body = {
        nome: $('cNome').value, telefone: $('cTelefone').value,
        documento: $('cDocumento').value, observacoes: $('cObs').value, veiculos
    };
    try {
        await api('/clientes' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
        toast(id ? 'Cliente atualizado.' : 'Cliente cadastrado.');
        fecharModal('modalCliente');
        carregarClientes();
    } catch (err) { toast(err.message, 'erro'); }
});

async function excluirCliente() {
    const id = $('cId').value;
    const nome = $('cNome').value;
    if (!id || !confirm(`Excluir ${nome}? Os carros dele saem do cadastro. As OS antigas continuam no histórico.`)) return;
    try {
        await api('/clientes/' + id, { method: 'DELETE' });
        toast('Cliente excluído.');
        fecharModal('modalCliente');
        carregarClientes();
    } catch (err) { toast(err.message, 'erro'); }
}

/* =========================================================
   Usuários
   ========================================================= */

let usuariosCache = [];

const ROTULO_CURTO = { os: 'Atendimentos', clientes: 'Clientes', relatorios: 'Relatórios', usuarios: 'Usuários', config: 'Dados do lava-jato', caixa: 'Despesas e fechamento', cancelar: 'Cancelar' };

async function carregarUsuarios() {
    try {
        usuariosCache = await api('/usuarios');
        $('listaUsuarios').innerHTML = usuariosCache.map(u => `
            <li class="usr-item ${u.ativo ? '' : 'inativo'}">
                <div class="cli-avatar" aria-hidden="true">${esc(u.nome.charAt(0).toUpperCase())}</div>
                <div class="os-info">
                    <strong>${esc(u.nome)}${u.id === eu.id ? ' <span class="voce">você</span>' : ''}</strong>
                    <small>Usuário: ${esc(u.usuario)}${u.ativo ? '' : ' · desativado'}</small>
                </div>
                <div class="perm-chips">
                    ${u.perfil === 'admin'
                        ? '<span class="perm-chip admin">Administrador</span>'
                        : (u.permissoes.length ? u.permissoes.map(p => `<span class="perm-chip">${esc(ROTULO_CURTO[p] || p)}</span>`).join('') : '<span class="perm-chip vazio">Sem permissões</span>')}
                </div>
                <button class="btn-recibo" onclick="abrirUsuario(${u.id})">Editar</button>
            </li>`).join('');
    } catch (err) { toast(err.message, 'erro'); }
}

function abrirUsuario(id) {
    const u = id ? usuariosCache.find(x => x.id === id) : null;
    $('usuarioForm').reset();
    $('uId').value = u ? u.id : '';
    $('tituloUsuario').textContent = u ? `Editar ${u.nome}` : 'Novo usuário';
    $('subUsuario').textContent = u ? 'Mude as permissões, desative o acesso ou defina uma nova senha.' : 'A pessoa entra com o usuário e a senha que você definir aqui.';
    $('uNome').value = u ? u.nome : '';
    $('uUsuario').value = u ? u.usuario : '';
    $('uEmail').value = u ? (u.email || '') : '';
    $('uUsuario').disabled = !!u;
    $('uSenhaLabel').textContent = u ? 'Nova senha (deixe em branco para manter)' : 'Senha (mínimo 6 caracteres)';
    $('uSenha').required = !u;
    $('uAtivoLinha').hidden = !u;
    $('uAtivo').checked = u ? u.ativo : true;
    $('btnSalvarUsuario').textContent = u ? 'Salvar alterações' : 'Criar usuário';

    const ehVoce = u && u.id === eu.id;
    const souAdmin = eu.perfil === 'admin';
    document.querySelectorAll('input[name="uPerfil"]').forEach(r => {
        r.checked = r.value === (u ? u.perfil : 'usuario');
        r.disabled = ehVoce || !souAdmin;
    });
    $('uAtivo').disabled = ehVoce;

    const marcadas = u ? u.permissoes : ['os'];
    $('uPermissoes').innerHTML = '<legend>Pode</legend>' + Object.entries(permsDisponiveis).map(([k, rot]) => `
        <label class="check-linha"><input type="checkbox" value="${k}" ${marcadas.includes(k) ? 'checked' : ''}> ${esc(rot)}</label>`).join('');
    atualizarPermsVisiveis();
    abrirModal('modalUsuario');
}

function atualizarPermsVisiveis() {
    const admin = document.querySelector('input[name="uPerfil"]:checked')?.value === 'admin';
    $('uPermissoes').disabled = admin;
    $('uPermissoes').classList.toggle('desligado', admin);
}
document.querySelectorAll('input[name="uPerfil"]').forEach(r => r.addEventListener('change', atualizarPermsVisiveis));

$('uUsuario').addEventListener('input', () => {
    $('uUsuario').value = $('uUsuario').value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '.');
});

$('usuarioForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('uId').value;
    const body = {
        nome: $('uNome').value,
        perfil: document.querySelector('input[name="uPerfil"]:checked').value,
        permissoes: Array.from($('uPermissoes').querySelectorAll('input:checked')).map(i => i.value),
        email: $('uEmail').value.trim()
    };
    if (!id) { body.usuario = $('uUsuario').value; body.senha = $('uSenha').value; }
    else {
        body.ativo = $('uAtivo').checked;
        if ($('uSenha').value) body.nova_senha = $('uSenha').value;
    }
    try {
        await api('/usuarios' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
        toast(id ? 'Usuário atualizado.' : `Usuário criado. A pessoa entra com "${body.usuario}" e a senha definida.`);
        fecharModal('modalUsuario');
        carregarUsuarios();
    } catch (err) { toast(err.message, 'erro'); }
});

/* =========================================================
   Minha senha
   ========================================================= */

function atualizarFaixaRecuperacao() {
    $('faixaEmail').hidden = !!eu.email;
}

/* ---------- Meu e-mail ---------- */

function abrirModalEmail(depoisDoCodigo) {
    $('tituloEmail').textContent = depoisDoCodigo === true ? 'Pronto, senha nova criada!' : 'Meu e-mail';
    $('subEmail').textContent = depoisDoCodigo === true
        ? 'O código que você usou não vale mais. Cadastre agora o seu e-mail: se esquecer a senha de novo, é só tocar em "Esqueci minha senha" e você recebe um link no e-mail.'
        : 'Se você esquecer a senha, mandamos para este e-mail um link para criar outra.';
    $('meuEmail').value = eu.email || '';
    $('meuEmail').required = eu.perfil === 'admin';
    abrirModal('modalEmail');
    $('meuEmail').focus();
}

$('emailForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
        const r = await api('/me/email', { method: 'POST', body: { email: $('meuEmail').value.trim() } });
        eu.email = r.email;
        atualizarFaixaRecuperacao();
        toast(r.email ? 'E-mail salvo.' : 'E-mail removido.');
        fecharModal('modalEmail');
    } catch (err) { toast(err.message, 'erro'); }
});

let naoLembroSenha = false;
function modoNaoLembro(ativo) {
    naoLembroSenha = ativo;
    $('campoSenhaAtual').hidden = ativo;
    $('senhaAtual').required = !ativo;
    $('avisoNaoLembro').hidden = !ativo;
    (ativo ? $('senhaNova') : $('senhaAtual')).focus();
}
$('btnNaoLembro').onclick = () => modoNaoLembro(true);
$('btnLembro').onclick = () => modoNaoLembro(false);

function abrirModalSenha() {
    $('senhaForm').reset();
    abrirModal('modalSenha');
    modoNaoLembro(false);
}

$('senhaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('senhaNova').value !== $('senhaNova2').value) return toast('As duas novas senhas não são iguais.', 'erro');
    try {
        await api('/me/senha', { method: 'POST', body: { senha_atual: $('senhaAtual').value, nova_senha: $('senhaNova').value, nao_lembro: naoLembroSenha } });
        toast('Senha trocada.');
        fecharModal('modalSenha');
    } catch (err) { toast(err.message, 'erro'); }
});

/* =========================================================
   Dados do lava-jato
   ========================================================= */

function renderPreviewLogo(src) {
    $('logoPreview').innerHTML = src
        ? `<img src="${esc(src)}" alt="Logo atual"><span>Escolha outra imagem para trocar.</span>
           <button type="button" class="btn-linha pequeno" onclick="removerLogo()">Remover</button>`
        : `<div class="sem-logo">sem logo</div><span>Nenhuma logo enviada ainda.</span>`;
}

function removerLogo() { logoNova = null; $('inputLogoFile').value = ''; renderPreviewLogo(null); }

function abrirModalConfig() {
    $('inputNomeLavajato').value = empresa.nome_lavajato;
    $('inputTelefoneLavajato').value = empresa.telefone || '';
    $('inputLogoFile').value = '';
    logoNova = undefined;
    $('inputVendeProdutos').checked = !!empresa.vende_produtos;
    renderPreviewLogo(empresa.logo_url);
    $('blocoExportar').hidden = !souAdmin();
    abrirModal('modalConfig');
}

mascaraFone($('inputTelefoneLavajato'));

// Reduz a logo para no máximo 320px antes de salvar
$('inputLogoFile').addEventListener('change', () => {
    const f = $('inputLogoFile').files[0];
    if (!f) return;
    const img = new Image();
    img.onload = () => {
        const max = 320, k = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        logoNova = cv.toDataURL('image/png');
        renderPreviewLogo(logoNova);
        URL.revokeObjectURL(img.src);
    };
    img.onerror = () => toast('Não consegui abrir essa imagem. Tente um PNG ou JPG.', 'erro');
    img.src = URL.createObjectURL(f);
});

$('configForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {
        nome_lavajato: $('inputNomeLavajato').value,
        telefone: $('inputTelefoneLavajato').value,
        logo_url: logoNova === undefined ? empresa.logo_url : logoNova,
        vende_produtos: $('inputVendeProdutos').checked
    };
    try {
        await api('/config', { method: 'PUT', body });
        Object.assign(empresa, body);
        aplicarEmpresa();
        aplicarProdutos();
        fecharModal('modalConfig');
        toast('Dados do lava-jato salvos.');
    } catch (err) { toast(err.message, 'erro'); }
});

/* =========================================================
   Assinatura
   ========================================================= */

const souAdmin = () => eu && eu.perfil === 'admin';
const fmtDiaLongo = (iso) => iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }) : '';
const STATUS_ROTULO = { teste: 'Teste grátis', ativa: 'Ativa', carencia: 'Pagamento pendente', vencida: 'Vencida', bloqueada_manual: 'Suspensa' };
const STATUS_PG = { PENDING: 'Aguardando pagamento', OVERDUE: 'Vencida', RECEIVED: 'Paga', CONFIRMED: 'Paga', RECEIVED_IN_CASH: 'Paga', REFUNDED: 'Estornada' };

function aplicarAssinatura() {
    if (!assin) return;
    $('menuAssinatura').hidden = !souAdmin();
    const faixa = $('faixaAssinatura');
    const d = assin.dias_restantes;
    let texto = '', alerta = false, mostrar = true;
    if (assin.status === 'teste') {
        texto = d <= 1 ? 'Seu teste grátis termina hoje.' : `Teste grátis: faltam ${d} dias (até ${fmtDiaLongo(assin.ate)}).`;
        alerta = d <= 3;
        if (assin.assinatura_ativa) texto += ' Assinatura já contratada: a cobrança começa no fim do teste.';
    } else if (assin.status === 'carencia') {
        texto = `Pagamento pendente. O acesso continua por mais ${d} dia${d === 1 ? '' : 's'}.`;
        alerta = true;
    } else if (assin.status === 'ativa' && d <= 5 && !assin.assinatura_ativa) {
        texto = `Sua assinatura vence em ${fmtDiaLongo(assin.ate)}.`;
        alerta = true;
    } else {
        mostrar = false;
    }
    faixa.hidden = !mostrar;
    faixa.classList.toggle('alerta', alerta);
    $('faixaTexto').textContent = texto;
    $('faixaBotao').hidden = !souAdmin() || (assin.assinatura_ativa && assin.status === 'teste');
    $('faixaBotao').textContent = assin.assinatura_ativa ? 'Ver cobrança' : 'Escolher plano';
}

function htmlPlanos(sel = 'mensal') {
    const p = assin.planos;
    const economia = Math.round(p.mensal.valor * 12 - p.anual.valor);
    return `<div class="planos" role="radiogroup" aria-label="Plano">
        <label class="plano"><input type="radio" name="plano" value="mensal" ${sel === 'mensal' ? 'checked' : ''}>
            <strong>Mensal</strong><div class="preco">${fmtValor(p.mensal.valor)} <small>/mês</small></div>
            <span class="texto-suave">Cancele quando quiser</span></label>
        <label class="plano"><input type="radio" name="plano" value="anual" ${sel === 'anual' ? 'checked' : ''}>
            <strong>Anual</strong><div class="preco">${fmtValor(p.anual.valor)} <small>/ano</small></div>
            <em>Economia de ${fmtValor(economia)}</em></label>
    </div>`;
}

function renderAssinatura(alvo, dados) {
    const el = $(alvo);
    const pill = `<span class="status-pill ${dados.status}">${STATUS_ROTULO[dados.status] || dados.status}</span>`;
    let quando = '';
    if (dados.status === 'teste') quando = `até ${fmtDiaLongo(dados.teste_ate)}`;
    else if (dados.status === 'ativa') quando = `pago até ${fmtDiaLongo(dados.pago_ate)}`;
    else if (dados.status === 'carencia') quando = `acesso até ${fmtDiaLongo(dados.ate)}`;
    const zap = `https://wa.me/${dados.contato_whatsapp}?text=${encodeURIComponent('Olá! Quero assinar o GestarCar para o ' + empresa.nome_lavajato + '.')}`;

    if (!souAdmin()) {
        el.innerHTML = `<div class="status-assinatura">${pill}<span>${quando}</span></div>
            <p class="texto-suave" style="margin-top:12px">Só o administrador do lava-jato pode renovar a assinatura. Avise o responsável; os dados continuam guardados.</p>
            <div class="modal-acoes"><button class="btn-secondary" onclick="logout()">Sair</button></div>`;
        return;
    }

    const pendente = (dados.pagamentos || []).find(p => ['PENDING', 'OVERDUE'].includes(p.status) && p.link);
    const historico = (dados.pagamentos || []).length ? `<p class="bloco-titulo" style="margin-top:18px">Cobranças</p>
        <ul class="lista-pagamentos">${dados.pagamentos.map(p => `<li>
            <span>${p.vencimento ? new Date(p.vencimento + 'T12:00:00').toLocaleDateString('pt-BR') : ''} · ${fmtValor(p.valor)}</span>
            <span>${p.link && ['PENDING', 'OVERDUE'].includes(p.status) ? `<a href="${esc(p.link)}" target="_blank" rel="noopener">Pagar</a>` : esc(STATUS_PG[p.status] || p.status)}</span>
        </li>`).join('')}</ul>` : '';

    let corpo;
    if (!dados.cobranca_automatica) {
        corpo = `${htmlPlanos()}
            <p class="texto-suave">Para assinar, fale com a Concordia Informática pelo WhatsApp. A liberação é feita no mesmo dia.</p>
            <a class="btn-whatsapp" style="margin-top:12px" href="${zap}" target="_blank" rel="noopener">Falar no WhatsApp</a>`;
    } else if (dados.assinatura_ativa) {
        corpo = `<p class="texto-suave" style="margin-top:10px">Plano ${dados.plano === 'anual' ? 'anual' : 'mensal'}, renovado automaticamente.
            ${pendente ? 'Há uma cobrança aguardando pagamento.' : ''}</p>
            ${pendente ? `<a class="btn-primary" style="display:block;text-align:center;text-decoration:none;margin-top:14px" href="${esc(pendente.link)}" target="_blank" rel="noopener">Pagar agora (Pix, boleto ou cartão)</a>` : ''}
            <div class="modal-acoes" style="margin-top:10px">
                <button class="btn-secondary" onclick="sincronizarAssinatura()">Já paguei: atualizar</button>
            </div>
            ${historico}
            <p style="margin-top:16px"><button class="link-acao" onclick="trocarPlano()">Trocar de plano</button> ·
            <button class="link-acao perigo" onclick="cancelarAssinatura()">Cancelar assinatura</button></p>`;
    } else {
        corpo = `${htmlPlanos()}
            <form id="formAssinar" onsubmit="event.preventDefault(); assinarPlano()">
                <div class="campo"><label for="aNome">Nome ou razão social para a cobrança</label>
                    <input type="text" id="aNome" required value="${esc(empresa.nome_lavajato)}"></div>
                <div class="linha-2">
                    <div class="campo"><label for="aDoc">CPF ou CNPJ</label>
                        <input type="text" id="aDoc" required inputmode="numeric" value="${esc(dados.cpf_cnpj || '')}"></div>
                    <div class="campo"><label for="aEmail">E-mail para receber as cobranças</label>
                        <input type="email" id="aEmail" required value="${esc(dados.email || '')}"></div>
                </div>
                <p class="texto-suave">${dados.status === 'teste' ? `A primeira cobrança vence em ${fmtDiaLongo(dados.teste_ate)}, quando o teste acaba. ` : ''}Você paga por Pix, boleto ou cartão na página segura do Asaas. A liberação é automática.</p>
                <button type="submit" class="btn-primary" id="btnAssinar">Assinar e pagar</button>
            </form>${historico}`;
    }
    el.innerHTML = `<div class="status-assinatura">${pill}<span>${quando}</span></div>${corpo}`;
}

async function abrirAssinatura() {
    try {
        const dados = await api('/assinatura');
        assin = { ...assin, ...dados };
        renderAssinatura('assinaturaConteudo', dados);
        abrirModal('modalAssinatura');
    } catch (err) { toast(err.message, 'erro'); }
}

async function mostrarBloqueio() {
    if (!$('bloqueio').hidden) return;
    $('bloqueio').hidden = false;
    try {
        const dados = await api('/assinatura');
        assin = { ...assin, ...dados };
        $('bloqueio').querySelector('h3').textContent = dados.status === 'bloqueada_manual' ? 'Acesso suspenso' : 'Assinatura vencida';
        renderAssinatura('bloqueioConteudo', dados);
        $('bloqueioConteudo').insertAdjacentHTML('afterbegin',
            `<p class="texto-suave">Seus clientes, ordens de serviço e relatórios continuam guardados. ${souAdmin() ? 'Escolha um plano para voltar a usar.' : ''}</p>`);
        if (souAdmin()) $('bloqueioConteudo').insertAdjacentHTML('beforeend',
            `<hr class="separador"><p class="texto-suave">Quer levar seus dados? <button class="link-acao" onclick="exportar('clientes')">Baixar clientes</button> · <button class="link-acao" onclick="exportar('os')">Baixar ordens de serviço</button> · <button class="link-acao" onclick="logout()">Sair</button></p>`);
    } catch { /* sem rede */ }
}

function docValido(d) { const n = d.replace(/\D/g, ''); return n.length === 11 || n.length === 14; }

async function assinarPlano() {
    const plano = document.querySelector('input[name="plano"]:checked')?.value;
    if (!docValido($('aDoc').value)) return toast('Informe um CPF (11 números) ou CNPJ (14 números).', 'erro');
    const btn = $('btnAssinar');
    btn.disabled = true; btn.textContent = 'Gerando a cobrança…';
    // abre a aba antes da chamada para o navegador não bloquear
    const aba = window.open('about:blank', '_blank');
    try {
        const r = await api('/assinatura/assinar', { method: 'POST', body: {
            plano, cpf_cnpj: $('aDoc').value, email: $('aEmail').value.trim(), nome_cobranca: $('aNome').value.trim()
        } });
        if (r.link && aba) aba.location.href = r.link; else if (aba) aba.close();
        toast('Assinatura criada. Pague a cobrança na página do Asaas.');
        const dados = await api('/assinatura');
        assin = { ...assin, ...dados };
        aplicarAssinatura();
        if (!$('bloqueio').hidden) { $('bloqueio').hidden = true; mostrarBloqueio(); }
        else renderAssinatura('assinaturaConteudo', dados);
    } catch (err) {
        if (aba) aba.close();
        toast(err.message, 'erro');
        btn.disabled = false; btn.textContent = 'Assinar e pagar';
    }
}

async function sincronizarAssinatura() {
    try {
        const s = await api('/assinatura/sincronizar', { method: 'POST' });
        assin = { ...assin, ...s };
        if (s.liberada && !$('bloqueio').hidden) { toast('Pagamento confirmado. Bem-vindo de volta!'); return setTimeout(() => location.reload(), 900); }
        toast(s.status === 'ativa' ? `Pagamento confirmado. Assinatura ativa até ${fmtDiaLongo(s.pago_ate)}.` : 'Pagamento ainda não identificado. Pix cai em instantes; boleto pode levar até 3 dias úteis.');
        aplicarAssinatura();
        const dados = await api('/assinatura');
        renderAssinatura($('bloqueio').hidden ? 'assinaturaConteudo' : 'bloqueioConteudo', dados);
    } catch (err) { toast(err.message, 'erro'); }
}

function trocarPlano() {
    if (!confirm('Trocar de plano cancela a assinatura atual e cria outra. O período já pago continua valendo. Continuar?')) return;
    const dados = { ...assin, assinatura_ativa: false };
    renderAssinatura($('bloqueio').hidden ? 'assinaturaConteudo' : 'bloqueioConteudo', dados);
}

async function cancelarAssinatura() {
    if (!confirm('Cancelar a assinatura? As próximas cobranças deixam de ser geradas. Você continua usando até o fim do período pago.')) return;
    try {
        await api('/assinatura/cancelar', { method: 'POST' });
        toast('Assinatura cancelada. O acesso segue até o fim do período pago.');
        fecharModal('modalAssinatura');
        assin.assinatura_ativa = false;
        aplicarAssinatura();
    } catch (err) { toast(err.message, 'erro'); }
}

async function exportar(tipo) {
    try {
        const res = await fetch(`/api/exportar/${tipo}.csv`, { headers: { Authorization: 'Bearer ' + token } });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Não foi possível exportar.');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = tipo === 'os' ? 'ordens-de-servico.csv' : 'clientes.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (err) { toast(err.message, 'erro'); }
}

/* =========================================================
   Vistoria de entrada (checklist)
   ========================================================= */

let CHECKLIST = [];
// Desenho do carro para marcar riscos e batidas (public/carro.js)
const carroEntrada = GCarro.montar($('carroEntrada'), { avarias: [] });
const carroEditar = GCarro.montar($('eCarro'), { avarias: [] });

async function carregarChecklist() {
    try { CHECKLIST = await api('/checklist-itens'); } catch { CHECKLIST = []; }
    renderChecklist('checklistEntrada', 'chkEntrada', []);
}

function renderChecklist(idContainer, nome, marcados) {
    const el = $(idContainer);
    if (!el) return;
    // Riscos e batidas agora são marcados no desenho do carro; os itens antigos só aparecem se a OS já tinha
    const NO_DESENHO = ['Batido', 'Arranhado', 'Amassado'];
    el.innerHTML = CHECKLIST.filter(item => !NO_DESENHO.includes(item) || marcados.includes(item)).map(item => `
        <label class="chip chip-alerta"><input type="checkbox" name="${nome}" value="${esc(item)}" ${marcados.includes(item) ? 'checked' : ''}><span>${esc(item)}</span></label>`).join('');
}

const checklistMarcado = (nome) =>
    Array.from(document.querySelectorAll(`input[name="${nome}"]:checked`)).map(c => c.value);

/* =========================================================
   Fotos de antes e depois
   ========================================================= */

const FOTOS_POR_TIPO = 4;
let fotosAntesPendentes = [];   // fotos tiradas antes de gerar a OS (data URLs já reduzidas)
let fotosOSAtual = null;
const cacheFotos = new Map();

// Reduz a foto no próprio celular (até 1280 px, JPEG) antes de enviar: fica leve e rápida no 4G
function reduzirFoto(arquivo, max = 1280, qualidade = 0.72) {
    return new Promise((ok, falha) => {
        const url = URL.createObjectURL(arquivo);
        const img = new Image();
        img.onload = () => {
            const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(img.naturalWidth * k));
            c.height = Math.max(1, Math.round(img.naturalHeight * k));
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            URL.revokeObjectURL(url);
            ok(c.toDataURL('image/jpeg', qualidade));
        };
        img.onerror = () => { URL.revokeObjectURL(url); falha(new Error('Não consegui abrir essa imagem.')); };
        img.src = url;
    });
}

function renderFotosPendentes() {
    const el = $('fotosAntesPrevia');
    if (!el) return;
    el.innerHTML = fotosAntesPendentes.map((src, i) => `
        <div class="foto-mini">
            <img src="${src}" alt="Foto de antes ${i + 1}">
            <button type="button" onclick="removerFotoPendente(${i})" aria-label="Remover foto ${i + 1}">&times;</button>
        </div>`).join('');
}

function removerFotoPendente(i) {
    fotosAntesPendentes.splice(i, 1);
    renderFotosPendentes();
}

if ($('fotosAntesInput')) {
    $('fotosAntesInput').addEventListener('change', async (e) => {
        const arquivos = Array.from(e.target.files || []);
        e.target.value = '';
        for (const f of arquivos) {
            if (fotosAntesPendentes.length >= FOTOS_POR_TIPO) { toast(`Até ${FOTOS_POR_TIPO} fotos de antes por OS.`, 'erro'); break; }
            try { fotosAntesPendentes.push(await reduzirFoto(f)); } catch (err) { toast(err.message, 'erro'); }
        }
        renderFotosPendentes();
    });
}

async function urlFoto(id) {
    if (cacheFotos.has(id)) return cacheFotos.get(id);
    const r = await fetch('/api/fotos/' + id, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) return '';
    const u = URL.createObjectURL(await r.blob());
    cacheFotos.set(id, u);
    return u;
}

async function abrirFotos(id) {
    fecharModal('modalRecibo');
    fotosOSAtual = id;
    $('tituloFotos').textContent = `Fotos · OS #${id}`;
    $('fotosStatus').textContent = '';
    abrirModal('modalFotos');
    await carregarFotos();
}

async function carregarFotos() {
    try {
        const os = await api('/os/' + fotosOSAtual);
        for (const tipo of ['antes', 'depois']) {
            const lista = (os.fotos || []).filter(f => f.tipo === tipo);
            const el = $(tipo === 'antes' ? 'fotosAntes' : 'fotosDepois');
            el.innerHTML = lista.length
                ? lista.map((f, i) => `
                    <div class="foto-mini" data-foto="${Number(f.id)}">
                        <img alt="Foto de ${tipo} ${i + 1}">
                        <button type="button" onclick="apagarFoto(${Number(f.id)})" aria-label="Apagar foto de ${tipo} ${i + 1}">&times;</button>
                    </div>`).join('')
                : `<p class="texto-suave">Nenhuma foto de ${tipo} ainda.</p>`;
        }
        document.querySelectorAll('#modalFotos [data-foto]').forEach(async (d) => {
            const img = d.querySelector('img');
            img.src = await urlFoto(d.dataset.foto);
            img.addEventListener('click', () => window.open(img.src, '_blank'));
        });
    } catch (err) { toast(err.message, 'erro'); }
}

async function enviarFotos(tipo, input) {
    const arquivos = Array.from(input.files || []);
    input.value = '';
    let enviadas = 0;
    for (const f of arquivos) {
        $('fotosStatus').textContent = `Enviando foto ${enviadas + 1} de ${arquivos.length}…`;
        try {
            const imagem = await reduzirFoto(f);
            await api(`/os/${fotosOSAtual}/fotos`, { method: 'POST', body: { tipo, imagem } });
            enviadas++;
        } catch (err) { toast(err.message, 'erro'); break; }
    }
    $('fotosStatus').textContent = enviadas ? `${enviadas} foto${enviadas === 1 ? '' : 's'} enviada${enviadas === 1 ? '' : 's'}.` : '';
    await carregarFotos();
    carregarListaOS();
}

async function apagarFoto(id) {
    if (!confirm('Apagar esta foto?')) return;
    try {
        await api('/fotos/' + id, { method: 'DELETE' });
        cacheFotos.delete(String(id));
        await carregarFotos();
        carregarListaOS();
    } catch (err) { toast(err.message, 'erro'); }
}

/* =========================================================
   Agenda
   ========================================================= */

let agendaDia = null;
let agendaDados = { itens: [], pedidos: [] };

const STATUS_NOME = {
    pedido: 'Pedido pelo link', marcado: 'Marcado', chegou: 'Em atendimento',
    concluido: 'Concluído', faltou: 'Faltou', cancelado: 'Cancelado'
};
const DIAS_SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

function hojeISO() {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function somarDiasISO(data, n) {
    return new Date(Date.parse(data + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
}
function fmtDiaAgenda(data) {
    const hoje = hojeISO();
    if (data === hoje) return 'hoje';
    if (data === somarDiasISO(hoje, 1)) return 'amanhã';
    const d = new Date(data + 'T12:00:00Z');
    return `${DIAS_SEMANA[d.getUTCDay()]}, ${data.slice(8, 10)}/${data.slice(5, 7)}`;
}

async function atualizarPendentes() {
    try {
        const r = await api('/agenda/pendentes');
        const b = $('agendaBadge');
        b.textContent = r.pedidos;
        b.hidden = !r.pedidos;
    } catch { /* silencioso */ }
}

async function carregarAgenda() {
    if (!agendaDia) agendaDia = hojeISO();
    $('agendaData').value = agendaDia;
    try {
        agendaDados = await api(`/agenda?de=${agendaDia}&ate=${agendaDia}`);
        renderAgenda();
        const b = $('agendaBadge');
        b.textContent = agendaDados.pedidos.length;
        b.hidden = !agendaDados.pedidos.length;
    } catch (err) { $('agendaResumo').textContent = err.message; }
}

function mudarDia(n) { agendaDia = somarDiasISO(agendaDia || hojeISO(), n); carregarAgenda(); }
function irHoje() { agendaDia = hojeISO(); carregarAgenda(); }
$('agendaData').addEventListener('change', (e) => { if (e.target.value) { agendaDia = e.target.value; carregarAgenda(); } });

function linkWhats(a, texto) {
    return a.whatsapp ? `https://wa.me/${a.whatsapp}?text=${encodeURIComponent(texto)}` : null;
}
function primeiroNome(n) { return (n || '').trim().split(/\s+/)[0] || ''; }
function carroDe(a) {
    const c = [a.marca, a.modelo].filter(Boolean).join(' ');
    return c ? c + (a.placa ? ` (${a.placa})` : '') : (a.placa || '');
}
function msgConfirmacao(a) {
    return `Olá, ${primeiroNome(a.cliente_nome)}! Seu horário no ${empresa.nome_lavajato} está confirmado para ${fmtDiaAgenda(a.data)} às ${a.hora}` +
        `${a.servico ? ` (${a.servico})` : ''}${carroDe(a) ? `, ${carroDe(a)}` : ''}.\n\nSe precisar mudar, é só avisar por aqui.`;
}
function msgLembrete(a) {
    return `Olá, ${primeiroNome(a.cliente_nome)}! Passando para lembrar do seu horário ${fmtDiaAgenda(a.data)} às ${a.hora} no ${empresa.nome_lavajato}. Te esperamos!`;
}
function msgRecusa(a) {
    return `Olá, ${primeiroNome(a.cliente_nome)}! Recebemos seu pedido para ${fmtDiaAgenda(a.data)} às ${a.hora}, mas esse horário não está disponível. Podemos marcar em outro horário?`;
}

function botaoWhats(a, texto, rotulo) {
    const l = linkWhats(a, texto);
    return l ? `<a class="btn-recibo btn-wa" href="${esc(l)}" target="_blank" rel="noopener">${rotulo}</a>` : '';
}

function itemAgendaHTML(a, mostrarData) {
    const acoes = [];
    if (a.status === 'pedido') {
        acoes.push(`<button class="btn-recibo destaque" onclick="mudarStatus(${a.id}, 'marcado')">Aceitar</button>`);
        acoes.push(botaoWhats(a, msgConfirmacao(a), 'Confirmar no WhatsApp'));
        acoes.push(`<button class="btn-recibo" onclick="recusarPedido(${a.id})">Recusar</button>`);
    } else if (a.status === 'marcado') {
        acoes.push(`<button class="btn-recibo destaque" onclick="iniciarOS(${a.id})">Chegou: abrir OS</button>`);
        acoes.push(botaoWhats(a, msgConfirmacao(a), 'Confirmar'));
        acoes.push(botaoWhats(a, msgLembrete(a), 'Lembrar'));
        acoes.push(`<button class="btn-recibo" onclick="abrirAgendamento(${a.id})">Editar</button>`);
        acoes.push(`<button class="btn-recibo" onclick="mudarStatus(${a.id}, 'faltou')">Faltou</button>`);
        acoes.push(`<button class="btn-recibo" onclick="cancelarAgendamento(${a.id})">Cancelar</button>`);
    } else if (a.status === 'chegou') {
        if (a.os_id) acoes.push(`<button class="btn-recibo" onclick="abrirRecibo(${Number(a.os_id)})">Ver OS #${Number(a.os_id)}</button>`);
        acoes.push(`<button class="btn-recibo destaque" onclick="mudarStatus(${a.id}, 'concluido')">Concluído</button>`);
    } else if (a.status === 'concluido') {
        if (a.os_id) acoes.push(`<button class="btn-recibo" onclick="abrirRecibo(${Number(a.os_id)})">Ver OS #${Number(a.os_id)}</button>`);
    } else {
        acoes.push(`<button class="btn-recibo" onclick="mudarStatus(${a.id}, 'marcado')">Reabrir</button>`);
    }
    return `
        <li class="ag-item st-${esc(a.status)}">
            <div class="ag-hora">
                <strong>${esc(a.hora)}</strong>
                ${mostrarData ? `<span>${esc(fmtDiaAgenda(a.data))}</span>` : ''}
            </div>
            <div class="os-info">
                <strong>${esc(a.cliente_nome)}</strong>
                <small>${esc([carroDe(a), a.cliente_fone].filter(Boolean).join(' · ') || 'sem carro informado')}</small>
                ${a.servico ? `<div class="os-servico">${esc(a.servico)}</div>` : ''}
                ${a.observacao ? `<small class="ag-obs">${esc(a.observacao)}</small>` : ''}
            </div>
            <span class="ag-status">${STATUS_NOME[a.status] || esc(a.status)}${a.origem === 'online' && a.status !== 'pedido' ? ' · link' : ''}</span>
            <div class="os-acoes">${acoes.filter(Boolean).join('')}</div>
        </li>`;
}

function renderAgenda() {
    const { itens, pedidos } = agendaDados;
    const ativos = itens.filter(a => !['cancelado'].includes(a.status));
    $('agendaResumo').textContent = `${fmtDiaAgenda(agendaDia).replace(/^./, c => c.toUpperCase())}: ` +
        (ativos.length ? `${ativos.length} agendamento${ativos.length === 1 ? '' : 's'}` : 'nenhum agendamento');

    $('agendaPedidos').innerHTML = pedidos.length ? `
        <div class="ag-pedidos">
            <p class="bloco-titulo">Pedidos pelo link esperando sua resposta (${pedidos.length})</p>
            <ul class="lista">${pedidos.map(a => itemAgendaHTML(a, true)).join('')}</ul>
        </div>` : '';

    const doDia = itens.filter(a => a.status !== 'pedido');
    $('listaAgenda').innerHTML = doDia.length
        ? doDia.map(a => itemAgendaHTML(a, false)).join('')
        : `<li class="vazio"><strong>Nenhum horário marcado ${fmtDiaAgenda(agendaDia) === 'hoje' ? 'hoje' : 'neste dia'}</strong>Use "Novo agendamento" ou divulgue o link de agendamento.</li>`;
}

const acharAgendamento = (id) => [...agendaDados.itens, ...agendaDados.pedidos].find(a => a.id === id);

async function mudarStatus(id, status) {
    try {
        await api(`/agenda/${id}/status`, { method: 'POST', body: { status } });
        if (status === 'marcado') toast('Horário marcado. Use "Confirmar" para avisar o cliente no WhatsApp.');
        carregarAgenda();
    } catch (err) { toast(err.message, 'erro'); }
}

async function recusarPedido(id) {
    const a = acharAgendamento(id);
    const l = a && linkWhats(a, msgRecusa(a));
    if (!confirm(l ? 'Recusar este pedido? O WhatsApp abre com uma mensagem pronta oferecendo outro horário.' : 'Recusar este pedido?')) return;
    if (l) window.open(l, '_blank', 'noopener');
    await mudarStatus(id, 'cancelado');
}

async function cancelarAgendamento(id) {
    if (!confirm('Cancelar este agendamento?')) return;
    mudarStatus(id, 'cancelado');
}

// O carro chegou: leva os dados do agendamento para a nova OS
function iniciarOS(id) {
    const a = acharAgendamento(id);
    if (!a) return;
    mostrarView('atendimentos');
    osForm.reset();
    renderChecklist('checklistEntrada', 'chkEntrada', []);
    carroEntrada.definir([]);
    $('placa').value = a.placa || '';
    $('marca').value = a.marca || '';
    $('modelo').value = a.modelo || '';
    if (a.cliente_id) escolherCliente({ id: a.cliente_id, nome: a.cliente_nome, telefone: a.cliente_fone });
    else { limparClienteSilencioso(); $('cliente_nome').value = a.cliente_nome; $('cliente_fone').value = a.cliente_fone || ''; }
    // Marca os serviços conhecidos; o resto vai para "Outro serviço"
    const resto = [];
    for (const parte of (a.servico || '').split(' + ').map(s => s.trim()).filter(Boolean)) {
        const chip = Array.from(document.querySelectorAll('input[name="servicoCheckbox"]'))
            .find(cb => cb.value.toLowerCase() === parte.toLowerCase());
        if (chip) chip.checked = true; else resto.push(parte);
    }
    $('servicoPersonalizado').value = resto.join(' + ');
    $('agendamento_id').value = a.id;
    $('avisoAgendaTexto').textContent = `Atendimento do agendamento de ${a.hora} · ${a.cliente_nome}`;
    $('avisoAgenda').hidden = false;
    $('painelEntrada').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => $('valor').focus({ preventScroll: true }), 400);
}

function limparClienteSilencioso() {
    $('cliente_id').value = '';
    $('seloCliente').hidden = true;
}

function desligarAgendamento() {
    if (!$('agendamento_id')) return;
    $('agendamento_id').value = '';
    $('avisoAgenda').hidden = true;
}

/* ---------- Novo / editar agendamento ---------- */

function abrirAgendamento(id) {
    const a = id ? acharAgendamento(id) : null;
    $('agendamentoForm').reset();
    $('agId').value = a?.id || '';
    $('agClienteId').value = a?.cliente_id || '';
    $('tituloAgendamento').textContent = a ? 'Editar agendamento' : 'Novo agendamento';
    $('agData').value = a?.data || agendaDia || hojeISO();
    $('agHora').value = a?.hora || '';
    $('agPlaca').value = a?.placa || '';
    $('agNome').value = a?.cliente_nome || '';
    $('agFone').value = a?.cliente_fone || '';
    $('agMarca').value = a?.marca || '';
    $('agModelo').value = a?.modelo || '';
    // Serviços: os mesmos da nova OS, em chips; o que não estiver na lista vai para "Outro"
    const opcoes = Array.from(document.querySelectorAll('input[name="servicoCheckbox"]')).map(cb => cb.value);
    const partes = (a?.servico || '').split(' + ').map(s => s.trim()).filter(Boolean);
    $('agServicosChips').innerHTML = opcoes.map(s =>
        `<label class="chip"><input type="checkbox" name="agServicoChip" value="${esc(s)}" ${partes.some(p => p.toLowerCase() === s.toLowerCase()) ? 'checked' : ''}><span>${esc(s)}</span></label>`).join('');
    $('agServico').value = partes.filter(p => !opcoes.some(s => s.toLowerCase() === p.toLowerCase())).join(' + ');
    $('agObs').value = a?.observacao || '';
    abrirModal('modalAgendamento');
}

function servicosDoAgendamento() {
    const marcados = Array.from(document.querySelectorAll('input[name="agServicoChip"]:checked')).map(c => c.value);
    const outro = $('agServico').value.trim();
    return [...marcados, ...(outro ? [outro] : [])].join(' + ');
}

mascaraFone($('agFone'));
$('agPlaca').addEventListener('input', async (e) => {
    let v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
    if (/^[A-Z]{3}\d{4}$/.test(v)) v = v.slice(0, 3) + '-' + v.slice(3);
    e.target.value = v;
    if (v.replace('-', '').length !== 7) return;
    try {
        const c = await api('/veiculos/placa/' + encodeURIComponent(v));
        if (!c.encontrado) return;
        $('agClienteId').value = c.cliente_id;
        if (!$('agNome').value) $('agNome').value = c.cliente_nome || '';
        if (!$('agFone').value) $('agFone').value = c.cliente_fone || '';
        if (!$('agMarca').value) $('agMarca').value = c.marca || '';
        if (!$('agModelo').value) $('agModelo').value = c.modelo || '';
    } catch { /* placa nova */ }
});

$('agendamentoForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('agId').value;
    const btn = $('btnSalvarAgendamento');
    btn.disabled = true;
    try {
        const a = await api(id ? '/agenda/' + id : '/agenda', {
            method: id ? 'PUT' : 'POST',
            body: {
                cliente_id: $('agClienteId').value || null,
                data: $('agData').value, hora: $('agHora').value,
                placa: $('agPlaca').value, cliente_nome: $('agNome').value, cliente_fone: $('agFone').value,
                marca: $('agMarca').value, modelo: $('agModelo').value,
                servico: servicosDoAgendamento(), observacao: $('agObs').value
            }
        });
        fecharModal('modalAgendamento');
        toast(id ? 'Agendamento atualizado.' : `Agendado para ${fmtDiaAgenda(a.data)} às ${a.hora}. Use "Confirmar" para avisar o cliente.`);
        agendaDia = a.data;
        carregarAgenda();
    } catch (err) { toast(err.message, 'erro'); }
    finally { btn.disabled = false; }
});

/* ---------- Link de agendamento online ---------- */

const NOMES_DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function mostrarLinkPronto(link) {
    const el = $('cfgLinkPronto');
    if (!link) { el.hidden = true; return; }
    const texto = `Agende sua lavagem no ${empresa.nome_lavajato} pelo link: ${link}`;
    el.innerHTML = `
        <p>Seu link: <a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a></p>
        <div class="envio-secundario">
            <button type="button" class="btn-linha" onclick="copiarTexto('${esc(link)}')">Copiar link</button>
            <a class="btn-linha" href="https://wa.me/?text=${encodeURIComponent(texto)}" target="_blank" rel="noopener">Divulgar no WhatsApp</a>
        </div>`;
    el.hidden = false;
}

async function copiarTexto(t) {
    try { await navigator.clipboard.writeText(t); toast('Link copiado.'); }
    catch { prompt('Copie o link:', t); }
}

async function abrirAgendaConfig() {
    try {
        const c = await api('/agenda-config');
        $('cfgOnline').checked = c.online;
        $('cfgSlugPrefixo').textContent = location.host + '/agendar/';
        $('cfgSlug').value = c.slug || c.slug_sugerido;
        $('cfgAbre').value = c.abre;
        $('cfgFecha').value = c.fecha;
        $('cfgIntervalo').value = String(c.intervalo);
        $('cfgVagas').value = c.vagas;
        $('cfgDias').innerHTML = NOMES_DIAS.map((n, i) => `
            <label class="chip"><input type="checkbox" name="cfgDia" value="${i}" ${c.dias.includes(i) ? 'checked' : ''}><span>${n}</span></label>`).join('');
        $('cfgServicos').value = (c.servicos.length ? c.servicos : ['Lavagem Simples', 'Lavagem Completa', 'Lavagem Completa com Cera', 'Higienização de Bancos']).join('\n');
        mostrarLinkPronto(c.online ? c.link : null);
        abrirModal('modalAgendaConfig');
    } catch (err) { toast(err.message, 'erro'); }
}

$('cfgSlug').addEventListener('input', (e) => {
    e.target.value = e.target.value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9-]/g, '-');
});

$('agendaConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
        const r = await api('/agenda-config', {
            method: 'PUT',
            body: {
                online: $('cfgOnline').checked,
                slug: $('cfgSlug').value,
                abre: $('cfgAbre').value, fecha: $('cfgFecha').value,
                intervalo: Number($('cfgIntervalo').value), vagas: Number($('cfgVagas').value),
                dias: Array.from(document.querySelectorAll('input[name="cfgDia"]:checked')).map(c => Number(c.value)),
                servicos: $('cfgServicos').value.split('\n').map(s => s.trim()).filter(Boolean)
            }
        });
        toast($('cfgOnline').checked ? 'Agendamento online ligado.' : 'Configuração salva. O link está desligado.');
        if (r.slug) $('cfgSlug').value = r.slug;
        mostrarLinkPronto($('cfgOnline').checked ? r.link : null);
    } catch (err) { toast(err.message, 'erro'); }
});

/* =========================================================
   Modais
   ========================================================= */

function abrirModal(id) {
    const modal = $(id);
    modal.style.display = 'flex';
    modal.classList.add('aberto');
    const foco = modal.querySelector('input:not([type=hidden]):not([type=file]):not([disabled]), .close');
    if (foco) foco.focus();
}

function fecharModal(id) {
    const modal = $(id);
    if (!modal) return;
    modal.style.display = 'none';
    modal.classList.remove('aberto');
}

document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) fecharModal(modal.id); });
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('.modal.aberto').forEach(m => fecharModal(m.id));
});

if (token) iniciar();
