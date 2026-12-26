# GestarCar

Sistema de gestão para lava-jatos: ordens de serviço, recibo em PDF enviado pelo WhatsApp, cadastro de clientes e veículos, caixa e relatórios.

## Como funciona o multiempresa

- Qualquer lava-jato cria a própria conta em **Criar conta do lava-jato** (tela de login).
- Cada lava-jato recebe **um banco de dados só dele**. As consultas de uma empresa nunca alcançam o banco de outra.
- Um banco "master" guarda só as empresas, os usuários (senhas com hash scrypt) e as sessões.
- O administrador cria usuários e escolhe o que cada um pode fazer:
  - registrar atendimentos e emitir recibos
  - cadastrar e editar clientes
  - ver caixa e relatórios
  - criar e editar usuários
  - alterar nome, telefone e logo
- Cada pessoa troca a própria senha em **menu do usuário → Trocar minha senha**. O administrador também pode definir uma senha nova para um funcionário.
- **Esqueci minha senha** (tela de login): a pessoa digita o usuário ou e-mail e recebe um link (vale 30 minutos, só uma vez) para criar a senha nova. Quem não tem e-mail cadastrado pede ao administrador; o administrador sem e-mail fala com o suporte pelo WhatsApp (`CONTATO_WHATSAPP`), que gera uma senha provisória no painel master.
- **Código de acesso** (para quem não tem e-mail e não consegue entrar): no painel master, botão **Código de acesso** gera um código de uso único (vale 7 dias) e a mensagem pronta para mandar pelo WhatsApp. A pessoa usa em **Esqueci minha senha → Recebi um código de acesso do suporte**, cria a senha nova e o sistema já pede para cadastrar o e-mail.
- O e-mail é obrigatório no cadastro do lava-jato e cada pessoa cadastra ou troca o dela em **menu do usuário → Meu e-mail**.
- Para enviar os e-mails, configure no `.env`: `SMTP_HOST`, `SMTP_PORT` (465), `SMTP_USER`, `SMTP_PASS` e, se quiser, `SMTP_FROM`. Com Gmail: `smtp.gmail.com` e uma **senha de app** (myaccount.google.com/apppasswords).

## Assinatura e cobrança

- Toda conta nova tem **15 dias grátis**. Depois, plano **mensal (R$ 49,90)** ou **anual (R$ 499)**.
- Assinatura vencida: o acesso pausa após **3 dias de tolerância**. Nada é apagado; o administrador ainda entra para pagar ou exportar os dados.
- Com o Asaas configurado, o administrador assina dentro do sistema (menu do usuário → Assinatura) e paga por Pix, boleto ou cartão. O pagamento libera o acesso sozinho (webhook).
- Sem o Asaas, você registra os pagamentos no **painel master** (`/master.html`).

Valores e prazos podem ser mudados por variáveis: `PRECO_MENSAL`, `PRECO_ANUAL`, `DIAS_TESTE`, `TOLERANCIA_DIAS`, `CONTATO_WHATSAPP`.

## Painel master (`/master.html`)

Lista todos os lava-jatos com situação, uso e cadastro. Ações: **+1 mês**, **+12 meses** (registra pagamento manual), **+7 dias de teste**, **Suspender/Reativar**, **Código de acesso** (código de uso único para quem esqueceu a senha) e **Excluir** (definitivo, pede o nome do lava-jato). A senha é a variável `MASTER_SENHA`.

## LGPD

- Aceite obrigatório dos [Termos de uso](public/termos.html) e da [Política de privacidade](public/privacidade.html) no cadastro (data guardada).
- Exportação de clientes e OS em CSV (Dados do lava-jato → Exportar meus dados), disponível mesmo com a assinatura vencida.
- Exclusão definitiva pelo painel master (prevista 90 dias após o cancelamento).

## Recibo no WhatsApp

Ao gerar a OS, o recibo abre com o botão **Enviar recibo no WhatsApp**. Ele abre a conversa com o número do cliente e a mensagem pronta, com o link do PDF. O link é secreto (token aleatório), então só quem recebe a mensagem consegue abrir. No celular aparece também **Compartilhar arquivo PDF**, que manda o próprio arquivo.

## Rodar no computador

Precisa do Node.js 22.13 ou mais novo. Não há banco para instalar: em modo local, os bancos ficam em arquivos na pasta `data/`.

```bash
npm install
npm start
```

Abra http://localhost:3000 e crie a conta do seu lava-jato.

## Colocar no ar de graça (Render + Turso)

O Render gratuito **apaga arquivos a cada deploy** e dorme depois de 15 minutos sem acesso. Por isso, os dados ficam no **Turso** (SQLite na nuvem, plano grátis com 100 bancos, sem hibernar) e um ping mantém o Render acordado.

### 1. Turso (bancos de dados)

