#!/usr/bin/env python3
"""Checks all configs of the library and builds the published files.

  build_library.py            check only (pull requests)
  build_library.py <folder>   check, then write index.json, aircraft.json and configs/ there

aircraft.json = aircraft reported by the tools (upload service) + those of the configs,
corrected with aircraft-edit.json. index.json also gets the download counts of the service.
Service not reachable: the published lists are kept.
"""
import hashlib
import json
import os
import re
import shutil
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAX_BYTES = 100 * 1024
KEYS = {"description", "version", "author", "simVars", "LEDs", "blink"}
INFO_KEYS = {"format", "id", "revision", "aircraft", "variants", "titles", "sims", "name", "author",
             "fingerprint", "ledsUsed", "needsDriver", "date", "owner"}
errors = []


def folder(aircraft):
    return re.sub(r"[^a-z0-9_-]+", "-", aircraft).strip("-") or "aircraft"


def check_config(path):
    raw = path.read_bytes()
    if len(raw) > MAX_BYTES:
        raise ValueError("too large")
    data = json.loads(re.sub(r"/\*.*?\*/", "", raw.decode("utf-8-sig"), count=1, flags=re.S))
    extra = set(data) - KEYS
    if extra:
        raise ValueError(f"not allowed: {', '.join(sorted(extra))}")
    leds = [led["LED"] for led in data["LEDs"]]
    if not leds or len(leds) != len(set(leds)) or not all(isinstance(n, int) and 0 <= n <= 27 for n in leds):
        raise ValueError("LED numbers are not valid")
    # Files saved by the tool since 2026-12-31 have no labels: the name of the variable is used in the triggers.
    names = {v.get("label") or (v["datum"].strip().upper(), v.get("units", "").strip().lower()) for v in data["simVars"] if v["datum"].strip()}
    if len(names) != len(data["simVars"]) or len(names) > 200:
        raise ValueError("SimVars are not valid")
    return raw


def load_configs():
    entries = []
    for info_file in sorted((ROOT / "configs").glob("*/*.info.json")):
        name = info_file.relative_to(ROOT).as_posix()
        try:
            info = json.loads(info_file.read_text("utf-8"))
            missing = INFO_KEYS - set(info)
            if missing:
                raise ValueError(f"missing: {', '.join(sorted(missing))}")
            if info_file.name != info["id"] + ".info.json" or info_file.parent.name != folder(info["aircraft"]):
                raise ValueError("id or aircraft does not match the file name")
            config = info_file.with_name(info["id"] + ".json")
            raw = check_config(config)
            entries.append({**{k: v for k, v in info.items() if k != "format"},
                            "file": config.relative_to(ROOT).as_posix(),
                            "size": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
            errors.append(f"{name}: {type(e).__name__}: {e}")
    for config in (ROOT / "configs").glob("*/*.json"):
        if not config.name.endswith(".info.json") and not config.with_name(config.stem + ".info.json").exists():
            errors.append(f"{config.relative_to(ROOT).as_posix()}: the .info.json file is missing")
    return entries


def check_duplicates(entries):
    seen = {}
    for e in entries:
        key = (e["aircraft"], e["fingerprint"])
        if key in seen:
            errors.append(f"{e['id']}: the LEDs work exactly like in {seen[key]}; add the variants there")
        seen[key] = e["id"]


def download(url, key):
    if not url:
        return None
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "BravoLEDManager-Library"})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)[key]
    except (OSError, ValueError, KeyError) as e:
        print(f"::warning::{url}: {e}")
        return None


def service(path):
    address = os.environ.get("SERVICE_URL", "").strip().rstrip("/")
    return address + path if address else ""


def add_downloads(entries):
    counts = download(service("/v1/downloads"), "downloads")
    if counts is None:
        published = download(os.environ.get("PUBLISHED_INDEX", ""), "configs") or []
        counts = {c["id"]: c.get("downloads", 0) for c in published}
    for e in entries:
        e["downloads"] = int(counts.get(e["id"], 0))


def build_aircraft(entries):
    reported = download(service("/v1/aircraft"), "aircraft")
    if reported is None:
        reported = download(os.environ.get("PUBLISHED_AIRCRAFT", ""), "aircraft") or []
    known = {(a["id"], a["sim"]): {"id": a["id"], "sim": a["sim"], "title": a["title"]} for a in reported}
    for e in entries:
        for variant in e["variants"]:
            for sim in e["sims"]:
                known.setdefault((f"{e['aircraft']}/{variant}", sim), {"id": f"{e['aircraft']}/{variant}", "sim": sim, "title": e["name"]})
    edit = json.loads((ROOT / "aircraft-edit.json").read_text("utf-8"))
    result = [a for a in known.values() if a["id"] not in edit["remove"]]
    for a in result:
        a["title"] = edit["titles"].get(a["id"], a["title"])
    return {"aircraft": sorted(result, key=lambda a: (a["id"], a["sim"])), "sameAircraft": edit["sameAircraft"]}


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", "utf-8", newline="\n")


def main():
    entries = load_configs()
    check_duplicates(entries)
    if errors:
        for e in errors:
            print("::error::" + e.replace("%", "%25").replace("\r", " ").replace("\n", " "))
        return 1
    print(f"{len(entries)} config(s) OK")
    if len(sys.argv) > 1:
        out = Path(sys.argv[1])
        out.mkdir(parents=True, exist_ok=True)
        shutil.copytree(ROOT / "configs", out / "configs", dirs_exist_ok=True)
        add_downloads(entries)
        write_json(out / "index.json", {"format": 1, "configs": entries})
        write_json(out / "aircraft.json", {"format": 1, **build_aircraft(entries)})
        shutil.copy(ROOT / "index.html", out / "index.html")
    return 0


if __name__ == "__main__":
    sys.exit(main())
