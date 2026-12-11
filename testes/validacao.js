/*
 * Testes de validação do GestarCar (vistoria, fotos, agenda e link de agendamento).
 *
 * Uso:   node testes/validacao.js http://127.0.0.1:3001 [SENHA_MASTER]
 *
 * Cria lava-jatos de teste, testa tudo e, se a senha do master for informada, apaga o que criou.
 * Por segurança, SE RECUSA a rodar num servidor ligado ao Turso (produção).
 */

const BASE = (process.argv[2] || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const MASTER = process.argv[3] || '';
const SUFIXO = Date.now().toString(36).slice(-5);

let ok = 0, falhas = 0;
const criadas = [];

function check(nome, cond, detalhe = '') {
    if (cond) { ok++; console.log('  ✔ ' + nome); }
    else { falhas++; console.log('  ✘ ' + nome + (detalhe ? '  → ' + detalhe : '')); }
}

async function req(metodo, rota, corpo, token) {
    const r = await fetch(BASE + rota, {
        method: metodo,
        headers: { ...(corpo ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined
    });
    const tipo = r.headers.get('content-type') || '';
    const dados = tipo.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
    return { status: r.status, dados };
}

// JPEG mínimo válido (1x1), repetido para passar do tamanho mínimo aceito
const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=',
    'base64');
const fotoDataUrl = (extra = 2000) => 'data:image/jpeg;base64,' + Buffer.concat([JPEG.subarray(0, JPEG.length - 2), Buffer.alloc(extra), JPEG.subarray(-2)]).toString('base64');

function dataLocal(diasAFrente) {
    const d = new Date(Date.now() - 3 * 3600000 + diasAFrente * 86400000);
    return d.toISOString().slice(0, 10);
}

async function criarEmpresa(nome, usuario) {
    const r = await req('POST', '/api/cadastro', {
        empresa_nome: nome, nome: 'Teste Automático', usuario, senha: 'teste123',
        telefone: '(85) 99999-0000', aceite_termos: true
    });
    if (r.status !== 201) throw new Error(`Cadastro de ${nome} falhou: ${JSON.stringify(r.dados)}`);
    criadas.push(nome);
    return r.dados.token;
}

async function main() {
    console.log(`\nGestarCar · testes de validação em ${BASE}\n`);

    // ---------- Segurança: nunca em produção ----------
    const h = await req('GET', '/health');
    if (h.status !== 200) throw new Error('Servidor não respondeu em ' + BASE);
    if (h.dados.banco === 'turso') {
        console.log('PARADO: este servidor usa o Turso (produção). Rode só contra o ambiente de teste.');
        process.exit(2);
    }
    console.log('Ambiente: banco ' + h.dados.banco + ' (teste)\n');

    // ---------- Cadastro ----------
    console.log('Contas');
    const tA = await criarEmpresa(`Teste A ${SUFIXO}`, `testea${SUFIXO}`);
    const tB = await criarEmpresa(`Teste B ${SUFIXO}`, `testeb${SUFIXO}`);
    check('cria dois lava-jatos de teste', tA && tB);
    const me = await req('GET', '/api/me', null, tA);
    check('login e /me funcionam', me.status === 200 && me.dados.usuario.perfil === 'admin');

    // ---------- Vistoria ----------
    console.log('\nVistoria de entrada');
    const itens = await req('GET', '/api/checklist-itens', null, tA);
    check('lista de itens da vistoria', itens.status === 200 && itens.dados.includes('Arranhado') && itens.dados.length >= 8);
    const os = await req('POST', '/api/os', {
        cliente_nome: 'Cliente Teste', cliente_fone: '(85) 98888-1111', marca: 'Toyota', modelo: 'Corolla',
        placa: 'TST1A23', servico: 'Lavagem Completa', valor: 60,
        checklist: ['Batido', 'Arranhado', 'Item que não existe', 'Batido'], observacao_entrada: 'Risco na porta'
    }, tA);
    check('cria OS com vistoria', os.status === 201, JSON.stringify(os.dados));
    check('guarda só itens válidos e sem repetir', JSON.stringify(os.dados.checklist) === '["Batido","Arranhado"]', JSON.stringify(os.dados.checklist));
    check('guarda a observação', os.dados.observacao_entrada === 'Risco na porta');
    const osId = os.dados.id;
    const ed = await req('PUT', `/api/os/${osId}`, { cliente_nome: 'Cliente Teste', marca: 'Toyota', modelo: 'Corolla', servico: 'Lavagem', valor: 70 }, tA);
    check('editar OS sem mandar a vistoria mantém a vistoria', ed.status === 200 && ed.dados.checklist.length === 2 && ed.dados.observacao_entrada === 'Risco na porta');
    const ed2 = await req('PUT', `/api/os/${osId}`, { cliente_nome: 'Cliente Teste', marca: 'Toyota', modelo: 'Corolla', servico: 'Lavagem', valor: 70, checklist: ['Vidro trincado'], observacao_entrada: '' }, tA);
    check('editar a vistoria troca os itens', ed2.status === 200 && JSON.stringify(ed2.dados.checklist) === '["Vidro trincado"]' && !ed2.dados.observacao_entrada);

    // ---------- Fotos ----------
    console.log('\nFotos');
    const f1 = await req('POST', `/api/os/${osId}/fotos`, { tipo: 'antes', imagem: fotoDataUrl() }, tA);
    check('envia foto de antes', f1.status === 201 && f1.dados.tipo === 'antes', JSON.stringify(f1.dados));
    const f2 = await req('POST', `/api/os/${osId}/fotos`, { tipo: 'depois', imagem: fotoDataUrl() }, tA);
    check('envia foto de depois', f2.status === 201 && f2.dados.tipo === 'depois');
    for (let i = 0; i < 3; i++) await req('POST', `/api/os/${osId}/fotos`, { tipo: 'antes', imagem: fotoDataUrl() }, tA);
    const f5 = await req('POST', `/api/os/${osId}/fotos`, { tipo: 'antes', imagem: fotoDataUrl() }, tA);
    check('recusa a 5ª foto de antes (limite de 4)', f5.status === 400);
    const png = await req('POST', `/api/os/${osId}/fotos`, { tipo: 'depois', imagem: 'data:image/png;base64,iVBORw0KGgo=' }, tA);
    check('recusa imagem que não é JPEG', png.status === 400);
    const falsa = await req('POST', `/api/os/${osId}/fotos`, { tipo: 'depois', imagem: 'data:image/jpeg;base64,' + Buffer.alloc(3000, 65).toString('base64') }, tA);
    check('recusa arquivo disfarçado de JPEG', falsa.status === 400);
    const semOS = await req('POST', '/api/os/999999/fotos', { tipo: 'antes', imagem: fotoDataUrl() }, tA);
    check('recusa foto em OS que não existe', semOS.status === 404);
    const osComFotos = await req('GET', `/api/os/${osId}`, null, tA);
    check('OS lista as 5 fotos (4 antes + 1 depois)', osComFotos.dados.fotos?.length === 5, JSON.stringify(osComFotos.dados.fotos));
    const lista = await req('GET', '/api/os', null, tA);
    check('lista de atendimentos mostra a contagem de fotos', lista.dados.find(o => o.id === osId)?.n_fotos === 5);
    const img = await req('GET', `/api/fotos/${f1.dados.id}`, null, tA);
    check('abre a foto pelo painel', img.status === 200 && Buffer.isBuffer(img.dados) && img.dados[0] === 0xFF);
    const semLogin = await req('GET', `/api/fotos/${f1.dados.id}`);
    check('foto não abre sem login', semLogin.status === 401);
    const del = await req('DELETE', `/api/fotos/${f2.dados.id}`, null, tA);
    check('apaga foto', del.status === 200);
    const delDeNovo = await req('GET', `/api/fotos/${f2.dados.id}`, null, tA);
    check('foto apagada não abre mais', delDeNovo.status === 404);

    // ---------- Recibo PDF ----------
    console.log('\nRecibo em PDF');
    const pdf = await req('GET', new URL(osComFotos.dados.recibo_url).pathname);
    const txt = Buffer.isBuffer(pdf.dados) ? pdf.dados.toString('latin1') : '';
    check('recibo abre pelo link público', pdf.status === 200 && txt.startsWith('%PDF'));
    check('recibo traz a vistoria', txt.includes('(VISTORIA DE ENTRADA)') && txt.includes('(Vidro trincado)'));
    check('recibo traz as fotos de antes', txt.includes('(FOTOS DE ANTES)') && /\/P4 \d+ 0 R/.test(txt));
    const pdfFalso = await req('GET', `/recibo/1/${'0'.repeat(32)}.pdf`);
    check('link de recibo inventado não abre', pdfFalso.status === 404);

    // ---------- Agenda ----------
    console.log('\nAgenda');
    const amanha = dataLocal(1);
    const ag = await req('POST', '/api/agenda', {
        cliente_nome: 'Carlos Agenda', cliente_fone: '85977776666', placa: 'TST1A23', data: amanha, hora: '14:00', servico: 'Lavagem Completa + Motor'
    }, tA);
    check('cria agendamento', ag.status === 201 && ag.dados.status === 'marcado', JSON.stringify(ag.dados));
    check('acha o cliente pela placa', !!ag.dados.cliente_id);
    check('prepara o número do WhatsApp', ag.dados.whatsapp === '5585977776666');
    const semHora = await req('POST', '/api/agenda', { cliente_nome: 'X Y', data: amanha, hora: '25:00' }, tA);
    check('recusa horário inválido', semHora.status === 400);
    const semData = await req('POST', '/api/agenda', { cliente_nome: 'X Y', data: '2026-13-45', hora: '10:00' }, tA);
    check('recusa data inválida', semData.status === 400);
    const edA = await req('PUT', `/api/agenda/${ag.dados.id}`, { cliente_nome: 'Carlos Agenda', data: amanha, hora: '15:00', servico: 'Lavagem Simples' }, tA);
    check('edita agendamento', edA.status === 200 && edA.dados.hora === '15:00');
    const stBad = await req('POST', `/api/agenda/${ag.dados.id}/status`, { status: 'inventado' }, tA);
    check('recusa situação inválida', stBad.status === 400);
    const stFaltou = await req('POST', `/api/agenda/${ag.dados.id}/status`, { status: 'faltou' }, tA);
    const stReabre = await req('POST', `/api/agenda/${ag.dados.id}/status`, { status: 'marcado' }, tA);
    check('marca faltou e reabre', stFaltou.dados.status === 'faltou' && stReabre.dados.status === 'marcado');
    const osAg = await req('POST', '/api/os', {
        cliente_nome: 'Carlos Agenda', marca: 'Fiat', modelo: 'Toro', placa: 'TST1A23', servico: 'Lavagem Simples', valor: 40, agendamento_id: ag.dados.id
    }, tA);
    const listaAg = await req('GET', `/api/agenda?de=${amanha}&ate=${amanha}`, null, tA);
    const agDepois = listaAg.dados.itens.find(a => a.id === ag.dados.id);
    check('abrir OS pelo agendamento muda para "em atendimento" e liga a OS', agDepois?.status === 'chegou' && agDepois?.os_id === osAg.dados.id);

    // ---------- Configuração do link ----------
    console.log('\nConfiguração do link de agendamento');
    const slug = `teste-${SUFIXO}`;
    const cfgBase = { online: true, slug, abre: '08:00', fecha: '12:00', intervalo: 60, vagas: 1, dias: [0, 1, 2, 3, 4, 5, 6], servicos: ['Lavagem Simples', 'Lavagem Completa', 'Higienização de Bancos'] };
    const cfgErrada = await req('PUT', '/api/agenda-config', { ...cfgBase, abre: '18:00' }, tA);
    check('recusa fechar antes de abrir', cfgErrada.status === 400);
    const cfgInt = await req('PUT', '/api/agenda-config', { ...cfgBase, intervalo: 7 }, tA);
    check('recusa intervalo fora da lista', cfgInt.status === 400);
    const cfgDias = await req('PUT', '/api/agenda-config', { ...cfgBase, dias: [] }, tA);
    check('recusa sem nenhum dia de funcionamento', cfgDias.status === 400);
    const cfg = await req('PUT', '/api/agenda-config', cfgBase, tA);
    check('liga o agendamento online', cfg.status === 200 && cfg.dados.slug === slug && cfg.dados.link.endsWith('/agendar/' + slug));
    const conflito = await req('PUT', '/api/agenda-config', cfgBase, tB);
    check('outro lava-jato não pode usar o mesmo endereço', conflito.status === 409);
    const pagina = await fetch(BASE + '/agendar/' + slug);
    check('página pública de agendamento abre', pagina.status === 200 && (await pagina.text()).includes('Pedir este horário'));

    // ---------- Link público ----------
    console.log('\nPedidos pelo link');
    const info = await req('GET', '/api-publica/agenda/' + slug);
    check('link mostra o lava-jato e os serviços', info.status === 200 && info.dados.servicos.length === 3);
    const horas = await req('GET', `/api-publica/agenda/${slug}/horarios?data=${amanha}`);
    check('mostra os horários do dia (8h às 11h)', JSON.stringify(horas.dados.map(h => h.hora)) === '["08:00","09:00","10:00","11:00"]', JSON.stringify(horas.dados));
    const longe = await req('GET', `/api-publica/agenda/${slug}/horarios?data=${dataLocal(45)}`);
    check('não mostra horários depois de 30 dias', Array.isArray(longe.dados) && longe.dados.length === 0);
    const pedido = (extra) => req('POST', '/api-publica/agenda/' + slug, { nome: 'Cliente Link', telefone: '(85) 96666-5555', data: amanha, hora: '09:00', ...extra });
    const semServ = await pedido({});
    check('exige serviço marcado ou escrito', semServ.status === 400);
    const servFalso = await pedido({ servicos: ['Serviço inventado'] });
    check('recusa serviço fora da lista', servFalso.status === 400);
    const horaFora = await pedido({ servicos: ['Lavagem Simples'], hora: '13:00' });
    check('recusa horário fora do funcionamento', horaFora.status === 400);
    const semFone = await pedido({ servicos: ['Lavagem Simples'], telefone: '123' });
    check('exige WhatsApp com DDD', semFone.status === 400);
    const robo = await pedido({ servicos: ['Lavagem Simples'], site: 'http://spam' });
    check('campo invisível barra robô sem criar pedido', robo.status === 201);
    const p1 = await pedido({ servicos: ['Lavagem Completa', 'Higienização de Bancos'], outro_servico: 'Polimento do farol' });
    check('pedido com vários serviços e texto livre', p1.status === 201, JSON.stringify(p1.dados));
    const lotado = await pedido({ servicos: ['Lavagem Simples'] });
    check('horário com 1 vaga fica lotado (409)', lotado.status === 409);
    const horas2 = await req('GET', `/api-publica/agenda/${slug}/horarios?data=${amanha}`);
    check('horário ocupado aparece sem vaga', horas2.dados.find(h => h.hora === '09:00')?.livres === 0);
    const pend = await req('GET', '/api/agenda/pendentes', null, tA);
    check('painel avisa 1 pedido pendente', pend.dados.pedidos === 1, JSON.stringify(pend.dados));
    const agLista = await req('GET', `/api/agenda?de=${amanha}&ate=${amanha}`, null, tA);
    const ped = agLista.dados.pedidos[0];
    check('pedido junta os serviços', ped?.servico === 'Lavagem Completa + Higienização de Bancos + Polimento do farol', ped?.servico);
    check('pedido marcado como vindo do link', ped?.origem === 'online' && ped?.status === 'pedido');
    const aceito = await req('POST', `/api/agenda/${ped.id}/status`, { status: 'marcado' }, tA);
    check('aceitar o pedido', aceito.dados.status === 'marcado');
    const cfgOff = await req('PUT', '/api/agenda-config', { ...cfgBase, online: false }, tA);
    const off = await req('GET', '/api-publica/agenda/' + slug);
    check('com o link desligado, a página pública não aceita pedidos', cfgOff.status === 200 && off.status === 404);

    // ---------- Separação entre lava-jatos ----------
    console.log('\nSeparação entre lava-jatos');
    check('B não vê a OS de A', (await req('GET', `/api/os/${osId}`, null, tB)).status === 404);
    check('B não vê a foto de A', (await req('GET', `/api/fotos/${f1.dados.id}`, null, tB)).status === 404);
    check('B não apaga a foto de A', (await req('DELETE', `/api/fotos/${f1.dados.id}`, null, tB)).status === 404);
    check('B não altera o agendamento de A', (await req('POST', `/api/agenda/${ag.dados.id}/status`, { status: 'cancelado' }, tB)).status === 404);
    const agB = await req('GET', `/api/agenda?de=${amanha}&ate=${amanha}`, null, tB);
    check('agenda de B vem vazia', agB.dados.itens.length === 0 && agB.dados.pedidos.length === 0);

    // ---------- Permissões ----------
    console.log('\nPermissões');
    const func = await req('POST', '/api/usuarios', { nome: 'Funcionário Caixa', usuario: `caixa${SUFIXO}`, senha: 'teste123', permissoes: ['relatorios'] }, tA);
    const tF = (await req('POST', '/api/login', { usuario: `caixa${SUFIXO}`, senha: 'teste123' })).dados.token;
    check('funcionário sem "atendimentos" não usa a agenda', func.status === 201 && (await req('GET', '/api/agenda', null, tF)).status === 403);
    check('funcionário sem "atendimentos" não envia fotos', (await req('POST', `/api/os/${osId}/fotos`, { tipo: 'antes', imagem: fotoDataUrl() }, tF)).status === 403);
    check('funcionário sem "configurações" não mexe no link', (await req('PUT', '/api/agenda-config', cfgBase, tF)).status === 403);

    // ---------- Funções que já existiam continuam funcionando ----------
    console.log('\nFunções antigas (não podem ter quebrado)');
    const osSimples = await req('POST', '/api/os', { cliente_nome: 'Sem Vistoria', marca: 'VW', modelo: 'Gol', servico: 'Lavagem Simples', valor: 30 }, tA);
    check('OS sem vistoria e sem fotos continua funcionando', osSimples.status === 201 && osSimples.dados.checklist.length === 0);
    const pdfSimples = await req('GET', new URL(osSimples.dados.recibo_url).pathname);
    const txtSimples = Buffer.isBuffer(pdfSimples.dados) ? pdfSimples.dados.toString('latin1') : '';
    check('recibo sem vistoria sai normal, sem a parte de vistoria', txtSimples.startsWith('%PDF') && !txtSimples.includes('VISTORIA') && txtSimples.includes('(Total)'));
    const cli = await req('GET', '/api/clientes?q=Cliente', null, tA);
    check('busca de clientes', cli.status === 200 && cli.dados.some(c => c.nome === 'Cliente Teste'));
    const placa = await req('GET', '/api/veiculos/placa/TST1A23', null, tA);
    check('busca pela placa preenche o carro', placa.dados.encontrado === true);
    const caixa = await req('GET', '/api/relatorio/diario', null, tA);
    check('caixa do dia soma as OS', caixa.status === 200 && caixa.dados.resumo.total_atendimentos >= 3);
    const csvOS = await req('GET', '/api/exportar/os.csv', null, tA);
    check('exportar OS em planilha', csvOS.status === 200);
    const usuarios = await req('GET', '/api/usuarios', null, tA);
    check('lista de usuários', usuarios.status === 200 && usuarios.dados.length === 2);

    // ---------- Limpeza ----------
    if (MASTER) {
        console.log('\nLimpeza');
        const m = await req('POST', '/api-master/login', { senha: MASTER });
        if (m.status === 200) {
            const lista = await req('GET', '/api-master/empresas', null, m.dados.token);
            for (const nome of criadas) {
                const e = lista.dados.empresas.find(x => x.nome === nome);
                if (e) await req('PUT', `/api-master/empresas/${e.id}`, { acao: 'excluir', confirmar_nome: nome }, m.dados.token);
            }
            const depois = await req('GET', '/api-master/empresas', null, m.dados.token);
            check('apaga os lava-jatos de teste', !depois.dados.empresas.some(e => criadas.includes(e.nome)));
        } else {
            console.log('  (senha do master incorreta: os lava-jatos de teste ficaram criados)');
        }
    }

    console.log(`\n${falhas ? '✘' : '✔'} ${ok} testes passaram, ${falhas} falharam.\n`);
    process.exit(falhas ? 1 : 0);
}

main().catch(e => { console.error('\nErro ao rodar os testes:', e.message); process.exit(1); });
