/*
 * Avarias marcadas no desenho do carro (vista de cima, frente para cima).
 * Cada marca: { x, y, t } com x e y de 0 a 1 (posição no desenho) e t = tipo.
 * A mesma lógica de "onde fica" existe em public/carro.js (para a tela).
 */

const TIPOS = {
    risco: 'Risco',
    amassado: 'Amassado',
    quebrado: 'Quebrado/trincado'
};
const MAX_AVARIAS = 40;

function limpaAvarias(lista) {
    if (!Array.isArray(lista)) return [];
    return lista
        .filter(a => a && TIPOS[a.t] && Number.isFinite(Number(a.x)) && Number.isFinite(Number(a.y)))
        .slice(0, MAX_AVARIAS)
        .map(a => ({
            x: Math.round(Math.min(1, Math.max(0, Number(a.x))) * 1000) / 1000,
            y: Math.round(Math.min(1, Math.max(0, Number(a.y))) * 1000) / 1000,
            t: a.t
        }));
}

function lerAvarias(texto) {
    try { return limpaAvarias(JSON.parse(texto || '[]')); } catch { return []; }
}

// Nome da parte do carro a partir da posição (frente em cima, lado esquerdo do motorista à esquerda)
function parteDoCarro(x, y) {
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

const descreverAvaria = (a) => `${TIPOS[a.t]} – ${parteDoCarro(a.x, a.y)}`;

module.exports = { TIPOS, limpaAvarias, lerAvarias, parteDoCarro, descreverAvaria };
