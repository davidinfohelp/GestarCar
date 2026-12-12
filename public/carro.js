/* =========================================================
   GestarCar — vistoria no desenho do carro
   O carro aparece visto de cima (frente para cima). A pessoa escolhe
   o tipo (risco, amassado, quebrado) e toca onde está a avaria.
   Tocar numa marca apaga ela. Cada marca: { x, y, t } (x e y de 0 a 1).
   ========================================================= */

const GCarro = (() => {
    const W = 200, H = 400;
    const TIPOS = {
        risco: { nome: 'Risco', cor: '#d99a00' },
        amassado: { nome: 'Amassado', cor: '#e8590c' },
        quebrado: { nome: 'Quebrado/trincado', cor: '#c92a2a' }
    };
    const NS = 'http://www.w3.org/2000/svg';

    // Mesma regra de lib/avarias.js
    function parte(x, y) {
        const lado = x < 0.5 ? 'esquerdo' : 'direito';
        const ladoA = x < 0.5 ? 'esquerda' : 'direita';
        const borda = x < 0.27 || x > 0.73;
        if (y < 0.11) return 'Para-choque dianteiro';
        if (y < 0.30) return borda ? `Para-lama dianteiro ${lado}` : 'Capô';
        if (y < 0.40) return borda ? `Porta dianteira ${ladoA}` : 'Para-brisa';
        if (y < 0.56) return borda ? `Porta dianteira ${ladoA}` : 'Teto';
        if (y < 0.72) return borda ? `Porta traseira ${ladoA}` : 'Teto';
        if (y < 0.80) return borda ? `Lateral traseira ${ladoA}` : 'Vidro traseiro';
        if (y < 0.90) return borda ? `Lateral traseira ${ladoA}` : 'Tampa do porta-malas';
        return 'Para-choque traseiro';
    }

    const CORPO = 'M100 10 C146 10 166 22 171 52 L178 128 L180 300 C180 358 166 390 100 390 C34 390 20 358 20 300 L22 128 L29 52 C34 22 54 10 100 10 Z';

    const DESENHO = `
        <rect x="7" y="72" width="16" height="52" rx="6" class="gc-roda"/>
        <rect x="177" y="72" width="16" height="52" rx="6" class="gc-roda"/>
        <rect x="7" y="284" width="16" height="52" rx="6" class="gc-roda"/>
        <rect x="177" y="284" width="16" height="52" rx="6" class="gc-roda"/>
        <ellipse cx="17" cy="150" rx="9" ry="6" class="gc-retrovisor"/>
        <ellipse cx="183" cy="150" rx="9" ry="6" class="gc-retrovisor"/>
        <path d="${CORPO}" class="gc-corpo"/>
        <path d="M44 22 C60 15 78 13 82 16 L74 28 C62 28 50 30 44 34 Z" class="gc-farol"/>
        <path d="M156 22 C140 15 122 13 118 16 L126 28 C138 28 150 30 156 34 Z" class="gc-farol"/>
        <path d="M60 40 Q100 34 140 40" class="gc-linha"/>
        <path d="M70 60 L70 112 M130 60 L130 112" class="gc-linha leve"/>
        <path d="M46 136 Q100 116 154 136 L146 166 Q100 156 54 166 Z" class="gc-vidro"/>
        <rect x="54" y="172" width="92" height="112" rx="14" class="gc-teto"/>
        <path d="M50 296 Q100 306 150 296 L154 320 Q100 332 46 320 Z" class="gc-vidro"/>
        <path d="M28 168 L28 286 M172 168 L172 286" class="gc-linha leve"/>
        <path d="M24 228 L52 228 M148 228 L176 228" class="gc-linha"/>
        <path d="M38 200 L46 200 M154 200 L162 200 M38 258 L46 258 M154 258 L162 258" class="gc-linha macaneta"/>
        <path d="M60 352 Q100 358 140 352" class="gc-linha leve"/>
        <path d="M40 378 C52 384 66 386 76 385 L72 374 C60 374 48 372 40 368 Z" class="gc-lanterna"/>
        <path d="M160 378 C148 384 134 386 124 385 L128 374 C140 374 152 372 160 368 Z" class="gc-lanterna"/>
        <text x="100" y="7" class="gc-rotulo">FRENTE</text>
        <text x="100" y="399" class="gc-rotulo">TRASEIRA</text>`;

    function criarSVG() {
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', `0 -4 ${W} ${H + 8}`);
        svg.setAttribute('class', 'gc-svg');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'Desenho do carro visto de cima. Toque onde há risco, amassado ou peça quebrada.');
        svg.innerHTML = DESENHO + '<g class="gc-marcas"></g>';
        return svg;
    }

    function desenharMarcas(svg, avarias, editavel) {
        const g = svg.querySelector('.gc-marcas');
        g.innerHTML = avarias.map((a, i) => {
            const cx = (a.x * W).toFixed(1), cy = (a.y * H).toFixed(1);
            return `<g class="gc-marca${editavel ? ' editavel' : ''}" data-i="${i}">
                <circle cx="${cx}" cy="${cy}" r="10" fill="${TIPOS[a.t].cor}"/>
                <text x="${cx}" y="${(Number(cy) + 4).toFixed(1)}">${i + 1}</text>
                <title>${i + 1}. ${TIPOS[a.t].nome} – ${parte(a.x, a.y)}${editavel ? ' (toque para apagar)' : ''}</title></g>`;
        }).join('');
    }

    function listaHTML(avarias, editavel) {
        if (!avarias.length) return `<p class="gc-vazio">${editavel ? 'Nenhuma avaria marcada. Escolha o tipo e toque no carro.' : 'Nenhuma avaria marcada.'}</p>`;
        return '<ol class="gc-lista">' + avarias.map((a, i) => `
            <li><span class="gc-num" style="background:${TIPOS[a.t].cor}">${i + 1}</span>
                <span><b>${TIPOS[a.t].nome}</b> – ${parte(a.x, a.y)}</span>
                ${editavel ? `<button type="button" class="gc-apagar" data-i="${i}" aria-label="Apagar marca ${i + 1}">✕</button>` : ''}</li>`).join('') + '</ol>';
    }

    /* Monta o desenho dentro de `container`. Retorna { valor(), definir(lista) }. */
    function montar(container, { avarias = [], editavel = true } = {}) {
        let lista = (avarias || []).filter(a => TIPOS[a.t]).map(a => ({ ...a }));
        let tipo = 'risco';
        container.classList.add('gc-carro');
        container.innerHTML = `<div class="gc-grade">
            ${editavel ? `<div class="gc-tipos" role="radiogroup" aria-label="Tipo de avaria">
                ${Object.entries(TIPOS).map(([k, v]) => `<button type="button" role="radio" data-t="${k}" aria-checked="${k === tipo}">
                    <i style="background:${v.cor}"></i>${v.nome}</button>`).join('')}
            </div>` : ''}
            <div class="gc-area"></div>
            <div class="gc-info"></div>
            ${editavel ? `<div class="gc-acoes"><button type="button" class="gc-desfazer">Desfazer</button><button type="button" class="gc-limpar">Limpar tudo</button></div>` : ''}</div>`;
        const svg = criarSVG();
        container.querySelector('.gc-area').appendChild(svg);

        function atualizar() {
            desenharMarcas(svg, lista, editavel);
            container.querySelector('.gc-info').innerHTML = listaHTML(lista, editavel);
            const d = container.querySelector('.gc-desfazer'), l = container.querySelector('.gc-limpar');
            if (d) d.disabled = !lista.length;
            if (l) l.disabled = !lista.length;
        }

        if (editavel) {
            container.querySelectorAll('.gc-tipos button').forEach(b => b.addEventListener('click', () => {
                tipo = b.dataset.t;
                container.querySelectorAll('.gc-tipos button').forEach(o => o.setAttribute('aria-checked', String(o === b)));
            }));
            svg.addEventListener('click', (e) => {
                const marca = e.target.closest('.gc-marca');
                if (marca) { lista.splice(Number(marca.dataset.i), 1); return atualizar(); }
                const pt = svg.createSVGPoint();
                pt.x = e.clientX; pt.y = e.clientY;
                const p = pt.matrixTransform(svg.getScreenCTM().inverse());
                // só aceita toque em cima do carro (com uma folguinha nas bordas)
                const corpo = svg.querySelector('.gc-corpo');
                const dentro = typeof corpo.isPointInFill !== 'function' ? true
                    : [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]].some(([dx, dy]) => {
                        const q = svg.createSVGPoint(); q.x = p.x + dx; q.y = p.y + dy;
                        try { return corpo.isPointInFill(q); } catch { return true; }
                    });
                if (!dentro || lista.length >= 40) return;
                lista.push({ x: Math.round(p.x / W * 1000) / 1000, y: Math.round(p.y / H * 1000) / 1000, t: tipo });
                atualizar();
            });
            container.addEventListener('click', (e) => {
                if (e.target.closest('.gc-apagar')) { lista.splice(Number(e.target.closest('.gc-apagar').dataset.i), 1); atualizar(); }
                if (e.target.closest('.gc-desfazer')) { lista.pop(); atualizar(); }
                if (e.target.closest('.gc-limpar') && confirm('Apagar todas as marcas do desenho?')) { lista = []; atualizar(); }
            });
        }
        atualizar();
        return {
            valor: () => lista.map(a => ({ ...a })),
            definir: (nova) => { lista = (nova || []).filter(a => TIPOS[a.t]).map(a => ({ ...a })); atualizar(); }
        };
    }

    const descrever = (a) => `${TIPOS[a.t]?.nome || ''} – ${parte(a.x, a.y)}`;
    return { montar, descrever, TIPOS };
})();
