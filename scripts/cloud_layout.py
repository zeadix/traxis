"""Project a Traxis layout onto the passive metadata accepted by the team library."""
import math
import re


MAX_BYTES = 128 * 1024
MAX_ITEMS = 200
QUOTA = 8 * 1024 * 1024
ID = re.compile(r"[\w.-]{1,80}", re.ASCII)
WORKSPACE = re.compile(r"workspace(?:-[1-9][0-9]{0,3})?")
TOPIC = re.compile(r"[\w./~+-]{1,256}")
SOURCE_TEXT = re.compile(r"[\w .\[\]/-]{1,512}")
FORBIDDEN = re.compile(r"(?:https?|wss?|data|file|blob|javascript):|\bbearer\s|[?&][^\s=]+=", re.I)
OUTER = {"panels", "settings", "layouts", "config", "variables", "annotations", "tf", "batch",
         "datasource", "compare", "live", "timeline", "topics", "shortcuts", "extensions"}
BUILTIN = {"video", "raw", "plot", "scene3d", "image", "log", "table", "gauge", "diagnostics",
           "states", "audio", "wall", "health", "signals", "inspect", "library", "version", "topicGraph",
           "map", "trajectory", "query", "markdown", "joints", "jointplot", "endpose", "wrench",
           "toolpath", "gripper", "episode", "navigation", "robotstate",
           "demoCockpit", "demoWheels", "demoTracking", "demoAssist", "demoMotor", "demoBattery",
           "demoCells", "demoGauges", "demoArm", "demoChassis", "demoImu", "demoWrench", "demoBus",
           "demoDbc", "demoJointCurve", "demoPath", "demoVelocity", "demoPower", "demoDecoded"}


def require(ok):
    if not ok:
        raise ValueError("Invalid portable layout")


def object_of(value, limit):
    require(isinstance(value, dict) and len(value) <= limit)
    return value


def text(value, limit):
    require(isinstance(value, str) and 0 < len(value) <= limit and value.isprintable() and not FORBIDDEN.search(value))
    return value


def matches(pattern, value):
    return isinstance(value, str) and bool(pattern.fullmatch(value))


def integer(value):
    return type(value) is int and 0 <= value < 2**32


def number(value, low, high):
    return type(value) in (int, float) and low <= value <= high and math.isfinite(value)


def tree(node, permitted, seen, depth=0):
    require(depth <= 24)
    if isinstance(node, str):
        require(permitted(node) and node not in seen)
        seen.add(node)
        return node
    if node is None:
        require(depth == 0)
        return None
    node = object_of(node, 4)
    if node.get("type") == "tabs":
        tabs, index = node.get("tabs"), node.get("activeTabIndex")
        require(isinstance(tabs, list) and 1 <= len(tabs) <= 64 and all(isinstance(tab, str) for tab in tabs)
                and integer(index) and index < len(tabs))
        return dict(type="tabs", tabs=[tree(tab, permitted, seen, depth+1) for tab in tabs], activeTabIndex=index)
    children, direction = node.get("children"), node.get("direction")
    require(node.get("type") == "split" and direction in ("row", "column") and isinstance(children, list)
            and 2 <= len(children) <= 64)
    result = dict(type="split", direction=direction,
                  children=[tree(child, permitted, seen, depth+1) for child in children])
    if "splitPercentages" in node:
        weights = node["splitPercentages"]
        require(isinstance(weights, list) and len(weights) == len(children) and
                all(number(weight, 0, 100) for weight in weights) and sum(weights) > 0)
        result["splitPercentages"] = weights
    return result


def binding(source):
    source = object_of(source, 5)
    ident, topic, encoding = source.get("id"), source.get("topic"), source.get("encoding")
    schema, track = source.get("schemaName"), source.get("trackId")
    require(integer(ident) and matches(TOPIC, text(topic, 256)) and matches(SOURCE_TEXT, text(encoding, 48)))
    result = dict(id=ident, topic=topic, encoding=encoding)
    if schema:
        require(matches(SOURCE_TEXT, text(schema, 160)))
        result["schemaName"] = schema
    if track is not None and track != -1:
        require(integer(track))
        result["trackId"] = track
    return result


def visible_workspace(node, active, workspaces):
    if isinstance(node, str):
        return node == active
    if node["type"] == "tabs":
        tabs = node["tabs"]
        require(all((tab in workspaces) == (tabs[0] in workspaces) for tab in tabs))
        return tabs[node["activeTabIndex"]] == active
    return any([visible_workspace(child, active, workspaces) for child in node["children"]])


