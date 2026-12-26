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
        telefone: '(85) 99999-0000', email: `${usuario}@example.com`, aceite_termos: true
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

    // ---------- Caixa ----------
    console.log('\nCaixa');
    const tC = await criarEmpresa(`Teste C ${SUFIXO}`, `testec${SUFIXO}`);
    const novaOS = async (valor, forma_pagamento, extra = {}) => (await req('POST', '/api/os',
        { cliente_nome: 'Cliente Caixa', cliente_fone: '85988887777', marca: 'Fiat', modelo: 'Uno', servico: 'Serviço que eu escrevi', valor, forma_pagamento, ...extra }, tC)).dados;
    const verCaixa = async () => (await req('GET', '/api/caixa', null, tC)).dados;
    const oPix = await novaOS(50, 'pix'), oDin = await novaOS(30.1, 'dinheiro'), oAb = await novaOS(80, 'a_receber');
    check('serviço livre e valor livre continuam', oPix.servico === 'Serviço que eu escrevi' && oPix.valor === 50);
    check('recusa forma de pagamento inventada', (await req('POST', '/api/os', { cliente_nome: 'X', marca: 'a', modelo: 'b', servico: 'c', valor: 1, forma_pagamento: 'fiado' }, tC)).status === 400);
    let cx = await verCaixa();
    check('recebido soma só o que foi pago', cx.resumo.recebido === 80.1 && cx.resumo.faturamento_total === 160.1, JSON.stringify(cx.resumo));
    check('a receber fica separado', cx.resumo.a_receber.total === 80 && cx.a_receber.length === 1);
    const pdfAb = (await req('GET', new URL(oAb.recibo_url).pathname)).dados.toString('latin1');
    check('recibo não pago mostra "A pagar"', pdfAb.includes('(A pagar)'));
    const rec = await Promise.all([1, 2].map(() => req('POST', `/api/os/${oAb.id}/receber`, { forma_pagamento: 'dinheiro' }, tC)));
    check('receber duas vezes ao mesmo tempo conta só uma', rec.map(r => r.status).sort().join() === '200,409', rec.map(r => r.status).join());
    cx = await verCaixa();
    check('depois de receber, entra no caixa', cx.resumo.recebido === 160.1 && cx.resumo.a_receber.total === 0);
    check('despesa exige valor', (await req('POST', '/api/caixa/despesas', { descricao: 'Shampoo', valor: 0, forma: 'dinheiro' }, tC)).status === 400);
    const desp = await req('POST', '/api/caixa/despesas', { descricao: 'Shampoo', valor: 20, forma: 'dinheiro' }, tC);
    const despPix = await req('POST', '/api/caixa/despesas', { descricao: 'Internet', valor: 10, forma: 'pix' }, tC);
    const fech = await req('POST', '/api/caixa/fechar', { fundo: 100, contado: 185.1 }, tC);
    check('fechamento: 100 + 110,10 - 20 = 190,10 e faltam 5', fech.dados.esperado === 190.1 && fech.dados.diferenca === -5, JSON.stringify(fech.dados));
    check('fechamento recém-feito não aparece como alterado', (await verCaixa()).fechamento.mudou === false);
    check('cancelar exige motivo', (await req('POST', `/api/os/${oDin.id}/cancelar`, { motivo: '' }, tC)).status === 400);
    check('cancela a OS', (await req('POST', `/api/os/${oDin.id}/cancelar`, { motivo: 'Lançado em dobro' }, tC)).status === 200);
    cx = await verCaixa();
    check('cancelada sai do caixa e avisa que mudou depois de fechado', cx.resumo.recebido === 130 && cx.resumo.total_atendimentos === 2 && cx.fechamento.mudou === true);
    check('OS cancelada não pode ser editada', (await req('PUT', `/api/os/${oDin.id}`, { cliente_nome: 'X', marca: 'a', modelo: 'b', servico: 'c', valor: 1 }, tC)).status === 400);
    check('recibo cancelado avisa', (await req('GET', new URL(oDin.recibo_url).pathname)).dados.toString('latin1').includes('CANCELADO'));
    const cliC = (await req('GET', '/api/clientes?q=Caixa', null, tC)).dados[0];
    check('total do cliente ignora a cancelada', cliC.total_gasto === 130 && cliC.visitas === 2, JSON.stringify(cliC));
    await req('POST', `/api/os/${oDin.id}/reativar`, {}, tC);
    await req('DELETE', `/api/caixa/despesas/${despPix.dados.id}`, null, tC);
    cx = await verCaixa();
    check('reativar e excluir despesa refazem a conta', cx.resumo.recebido === 160.1 && cx.resumo.despesas === 20 && cx.resumo.saldo === 140.1 && desp.status === 201);
    const edPg = await req('PUT', `/api/os/${oPix.id}`, { cliente_nome: 'Cliente Caixa', marca: 'Fiat', modelo: 'Uno', servico: 'Lavagem', valor: 50 }, tC);
    check('editar sem mandar o pagamento mantém o pagamento', edPg.dados.forma_pagamento === 'pix');
    check('não abre o caixa de amanhã', (await req('GET', '/api/caixa?data=' + dataLocal(1), null, tC)).status === 400);
    check('busca no histórico pelo carro', (await req('GET', '/api/os?q=fiat uno', null, tC)).dados.length === 3);
    check('busca pelo número da OS', (await req('GET', `/api/os?q=%23${oPix.id}`, null, tC)).dados.some(o => o.id === oPix.id));

    // ---------- Pátio ----------
    console.log('\nPátio');
    const patio = async () => (await req('GET', '/api/patio', null, tC)).dados;
    check('OS nova entra em "aguardando"', (await patio()).filter(o => o.etapa === 'aguardando').length === 3);
    await req('POST', `/api/os/${oPix.id}/etapa`, { etapa: 'pronto' }, tC);
    check('muda de etapa', (await patio()).find(o => o.id === oPix.id).etapa === 'pronto');
    check('recusa etapa inventada', (await req('POST', `/api/os/${oPix.id}/etapa`, { etapa: 'voando' }, tC)).status === 400);
    await req('POST', `/api/os/${oPix.id}/etapa`, { etapa: 'entregue' }, tC);
    check('entregue sai do pátio', !(await patio()).some(o => o.id === oPix.id));
    check('limpar não mexe nos carros de hoje', (await req('POST', '/api/patio/limpar', {}, tC)).dados.quantidade === 0 && (await patio()).length === 2);

    // ---------- Produtos ----------
    console.log('\nVenda de produtos');
    check('vem desligada', (await req('GET', '/api/produtos', null, tC)).status === 403);
    await req('PUT', '/api/config', { nome_lavajato: `Teste C ${SUFIXO}`, vende_produtos: true }, tC);
    const agua = (await req('POST', '/api/produtos', { nome: 'Água', preco: 3.5, estoque: 5 }, tC)).dados.id;
    const tapete = (await req('POST', '/api/produtos', { nome: 'Tapete', preco: 40, estoque: '' }, tC)).dados.id;
    const vender = (itens, forma_pagamento = 'pix') => req('POST', '/api/vendas', { itens, forma_pagamento }, tC);
    const estoque = async () => (await req('GET', '/api/produtos', null, tC)).dados.find(p => p.id === agua).estoque;
    const v1 = await vender([{ id: agua, quantidade: 2, preco: 0.01 }, { id: tapete, quantidade: 1 }]);
    check('venda usa o preço do cadastro', v1.dados.total === 47, JSON.stringify(v1.dados));
    check('baixa o estoque', await estoque() === 3);
    check('recusa vender mais do que tem e devolve o resto', (await vender([{ id: tapete, quantidade: 1 }, { id: agua, quantidade: 9 }])).status === 409 && await estoque() === 3);
    check('recusa quantidade negativa', (await vender([{ id: agua, quantidade: -1 }])).status === 400);
    check('recusa venda sem pagamento', (await vender([{ id: agua, quantidade: 1 }], 'a_receber')).status === 400);
    const disputa = await Promise.all([1, 2].map(() => vender([{ id: agua, quantidade: 2 }])));
    check('duas vendas ao mesmo tempo não deixam o estoque negativo', disputa.map(r => r.status).sort().join() === '201,409' && await estoque() === 1);
    check('venda entra no caixa', (await verCaixa()).resumo.vendas_produtos === 54);
    await req('POST', `/api/vendas/${v1.dados.id}/cancelar`, { motivo: 'Cliente desistiu' }, tC);
    check('cancelar a venda devolve o estoque e sai do caixa', await estoque() === 3 && (await verCaixa()).resumo.vendas_produtos === 7);
    await req('PUT', '/api/config', { nome_lavajato: `Teste C ${SUFIXO}` }, tC);
    check('salvar os dados pela tela antiga não desliga as vendas', (await req('GET', '/api/produtos', null, tC)).status === 200);

    await req('POST', '/api/usuarios', { nome: 'Lavador', usuario: `lava${SUFIXO}`, senha: 'teste123', permissoes: ['os'] }, tC);
    const tL = (await req('POST', '/api/login', { usuario: `lava${SUFIXO}`, senha: 'teste123' })).dados.token;
    check('funcionário comum não cancela, não vê o caixa e não lança despesa',
        (await req('POST', `/api/os/${oPix.id}/cancelar`, { motivo: 'teste' }, tL)).status === 403 &&
        (await req('GET', '/api/caixa', null, tL)).status === 403 &&
        (await req('POST', '/api/caixa/despesas', { descricao: 'aaa', valor: 1, forma: 'pix' }, tL)).status === 403);
    check('funcionário comum usa o pátio', (await req('GET', '/api/patio', null, tL)).status === 200);
    check('B não vê o pátio nem cancela a OS de C', (await req('GET', '/api/patio', null, tB)).dados.length === 0 &&
        (await req('POST', `/api/os/9999/cancelar`, { motivo: 'teste' }, tB)).status === 404);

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
