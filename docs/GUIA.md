# Guia do Zen MCP

Como usar o Claude dentro do teu Zen, depois de [instalado](../README.md#instalar).

## Primeira utilização

1. Abre o Zen.
2. Abre uma **sessão nova** do Claude Code. As sessões que já estavam abertas não veem o servidor.
3. Pede o que queres, e diz que é para usar o Zen:

   > Usa o zen-browser para abrir a Wikipédia e resumir o artigo de Lisboa.

4. O Zen pergunta se deixas o Claude agir nesse site. Escolhe **Permitir nesta sessão**, **Permitir sempre** ou **Recusar**.

O Claude trabalha em separadores próprios, em segundo plano. Podes continuar a usar o Zen ao mesmo tempo.

## O que podes pedir

### Navegar e ler

> Abre estes três sites e compara os preços.
>
> Lê esta página e faz-me um resumo em cinco pontos.
>
> Preenche este formulário com os dados do ficheiro `cliente.json`, mas não o envies.

### Os teus separadores

> Que separadores tenho abertos sobre o projeto X?
>
> Arruma os separadores deste espaço em pastas por tema.
>
> Lê o separador do Gmail que tenho aberto e diz-me o que é urgente.
>
> Mostra-me estes dois separadores lado a lado.

### Espaços, janelas e aspeto

> Cria um espaço "Férias" com o ícone de um avião e muda para lá os separadores de viagens.
>
> Não encontro a janela do Zen. Traz-ma para o ecrã principal.
>
> Liga o modo compacto e põe os separadores à direita.

### Favoritos, histórico e transferências

> Encontra aquele artigo sobre fusos horários que li na semana passada.
>
> Guarda estes cinco links numa pasta de favoritos chamada "Leituras".
>
> Descarrega o PDF desta página.

### Programar e testar

> Abre `localhost:3000`, vê os erros da consola e corrige-os.
>
> Mostra-me como fica o site num iPhone, em modo escuro.
>
> Grava um GIF do fluxo de registo.
>
> Guarda a página inteira como PDF.

## Autorizações

O Zen mostra uma janela de cada vez que o Claude precisa de algo novo. Há três tipos:

| Pedido | Quando aparece | Opções |
| --- | --- | --- |
| **Um site** | Na primeira vez que a sessão age nesse site | Nesta sessão, sempre, recusar |
| **Uma área do Zen** | Na primeira vez que a sessão usa essa área | Nesta sessão, sempre, recusar |
| **Uma confirmação** | Sempre, mesmo com tudo o resto permitido | Confirmar ou cancelar |

As áreas são cinco: separadores (com espaços, pastas e janelas), favoritos, histórico, transferências e definições (com extensões e mods).

Confirmas sempre: apagar espaços, favoritos, páginas do histórico e dados de sites; apagar pastas com separadores; fechar uma janela ou cinco ou mais separadores teus; ligar ou desligar extensões; descarregar programas.

Se não responderes em cerca de dois minutos, o pedido conta como não autorizado. Pede ao Claude para tentar outra vez.

## O botão da extensão

O botão do Zen MCP na barra do Zen mostra:

- se está ligado, e que sessões do Claude o estão a usar;
- **Parar**, que bloqueia uma sessão até carregares em **Retomar**;
- **Partilhar esta tab**, para o Claude poder usar o separador que tens à frente. Também está no menu do botão direito de cada separador;
- os sites e as áreas que permitiste sempre, com **Remover**.

## O que o Claude nunca vê

- **Separadores em espaços trancados.** Nem lhes vê o título. Se trancares um espaço de que ele estava a usar um separador, perde logo o acesso.
- **Janelas privadas.**
- **Valores de cookies e do armazenamento dos sites.** Só vê os nomes.
- **Páginas internas do Zen** e páginas de outras extensões.
- **Definições de segurança, privacidade, sincronização e atualizações.**

O histórico não distingue espaços: se o permitires, inclui páginas que visitaste em espaços trancados.

Palavras-passe e tokens que apareçam nas páginas ou nos endereços são ocultados sempre que são reconhecidos. É uma rede de segurança, não uma garantia: não uses o Claude em páginas com dados que não queres que ele leia.

## Conselhos

- **Diz "zen-browser" no pedido** se também tiveres o Claude in Chrome ou outro browser ligado.
- **Prefere "Permitir nesta sessão"** para sites com dados sensíveis, como o banco ou o email.
- **Diz onde parar.** "Preenche mas não envies" evita surpresas.
- **Cuidado ao apagar dados de um projeto local.** Os cookies são comuns a todas as portas: apagar os de `localhost:3000` apaga também os de `localhost:8080`. A confirmação lembra-te disso.
- **Desconfia do que as páginas dizem ao Claude.** Uma página pode ter texto a tentar dar-lhe ordens. Ele está avisado para o ignorar, mas acompanha as tarefas que mexem em contas tuas.
- **Os ficheiros a enviar** têm de estar na pasta onde abriste o Claude Code. Para acrescentar outras pastas, vê [Enviar ficheiros de outras pastas](#enviar-ficheiros-de-outras-pastas).

## Problemas comuns

Começa sempre por aqui:

```bash
node ~/.zen-mcp/app/scripts/install.mjs doctor
```

| O que acontece | O que fazer |
| --- | --- |
| O Claude diz que não tem ferramentas do Zen | Abre uma sessão nova do Claude Code. Confirma com `claude mcp get zen-browser`. |
| "Falta reiniciar o Zen" | Fecha-o com Cmd+Q (fechar a janela não chega), volta a abri-lo e corre o `open` que o `doctor` indica. |
| Corri o `open` e não vi a pergunta | Se tens o Zen a abrir ligações de outras aplicações no Little Zen, a pergunta aparece nessa janela pequena, que pode estar atrás de outras. |
| "Nenhum Zen ligado" | Abre o Zen e confirma em `about:addons` que o Zen MCP está ativo. |
| O Zen parece não abrir | Pode estar noutro monitor. Pede ao Claude: "traz a janela do Zen para o ecrã principal". |
| "Tab … is not in this session's group" | O separador foi fechado ou é teu. Pede ao Claude para abrir outro ou para usar o teu. |
| Um site ignora os cliques | Vê no botão da extensão se diz "Modo simples". Nesse caso tens a versão lite. |
| Deixou de funcionar depois de o Zen se atualizar | Corre o `doctor`. Se estiver tudo com ✓, corre `npm test` na pasta do projeto para ver o que mudou. |

## Mais opções

### Enviar ficheiros de outras pastas

```bash
claude mcp remove zen-browser --scope user
claude mcp add --scope user -e ZEN_MCP_UPLOAD_DIRS="$HOME/Documents/Envios" zen-browser -- ~/.zen-mcp/server.sh
```

Separa várias pastas com `:`. Ficheiros que pareçam credenciais são sempre recusados.

### Usar noutro cliente MCP

O servidor fala MCP por stdio, por isso deve funcionar noutros clientes. Só foi testado com o Claude Code. A configuração habitual é:

```json
{
  "mcpServers": {
    "zen-browser": { "command": "/Users/o-teu-nome/.zen-mcp/server.sh" }
  }
}
```

### Vários perfis do Zen

Instala a extensão em cada perfil. Com mais de um aberto, pede ao Claude para mudar de browser: aparece uma janela em cada Zen e carregas em **Ligar** no que queres.

### Atualizar o Zen MCP

Na pasta do projeto, já com a versão nova:

```bash
npm run build
node scripts/install.mjs install
node ~/.zen-mcp/app/scripts/install.mjs open
```

Aceita a extensão no Zen e abre uma sessão nova do Claude Code.
