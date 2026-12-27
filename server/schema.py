"""Small helpers to write down the tools and their parameters."""


def string(description):
    return {"type": "string", "description": description}


def number(description, **limits):
    return {"type": "number", **limits, "description": description}


def boolean(description):
    return {"type": "boolean", "description": description}


def array(items, description):
    return {"type": "array", "items": {"type": items}, "description": description}


def choice(options, description):
    return {"type": "string", "enum": options, "description": description}


def define(name, title, description, properties=None, required=(), *, read_only=False, destructive=False):
    return {
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": {"type": "object", "properties": properties or {}, "required": list(required)},
        "annotations": {"title": title, "readOnlyHint": read_only, "destructiveHint": destructive, "openWorldHint": True},
    }