1. Crie a conta em https://app.turso.tech (dá para entrar com o GitHub).
2. Instale a CLI do Turso. No Windows, use o WSL: `curl -sSfL https://get.tur.so/install.sh | bash`
3. No terminal:

```bash
turso auth login
turso org list                      # anote o nome da organização (TURSO_ORG)
turso group list                    # deve existir o grupo "default"
turso db create gestarcar-master    # banco master
turso db show gestarcar-master --url             # TURSO_MASTER_URL
turso group tokens create default                # TURSO_GROUP_TOKEN (vale para todos os bancos do grupo)
turso auth api-tokens mint gestarcar             # TURSO_API_TOKEN (para criar os bancos de cada lava-jato)
```

### 2. Render (aplicação)

No serviço do GestarCar, vá em **Environment** e cadastre:

| Variável | Valor |
|---|---|
| `TURSO_ORG` | nome da organização no Turso |
| `TURSO_API_TOKEN` | token do `api-tokens mint` |
| `TURSO_GROUP_TOKEN` | opcional: sem ele, o servidor gera o token do grupo sozinho pela API |
| `TURSO_MASTER_URL` | URL do banco master (`libsql://...`) |
| `PUBLIC_URL` | `https://gestarcar.onrender.com` (endereço usado nos links dos recibos) |

Em **Settings**, confira:
- Build Command: `npm install`
- Start Command: `npm start`

Depois, faça **Manual Deploy → Deploy latest commit**. Para confirmar, abra `https://gestarcar.onrender.com/health`. Deve aparecer `"banco":"turso"`.

### 3. Cobrança automática (Asaas)

1. Crie a conta em https://www.asaas.com e conclua a aprovação dos documentos.
2. Em **Integrações → Chaves de API**, gere a chave de produção.
3. Em **Integrações → Webhooks**, crie um webhook:
   - URL: `https://gestarcar.onrender.com/webhooks/asaas`
   - Token de autenticação: um texto aleatório de 32 a 255 caracteres (pode usar o botão "Generate" do Render e copiar o mesmo valor)
   - Eventos: `PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`, `PAYMENT_OVERDUE`, `PAYMENT_REFUNDED`
4. No Render, em Environment:

| Variável | Valor |
|---|---|
| `ASAAS_API_KEY` | chave de API do Asaas |
| `ASAAS_WEBHOOK_TOKEN` | o mesmo token do webhook |
| `ASAAS_AMBIENTE` | `producao` (ou `sandbox` para testes) |
| `MASTER_SENHA` | senha forte para o painel master |

### 4. Manter acordado (cron-job.org)

1. Crie a conta grátis em https://cron-job.org
2. **Create cronjob** → URL `https://gestarcar.onrender.com/health` → a cada **10 minutos**.

As 750 horas grátis por mês do Render cobrem um serviço ligado 24 horas.

## Caixa, pátio e produtos (v4)

- **Pagamento na OS:** Pix, dinheiro, débito, crédito ou "Paga na saída". Só entra no recebido quando é pago, no dia do pagamento. OS antigas contam como recebidas no dia em que foram abertas ("Não informado").
- **Aba Caixa:** recebido por forma de pagamento, despesas, saldo, a receber e fechamento com conferência da gaveta (troco inicial + dinheiro recebido - despesas em dinheiro).
- **Cancelar atendimento:** exige motivo, sai do caixa e continua na lista. Dá para reativar.
- **Aba Pátio:** aguardando, lavando e pronto, com aviso no WhatsApp. Ao entregar um carro não pago, pergunta o pagamento.
- **Venda de produtos:** vem desligada. Ligue em **Dados do lava-jato → Vender produtos**. Tem estoque opcional.
- **Permissões novas:** "Lançar despesas e fechar o caixa" e "Cancelar atendimentos e vendas". Administradores já têm; funcionários só se você marcar.
- As tabelas e colunas novas são criadas sozinhas no primeiro acesso de cada lava-jato.

## Vistoria, fotos e agenda (v3)

- **Vistoria de entrada:** na nova OS, marque o que o carro já tem (batido, arranhado, vidro trincado…) e escreva uma observação. Sai no recibo em PDF.
- **Fotos de antes e depois:** até 4 de cada por OS (`FOTOS_MAX`). O celular reduz a foto antes de enviar. Os arquivos ficam no disco do servidor (`FOTOS_DIR`, padrão `data/fotos`), não no banco, e entram no PDF do recibo. São apagadas sozinhas depois de 90 dias (`FOTOS_DIAS`).
- **Agenda:** aba Agenda com os horários do dia, confirmação e lembrete pelo WhatsApp e o botão "Chegou: abrir OS", que leva tudo para a nova OS.
- **Link de agendamento:** em Agenda → Link de agendamento, ligue o agendamento online, escolha o endereço (`/agendar/seu-lavajato`), horários, carros por horário e serviços. Os pedidos aparecem na Agenda para aceitar ou recusar.
