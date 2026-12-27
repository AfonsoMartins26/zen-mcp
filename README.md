# Zen MCP

Servidor MCP que dá ao Claude o [Zen Browser](https://zen-browser.app). Traz 37 ferramentas: as 20 do *Claude in Chrome*, com os mesmos nomes e parâmetros, e 17 para o próprio Zen (separadores, espaços, pastas, favoritos, histórico, transferências, definições e mais).

Usa o teu Zen de sempre, com as tuas sessões iniciadas, e trabalha em separadores próprios em segundo plano. O que toca nas tuas coisas pede-te autorização.

**[Guia de utilização](docs/GUIA.md)**: primeiros passos, exemplos de pedidos, autorizações e problemas comuns.

Projeto independente, sem ligação à Anthropic nem à equipa do Zen.

```
Claude ⇄ server/ (MCP, stdio) ⇄ socket Unix só teu ⇄ host/ (native messaging) ⇄ extension/ (no Zen)
```

Não abre portas de rede nem ativa o modo de depuração remota. Não tem dependências npm; precisa de Node 20 ou mais recente. Funciona em macOS; o Linux está previsto no instalador mas não foi testado.

## Instalar

1. Descarrega o projeto e prepara os ficheiros, as preferências do Zen e o registo no Claude Code:

   ```bash
   git clone https://github.com/AfonsoMartins26/zen-mcp.git
   cd zen-mcp
   node scripts/install.mjs install --prefs --claude
   ```

2. Reinicia o Zen: fecha-o com Cmd+Q (fechar a janela não chega) e volta a abri-lo.
3. Instala a extensão e confirma no Zen:

   ```bash
   node ~/.zen-mcp/app/scripts/install.mjs open
   ```

4. Abre uma sessão nova do Claude. Para ver se está tudo ligado:

   ```bash
   node ~/.zen-mcp/app/scripts/install.mjs doctor
   ```

Sem `--prefs` e `--claude`, o instalador não mexe no perfil do Zen nem na configuração do Claude.

### O que `--prefs` muda, e porquê

| Preferência | Valor | Consequência |
| --- | --- | --- |
| `xpinstall.signatures.required` | `false` | O Zen aceita extensões não assinadas pela Mozilla. Vale para **todas** as extensões, não só esta. |
| `extensions.experiments.enabled` | `true` | Extensões podem trazer código privilegiado. É o que permite cliques e teclas fidedignos. |

Com isto ligado, instala só extensões em que confias: uma extensão maliciosa que aceites ganha acesso total ao browser.

### Versão lite

`dist/zen-mcp-lite.xpi` não tem código privilegiado e dispensa a segunda preferência. Sem mudar nenhuma, podes carregá-la em `about:debugging` → *Este Zen* → *Carregar extra temporário*, mas desaparece ao fechar o Zen. Diferenças:

- os cliques e as teclas são eventos simulados (`isTrusted: false`), que alguns sites ignoram;
- não responde a diálogos `alert`/`confirm`/`prompt` nem deteta o aviso "Sair da página?";
- não intercepta seletores de ficheiros abertos por botões;
- `javascript_tool` falha em páginas com CSP estrito, e a consola pode perder as primeiras mensagens;
- não tem espaços, pastas, ecrã dividido, Glance, comandos, multimédia, definições, extensões, emulação nem PDF.

## Ferramentas

### As do Claude in Chrome

| Ferramenta | Para quê |
| --- | --- |
| `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp` | Tabs da sessão |
| `navigate` | Abrir URL, andar para trás e para a frente |
| `computer` | Clicar, escrever, teclas, scroll, arrastar, hover, captura, zoom |
| `browser_batch` | Várias ações numa só chamada |
| `read_page`, `find`, `get_page_text` | Ler a página (inclui iframes e shadow DOM) |
| `form_input`, `file_upload`, `upload_image` | Formulários e ficheiros |
| `javascript_tool` | Correr JavaScript na página |
| `read_console_messages`, `read_network_requests` | Consola e rede |
| `gif_creator` | Gravar as ações num GIF |
| `resize_window` | Tamanho da janela |
| `list_connected_browsers`, `select_browser`, `switch_browser` | Escolher entre vários perfis do Zen abertos |

### As do Zen

| Ferramenta | Para quê | Autorização |
| --- | --- | --- |
| `zen_tabs` | Ver, abrir, arrumar, fechar e reabrir os teus separadores; emprestar um à sessão | Separadores |
| `zen_spaces` | Criar, editar, ordenar e apagar espaços | Separadores |
| `zen_folders` | Criar, editar e apagar pastas de separadores | Separadores |
| `zen_split_view`, `zen_glance` | Ecrã dividido e Glance | Separadores |
| `zen_windows` | Abrir, mover, focar e fechar janelas | Separadores |
| `zen_command` | Correr comandos da paleta do Zen | Separadores |
| `zen_media` | Controlar o que está a tocar | Separadores |
| `zen_settings` | Aspeto e comportamento do Zen | Definições |
| `zen_addons` | Ligar e desligar extensões, temas e mods | Definições |
| `bookmarks` | Favoritos | Favoritos |
| `history` | Procurar e apagar no histórico | Histórico |
| `downloads` | Listar, descarregar, pausar e cancelar | Transferências |
| `export_page` | Guardar a página inteira em PDF, imagem ou HTML | Site |
| `emulate` | Telemóvel, modo escuro, idioma, fuso horário, sem rede | Site |
| `wait_for` | Esperar por texto, elemento, endereço ou silêncio na rede | Site |
| `site_data` | Ver nomes de cookies e armazenamento, ou apagá-los | Site |

De fora ficam, de propósito: palavras-passe guardadas, valores de cookies, janelas privadas, espaços trancados, instalação de extensões, partilha, sincronização e definições de segurança. Ainda não há ferramentas para Boosts, regras de encaminhamento de espaços e atalhos de teclado.

### Diferenças face ao Claude in Chrome

- **`find` compara palavras, não significado.** No Chrome é um modelo que interpreta o pedido; aqui são palavras, sinónimos comuns (português e inglês) e tipos de elemento. Quando não encontra, sugere `read_page`.
- **As tabs da sessão não aparecem agrupadas na barra lateral**, porque o Zen traz os grupos de tabs desligados. Vês quais são no botão da extensão.
- **Listas pendentes nativas** (`<select>`) escolhem-se com `form_input`; clicar nelas dá um erro que o explica.

## Segurança

- **Separadores**: à partida, o Claude só vê os que abriu e os que partilhares, no botão da extensão ou no menu de contexto. Para ver os outros, pede-te acesso à área dos separadores.
- **Áreas**: separadores, favoritos, histórico, transferências e definições têm cada uma a sua autorização, para a sessão ou para sempre.
- **Confirmações**: o que não se desfaz (apagar espaços, favoritos, histórico ou dados de sites) e o que é delicado (extensões, programas descarregados, fechar muitos separadores) pede confirmação todas as vezes.
- **Espaços trancados e janelas privadas** estão fora de alcance, mesmo para separadores que tenhas emprestado antes de trancar.
- **Sites**: na primeira vez que uma sessão toca num site, o Zen pergunta-te. Podes permitir na sessão, permitir sempre ou recusar, e gerir tudo no botão da extensão.
- **Parar**: o botão *Parar* bloqueia a sessão até a retomares.
- **Ficheiros**: `file_upload` só lê de pastas da sessão (a pasta de trabalho, as que o Claude declarar e as de `ZEN_MCP_UPLOAD_DIRS`) e recusa o que pareça uma credencial.
- **Segredos**: palavras-passe, cookies, JWT e tokens em URLs saem ocultados, também nas listas de separadores, no histórico e nos favoritos. É uma rede de segurança, não uma garantia.
- Páginas internas do Zen e de outras extensões estão fora de alcance.

## Desenvolver

```bash
npm test
```

Lança um Zen à parte, sem janela, com perfil e pasta pessoal temporários: não toca no teu. `node test/run.mjs --lite` testa a versão lite, `--window` mostra a janela, e uma expressão regular filtra os testes pelo nome. Para testar outra versão do Zen, põe o caminho do executável em `ZEN_BIN`.

| Pasta | O que tem |
| --- | --- |
| `server/` | Servidor MCP: definição das ferramentas, ficheiros, ligação ao Zen |
| `host/` | Processo que o Zen lança e que liga a extensão ao servidor |
| `extension/background/` | As ferramentas, as autorizações e as sessões |
| `extension/content/` | O que corre nas páginas |
| `extension/experiment/` | Código privilegiado: input fidedigno, espaços, pastas, definições |
| `test/` | Testes de ponta a ponta |

O input fidedigno depende de APIs internas do Gecko (`chrome://remote/…`), e as ferramentas do Zen dependem de código interno dele (`gZenWorkspaces`, `gZenFolders`, …). Se uma atualização os mudar, o `npm test` mostra o que partiu. Testado com o Zen 1.27b (Gecko 162) em macOS.

## Desinstalar

```bash
node ~/.zen-mcp/app/scripts/install.mjs uninstall
```

Depois remove a extensão em `about:addons` e repõe as duas preferências em `about:config`.
