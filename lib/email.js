/*
 * Envio de e-mails do GestarCar (recuperação de senha).
 *
 * Configure no .env:
 *   SMTP_HOST=smtp.gmail.com
 *   SMTP_PORT=465
 *   SMTP_USER=seuemail@gmail.com
 *   SMTP_PASS=senha-de-app-de-16-letras
 *   SMTP_FROM="GestarCar <seuemail@gmail.com>"   (opcional; padrão: SMTP_USER)
 */

const nodemailer = require('nodemailer');

const CFG = {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 465),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || process.env.SMTP_USER || ''
};

const ativo = () => !!(CFG.host && CFG.user && CFG.pass);

let transporte = null;
function pegarTransporte() {
    if (!transporte) {
        transporte = nodemailer.createTransport({
            host: CFG.host,
            port: CFG.port,
            secure: CFG.port === 465,
            auth: { user: CFG.user, pass: CFG.pass }
        });
    }
    return transporte;
}

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function enviarRedefinicao({ para, nome, usuario, link, minutos }) {
    const texto =
`Olá, ${nome}!

Recebemos um pedido para criar uma senha nova no GestarCar (usuário: ${usuario}).

Para criar a senha nova, abra este link (vale por ${minutos} minutos e só pode ser usado uma vez):
${link}

Se não foi você, ignore este e-mail. Sua senha atual continua valendo.

GestarCar · Concordia Informática`;

    const html = `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;color:#18222f">
  <h2 style="margin:0 0 12px">Senha nova no GestarCar</h2>
  <p>Olá, ${esc(nome)}!</p>
  <p>Recebemos um pedido para criar uma senha nova para o usuário <strong>${esc(usuario)}</strong>.</p>
  <p style="margin:24px 0"><a href="${esc(link)}" style="background:#0f3d8c;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Criar senha nova</a></p>
  <p style="font-size:13px;color:#5b6675">O link vale por ${minutos} minutos e só pode ser usado uma vez. Se não foi você, ignore este e-mail: sua senha atual continua valendo.</p>
  <p style="font-size:13px;color:#5b6675">GestarCar · Concordia Informática</p>
</div>`;

    await pegarTransporte().sendMail({ from: CFG.from, to: para, subject: 'GestarCar: criar senha nova', text: texto, html });
}

module.exports = { ativo, enviarRedefinicao };
