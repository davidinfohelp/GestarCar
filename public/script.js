let logoBase64 = '';
let nomeLavajatoAtual = 'GestarCar';
let listaCompleta = [];
let ultimoIdCriado = null;

const usuarioLogado = localStorage.getItem('gestarcar_user');
const perfilLogado = localStorage.getItem('gestarcar_perfil');

/* ---------- Utilidades ---------- */

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtValor = (v) => moeda.format(Number(v) || 0);

function esc(texto) {
    return String(texto ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

// SQLite grava CURRENT_TIMESTAMP em UTC sem fuso: força leitura como UTC
function dataOS(str) {
    if (!str) return new Date();
    return new Date(str.includes('T') ? str : str.replace(' ', 'T') + 'Z');
}

function fmtData(str) {
    return dataOS(str).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function fmtHoraCurta(str) {
    const d = dataOS(str);
    const hoje = new Date();
    if (d.toDateString() === hoje.toDateString()) {
        return 'hoje, ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function placaMini(placa, extraClasse = '') {
    const p = (placa || '').trim();
    const classe = !p ? 'vazia' : (p.length > 7 ? 'longa' : '');
    return `<span class="placa-mini ${classe} ${extraClasse}"><span>${p ? esc(p) : 'SEM PLACA'}</span></span>`;
}

function toast(msg, tipo = 'ok') {
    const area = document.getElementById('toastArea');
    if (!area) return alert(msg);
    const el = document.createElement('div');
    el.className = 'toast' + (tipo === 'erro' ? ' erro' : '');
    el.textContent = msg;
    area.appendChild(el);
    setTimeout(() => el.remove(), 3500);
}

/* ---------- Sessão ---------- */

if (!usuarioLogado) {
    window.location.href = 'login.html';
} else {
    document.getElementById('userInfo').textContent = usuarioLogado;
    document.getElementById('userPerfil').textContent =
        perfilLogado === 'admin' ? 'Administrador' : 'Operador';

    if (perfilLogado === 'admin') {
        document.getElementById('adminPanel').style.display = 'block';
        atualizarCaixaHoje();
    }
    carregarConfiguracoesLavajato();
}

function logout() {
    localStorage.clear();
    window.location.href = 'login.html';
}

async function carregarConfiguracoesLavajato() {
    try {
        const res = await fetch(`/api/configuracoes/${encodeURIComponent(usuarioLogado)}`);
        const data = await res.json();
        if (res.ok) {
            nomeLavajatoAtual = data.nome_lavajato || 'Lava-jato';
            logoBase64 = data.logo_url || '';
            document.getElementById('tituloTopo').textContent = nomeLavajatoAtual;
            document.title = `${nomeLavajatoAtual} · GestarCar`;
            if (logoBase64) {
                document.getElementById('marcaLogo').innerHTML = `<img src="${esc(logoBase64)}" alt="">`;
            }
        }
    } catch (err) {
        console.error('Erro ao carregar configurações');
    }
}

async function atualizarCaixaHoje() {
    try {
        const res = await fetch('/api/relatorio/diario');
        const data = await res.json();
        document.getElementById('hojeQtd').textContent = data.resumo.total_atendimentos || 0;
        document.getElementById('hojeValor').textContent = fmtValor(data.resumo.faturamento_total);
    } catch (err) {
        console.error('Erro ao carregar caixa do dia');
    }
}

/* ---------- Placa: formata enquanto digita ---------- */

const inputPlaca = document.getElementById('placa');
if (inputPlaca) {
    inputPlaca.addEventListener('input', () => {
        let v = inputPlaca.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
        // Placa antiga (ABC1234) ganha hífen; Mercosul (ABC1D23) fica sem
        if (/^[A-Z]{3}\d{4}$/.test(v)) v = v.slice(0, 3) + '-' + v.slice(3);
        inputPlaca.value = v;
    });
}

/* ---------- Nova OS ---------- */

const osForm = document.getElementById('osForm');
if (osForm) {
    osForm.addEventListener('submit', async (e) => {
        e.preventDefault();

        const checkboxes = document.querySelectorAll('input[name="servicoCheckbox"]:checked');
        const servicos = Array.from(checkboxes).map(cb => cb.value);
        const extra = document.getElementById('servicoPersonalizado').value.trim();
        if (extra) servicos.push(extra);

        if (servicos.length === 0) {
            toast('Escolha pelo menos um serviço ou escreva em "Outro serviço".', 'erro');
            return;
        }

        const dadosOS = {
            cliente_nome: document.getElementById('cliente_nome').value.trim(),
            cliente_fone: document.getElementById('cliente_fone').value.trim(),
            marca: document.getElementById('marca').value.trim(),
            modelo: document.getElementById('modelo').value.trim(),
            placa: document.getElementById('placa').value.toUpperCase(),
            servico: servicos.join(' + '),
            valor: parseFloat(document.getElementById('valor').value),
            operador: usuarioLogado
        };

        const btn = document.getElementById('btnGerar');
        btn.disabled = true;
        btn.textContent = 'Gerando…';

        try {
            const res = await fetch('/api/os', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(dadosOS)
            });
            const resultado = await res.json();

            if (res.ok && resultado.id) {
                toast(`Ordem de serviço #${resultado.id} gerada.`);
                osForm.reset();
                ultimoIdCriado = resultado.id;
                await carregarListaOS();
                if (perfilLogado === 'admin') atualizarCaixaHoje();
                abrirRecibo(resultado.id);
            } else {
                toast(resultado.error || 'Não foi possível gravar a OS. Tente de novo.', 'erro');
            }
        } catch (err) {
            toast('Sem conexão com o servidor. A OS não foi gravada.', 'erro');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Gerar ordem de serviço';
        }
    });
}

/* ---------- Lista de atendimentos ---------- */

async function carregarListaOS() {
    try {
        const res = await fetch('/api/os');
        listaCompleta = await res.json();
        renderLista();
    } catch (err) {
        document.getElementById('contagemOS').textContent = 'Não foi possível carregar os atendimentos.';
    }
}

function renderLista() {
    const ul = document.getElementById('listaOS');
    const termo = (document.getElementById('buscaOS').value || '').trim().toLowerCase();
    const termoPlaca = termo.replace(/[^a-z0-9]/g, '');

    const lista = !termo ? listaCompleta : listaCompleta.filter(os => {
        const alvo = `${os.cliente_nome} ${os.marca} ${os.modelo} ${os.servico} #${os.id}`.toLowerCase();
        const placa = (os.placa || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return alvo.includes(termo) || (termoPlaca && placa.includes(termoPlaca));
    });

    const total = listaCompleta.length;
    document.getElementById('contagemOS').textContent = termo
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

const buscaOS = document.getElementById('buscaOS');
if (buscaOS) buscaOS.addEventListener('input', renderLista);

/* ---------- Recibo ---------- */

async function abrirRecibo(id) {
    try {
        const res = await fetch(`/api/os/${id}`);
        const os = await res.json();
        if (!res.ok) return toast('Ordem de serviço não encontrada.', 'erro');

        document.getElementById('reciboConteudo').innerHTML = `
            <div class="recibo-timbrado">
                <div class="recibo-header">
                    ${logoBase64 ? `<img src="${esc(logoBase64)}" alt="Logo"><br>` : ''}
                    <h2>${esc(nomeLavajatoAtual)}</h2>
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
            </div>
        `;
        abrirModal('modalRecibo');
    } catch (err) {
        toast('Não foi possível abrir o recibo.', 'erro');
    }
}

/* ---------- Relatórios ---------- */

async function abrirRelatorio(tipo) {
    try {
        const res = await fetch(`/api/relatorio/${tipo}`);
        const data = await res.json();
        const titulos = { diario: 'Caixa diário', semanal: 'Últimos 7 dias', mensal: 'Últimos 30 dias' };

        const linhas = data.itens.length === 0
            ? `<tr><td colspan="4" style="text-align:center; color:var(--texto-suave); padding:28px;">Nenhum atendimento neste período.</td></tr>`
            : data.itens.map(item => `
                <tr>
                    <td>#${item.id}</td>
                    <td><strong>${esc(item.cliente_nome)}</strong><br><small>${esc(item.marca)} ${esc(item.modelo)} · ${esc(item.placa || 'sem placa')}</small></td>
                    <td>${esc(item.servico)}</td>
                    <td class="num"><strong>${fmtValor(item.valor)}</strong></td>
                </tr>`).join('');

        document.getElementById('relatorioConteudo').innerHTML = `
            <h3>${titulos[tipo]}</h3>
            <p class="sub">${esc(nomeLavajatoAtual)} · emitido em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</p>
            <div class="rel-resumo">
                <div><span>Atendimentos</span><strong>${data.resumo.total_atendimentos || 0}</strong></div>
                <div class="fat"><span>Faturamento</span><strong>${fmtValor(data.resumo.faturamento_total)}</strong></div>
            </div>
            <div class="rel-scroll">
                <table class="rel-tabela">
                    <thead><tr><th>OS</th><th>Cliente e veículo</th><th>Serviços</th><th class="num">Valor</th></tr></thead>
                    <tbody>${linhas}</tbody>
                </table>
            </div>
        `;
        abrirModal('modalRelatorio');
    } catch (err) {
        toast('Não foi possível carregar o relatório.', 'erro');
    }
}

/* ---------- Configurações ---------- */

function renderPreviewLogo(src) {
    document.getElementById('logoPreview').innerHTML = src
        ? `<img src="${esc(src)}" alt="Logo atual"><span>Logo atual. Escolha outra imagem para trocar.</span>`
        : `<div class="sem-logo">sem logo</div><span>Nenhuma logo enviada ainda.</span>`;
}

function abrirModalConfig() {
    document.getElementById('inputNomeLavajato').value = nomeLavajatoAtual;
    document.getElementById('inputLogoFile').value = '';
    renderPreviewLogo(logoBase64);
    abrirModal('modalConfig');
}

const inputLogo = document.getElementById('inputLogoFile');
if (inputLogo) {
    inputLogo.addEventListener('change', () => {
        if (!inputLogo.files.length) return renderPreviewLogo(logoBase64);
        const reader = new FileReader();
        reader.onload = (ev) => renderPreviewLogo(ev.target.result);
        reader.readAsDataURL(inputLogo.files[0]);
    });
}

const configForm = document.getElementById('configForm');
if (configForm) {
    configForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const novoNome = document.getElementById('inputNomeLavajato').value.trim();
        const fileInput = document.getElementById('inputLogoFile');

        if (fileInput.files.length > 0) {
            const reader = new FileReader();
            reader.onload = (ev) => salvarConfigServer(novoNome, ev.target.result);
            reader.readAsDataURL(fileInput.files[0]);
        } else {
            salvarConfigServer(novoNome, logoBase64);
        }
    });
}

async function salvarConfigServer(nome, logo) {
    try {
        const res = await fetch('/api/configuracoes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ usuario: usuarioLogado, nome_lavajato: nome, logo_url: logo })
        });
        if (res.ok) {
            fecharModal('modalConfig');
            await carregarConfiguracoesLavajato();
            toast('Alterações salvas.');
        } else {
            toast('Não foi possível salvar. Tente de novo.', 'erro');
        }
    } catch (err) {
        toast('Sem conexão com o servidor. Nada foi salvo.', 'erro');
    }
}

/* ---------- Modais ---------- */

function abrirModal(id) {
    const modal = document.getElementById(id);
    modal.style.display = 'flex';
    modal.classList.add('aberto');
    const foco = modal.querySelector('.close');
    if (foco) foco.focus();
}

function fecharModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.style.display = 'none';
    modal.classList.remove('aberto');
}

document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', (e) => { if (e.target === modal) fecharModal(modal.id); });
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('.modal.aberto').forEach(m => fecharModal(m.id));
});

carregarListaOS();
