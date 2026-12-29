"""Tool definitions. Except for click, the ones in this file have the names and parameters of the Claude in Chrome MCP."""
from schema import boolean, choice, define, number, string
from zen_tools import ZEN_TOOLS


def tab_id(what="Tab to act on"):
    return number(f"{what}. Must be a tab in this session's group; call tabs_context_mcp first if you don't have a valid ID.")


def point(description):
    return {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2, "description": description}


REF = 'Element reference from read_page or find (e.g. "ref_38"). References from inside iframes look like "ref_4f123".'
SUMMARY = string(
    "A few words saying what this action does on the page and to what, for example 'Opens the Filters menu'. Shown to the user and used as the GIF label. State the effect only, and accurately; no passwords or other secrets."
)

TOOLS = [
    define(
        "tabs_context_mcp", "List session tabs",
        "Lists the Zen tabs this session can use. Each session has its own group of tabs; the user's other tabs are not visible unless they share one from the Zen MCP toolbar button. Call it when you need a tab ID. Work in a tab of your own rather than one the user shared, unless they ask you to use theirs.",
        {"createIfEmpty": boolean("Opens an empty tab if the session has none. Otherwise it has no effect.") },
        read_only=True,
    ),
    define(
        "tabs_create_mcp", "Open a tab",
        "Opens another empty tab in this session's group, in the background. Tabs you create are yours to clean up: close each one with tabs_close_mcp when you no longer need it, unless the user wants it kept. To open a URL in a new tab, call navigate with newTab: true instead.",
    ),
    define(
        "tabs_close_mcp", "Close a tab",
        "Closes a tab of this session's group by its ID.",
        {"tabId": tab_id("Tab to close")}, ["tabId"],
    ),
    define(
        "navigate", "Navigate",
        "Opens a URL, or goes back or forward in the tab's history, and waits for the page to load. Without tabId (URLs only) it uses the first tab of the session's group and creates one if needed. With newTab: true it opens the URL in a new tab. The result lists the tabs and their IDs.",
        {
            "url": string('URL to open, with or without protocol (defaults to https://, or http:// for localhost). With tabId, a path such as "/basket" is relative to the page the tab is on. Use "back" or "forward" to move through history.'),
            "tabId": number('Tab to navigate. Required for "back"/"forward" and inside browser_batch.'),
            "newTab": boolean("Open the URL in a new tab of the group; tabId is ignored. Not for use inside browser_batch."),
            "force": boolean('Discard unsaved changes when the page would show a "Leave site?" dialog. Defaults to false: navigation is blocked with an error so you can decide. Set it only after that error, and only if the input is your own or the user agreed to lose it.'),
        },
        ["url"],
    ),
    define(
        "computer", "Mouse, keyboard and screenshots",
        "Uses a mouse and keyboard on a page and takes screenshots. Input goes straight to the tab, so it works in background tabs and does not move the user's cursor. Take a screenshot before clicking by coordinate; coordinates are pixels of the full-size screenshot. Prefer ref over coordinate when you have one.",
        {
            "action": {
                "type": "string",
                "enum": ["left_click", "right_click", "type", "screenshot", "wait", "scroll", "key", "left_click_drag", "double_click", "triple_click", "zoom", "scroll_to", "hover"],
                "description": "\n".join([
                    "The action to perform:",
                    "* `left_click`, `right_click`, `double_click`, `triple_click`: click at a coordinate or ref.",
                    "* `type`: type text into the focused element. Each line break presses Enter, which can send a message early; use `key` with shift+Enter for a new line in a chat box. A tab is typed as a character; press Tab with `key` to change field.",
                    "* `key`: press keys. Also answers a dialog the page is showing: Enter accepts, Escape dismisses.",
                    "* `screenshot`: capture the visible part of the page.",
                    "* `zoom`: capture a region at higher resolution.",
                    "* `scroll`: scroll at a coordinate. `scroll_to`: bring an element into view.",
                    "* `hover`: move the mouse without clicking, to reveal tooltips or menus.",
                    "* `left_click_drag`: drag from start_coordinate to coordinate.",
                    "* `wait`: wait for a number of seconds.",
                ]),
            },
            "tabId": tab_id(),
            "coordinate": point("[x, y] from the top-left of the viewport. For left_click_drag this is the end position. Clicks and hover need this or `ref`, not both. For scroll it defaults to the centre of the viewport."),
            "start_coordinate": point("[x, y] where left_click_drag starts."),
            "ref": string(f"{REF} Required for scroll_to; an alternative to coordinate for clicks and hover."),
            "text": string('Text for `type`, or keys for `key`: space-separated, with + for combinations (e.g. "Backspace Backspace", "shift+Enter"). Use cmd on macOS and ctrl elsewhere for shortcuts (e.g. "cmd+a"). Browser shortcuts such as cmd+t and page zoom are not available.'),
            "repeat": number("How many times to repeat the key sequence. Default 1.", minimum=1, maximum=100),
            "modifiers": string('Modifier keys held during a click or scroll: "ctrl", "shift", "alt", "cmd", combined with "+".'),
            "duration": number("Seconds to wait. Required for `wait`.", minimum=0, maximum=10),
            "scroll_direction": choice(["up", "down", "left", "right"], "Required for `scroll`."),
            "scroll_amount": number("Scroll wheel ticks. Default 3.", minimum=1, maximum=10),
            "region": {"type": "array", "items": {"type": "number"}, "minItems": 4, "maxItems": 4, "description": "[x0, y0, x1, y1] to capture with `zoom`, in the same pixels as coordinate."},
            "scale": number("For screenshot and zoom: scale of the returned image. 0.5 costs about a quarter of the tokens. Coordinates always refer to the full-size frame.", minimum=0.1, maximum=1),
            "save_to_disk": boolean("For screenshot and zoom: also save the image and return its path. Only when you intend to give the file to the user."),
            "action_summary": SUMMARY,
        },
        ["action", "tabId"],
    ),
    define(
        "click", "Click",
        "Clicks once, with the left button, on an element (ref) or a point of the screenshot (coordinate). For other clicks, typing, keys, scrolling and screenshots use computer.",
        {
            "tabId": tab_id(),
            "ref": string(f"{REF} Give ref or coordinate, not both."),
            "coordinate": point("[x, y] from the top-left of the viewport. Give ref or coordinate, not both."),
            "action_summary": SUMMARY,
        },
        ["tabId"],
    ),
    define(
        "browser_batch", "Run several actions",
        "Runs several tool calls in one round trip, in order, stopping at the first error. Use it whenever you can predict two or more steps, e.g. click a field, type, press Enter, screenshot. Coordinates refer to the screenshot taken before this call. Cannot be nested.",
        {
            "actions": {
                "type": "array",
                "description": 'Calls to run, e.g. [{"name":"computer","input":{"action":"left_click","coordinate":[100,200],"tabId":1}},{"name":"computer","input":{"action":"type","text":"hello","tabId":1}}]',
                "items": {
                    "type": "object",
                    "properties": {
                        "name": string("Tool name, e.g. computer, navigate, find."),
                        "input": {"type": "object", "description": "That tool's input, exactly as in a direct call."},
                    },
                    "required": ["name", "input"],
                },
            },
        },
        ["actions"],
    ),
    define(
        "read_page", "Read page structure",
        "Returns the page as an accessibility tree with a reference for each element, including iframes and shadow DOM. By default it covers the whole page, off-screen elements too. Output is limited to 50000 characters unless max_chars says otherwise.",
        {
            "tabId": tab_id("Tab to read"),
            "filter": choice(["interactive", "all"], '"interactive" returns only the buttons, links and inputs on screen (with ref_id, also those off screen); "all" returns everything. Default "all".'),
            "depth": number("Maximum depth of the tree. Default 15."),
            "ref_id": string("Read only this element and its children."),
            "max_chars": number("Maximum characters of output. Default 50000."),
        },
        ["tabId"],
        read_only=True,
    ),
    define(
        "find", "Find elements",
        'Finds elements by purpose ("search bar", "login button") or by text ("organic mango"), in English or Portuguese. Matches words, common synonyms and element types rather than meaning, so words that appear on the page work best. Returns up to 20 matches with references.',
        {"query": string("What to find."), "tabId": tab_id("Tab to search in")},
        ["query", "tabId"],
        read_only=True,
    ),
    define(
        "form_input", "Fill in a form field",
        "Sets the value of a form element by reference: text fields, dropdowns, checkboxes, radios, dates, sliders and rich text editors.",
        {
            "ref": {"type": "string", "description": REF},
            "value": {"type": ["string", "number", "boolean", "array"], "items": {"type": "string"}, "description": "The value. Boolean for checkboxes; option value or text for dropdowns (an array for multiple selection); YYYY-MM-DD for dates."},
            "tabId": tab_id(),
            "action_summary": SUMMARY,
        },
        ["ref", "value", "tabId"],
    ),
    define(
        "get_page_text", "Read page text",
        "Extracts the plain text of the page, preferring the main article. Best for articles and other text-heavy pages.",
        {"tabId": tab_id("Tab to read"), "max_chars": number("Maximum characters of output. Default 50000.") },
        ["tabId"],
        read_only=True,
    ),
    define(
        "javascript_tool", "Run JavaScript",
        "Runs JavaScript in the page and returns the value of the last expression. Top-level await works, so write the expression you want rather than `return ...`. It can use the DOM and the page's own variables. Values that look like credentials come back as [BLOCKED: ...].",
        {
            "action": choice(["javascript_exec"], 'Must be "javascript_exec".'),
            "text": string("The code to run."),
            "tabId": tab_id("Tab to run the code in"),
        },
        ["action", "text", "tabId"],
    ),
    define(
        "read_console_messages", "Read the console",
        "Reads console output and uncaught errors of a tab, including what the current page logged before this call. Messages are dropped when the tab moves to another domain. Pass a pattern to avoid irrelevant messages.",
        {
            "tabId": tab_id("Tab to read"),
            "pattern": string("Regular expression, case-insensitive (e.g. 'error|warning')."),
            "onlyErrors": boolean("Only errors and exceptions."),
            "limit": number("Maximum messages. Default 100."),
            "clear": boolean("Clear the messages after reading."),
        },
        ["tabId"],
        read_only=True,
    ),
    define(
        "read_network_requests", "Read network requests",
        "Lists the HTTP requests of a tab since it joined the session: method, URL, status, type and duration. Cleared when the tab moves to another domain. Credentials in URLs are shown as REDACTED.",
        {
            "tabId": tab_id("Tab to read"),
            "urlPattern": string("Only requests whose URL contains this text (e.g. '/api/')."),
            "limit": number("Maximum requests. Default 100."),
            "clear": boolean("Clear the requests after reading."),
        },
        ["tabId"],
        read_only=True,
    ),
    define(
        "file_upload", "Upload files",
        "Puts local files into a file input. Do not click upload buttons first; find the input with read_page or find and pass its ref. If clicking a button reports a suppressed file picker, use ref \"ref_picker\". A ref that is not a file input receives the files as a drop. Files must be in this session's working folders. 10 MB in total.",
        {
            "paths": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths of the files."},
            "ref": {"type": "string", "description": REF},
            "tabId": tab_id(),
        },
        ["paths", "ref", "tabId"],
    ),
    define(
        "upload_image", "Upload a screenshot",
        "Uploads a screenshot taken with the computer tool to a file input (ref) or drops it at a visible spot (coordinate). Screenshot IDs last a few minutes. For other files use file_upload.",
        {
            "imageId": string("ID returned with the screenshot."),
            "ref": string(f"{REF} Give ref or coordinate, not both."),
            "coordinate": point("[x, y] to drop the image at. Give ref or coordinate, not both."),
            "filename": string('File name shown to the page. Default "image.png" or "image.jpg".'),
            "tabId": tab_id(),
        },
        ["imageId", "tabId"],
    ),
    define(
        "gif_creator", "Record a GIF",
        "Records the session's actions and exports them as an animated GIF with click markers, action labels and a progress bar. While recording, each click, computer, navigate and form action except a screenshot adds a frame; use computer's `wait` for a frame of the page as it is.",
        {
            "action": choice(["start_recording", "stop_recording", "export", "clear"], "start_recording, stop_recording (keeps the frames), export (creates the GIF) or clear (discards the frames)."),
            "tabId": tab_id("A tab of the session being recorded"),
            "download": boolean("Set to true for export: saves the GIF in the browser's downloads folder."),
            "filename": string("File name for export. Default recording-[timestamp].gif."),
            "options": {
                "type": "object",
                "description": "Export options; all default to true, and quality to 10.",
                "properties": {
                    "showClickIndicators": boolean("Circles at click locations."),
                    "showDragPaths": boolean("Arrows for drags."),
                    "showActionLabels": boolean("Labels describing each action."),
                    "showProgressBar": boolean("Progress bar at the bottom."),
                    "showWatermark": boolean("Small Zen MCP mark."),
                    "quality": number("1 is best and slowest.", minimum=1, maximum=30),
                },
            },
        },
        ["action", "tabId"],
    ),
    define(
        "resize_window", "Resize the window",
        "Resizes the Zen window that holds the tab. This is the user's own window, so restore its size when you finish.",
        {"width": number("Width in pixels."), "height": number("Height in pixels."), "tabId": tab_id("A tab in the window")},
        ["width", "height", "tabId"],
    ),
    define(
        "list_connected_browsers", "List Zen browsers",
        "Lists the running Zen browsers (one per profile) that have the Zen MCP extension, with their deviceId, name and whether this session uses them.",
        read_only=True,
    ),
    define(
        "select_browser", "Choose a Zen browser",
        "Makes this session use a given Zen browser. Use it after list_connected_browsers when several are running.",
        {"deviceId": string("The deviceId from list_connected_browsers.") },
        ["deviceId"],
    ),
    define(
        "switch_browser", "Let the user choose a Zen browser",
        "Asks in every running Zen browser and waits up to 2 minutes for the user to accept in the one they want. If you know the deviceId, use select_browser instead.",
    ),
    *ZEN_TOOLS,
]
