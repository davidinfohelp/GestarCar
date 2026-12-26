/*
 * Gerador de recibo em PDF, sem dependências.
 * Usa as fontes padrão Helvetica / Helvetica-Bold (embutidas em todo leitor de PDF)
 * com codificação WinAnsi, que cobre os acentos do português.
 */

const zlib = require('zlib');

/*
 * Converte a logo (data URL PNG ou JPEG) em objetos de imagem do PDF.
 * PNG: descompacta, desfaz os filtros de linha e separa a transparência (SMask).
 * JPEG: vai direto (DCTDecode). Qualquer formato não suportado é ignorado.
 */
function imagemDaLogo(dataUrl) {
    try {
        const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(String(dataUrl || ''));
        if (!m) return null;
        const buf = Buffer.from(m[2], 'base64');
        return m[1].toLowerCase() === 'png' ? lerPNG(buf) : lerJPEG(buf);
    } catch (e) {
        return null;
    }
}

function lerJPEG(buf) {
    let i = 2;
    while (i < buf.length) {
        if (buf[i] !== 0xFF) return null;
        const marcador = buf[i + 1];
        const tam = buf.readUInt16BE(i + 2);
        if (marcador >= 0xC0 && marcador <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marcador)) {
            const h = buf.readUInt16BE(i + 5), w = buf.readUInt16BE(i + 7), comps = buf[i + 9];
            return { w, h, filtro: 'DCTDecode', dados: buf, cor: comps === 1 ? 'DeviceGray' : comps === 4 ? 'DeviceCMYK' : 'DeviceRGB' };
        }
        i += 2 + tam;
    }
    return null;
}

function lerPNG(buf) {
    if (buf.readUInt32BE(0) !== 0x89504E47) return null;
    let p = 8, w, h, prof, tipo, entrel;
    const idat = [];
    while (p < buf.length) {
        const len = buf.readUInt32BE(p);
        const chunk = buf.toString('latin1', p + 4, p + 8);
        const dados = buf.subarray(p + 8, p + 8 + len);
        if (chunk === 'IHDR') {
            w = dados.readUInt32BE(0); h = dados.readUInt32BE(4);
            prof = dados[8]; tipo = dados[9]; entrel = dados[12];
        } else if (chunk === 'IDAT') idat.push(dados);
        else if (chunk === 'IEND') break;
        p += 12 + len;
    }
    // suportado: 8 bits, sem entrelaçamento, cinza/RGB com ou sem alfa
    const canais = { 0: 1, 2: 3, 4: 2, 6: 4 }[tipo];
    if (prof !== 8 || entrel !== 0 || !canais) return null;

    const cru = zlib.inflateSync(Buffer.concat(idat));
    const linha = w * canais;
    const px = Buffer.alloc(linha * h);
    let anterior = Buffer.alloc(linha);
    for (let y = 0; y < h; y++) {
        const filtro = cru[y * (linha + 1)];
        const ent = cru.subarray(y * (linha + 1) + 1, (y + 1) * (linha + 1));
        const atual = px.subarray(y * linha, (y + 1) * linha);
        for (let x = 0; x < linha; x++) {
            const a = x >= canais ? atual[x - canais] : 0;
            const b = anterior[x];
            const c = x >= canais ? anterior[x - canais] : 0;
            let v = ent[x];
            if (filtro === 1) v += a;
            else if (filtro === 2) v += b;
            else if (filtro === 3) v += (a + b) >> 1;
            else if (filtro === 4) {
                const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
                v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
            }
            atual[x] = v & 0xFF;
        }
        anterior = atual;
    }

    const temAlfa = tipo === 4 || tipo === 6;
    const corCanais = temAlfa ? canais - 1 : canais;
    const cor = Buffer.alloc(w * h * corCanais);
    const alfa = temAlfa ? Buffer.alloc(w * h) : null;
    for (let i = 0, j = 0, k = 0; i < px.length; i += canais) {
        for (let c = 0; c < corCanais; c++) cor[j++] = px[i + c];
        if (temAlfa) alfa[k++] = px[i + canais - 1];
    }
    return {
        w, h, filtro: 'FlateDecode', dados: zlib.deflateSync(cor),
        cor: corCanais === 1 ? 'DeviceGray' : 'DeviceRGB',
        mascara: alfa ? zlib.deflateSync(alfa) : null
    };
}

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

