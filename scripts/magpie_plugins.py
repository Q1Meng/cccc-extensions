"""Read Magpie's page and middleware inventories, including earlier local installs."""
import json
from pathlib import Path


def registration(data: dict, name: str, target: Path) -> dict | None:
    local = [p for p in data.get("plugins", []) if Path(p["spec"]).is_absolute()]
    for plugin in local:
        if Path(plugin["spec"]).resolve() == target.resolve():
            return plugin

    # The same package can already be installed from a different checkout.
    aliases = {
        "magpie-cccc-usage": "local-cccc-group-usage",
        "magpie-antigravity-usage": "local-antigravity-usage-view",
    }
    for plugin in local:
        path = Path(plugin["spec"])
        if not path.exists():
            continue
        directory = path if path.is_dir() else path.parent
        try:
            package = json.loads((directory / "package.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if isinstance(package, dict) and package.get("name") in (name, aliases.get(name, name)):
            return plugin
    return None


def plugin_status(data: dict, plugin: dict | None) -> str:
    if plugin is None:
        return "未注册"
    if plugin.get("off"):
        return "已停用"
    spec = plugin["spec"]
    if plugin.get("error"):
        return "加载失败"
    middleware = (data.get("middleware") or {}).get(spec)
    if middleware is not None:
        if middleware.get("error"):
            return "加载失败"
        if "onRequest" in middleware.get("hooks", []):
            return "已加载"
    for entry in data.get("loaded", []):
        if entry["spec"] == spec:
            return "加载失败" if entry.get("error") else "已加载"
    return "已注册，等待加载"
