/*
 * Gerador de recibo em PDF, sem dependências.
 * Usa as fontes padrão Helvetica / Helvetica-Bold (embutidas em todo leitor de PDF)
 * com codificação WinAnsi, que cobre os acentos do português.
 */

// Larguras (unidades /1000) das fontes padrão, caracteres 32..126
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];

// Letras acentuadas usam a largura da letra base
const BASE = { 'á':'a','à':'a','â':'a','ã':'a','ä':'a','é':'e','ê':'e','è':'e','í':'i','î':'i','ó':'o','ô':'o','õ':'o','ö':'o','ú':'u','ü':'u','ç':'c','ñ':'n',
               'Á':'A','À':'A','Â':'A','Ã':'A','É':'E','Ê':'E','Í':'I','Ó':'O','Ô':'O','Õ':'O','Ú':'U','Ü':'U','Ç':'C','Ñ':'N' };

// Caracteres fora do Latin-1 que existem no WinAnsi
const WINANSI_EXTRA = { '€':0x80,'‚':0x82,'„':0x84,'…':0x85,'•':0x95,'–':0x96,'—':0x97,'‘':0x91,'’':0x92,'“':0x93,'”':0x94,'™':0x99 };

function largura(texto, tamanho, negrito) {
    const tab = negrito ? W_BOLD : W_REG;
    let w = 0;
    for (const ch of String(texto)) {
        const c = BASE[ch] || ch;
        const code = c.charCodeAt(0);
        w += (code >= 32 && code <= 126) ? tab[code - 32] : 556;
    }
    return w * tamanho / 1000;
}

// Texto -> bytes WinAnsi escapados para string literal de PDF
function literal(texto) {
    let out = '';
    for (const ch of String(texto)) {
        let code = ch.charCodeAt(0);
        if (WINANSI_EXTRA[ch]) code = WINANSI_EXTRA[ch];
        else if (code > 255) code = 63; // '?'
        if (code === 40 || code === 41 || code === 92) out += '\\' + String.fromCharCode(code);
        else if (code < 32 || code > 126) out += '\\' + code.toString(8).padStart(3, '0');
        else out += String.fromCharCode(code);
    }
    return '(' + out + ')';
}

function quebrarLinhas(texto, maxLargura, tamanho, negrito) {
    const palavras = String(texto || '').split(/\s+/).filter(Boolean);
    const linhas = [];
    let atual = '';
    for (const p of palavras) {
        const teste = atual ? atual + ' ' + p : p;
        if (largura(teste, tamanho, negrito) <= maxLargura || !atual) atual = teste;
        else { linhas.push(atual); atual = p; }
    }
    if (atual) linhas.push(atual);
    return linhas.length ? linhas : [''];
}

const COR = {
    asfalto: [0.094, 0.133, 0.184],
    suave: [0.365, 0.42, 0.494],
    mercosul: [0.043, 0.239, 0.569],
    linha: [0.851, 0.882, 0.925],
    caixa: [0.059, 0.482, 0.325]
};
const rgb = (c, op) => `${c.map(v => v.toFixed(3)).join(' ')} ${op}`;

/**
 * Gera o PDF do recibo.
 * dados: { empresa, telefoneEmpresa, os: {id, data, cliente_nome, cliente_fone, marca, modelo, placa, servico, valor, operador} }
 */