/* ---------- Desenho do carro (mesmo de public/carro.js, em comandos PDF) ---------- */
const { descreverAvaria } = require('./avarias');
const COR_AVARIA = { risco: [0.851, 0.604, 0], amassado: [0.91, 0.349, 0.047], quebrado: [0.788, 0.165, 0.165] };
const CARRO_CORPO = 'M100 10 C146 10 166 22 171 52 L178 128 L180 300 C180 358 166 390 100 390 C34 390 20 358 20 300 L22 128 L29 52 C34 22 54 10 100 10 Z';
const CARRO_VIDROS = ['M46 136 Q100 116 154 136 L146 166 Q100 156 54 166 Z', 'M50 296 Q100 306 150 296 L154 320 Q100 332 46 320 Z'];
const CARRO_RODAS = [[7, 72], [177, 72], [7, 284], [177, 284]];

// Converte um caminho SVG simples (M L C Q Z, absolutos) em comandos PDF
function caminhoPDF(d, P) {
    const t = d.match(/[MLCQZ]|-?\d*\.?\d+/g);
    let i = 0, out = '', cx = 0, cy = 0;
    const n = () => Number(t[i++]);
    while (i < t.length) {
        const c = t[i++];
        if (c === 'M' || c === 'L') { cx = n(); cy = n(); out += `${P(cx, cy)} ${c === 'M' ? 'm' : 'l'} `; }
        else if (c === 'C') { const a = [n(), n(), n(), n(), n(), n()]; out += `${P(a[0], a[1])} ${P(a[2], a[3])} ${P(a[4], a[5])} c `; cx = a[4]; cy = a[5]; }
        else if (c === 'Q') {
            const qx = n(), qy = n(), x = n(), y = n();
            out += `${P(cx + 2 / 3 * (qx - cx), cy + 2 / 3 * (qy - cy))} ${P(x + 2 / 3 * (qx - x), y + 2 / 3 * (qy - y))} ${P(x, y)} c `;
            cx = x; cy = y;
        } else if (c === 'Z') out += 'h ';
    }
    return out;
}
function circuloPDF(x, y, r) {
    const k = 0.5523 * r;
    return `${x + r} ${y} m ${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} c ${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} c ` +
        `${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} c ${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} c h`;
}

