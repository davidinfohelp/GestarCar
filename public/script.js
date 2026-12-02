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
    } catch (e) {
        if (e.message !== 'Sessão encerrada') toast(e.message, 'erro');
        return;
    }

    $('userInfo').textContent = eu.nome;
    $('userPerfil').textContent = eu.perfil === 'admin' ? 'Administrador' : 'Funcionário';
    aplicarEmpresa();
    aplicarPermissoes();

    if (pode('relatorios')) { $('adminPanel').style.display = 'block'; atualizarCaixaHoje(); }
    if (pode('os')) carregarListaOS();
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
        $('hojeValor').textContent = fmtValor(data.resumo.faturamento_total);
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
                    valor: parseFloat($('valor').value)
                }
            });
            toast(`Ordem de serviço #${os.id} gerada.`);
            osForm.reset();
            $('cliente_id').value = '';
            $('seloCliente').hidden = true;
            $('placaDica').textContent = '';
            ultimoIdCriado = os.id;
            carregarListaOS();
            if (pode('relatorios')) atualizarCaixaHoje();
            mostrarRecibo(os);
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

    const lista = !termo ? listaCompleta : listaCompleta.filter(os => {
        const alvo = `${os.cliente_nome} ${os.marca} ${os.modelo} ${os.servico} #${os.id}`.toLowerCase();
        const placa = (os.placa || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return alvo.includes(termo) || (termoPlaca && placa.includes(termoPlaca));
    });

    const total = listaCompleta.length;
    $('contagemOS').textContent = termo
        ? `${lista.length} de ${total} atendimento${total === 1 ? '' : 's'}`
        : `${total} atendimento${total === 1 ? '' : 's'} registrado${total === 1 ? '' : 's'}`;

    if (lista.length === 0) {
        ul.innerHTML = termo
            ? `<li class="vazio"><strong>Nada encontrado para "${esc(termo)}"</strong>Tente pela placa, nome do cliente ou modelo.</li>`
            : `<li class="vazio"><strong>Nenhum carro registrado ainda</strong>Preencha a nova entrada ao lado para gerar a primeira ordem de serviço.</li>`;
        return;
    }

    ul.innerHTML = lista.map(os => `
        <li class="os-item ${os.id === ultimoIdCriado ? 'novo' : ''}">
            ${placaMini(os.placa)}
            <div class="os-info">
                <strong>${esc(os.cliente_nome)}</strong>
                <small>${esc(os.marca)} ${esc(os.modelo)} · OS #${os.id}</small>
                <div class="os-servico">${esc(os.servico)}</div>
            </div>
            <div class="os-valor">
                <strong>${fmtValor(os.valor)}</strong>
                <span>${fmtHoraCurta(os.data_criacao)}</span>
            </div>
            <button class="btn-recibo" onclick="abrirRecibo(${Number(os.id)})">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 2h12v20l-3-2-3 2-3-2-3 2z"/><path d="M9 7h6M9 11h6M9 15h4"/></svg>
                Recibo
            </button>
        </li>
    `).join('');
}

if ($('buscaOS')) $('buscaOS').addEventListener('input', renderLista);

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
    return `Olá, ${primeiro}! Aqui está o recibo do seu ${carro} no ${empresa.nome_lavajato}.\n\n` +
        `Serviço: ${os.servico}\nTotal: ${fmtValor(os.valor)}\n\n` +
        `Recibo em PDF: ${os.recibo_url}\n\nObrigado pela preferência!`;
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
                ${os.operador ? `<div class="info-group"><span>Atendente</span><span>${esc(os.operador)}</span></div>` : ''}
                <div class="recibo-total"><span>Total</span><strong>${fmtValor(os.valor)}</strong></div>
            </div>
            <p class="recibo-rodape">Obrigado pela preferência!</p>
        </div>`;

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
        </div>`;

    abrirModal('modalRecibo');
    const w = $('btnWhats');
    if (w) w.focus();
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
        const titulos = { diario: 'Caixa diário', semanal: 'Últimos 7 dias', mensal: 'Últimos 30 dias' };
        const linhas = data.itens.length === 0
            ? `<tr><td colspan="4" style="text-align:center; color:var(--texto-suave); padding:28px;">Nenhum atendimento neste período.</td></tr>`
            : data.itens.map(item => `
                <tr>
                    <td>#${item.id}<br><small>${fmtDia(item.data_criacao)}</small></td>
                    <td><strong>${esc(item.cliente_nome)}</strong><br><small>${esc(item.marca)} ${esc(item.modelo)} · ${esc(item.placa || 'sem placa')}</small></td>
                    <td>${esc(item.servico)}</td>
                    <td class="num"><strong>${fmtValor(item.valor)}</strong></td>
                </tr>`).join('');

        $('relatorioConteudo').innerHTML = `
            <h3>${titulos[tipo]}</h3>
            <p class="sub">${esc(empresa.nome_lavajato)} · emitido em ${fmtData(new Date().toISOString())}</p>
            <div class="rel-resumo">
                <div><span>Atendimentos</span><strong>${data.resumo.total_atendimentos || 0}</strong></div>
                <div class="fat"><span>Faturamento</span><strong>${fmtValor(data.resumo.faturamento_total)}</strong></div>
            </div>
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

const ROTULO_CURTO = { os: 'Atendimentos', clientes: 'Clientes', relatorios: 'Relatórios', usuarios: 'Usuários', config: 'Dados do lava-jato' };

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
        permissoes: Array.from($('uPermissoes').querySelectorAll('input:checked')).map(i => i.value)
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

function abrirModalSenha() {
    $('senhaForm').reset();
    abrirModal('modalSenha');
}

$('senhaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if ($('senhaNova').value !== $('senhaNova2').value) return toast('As duas novas senhas não são iguais.', 'erro');
    try {
        await api('/me/senha', { method: 'POST', body: { senha_atual: $('senhaAtual').value, nova_senha: $('senhaNova').value } });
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
    renderPreviewLogo(empresa.logo_url);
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
        logo_url: logoNova === undefined ? empresa.logo_url : logoNova
    };
    try {
        await api('/config', { method: 'PUT', body });
        Object.assign(empresa, body);
        aplicarEmpresa();
        fecharModal('modalConfig');
        toast('Dados do lava-jato salvos.');
    } catch (err) { toast(err.message, 'erro'); }
});

/* =========================================================
   Modais
   ========================================================= */

function abrirModal(id) {
    const modal = $(id);
    modal.style.display = 'flex';
    modal.classList.add('aberto');
    const foco = modal.querySelector('input:not([type=hidden]):not([disabled]), .close');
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
