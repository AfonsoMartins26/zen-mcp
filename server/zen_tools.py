"""Tools beyond Claude in Chrome: Zen itself, and more to do with a page."""
from schema import array, boolean, choice, define, number, string

TAB_IDS = array("number", 'Tab IDs, from zen_tabs with action "list".')
WINDOW = number("Window to act in. Default: the one the user used last.")
SPACE = string("Name or id of the space.")
ICON = string('An emoji, or a built-in icon such as "book", "briefcase", "code", "rocket", "music" or "globe". Empty removes it.')
SESSION_TAB = number("A tab of this session.")

ZEN_TOOLS = [
    define(
        "zen_tabs", "Manage the user's tabs",
        "Sees and organises all of the user's tabs, not only this session's. Start with \"list\", which shows spaces, folders and tab IDs. To read or act on the page of one of the user's tabs, first bring it into the session with \"use\". Close only what the user asked to close. Tabs in locked spaces and private windows never show up.",
        {
            "action": choice(
                ["list", "activate", "use", "release", "close", "reopen", "pin", "unpin", "add_essential", "remove_essential", "mute", "unmute", "reload", "duplicate", "unload", "rename", "move"],
                "list (filter with query or space), activate (shows it to the user), use / release (lend a tab to this session's page tools and give it back), close, reopen (last closed), pin, unpin, add_essential, remove_essential, mute, unmute, reload, duplicate, unload (frees memory), rename (empty name restores the title), move (to space, folder, windowId or index)."
            ),
            "tabIds": TAB_IDS,
            "query": string("For list: only tabs whose title or address contains this."),
            "space": string("For list: only this space. For move: the space to move to. Name or id."),
            "folder": string("For move: the folder to move to. Name or id."),
            "index": number("For move: position in the window."),
            "windowId": number("For list: the window to look at. For move: the window to move to."),
            "name": string("For rename."),
            "force": boolean("For close: also close tabs with unsaved input. Only if the user agreed to lose it."),
        },
        ["action"], destructive=True
    ),
    define(
        "zen_spaces", "Manage spaces",
        "Lists, creates, edits, orders and deletes Zen's spaces (workspaces). Deleting asks the user every time.",
        {
            "action": choice(["list", "create", "update", "switch", "move", "unload", "delete"], "list, create (needs name), update (name, icon, colors or container), switch (takes the user there), move (to index), unload (frees its tabs from memory), delete (closes its tabs)."),
            "space": SPACE,
            "name": string("For create and update."),
            "icon": ICON,
            "colors": {**array("string", 'Theme: up to 3 hex colours, e.g. ["#f76f53", "#2b7a4b"]. An empty list restores the default.'), "maxItems": 3},
            "container": number("Id of the container that new tabs of the space use. 0 for none."),
            "index": number("For move: position, from 0."),
            "windowId": WINDOW,
        },
        ["action"], destructive=True
    ),
    define(
        "zen_folders", "Manage tab folders",
        "Lists, creates, edits and deletes the tab folders in Zen's sidebar. Tabs in a folder are pinned. Deleting a folder closes its tabs and asks the user first; ungroup keeps them.",
        {
            "action": choice(["list", "create", "add_tabs", "remove_tabs", "update", "collapse", "expand", "ungroup", "delete"], "create needs name, and takes tabIds, space, parent and icon; update takes name and icon."),
            "folder": string("Name or id of the folder."),
            "name": string("For create and update."),
            "tabIds": TAB_IDS,
            "space": string("For create: the space to put it in. Default: the active one."),
            "parent": string("For create: folder to nest it in."),
            "icon": ICON,
            "windowId": WINDOW,
        },
        ["action"], destructive=True
    ),
    define(
        "zen_split_view", "Split view",
        "Shows 2 to 4 tabs next to each other, or undoes it.",
        {
            "action": choice(["split", "unsplit"], "split needs 2 to 4 tabIds of the same space; unsplit needs one tab of the split."),
            "tabIds": TAB_IDS,
            "layout": choice(["side_by_side", "stacked", "grid"], "Default side_by_side."),
        },
        ["action", "tabIds"]
    ),
    define(
        "zen_glance", "Glance",
        "Shows a page to the user in a Glance, Zen's overlay above the current tab. The page joins this session.",
        {"action": choice(["open", "expand", "close"], "open (needs url), expand (turns it into a normal tab), close."), "url": string("Address to open."), "windowId": WINDOW},
        ["action"]
    ),
    define(
        "zen_windows", "Manage windows",
        "Lists, opens, focuses, arranges and closes Zen windows. If the user cannot find Zen, arrange with main_screen: true brings a window back to their main screen.",
        {
            "action": choice(["list", "open", "focus", "arrange", "close"], "open (optional url), focus, arrange (left, top, width, height, state or main_screen), close (asks the user)."),
            "windowId": number("Needed for focus, arrange and close."),
            "url": string("For open."),
            "left": number("Pixels from the left of the main screen."), "top": number("Pixels from the top."),
            "width": number("Width in pixels."), "height": number("Height in pixels."),
            "state": choice(["normal", "maximized", "minimized", "fullscreen"], "State of the window."),
            "main_screen": boolean("Moves the window to the main screen."),
        },
        ["action"], destructive=True
    ),
    define(
        "zen_command", "Run a Zen command",
        "Runs a command from Zen's own command palette on the user's active tab or window: compact mode, light or dark appearance, tabs on the right, next space, print, find in page and others. Prefer the specific tools when there is one.",
        {"action": choice(["list", "run"], "list shows the commands and which are available now."), "command": string("Command id from list."), "windowId": WINDOW},
        ["action"]
    ),
    define(
        "zen_media", "Control media",
        "Lists the tabs that are playing audio or video and controls them.",
        {
            "action": choice(["list", "play", "pause", "next", "previous", "seek", "picture_in_picture"], "What to do. Pages support different subsets; list shows them."),
            "tabId": number("The tab. Needed except for list."), "position": number("For seek: seconds from the start."),
        },
        ["action"]
    ),
    define(
        "zen_settings", "Zen settings",
        "Reads and changes settings of Zen's look and behaviour (sidebar, compact mode, theme, Glance, split view, address bar and so on). Settings about security, privacy, sync and updates are off limits.",
        {
            "action": choice(["list", "set", "reset"], "list (filter with query), set (name and value), reset (back to default)."),
            "query": string('For list: part of the name, e.g. "compact".'), "name": string("Full name, e.g. zen.view.compact.hide-toolbar."),
            "value": {"type": ["string", "number", "boolean"], "description": "New value, of the same type as the current one."},
        },
        ["action"]
    ),
    define(
        "zen_addons", "Extensions, themes and mods",
        "Lists the installed extensions, themes and Zen mods, and turns them on or off. The user confirms every change. It cannot install or remove anything.",
        {"action": choice(["list", "enable", "disable"], "What to do."), "id": string("Id from list.")},
        ["action"], destructive=True
    ),
    define(
        "bookmarks", "Bookmarks",
        "Searches, lists, creates, edits and removes the user's bookmarks. Removing asks the user every time.",
        {
            "action": choice(["search", "list", "create", "update", "remove"], "search (query), list (contents of the folder id; without id, the top level), create (title and url; without url, a folder), update (id plus title, url, parentId or index), remove (id)."),
            "query": string("For search."), "id": string("Bookmark or folder id."), "title": string("Title."), "url": string("http or https address."),
            "parentId": string("Folder to put it in."), "index": number("Position in the folder."), "limit": number("For search. Default 50."),
        },
        ["action"], destructive=True
    ),
    define(
        "history", "Browsing history",
        "Searches the user's browsing history, or removes given pages from it after the user confirms. Look up only what the task needs.",
        {
            "action": choice(["search", "remove"], "search (query, from, to, limit) or remove (urls)."),
            "query": string("Words in the title or address. Empty lists the most recent."),
            "from": string("Earliest visit, e.g. 2026-01-31 or an ISO time."), "to": string("Latest visit."),
            "limit": number("Default 50, at most 500."), "urls": array("string", "For remove: exact addresses."),
        },
        ["action"], destructive=True
    ),
    define(
        "downloads", "Downloads",
        "Lists the user's downloads, downloads a file from an address with the user's sign-ins, and controls downloads in progress. Never opens files. Files that can run on the computer need the user's confirmation.",
        {
            "action": choice(["list", "start", "pause", "resume", "cancel", "show", "forget"], "list (query, limit), start (url, filename), pause, resume, cancel, show (reveals the file in its folder), forget (removes it from the list, keeps the file)."),
            "id": number("Download id."), "url": string("For start."), "filename": string("For start: name, or path inside the downloads folder."),
            "query": string("For list."), "limit": number("For list. Default 20."),
        },
        ["action"]
    ),
    define(
        "export_page", "Save a page as a file",
        "Saves the whole page of a tab, not only the visible part, to the user's downloads folder as PDF, image or HTML.",
        {
            "tabId": SESSION_TAB, "format": choice(["pdf", "png", "jpeg", "html"], "Default pdf."), "filename": string("Default: the page title."),
            "landscape": boolean("PDF only."), "background": boolean("PDF only: print background colours. Default true."), "scale": number("PDF 0.1 to 2; images 1 by default."),
        },
        ["tabId"]
    ),
    define(
        "emulate", "Emulate a device",
        "Makes a tab behave like another device or environment, to test a page. Undo it with reset: true when you finish.",
        {
            "tabId": SESSION_TAB, "device": choice(["iphone", "android", "tablet"], "Sets size, pixel ratio and, for phones, user agent."),
            "width": number("Viewport width."), "height": number("Viewport height."), "dpr": number("Device pixel ratio. 0 restores it."),
            "color_scheme": choice(["light", "dark", "auto"], "What prefers-color-scheme reports."), "user_agent": string("Empty restores it."),
            "offline": boolean("Cuts the network of this tab."), "language": string('E.g. "pt-PT".'), "timezone": string('E.g. "America/New_York".'),
            "print_media": boolean("Applies the print styles."), "reset": boolean("Undoes everything."),
        },
        ["tabId"]
    ),
    define(
        "wait_for", "Wait for something",
        "Waits until a page meets every condition given, instead of guessing a delay. Fails when the time runs out, saying what is missing.",
        {
            "tabId": SESSION_TAB, "text": string("Text that must be visible."), "text_gone": string("Text that must be gone."),
            "selector": string("CSS selector of an element that must be visible."), "url": string("Text that the address must contain."),
            "network_idle": boolean("No requests for half a second."), "timeout": number("Seconds, 1 to 60. Default 15."),
        },
        ["tabId"], read_only=True
    ),
    define(
        "site_data", "Cookies and storage of a site",
        "Lists the cookies and storage of a tab's site by name and size, never their values, or clears them after the user confirms, which signs them out of the site. Cookies are shared by all ports of a host, so clearing localhost:3000 also takes those of localhost:8080.",
        {"action": choice(["list", "clear"], "What to do."), "tabId": SESSION_TAB},
        ["action", "tabId"], destructive=True
    ),
]