/**
 * Gera o PDF do recibo.
 * dados: { empresa, telefoneEmpresa, logo (data URL, opcional), os: {id, data, cliente_nome, cliente_fone, marca, modelo, placa, servico, valor, operador} }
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

    // Logo (opcional)
    const logo = imagemDaLogo(dados.logo);
    if (logo) {
        const maxW = 120, maxH = 54;
        const k = Math.min(maxW / logo.w, maxH / logo.h);
        const lw = logo.w * k, lh = logo.h * k;
        ops.push({ k: 'img', nome: 'Im1', x: (LARG - lw) / 2, y, w: lw, h: lh });
        y += lh + 10;
    }

    // Cabeçalho
    for (const l of quebrarLinhas(dados.empresa, UTIL, 15, true)) { centro(l, y, 15, true); y += 18; }
    if (dados.telefoneEmpresa) { centro(dados.telefoneEmpresa, y, 8.5, false, COR.suave); y += 12; }
    centro(`Recibo de serviço · OS #${os.id}`, y, 8.5, false, COR.suave); y += 16;
    if (dados.cancelada) { centro('ATENDIMENTO CANCELADO', y, 12, true); y += 20; }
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
        dados.pagamento ? ['Pagamento', dados.pagamento] : null,
        os.operador ? ['Atendente', os.operador] : null
    ].filter(Boolean);

    for (const [rot, val] of linhas) {
        texto(rot, M, y, 9, false, COR.suave);
        const larguraValor = UTIL - 70;
        const partes = quebrarLinhas(val, larguraValor, 9, true);
        partes.forEach((p, i) => direita(p, y + i * 12, 9, true));
        y += Math.max(1, partes.length) * 12 + 5;
    }

    // Vistoria de entrada (o que o carro já tinha quando chegou)
    const checklist = Array.isArray(dados.checklist) ? dados.checklist : [];
    const obsEntrada = String(dados.observacaoEntrada || '').trim();
    const avarias = Array.isArray(dados.avarias) ? dados.avarias : [];
    if (checklist.length || obsEntrada || avarias.length) {
        y += 4; tracejado(y); y += 12;
        texto('VISTORIA DE ENTRADA', M, y, 8, true, COR.suave); y += 14;
        if (avarias.length) {
            // desenho do carro à esquerda e a lista numerada à direita
            const cw = 64, ch = 128, xl = M + cw + 12, larguraLista = UTIL - cw - 12;
            ops.push({ k: 'carro', x: M, y, w: cw, h: ch, avarias });
            let yl = y + 2;
            avarias.forEach((a, n) => {
                ops.push({ k: 'ponto', x: xl + 4, y: yl + 3.5, cor: COR_AVARIA[a.t] || COR.suave });
                const linhas = quebrarLinhas(`${n + 1}. ${descreverAvaria(a)}`, larguraLista - 12, 8.5, false);
                linhas.forEach((l, j) => texto(l, xl + 11, yl + j * 11, 8.5));
                yl += linhas.length * 11 + 3;
            });
            y = Math.max(y + ch, yl) + 8;
        }
        for (const item of checklist) {
            ops.push({ k: 'marca', x: M, y: y + 1 });
            for (const [i, l] of quebrarLinhas(item, UTIL - 14, 9, false).entries()) texto(l, M + 13, y + i * 12, 9);
            y += 13;
        }
        if (obsEntrada) {
            y += 2;
            texto('Observação:', M, y, 8.5, true, COR.suave); y += 12;
            for (const l of quebrarLinhas(obsEntrada, UTIL, 9, false)) { texto(l, M, y, 9); y += 12; }
        }
        y += 2;
    }

    y += 4; tracejado(y); y += 14;
    texto('Total', M, y + 4, 11, true);
    direita(dados.valorFormatado, y, 18, true, COR.caixa);
    y += 30;

    // Fotos de antes e depois, em duas colunas
    const fotos = (Array.isArray(dados.fotos) ? dados.fotos : [])
        .map(f => { try { return { tipo: f.tipo, img: lerJPEG(f.jpeg) }; } catch { return { img: null }; } })
        .filter(f => f.img && f.img.w > 0 && f.img.h > 0);
    const imagensFotos = [];
    for (const tipo of ['antes', 'depois']) {
        const grupo = fotos.filter(f => f.tipo === tipo);
        if (!grupo.length) continue;
        tracejado(y); y += 12;
        texto(tipo === 'antes' ? 'FOTOS DE ANTES' : 'FOTOS DE DEPOIS', M, y, 8, true, COR.suave); y += 14;
        const gap = 8, colW = (UTIL - gap) / 2;
        for (let i = 0; i < grupo.length; i += 2) {
            const par = grupo.slice(i, i + 2);
            const alturas = par.map(f => Math.min(150, colW * f.img.h / f.img.w));
            par.forEach((f, j) => {
                const w = Math.min(colW, alturas[j] * f.img.w / f.img.h);
                const nome = 'P' + (imagensFotos.length + 1);
                imagensFotos.push({ nome, img: f.img });
                ops.push({ k: 'img', nome, x: M + j * (colW + gap) + (colW - w) / 2, y, w, h: alturas[j] });
            });
            y += Math.max(...alturas) + gap;
        }
        y += 6;
    }
    centro('Obrigado pela preferência!', y, 8.5, false, COR.suave); y += 12;
    centro('Emitido pelo GestarCar', y, 7, false, COR.linha.map(v => v - 0.25)); y += 10;

    const ALT = Math.ceil(y + M);
    const Y = (yy) => (ALT - yy).toFixed(2); // converte para coordenada PDF

    // Monta o stream
    let s = '';
    for (const o of ops) {
        if (o.k === 'carro') {
            const sx = o.w / 200, sy = o.h / 400;
            const P = (px, py) => `${(o.x + px * sx).toFixed(2)} ${Y(o.y + py * sy)}`;
            s += `q ${rgb(COR.asfalto, 'rg')} `;
            for (const [rx, ry] of CARRO_RODAS) s += `${(o.x + rx * sx).toFixed(2)} ${Y(o.y + (ry + 52) * sy)} ${(16 * sx).toFixed(2)} ${(52 * sy).toFixed(2)} re f `;
            s += `1 1 1 rg ${rgb(COR.asfalto, 'RG')} 1 w ${caminhoPDF(CARRO_CORPO, P)} B `;
            s += `0.81 0.878 0.961 rg 0.6 w ${CARRO_VIDROS.map(v => caminhoPDF(v, P) + 'B ').join('')}`;
            s += `0.945 0.957 0.976 rg ${rgb([0.6, 0.66, 0.73], 'RG')} 0.5 w ${(o.x + 54 * sx).toFixed(2)} ${Y(o.y + 284 * sy)} ${(92 * sx).toFixed(2)} ${(112 * sy).toFixed(2)} re B Q\n`;
            o.avarias.forEach((a, n) => {
                const cx = o.x + a.x * o.w, cyTopo = o.y + a.y * o.h, r = 5.2;
                s += `q ${rgb(COR_AVARIA[a.t] || COR.suave, 'rg')} 1 1 1 RG 0.9 w ${circuloPDF(cx, Number(Y(cyTopo)), r)} B Q\n`;
                const num = String(n + 1), tam = 5.8;
                s += `BT 1 1 1 rg /F2 ${tam} Tf ${(cx - largura(num, tam, true) / 2).toFixed(2)} ${(Number(Y(cyTopo)) - 2).toFixed(2)} Td ${literal(num)} Tj ET\n`;
            });
        } else if (o.k === 'ponto') {
            s += `q ${rgb(o.cor, 'rg')} ${circuloPDF(o.x, Number(Y(o.y)), 3)} f Q\n`;
        } else if (o.k === 'img') {
            s += `q ${o.w.toFixed(2)} 0 0 ${o.h.toFixed(2)} ${o.x.toFixed(2)} ${Y(o.y + o.h)} cm /${o.nome} Do Q\n`;
        } else if (o.k === 'marca') {
            // quadradinho marcado da vistoria
            s += `q ${rgb(COR.asfalto, 'RG')} 1 w ${o.x} ${Y(o.y + 8)} 8 8 re S `;
            s += `1.4 w ${o.x + 1.6} ${Y(o.y + 4.2)} m ${o.x + 3.4} ${Y(o.y + 6.4)} l ${o.x + 6.6} ${Y(o.y + 1.6)} l S Q\n`;
        } else if (o.k === 't') {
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

    // Objetos: 1 catálogo, 2 páginas, 3 página, 4/5 fontes, 6 conteúdo, 7+ imagens (logo, máscara, fotos)
    const objetos = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        null, // a página é montada no fim, quando se sabe o número das imagens
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
        { dict: '', stream: conteudo }
    ];
    const xobjetos = [];
    const imagemObj = (img, mascaraRef) => ({
        dict: `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /${img.cor} /BitsPerComponent 8 /Filter /${img.filtro}${mascaraRef ? ` /SMask ${mascaraRef} 0 R` : ''}`,
        stream: img.dados
    });
    if (logo) {
        const n = objetos.length + 1;
        objetos.push(imagemObj(logo, logo.mascara ? n + 1 : null));
        xobjetos.push(`/Im1 ${n} 0 R`);
        if (logo.mascara) {
            objetos.push({
                dict: `/Type /XObject /Subtype /Image /Width ${logo.w} /Height ${logo.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
                stream: logo.mascara
            });
        }
    }
    for (const f of imagensFotos) {
        objetos.push(imagemObj(f.img, null));
        xobjetos.push(`/${f.nome} ${objetos.length} 0 R`);
    }
    objetos[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${LARG} ${ALT}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >>${xobjetos.length ? ` /XObject << ${xobjetos.join(' ')} >>` : ''} >> /Contents 6 0 R >>`;

    const partes = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets = [];
    let pos = partes[0].length;
    objetos.forEach((obj, i) => {
        offsets.push(pos);
        const buf = typeof obj === 'string'
            ? Buffer.from(`${i + 1} 0 obj\n${obj}\nendobj\n`, 'latin1')
            : Buffer.concat([
                Buffer.from(`${i + 1} 0 obj\n<< ${obj.dict} /Length ${obj.stream.length} >>\nstream\n`, 'latin1'),
                obj.stream,
                Buffer.from('\nendstream\nendobj\n', 'latin1')
            ]);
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
