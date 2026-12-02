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

### 3. Manter acordado (cron-job.org)

1. Crie a conta grátis em https://cron-job.org
2. **Create cronjob** → URL `https://gestarcar.onrender.com/health` → a cada **10 minutos**.

As 750 horas grátis por mês do Render cobrem um serviço ligado 24 horas.
