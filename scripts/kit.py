"""Cross-platform CCCC patch/build manager and Magpie plugin helper.

Usage:
  python scripts/kit.py status                 Show layer integrity and local releases/plugins
  python scripts/kit.py apply [version] [dir]  Download upstream CCCC tag, apply layers, verify baseline
  python scripts/kit.py build [version]        Apply layers, run tests, and build standalone binary
  python scripts/kit.py verify                 Replay 0.4.91 layers to an isolated dir and verify baseline
  python scripts/kit.py select <tag>           Switch active release tag (Windows tray / local launcher)
  python scripts/kit.py rollback               Revert active release tag to previous selection
  python scripts/kit.py magpie-status          Check Magpie gateway plugin registration status
  python scripts/kit.py magpie-install         Register missing local Magpie plugins (non-destructive)
"""
from __future__ import annotations

from datetime import datetime
from pathlib import Path, PurePosixPath
import hashlib
import json
import os
import re
import shutil
import subprocess as sp
import sys
import urllib.request as web
import zipfile

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parent
CCCC_DIR = REPO / "cccc"
MAGPIE_DIR = REPO / "magpie"
PLUGINS_DIR = REPO / "plugins"
HOME = Path(os.environ.get("CCCC_HOME_DIR") or (REPO.parent / "CCCC")).resolve()
STORE = Path(os.environ.get("CCCC_HOME") or (HOME / "data")).resolve()

UPSTREAM_ARCHIVE_PREFIX = "https://codeload.github.com/ChesterRa/cccc/zip/refs/tags/v"
REF_VERSION = "0.4.91"
REF_SHA256 = "a56592a92e84b6998c7915efd1d07bd04002fed6bb37fe90bde237dbff462801"
IS_WIN = os.name == "nt"


def locate(var: str, names: list[str], fallback: str) -> Path:
    if value := os.environ.get(var):
        return Path(value)
    for name in names:
        for folder in (REPO / "bin", HOME, REPO.parent / "MagpieAgent"):
            if (folder / name).is_file():
                return folder / name
        if found := shutil.which(name):
            return Path(found)
    return Path(fallback)


MAGPIE_EXE = locate(
    "MAGPIE_EXE",
    ["magpie-windows-amd64.exe", "magpie.exe", "magpie"] if IS_WIN else ["magpie"],
    "magpie.exe" if IS_WIN else "magpie",
)
NODE_EXE = locate("CCCC_NODE_EXE", ["node.exe", "node"] if IS_WIN else ["node"], "node")
ENV = {**os.environ, "CCCC_HOME": str(STORE)}

MAGPIE_PLUGINS = [
    ("magpie-cccc-usage", MAGPIE_DIR / "magpie-cccc-usage"),
    ("magpie-antigravity-usage", MAGPIE_DIR / "magpie-antigravity-usage"),
    (
        "magpie-context-guard",
        MAGPIE_DIR / "magpie-context-guard" / "magpie-context-guard.middleware.js",
    ),
]