def display_settings(raw, source_ids):
    raw = object_of(raw, 160)
    settings = {}
    for key in ("unbound", "grid", "car", "cubes", "spheres", "cylinders", "arrows", "lines", "triangles",
                "texts", "poses", "singleTopic"):
        if type(raw.get(key)) is bool:
            settings[key] = raw[key]
    for key in ("maxAge", "min", "max", "expandDepth", "decimals"):
        if number(raw.get(key), -10**12, 10**12):
            settings[key] = raw[key]
    visibility = raw.get("visibility")
    if isinstance(visibility, dict):
        settings["visibility"] = {name: visibility[name] for name in (
            "grid", "car", "cubes", "spheres", "cylinders", "arrows", "lines", "triangles", "texts", "poses",
        ) if type(visibility.get(name)) is bool}
    for key in ("mode", "view", "unit", "device", "bodyType", "pa", "pb"):
        item = raw.get(key)
        if isinstance(item, str) and len(item) <= 80 and matches(SOURCE_TEXT, item) and not FORBIDDEN.search(item):
            settings[key] = item
    for key in ("overlayScene", "overlay2D", "calibChannel", "jointChannel", "goalChannel", "commandChannel"):
        if integer(raw.get(key)) and raw[key] in source_ids:
            settings[key] = raw[key]
    if isinstance(raw.get("sceneChannels"), list):
        settings["sceneChannels"] = list(dict.fromkeys(i for i in raw["sceneChannels"] if integer(i) and i in source_ids))[:64]
    if isinstance(raw.get("series"), list):
        settings["series"] = [dict(channelId=line["channelId"], path=line["path"], filter="")
                              for line in raw["series"][:32] if isinstance(line, dict) and integer(line.get("channelId"))
                              and line["channelId"] in source_ids and matches(SOURCE_TEXT, line.get("path"))]
    return settings


def passive_layout(layout):
    layout = object_of(layout, 16)
    inner = object_of(layout.get("inner"), 6)
    require(layout.get("version") == 2 and inner.get("version") == 1)
    windows = object_of(inner.get("windows"), 128)
    outer = object_of(layout.get("outerWindows"), 32)
    extra = object_of(layout.get("extraWorkspaces", {}), 16)
    active = layout.get("activeWorkspace", "workspace")
    require(matches(WORKSPACE, active) and active not in extra and all(matches(WORKSPACE, ident) for ident in extra))
    workspaces = {active, *extra}
    require("workspace" in workspaces)

    outer_seen = set()
    outer_tree = tree(layout.get("outerTree"), lambda ident: ident in workspaces or ident in OUTER, outer_seen)
    require(outer_tree is not None and workspaces <= outer_seen and visible_workspace(outer_tree, active, workspaces))
    outer_defs = {}
    for ident, config in outer.items():
        require(ident in OUTER or ident in workspaces)
        config = object_of(config, 4)
        require(config.get("id") == ident)
        title = config.get("title", "view.workspace")
        require(matches(ID, title))
        outer_defs[ident] = dict(id=ident, title=title)

    saved_sources = layout.get("bindingSources", [])
    require(isinstance(saved_sources, list) and len(saved_sources) <= 128)
    sources = [binding(source) for source in saved_sources]
    source_ids = {source["id"] for source in sources}
    require(len(sources) == len(source_ids))
    track_ids = {source.get("trackId") for source in sources if "trackId" in source}
    descriptors = {}
    for ident, panel in windows.items():
        panel = object_of(panel, 8)
        kind = panel.get("type")
        require(matches(ID, ident) and panel.get("id") == ident and isinstance(kind, str) and
                (kind in BUILTIN or re.fullmatch(r"pro(?:R[1-8]|C[1-4]|A[1-4]|M[1-5])", kind)))
        bind = panel.get("bindId")
        require(bind is None or integer(bind))
        settings = display_settings(panel.get("settings") or {}, source_ids)
        if bind is not None and bind not in (track_ids if kind == "video" else source_ids):
            bind = None
            settings["unbound"] = True
        descriptor = dict(id=ident, type=kind, bindId=bind, settings=settings)
        if panel.get("title"):
            descriptor["title"] = text(panel["title"], 96)
        if panel.get("titleMode") in ("custom", "topic"):
            descriptor["titleMode"] = panel["titleMode"]
        descriptors[ident] = descriptor

    seen = set()
    inner_tree = tree(inner.get("tree"), windows.__contains__, seen)
    extra_trees = {ident: tree(value, windows.__contains__, seen) for ident, value in extra.items()}
    return dict(version=2, outerTree=outer_tree, outerWindows=outer_defs, activeWorkspace=active,
                extraWorkspaces=extra_trees, bindingSources=sources,
                inner=dict(version=1, tree=inner_tree, windows={ident: item for ident, item in descriptors.items() if ident in seen}))
