<img src="extension/icons/icon.svg" alt="" width="72">

# Zen MCP

Let Claude use your [Zen Browser](https://zen-browser.app): read and fill in pages, and organise tabs, spaces, folders, bookmarks and more. It uses your everyday Zen, with your signed-in accounts, works in its own tabs in the background, and asks before it touches your things.

![Claude looks for a plant in a shop, asks for permission, picks one that fits and fills in the order without placing it](docs/images/order.gif)

<sub>A real session with Claude Code, shortened. The shop is invented.</sub>

It has 38 tools: the 20 of *Claude in Chrome*, with the same names and parameters, 17 for Zen itself, and `click`.

**[User guide](docs/GUIDE.md)** · [Install](#install) · [Tools](#tools) · [Security](#security)

An independent project, not affiliated with Anthropic or the Zen team.

## What is MCP?

The Model Context Protocol is a common language between AI apps and the programs that do things for them. A program that speaks it is an *MCP server*: it tells the AI which tools it has, and runs them when asked. This one has tools for Zen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/mcp-dark.svg">
  <img src="docs/images/mcp-light.svg" alt="You ask Claude to tidy up your tabs. Claude asks Zen MCP to create a folder, Zen MCP makes it in Zen, and the result comes back the same way to you.">
</picture>

You never call a tool yourself. You say what you want, and Claude picks the tools and puts the results together.

## What you can ask for

### Organise your tabs

![Before and after: nine loose tabs end up in three folders, Lisbon trip, Cooking and Web development](docs/images/folders.png)

### See a site the way others do

![A shop in a normal window, and the same shop on an emulated iPhone in dark mode](docs/images/phone.png)

<sub>Both are real sessions, on invented pages.</sub>

### And more

| Say | What happens |
| --- | --- |
| *Find that article about time zones that I read last week* | Searches your history |
| *Open `localhost:3000`, look at the console errors and fix them* | Reads the console, then edits your code |
| *Fill in this form with the data in `customer.json`, but do not submit it* | Fills it in and leaves the last click to you |
| *Create a space called "Holidays" and move the travel tabs there* | Makes the space and moves them |
| *Save this whole page as a PDF* | Puts the file in your downloads folder |

The [guide](docs/GUIDE.md#what-you-can-ask-for) has more.

## You stay in control

![Three windows: allowing a site, allowing an area of Zen, and confirming that a space is deleted](docs/images/permissions.png)

Saved passwords, cookie values, private windows and locked spaces are always out of reach. See [Security](#security).

## How it is built

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inside-dark.svg">
  <img src="docs/images/inside-light.svg" alt="Claude Code talks to the Python server over stdio. The server reaches the Python host through a Unix socket that only you can open. The host passes messages to the JavaScript extension in Zen, which asks for your permission and then acts on pages, tabs, spaces, bookmarks and the rest.">
</picture>

The extension is in JavaScript, the only language that browsers run. The server and the host are in Python, with nothing but its standard library.

## Install

You need macOS, Zen, Python 3.9 or later, and Node 20 or later for the installer and the tests. The installer supports Linux too, but that has not been tested.

1. Download the project, then set up the files, the Zen preferences and the Claude Code entry:

   ```bash
   git clone https://github.com/AfonsoMartins26/zen-mcp.git
   cd zen-mcp
   node scripts/install.mjs install --prefs --claude
   ```

2. Restart Zen: quit it with Cmd+Q (closing the window is not enough) and open it again.
3. Install the extension and confirm it in Zen:

   ```bash
   node ~/.zen-mcp/app/scripts/install.mjs open
   ```

4. Start a new Claude session. To check that everything is connected:

   ```bash
   node ~/.zen-mcp/app/scripts/install.mjs doctor
   ```

Without `--prefs` and `--claude`, the installer leaves your Zen profile and your Claude configuration alone.

### What `--prefs` changes, and why

| Preference | Value | Consequence |
| --- | --- | --- |
| `xpinstall.signatures.required` | `false` | Zen accepts extensions that Mozilla has not signed. This applies to **all** extensions, not only this one. |
| `extensions.experiments.enabled` | `true` | Extensions may carry privileged code. This is what makes trusted clicks and keys possible. |

With these on, install only extensions you trust: a malicious extension that you accept gets full access to the browser.

### Lite version

`dist/zen-mcp-lite.xpi` has no privileged code and does not need the second preference. Without changing either, you can load it in `about:debugging` → *This Zen* → *Load Temporary Add-on*, but it goes away when you quit Zen. To create the file, run `npm run build`. Differences:

- clicks and keys are simulated events (`isTrusted: false`), which some sites ignore;
- it does not answer `alert`/`confirm`/`prompt` dialogs or notice the "Leave site?" warning;
- it does not intercept file pickers opened by buttons;
- `javascript_tool` fails on pages with a strict CSP, and the console may miss the first messages;
- it has no spaces, folders, split view, Glance, commands, media, settings, extensions, emulation or PDF.

## Tools

### From Claude in Chrome

| Tool | What for |
| --- | --- |
| `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp` | The session's tabs |
| `navigate` | Open an address, go back and forward |
| `computer` | Click, type, press keys, scroll, drag, hover, screenshot, zoom |
| `browser_batch` | Several actions in one call |
| `read_page`, `find`, `get_page_text` | Read the page (including iframes and shadow DOM) |
| `form_input`, `file_upload`, `upload_image` | Forms and files |
| `javascript_tool` | Run JavaScript in the page |
| `read_console_messages`, `read_network_requests` | Console and network |
| `gif_creator` | Record the actions as a GIF |
| `resize_window` | Window size |
| `list_connected_browsers`, `select_browser`, `switch_browser` | Choose between several open Zen profiles |

`click` is not one of them. It does the same as `computer` with `left_click`, under the name that small models look for.

### For Zen

| Tool | What for | Permission |
| --- | --- | --- |
| `zen_tabs` | See, organise, close and reopen your tabs; lend one to the session | Tabs |
| `zen_spaces` | Create, edit, order and delete spaces | Tabs |
| `zen_folders` | Create, edit and delete tab folders | Tabs |
| `zen_split_view`, `zen_glance` | Split view and Glance | Tabs |
| `zen_windows` | Open, move, focus and close windows | Tabs |
| `zen_command` | Run commands from Zen's palette | Tabs |
| `zen_media` | Control what is playing | Tabs |
| `zen_settings` | Zen's look and behaviour | Settings |
| `zen_addons` | Turn extensions, themes and mods on and off | Settings |
| `bookmarks` | Bookmarks | Bookmarks |
| `history` | Search and delete from the history | History |
| `downloads` | List, download, pause and cancel | Downloads |
| `export_page` | Save the whole page as PDF, image or HTML | Site |
| `emulate` | Phone, dark mode, language, time zone, offline | Site |
| `wait_for` | Wait for text, an element, an address or a quiet network | Site |
| `site_data` | See the names of cookies and storage, or clear them | Site |

Left out on purpose: saved passwords, cookie values, private windows, locked spaces, installing extensions, sharing, sync and security settings. There are no tools yet for Boosts, space routing rules and keyboard shortcuts.

### Differences from Claude in Chrome

- **`find` compares words, not meaning.** In Chrome a model interprets the request; here it is words, common synonyms (English and Portuguese) and element types. When it finds nothing, it suggests `read_page`.
- **The session's tabs are not grouped in the sidebar**, because Zen ships with tab groups turned off. The extension's button shows which ones they are.
- **Native drop-down lists** (`<select>`) are set with `form_input`; clicking them returns an error that says so.

## Security

- **Tabs**: to begin with, Claude sees only the tabs it opened and the ones you share, from the extension's button or the context menu. To see the others, it asks you for access to your tabs.
- **Areas**: tabs, bookmarks, history, downloads and settings each have their own permission, for the session or for good.
- **Confirmations**: what cannot be undone (deleting spaces, bookmarks, history or site data) and what is delicate (extensions, downloaded programs, closing many tabs) asks for confirmation every time.
- **Locked spaces and private windows** are out of reach, even for tabs that you lent before locking.
- **Sites**: the first time a session touches a site, Zen asks you. You can allow it for the session, always allow it or deny it, and manage it all from the extension's button.
- **Stop**: the *Stop* button blocks the session until you resume it.
- **Files**: `file_upload` only reads from the session's folders (the working folder, the ones Claude declares and those in `ZEN_MCP_UPLOAD_DIRS`) and refuses anything that looks like a credential.
- **Secrets**: passwords, cookies, JWTs and tokens in addresses come out redacted, also in tab lists, history and bookmarks. This is a safety net, not a guarantee.
- Zen's internal pages and those of other extensions are out of reach.
- **What Claude reads leaves your computer** as part of the conversation, like anything else you show it. Do not use it on pages that you would not paste into a chat.

## Development

```bash
npm test
```

This runs the Python tests and then starts a separate Zen, without a window, with a temporary profile and home folder: it does not touch yours. `node test/run.mjs --lite` tests the lite version, `--window` shows the window, and a regular expression filters the tests by name. To test another version of Zen, put the path of its executable in `ZEN_BIN`; for another Python, use `PYTHON_BIN`.

| Folder | What it has |
| --- | --- |
| `server/` | MCP server, in Python: tool definitions, files, connection to Zen |
| `host/` | Process in Python that Zen starts and that links the extension to the server |
| `extension/background/` | The tools, the permissions and the sessions |
| `extension/content/` | What runs in the pages |
| `extension/experiment/` | Privileged code: trusted input, spaces, folders, settings |
| `scripts/` | Installer and build |
| `test/` | End-to-end tests, and unit tests of the Python side |

The test pages are in Portuguese on purpose: they cover accented text and requests to `find` in Portuguese.

Trusted input depends on internal Gecko APIs (`chrome://remote/…`), and the Zen tools depend on its internal code (`gZenWorkspaces`, `gZenFolders`, …). If an update changes them, `npm test` shows what broke. Tested with Zen 1.27b (Gecko 162) on macOS.

## Uninstall

```bash
node ~/.zen-mcp/app/scripts/install.mjs uninstall
```

Then remove the extension in `about:addons` and reset the two preferences in `about:config`.

## License

[MIT](LICENSE)