function gerarReciboPDF(dados) {
    const LARG = 260;           // ~92 mm: lê bem no celular
    const M = 20;               // margem
    const UTIL = LARG - M * 2;
    const ops = [];             // comandos de desenho, y medido de cima para baixo
    let y = M;

    const texto = (t, x, yTopo, tam, negrito = false, cor = COR.asfalto) =>
        ops.push({ k: 't', t, x, y: yTopo + tam * 0.8, tam, negrito, cor });
    const centro = (t, yTopo, tam, negrito, cor) =>
        texto(t, (LARG - largura(t, tam, negrito)) / 2, yTopo, tam, negrito, cor);
    const direita = (t, yTopo, tam, negrito, cor) =>
        texto(t, LARG - M - largura(t, tam, negrito), yTopo, tam, negrito, cor);
    const tracejado = (yy) => ops.push({ k: 'dash', y: yy });

    const os = dados.os;

    // Cabeçalho
    for (const l of quebrarLinhas(dados.empresa, UTIL, 15, true)) { centro(l, y, 15, true); y += 18; }
    if (dados.telefoneEmpresa) { centro(dados.telefoneEmpresa, y, 8.5, false, COR.suave); y += 12; }
    centro(`Recibo de serviço · OS #${os.id}`, y, 8.5, false, COR.suave); y += 16;
    tracejado(y); y += 14;

    // Placa Mercosul
    if (os.placa) {
        const pw = 112, ph = 40, px = (LARG - pw) / 2;
        ops.push({ k: 'placa', x: px, y, w: pw, h: ph, placa: os.placa });
        y += ph + 14;
    }

    // Linhas de informação
    const linhas = [
        ['Data', os.data],
        ['Cliente', os.cliente_nome],
        os.cliente_fone ? ['Telefone', os.cliente_fone] : null,
        ['Veículo', `${os.marca} ${os.modelo}`.trim()],
        ['Serviço', os.servico],
        os.operador ? ['Atendente', os.operador] : null
    ].filter(Boolean);

    for (const [rot, val] of linhas) {
        texto(rot, M, y, 9, false, COR.suave);
        const larguraValor = UTIL - 70;
        const partes = quebrarLinhas(val, larguraValor, 9, true);
        partes.forEach((p, i) => direita(p, y + i * 12, 9, true));
        y += Math.max(1, partes.length) * 12 + 5;
    }

    y += 4; tracejado(y); y += 14;
    texto('Total', M, y + 4, 11, true);
    direita(dados.valorFormatado, y, 18, true, COR.caixa);
    y += 30;
    centro('Obrigado pela preferência!', y, 8.5, false, COR.suave); y += 12;
    centro('Emitido pelo GestarCar', y, 7, false, COR.linha.map(v => v - 0.25)); y += 10;

    const ALT = Math.ceil(y + M);
    const Y = (yy) => (ALT - yy).toFixed(2); // converte para coordenada PDF

    // Monta o stream
    let s = '';
    for (const o of ops) {
        if (o.k === 't') {
            s += `BT ${rgb(o.cor, 'rg')} /${o.negrito ? 'F2' : 'F1'} ${o.tam} Tf ${o.x.toFixed(2)} ${Y(o.y)} Td ${literal(o.t)} Tj ET\n`;
        } else if (o.k === 'dash') {
            s += `q ${rgb(COR.linha, 'RG')} 1 w [3 3] 0 d ${M} ${Y(o.y)} m ${LARG - M} ${Y(o.y)} l S Q\n`;
        } else if (o.k === 'placa') {
            const faixa = 11;
            // contorno branco com borda escura
            s += `q 1 1 1 rg ${rgb(COR.asfalto, 'RG')} 2 w ${o.x} ${Y(o.y + o.h)} ${o.w} ${o.h} re B Q\n`;
            // faixa azul
            s += `q ${rgb(COR.mercosul, 'rg')} ${o.x + 1} ${Y(o.y + faixa + 1)} ${o.w - 2} ${faixa} re f Q\n`;
            const tb = 'BRASIL', tbs = 6.5;
            s += `BT 1 1 1 rg /F2 ${tbs} Tf ${(o.x + (o.w - largura(tb, tbs, true)) / 2).toFixed(2)} ${Y(o.y + 9.2)} Td ${literal(tb)} Tj ET\n`;
            let tam = 19;
            while (largura(o.placa, tam, true) > o.w - 12 && tam > 10) tam -= 1;
            s += `BT ${rgb(COR.asfalto, 'rg')} /F2 ${tam} Tf ${(o.x + (o.w - largura(o.placa, tam, true)) / 2).toFixed(2)} ${Y(o.y + faixa + 2 + (o.h - faixa - 2) / 2 + tam * 0.35)} Td ${literal(o.placa)} Tj ET\n`;
        }
    }

    const conteudo = Buffer.from(s, 'latin1');
    const objetos = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${LARG} ${ALT}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
        null // stream
    ];

    const partes = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets = [];
    let pos = partes[0].length;
    objetos.forEach((obj, i) => {
        offsets.push(pos);
        let buf;
        if (obj === null) {
            buf = Buffer.concat([
                Buffer.from(`${i + 1} 0 obj\n<< /Length ${conteudo.length} >>\nstream\n`, 'latin1'),
                conteudo,
                Buffer.from('\nendstream\nendobj\n', 'latin1')
            ]);
        } else {
            buf = Buffer.from(`${i + 1} 0 obj\n${obj}\nendobj\n`, 'latin1');
        }
        partes.push(buf);
        pos += buf.length;
    });

    const xrefPos = pos;
    let xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
    partes.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(partes);
}

module.exports = { gerarReciboPDF };