def check(ok: bool, why: str) -> None:
    if not ok:
        raise RuntimeError(why)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp-{os.getpid()}")
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def run_capture(*args, timeout: int = 45):
    return sp.run(
        [str(a) for a in args],
        env=ENV,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def magpie_json(*args):
    res = run_capture(MAGPIE_EXE, *args)
    check(res.returncode == 0, f"Magpie 命令失败（{res.stderr.strip() or res.stdout.strip()}），请检查 MAGPIE_EXE。")
    return json.loads(res.stdout)


def run_step(args: list[str], cwd: Path, log=None) -> None:
    print("  ->", " ".join(args[:3]), flush=True)
    res = sp.run(args, cwd=cwd, env=ENV, stdout=log, stderr=sp.STDOUT if log else None)
    hint = f" 日志：{log.name}" if log else ""
    check(res.returncode == 0, f"命令执行失败（退出码 {res.returncode}）。{hint}")


def validate_version(v: str) -> str:
    check(bool(re.fullmatch(r"\d+\.\d+\.\d+(?:-rc[.-]?\d+)?", v)), "版本号格式应为 0.4.91")
    return v


def iter_layers():
    ids = read_json(CCCC_DIR / "layers.json")
    done: list[str] = []
    for key in ids:
        d = CCCC_DIR / "extensions" / key
        meta = read_json(d / "manifest.json")
        patch = d / "extension.patch"
        check(
            meta["id"] == key
            and sha256_file(patch) == meta["sha256"]
            and set(meta["requires"]) <= set(done),
            f"扩展依赖或 SHA-256 校验失败：{key}",
        )
        done.append(key)
        yield meta, patch


def get_source_zip(v: str) -> Path:
    validate_version(v)
    dest = CCCC_DIR / "sources" / f"{v}.zip"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not dest.exists():
        print(f"从 ChesterRa/cccc 官方标签下载 v{v} ...", flush=True)
        tmp = dest.with_suffix(".part")
        with web.urlopen(UPSTREAM_ARCHIVE_PREFIX + v, timeout=120) as res, tmp.open("wb") as out:
            check(res.url.startswith("https://codeload.github.com/"), "下载来源域名不匹配")
            shutil.copyfileobj(res, out)
        check(zipfile.is_zipfile(tmp), "下载的源码包无效")
        os.replace(tmp, dest)
    if v == REF_VERSION:
        check(sha256_file(dest) == REF_SHA256, f"原版源码 v{REF_VERSION} SHA-256 校验失败")
    return dest


def prepare(v: str, target_dir: Path | None = None) -> Path:
    archive_path = get_source_zip(v)
    if target_dir is None:
        jobs = CCCC_DIR / "jobs"
        jobs.mkdir(parents=True, exist_ok=True)
        job = jobs / f"{v}-{os.urandom(6).hex()}"
    else:
        job = target_dir.resolve()
        check(not job.exists() or not any(job.iterdir()), f"目标目录非空：{job}")
    job.mkdir(parents=True, exist_ok=True)
    print("源码目录:", job, flush=True)

    with zipfile.ZipFile(archive_path) as archive:
        prefix = archive.namelist()[0].split("/")[0] + "/"
        check(sum(e.file_size for e in archive.infolist()) < 600 * 1024**2, "源码归档异常大")
        for e in archive.infolist():
            name = e.filename
            check(
                name.startswith(prefix)
                and not any(k in name for k in ("\\", ":"))
                and not ({"..", ".git"} & set(PurePosixPath(name).parts)),
                f"非法归档路径：{name}",
            )
            if e.is_dir():
                continue
            out = job / name[len(prefix):]
            check(out.resolve().is_relative_to(job.resolve()), "归档路径越界")
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(archive.read(e))

    cargo_toml = (job / "Cargo.toml").read_text(encoding="utf-8")
    pkg_section = cargo_toml.split("[workspace.package]")[1].split("\n[")[0]
    check(f'version = "{v}"' in pkg_section, f"Cargo.toml 版本与 v{v} 不符")

    for meta, patch in iter_layers():
        print(f"应用补丁 [{meta['id']}] {meta['title']}", flush=True)
        for flags in (["--check"], []):
            run_step(["git", "apply", "--whitespace=nowarn", *flags, str(patch)], job)

    if v == REF_VERSION:
        baseline = read_json(CCCC_DIR / "baseline.json")
        for rel, expected in baseline.items():
            actual = hashlib.sha256((job / rel).read_text(encoding="utf-8").encode("utf-8")).hexdigest()
            check(actual == expected, f"基线校验不符：{rel}")
        print(f"基线核对通过（共 {len(baseline)} 个文件）", flush=True)
    return job


def release_info(tag: str) -> tuple[Path, dict]:
    check(bool(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]+", tag)), "无效的版本标识")
    folder = CCCC_DIR / "releases" / tag
    meta = read_json(folder / "release.json")
    bin_name = "cccc.exe" if IS_WIN else "cccc"
    exe = folder / bin_name
    check(exe.is_file() and sha256_file(exe) == meta["sha256"], f"程序校验失败：{exe}")
    return exe, meta


def active_tag() -> str | None:
    sel = CCCC_DIR / "selection.json"
    return read_json(sel).get("active") if sel.is_file() else None


def select_release(tag: str) -> None:
    release_info(tag)
    old = active_tag()
    if old != tag:
        write_json(CCCC_DIR / "selection.json", {"active": tag, "previous": old})
    print("已选择版本:", tag)


def build(v: str, core_only: bool = False, probe: bool = False) -> None:
    sys.path.insert(0, str(SCRIPTS))
    from smoke import test as smoke_test

    logs_dir = REPO / "logs"
    logs_dir.mkdir(exist_ok=True)
    src = prepare(v)
    if IS_WIN:
        args = ["powershell.exe", "-NoProfile", "-File", str(SCRIPTS / "build.ps1"), "-Source", str(src)]
        if core_only:
            args.append("-CoreOnly")
        if probe:
            args.append("-Probe")
    else:
        args = ["bash", str(SCRIPTS / "build.sh"), str(src)]
        if core_only:
            args.append("--core-only")
        if probe:
            args.append("--probe")

    if probe:
        run_step(args, REPO)
        if tag := active_tag():
            exe, meta = release_info(tag)
            smoke_test(exe, "02-member-insights" in meta.get("modules", []))
        return

    log_path = logs_dir / f"build-{src.name}.log"
    print("开始编译与测试，日志:", log_path, flush=True)
    with log_path.open("wb") as fp:
        run_step(args, REPO, fp)

    bin_name = "cccc.exe" if IS_WIN else "cccc"
    target_root = Path(os.environ.get("CARGO_TARGET_DIR") or (CCCC_DIR / "target"))
    candidates = [
        target_root / "x86_64-pc-windows-msvc" / "release" / bin_name,
        target_root / "release" / bin_name,
    ]
    exe = next((p for p in candidates if p.is_file()), None)
    check(exe is not None, "未找到编译生成的 cccc 可执行文件")
    ver = run_capture(exe, "--version")
    check(ver.returncode == 0 and ver.stdout.strip() == f"cccc {v}", f"编译版本不符：{ver.stdout.strip()}")
    smoke_test(exe, not core_only)

    tag = src.name
    folder = CCCC_DIR / "releases" / tag
    folder.mkdir(parents=True, exist_ok=True)
    dest_exe = folder / bin_name
    shutil.copy2(exe, dest_exe)
    catalog = read_json(src / "crates/cccc-core/src/extensions/catalog.json")
    write_json(
        folder / "release.json",
        {
            "version": v,
            "sha256": sha256_file(dest_exe),
            "modules": [m["id"] for m in catalog],
            "core_only": core_only,
        },
    )
    print("已生成发行版本:", tag)
    if sys.stdin.isatty():
        if input("是否将此版本设为当前激活版本？输入 YES 确认：").strip() == "YES":
            select_release(tag)


def magpie_sync(install: bool = False) -> None:
    check(MAGPIE_EXE.is_file() or shutil.which(str(MAGPIE_EXE)) is not None, "未找到 Magpie CLI，请安装 Magpie 或设置 MAGPIE_EXE。")
    data = magpie_json("plugin", "list", "--json")
    registered = {Path(p["spec"]).resolve() for p in data.get("plugins", []) if not str(p.get("spec", "")).startswith("@")}
    loaded_specs = {Path(p["spec"]).resolve(): p for p in data.get("loaded", []) if not str(p.get("spec", "")).startswith("@")}

    for name, target in MAGPIE_PLUGINS:
        resolved = target.resolve()
        check(resolved.exists(), f"缺少插件文件：{resolved}")
        exists = resolved in registered
        if not exists and install:
            res = run_capture(MAGPIE_EXE, "plugin", "add", resolved)
            check(res.returncode == 0, f"注册 {name} 失败：{res.stderr.strip() or res.stdout.strip()}")
            exists = True
        loaded = loaded_specs.get(resolved)
        state = "已加载" if loaded else ("已注册（重启/重载 Magpie 生效）" if exists else "未注册")
        print(f"  [Magpie] {name:26s} {state}  ({resolved})")

    # Optional MCP tool registration for cccc-task-handoff
    mcp_script = (PLUGINS_DIR / "cccc-task-handoff" / "scripts" / "mcp-server.mjs").resolve()
    if mcp_script.is_file():
        item = run_capture(MAGPIE_EXE, "library", "mcp", "show", "cccc-task-handoff")
        if item.returncode != 0 and install and "no server called" in (item.stderr + item.stdout).lower():
            res = run_capture(MAGPIE_EXE, "library", "mcp", "add", "cccc-task-handoff", NODE_EXE, mcp_script, "agents=none", "--local")
            if res.returncode == 0:
                print(f"  [MCP]    {'cccc-task-handoff':26s} 已注册（默认 agents=none，可在 Magpie 按需授权）")
                return
        print(f"  [MCP]    {'cccc-task-handoff':26s} {'已注册' if item.returncode == 0 else '未注册（运行 magpie-install 可注册）'}")


def status() -> None:
    layers = list(iter_layers())
    print(f"CCCC 源码补丁层校验通过：{len(layers)} 层（基准 v{REF_VERSION}）")
    for meta, _ in layers:
        print(f"  - {meta['id']:28s} v{meta['version']}  {meta['title']}")
    if tag := active_tag():
        exe, meta = release_info(tag)
        print(f"当前激活发行版：{tag} -> {exe}（{len(meta.get('modules', []))} 个内置适配器）")
    else:
        print("当前尚未构建本地发行版（运行 `python scripts/kit.py build 0.4.91` 可一键构建）。")
    if MAGPIE_EXE.is_file() or shutil.which(str(MAGPIE_EXE)):
        try:
            magpie_sync(install=False)
        except RuntimeError as err:
            print("Magpie 状态提示：", err)
    else:
        print("Magpie CLI 未检测到（如需管理网关插件请安装 Magpie 或设置 MAGPIE_EXE）。")


def main(args: list[str]) -> None:
    act = args[0] if args else "menu"
    if act == "menu":
        print(
            "1  检查补丁与插件状态    2  构建 CCCC 增强版    3  选择已构建版本\n"
            "4  回退上个版本          5  注册 Magpie 插件    6  离线校验补丁与工具链"
        )
        act = {
            "1": "status",
            "2": "build",
            "3": "select",
            "4": "rollback",
            "5": "magpie-install",
            "6": "verify",
        }.get(input("请选择：").strip(), "exit")

    if act == "status":
        status()
    elif act == "apply":
        v = args[1] if len(args) > 1 else REF_VERSION
        dest = Path(args[2]) if len(args) > 2 else None
        prepare(v, dest)
    elif act == "verify":
        build(REF_VERSION, probe=True)
    elif act == "build":
        v = args[1] if len(args) > 1 and not args[1].startswith("-") else REF_VERSION
        build(v, core_only="--core-only" in args)
    elif act in ("magpie-status",):
        magpie_sync(install=False)
    elif act in ("magpie-install", "repair"):
        magpie_sync(install=True)
    elif act == "rollback":
        sel = CCCC_DIR / "selection.json"
        prior = read_json(sel).get("previous") if sel.is_file() else None
        if prior:
            select_release(prior)
        else:
            print("尚未切换过发行版，没有可回退的历史版本。")
    elif act == "select":
        releases = CCCC_DIR / "releases"
        available = sorted(p.name for p in releases.iterdir() if (p / "release.json").exists()) if releases.is_dir() else []
        print("已构建版本：", ", ".join(available) or "(无)")
        tag = args[1] if len(args) > 1 else input("输入版本标识：").strip()
        select_release(tag)
    elif act != "exit":
        raise RuntimeError(f"未知命令：{act}")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as exc:
        print("未完成：", exc, file=sys.stderr)
        sys.exit(1)
