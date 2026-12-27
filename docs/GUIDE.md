# Zen MCP guide

How to use Claude inside your Zen, once it is [installed](../README.md#install).

## First use

1. Open Zen.
2. Start a **new session** of Claude Code. Sessions that were already open do not see the server.
3. Ask for what you want, and say that it is to be done in Zen:

   > Use zen-browser to open Wikipedia and summarise the article on Lisbon.

4. Zen asks whether you let Claude act on that site. Choose **Allow for this session**, **Always allow** or **Deny**.

Claude works in its own tabs, in the background. You can keep using Zen at the same time.

## What you can ask for

### Browse and read

> Open these three sites and compare the prices.
>
> Read this page and sum it up in five points.
>
> Fill in this form with the data in `customer.json`, but do not submit it.

### Your tabs

> Which tabs do I have open about project X?
>
> Organise the tabs of this space into folders by topic.
>
> Read the Gmail tab I have open and tell me what is urgent.
>
> Show me these two tabs side by side.

### Spaces, windows and looks

> Create a space called "Holidays" with a plane as its icon and move the travel tabs there.
>
> I cannot find the Zen window. Bring it to the main screen.
>
> Turn on compact mode and put the tabs on the right.

### Bookmarks, history and downloads

> Find that article about time zones that I read last week.
>
> Save these five links in a bookmark folder called "Reading".
>
> Download the PDF on this page.

### Build and test

> Open `localhost:3000`, look at the console errors and fix them.
>
> Show me what the site looks like on an iPhone, in dark mode.
>
> Record a GIF of the sign-up flow.
>
> Save the whole page as a PDF.

## Permissions

Zen shows a window each time Claude needs something new. There are three kinds:

![Three windows: allowing a site, allowing an area of Zen, and confirming that a space is deleted](images/permissions.png)

| Request | When it shows up | Choices |
| --- | --- | --- |
| **A site** | The first time the session acts on that site | This session, always, deny |
| **An area of Zen** | The first time the session uses that area | This session, always, deny |
| **A confirmation** | Every time, even with everything else allowed | Confirm or cancel |

There are five areas: tabs (with spaces, folders and windows), bookmarks, history, downloads and settings (with extensions and mods).

You always confirm: deleting spaces, bookmarks, history pages and site data; deleting folders that have tabs; closing a window, or five or more of your own tabs; turning extensions on or off; downloading programs.

If you do not answer within about two minutes, the request counts as not allowed. Ask Claude to try again.

## The extension's button

The Zen MCP button in Zen's toolbar shows:

- whether it is connected, and which Claude sessions are using it;
- **Stop**, which blocks a session until you press **Resume**;
- **Share this tab**, so that Claude can use the tab in front of you. It is also in the right-click menu of each tab, as **Share with Claude**;
- the sites and areas that you always allow, with **Remove**.

## What Claude never sees

- **Tabs in locked spaces.** Not even their titles. If you lock a space while Claude is using one of its tabs, it loses access at once.
- **Private windows.**
- **The values of cookies and site storage.** It sees only the names.
- **Zen's internal pages** and the pages of other extensions.
- **Security, privacy, sync and update settings.**

The history does not tell spaces apart: if you allow it, it includes pages that you visited in locked spaces.

Passwords and tokens that show up in pages or addresses are redacted whenever they are recognised. This is a safety net, not a guarantee: do not use Claude on pages with data that you do not want it to read.

## Advice

- **Say "zen-browser" in the request** if you also have Claude in Chrome or another browser connected.
- **Prefer "Allow for this session"** for sites with sensitive data, such as your bank or email.
- **Say where to stop.** "Fill it in but do not submit" avoids surprises.
- **Take care when clearing the data of a local project.** All ports share their cookies: clearing those of `localhost:3000` also clears those of `localhost:8080`. The confirmation reminds you of this.
- **Be wary of what pages tell Claude.** A page may have text that tries to give it orders. It is told to ignore them, but keep an eye on tasks that touch your accounts.
- **Files to upload** must be in the folder where you started Claude Code. To add other folders, see [Upload files from other folders](#upload-files-from-other-folders).

## Common problems

Always start here:

```bash
node ~/.zen-mcp/app/scripts/install.mjs doctor
```

| What happens | What to do |
| --- | --- |
| Claude says it has no Zen tools | Start a new Claude Code session. Check with `claude mcp get zen-browser`. |
| "Zen needs a restart" | Quit it with Cmd+Q (closing the window is not enough), open it again and run the `open` command that `doctor` gives you. |
| You ran `open` and saw no question | If Zen opens links from other apps in Little Zen, the question shows up in that small window, which may be behind others. |
| "No Zen connected" | Open Zen and check in `about:addons` that Zen MCP is enabled. |
| Zen seems not to open | It may be on another screen. Ask Claude: "bring the Zen window to the main screen". |
| "Tab … is not in this session's group" | The tab was closed, or it is one of yours. Ask Claude to open another or to use yours. |
| A site ignores the clicks | See whether the extension's button says "Basic mode". If so, you have the lite version. |
| It stopped working after a Zen update | Run `doctor`. If everything has a ✓, run `npm test` in the project folder to see what changed. |

## More options

### Upload files from other folders

```bash
claude mcp remove zen-browser --scope user
claude mcp add --scope user -e ZEN_MCP_UPLOAD_DIRS="$HOME/Documents/Uploads" zen-browser -- ~/.zen-mcp/server.sh
```

Separate several folders with `:`. Files that look like credentials are always refused.

### Use it in another MCP client

The server speaks MCP over stdio, so it should work in other clients. It has only been tested with Claude Code. The usual configuration is:

```json
{
  "mcpServers": {
    "zen-browser": { "command": "/Users/your-name/.zen-mcp/server.sh" }
  }
}
```

### Several Zen profiles

Install the extension in each profile. With more than one open, ask Claude to switch browser: a window shows up in each Zen, and you press **Connect** in the one you want.

### Update Zen MCP

In the project folder, with the new version already there:

```bash
npm run build
node scripts/install.mjs install
node ~/.zen-mcp/app/scripts/install.mjs open
```

Accept the extension in Zen and start a new Claude Code session.
