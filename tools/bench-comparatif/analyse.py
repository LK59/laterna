#!/usr/bin/env python3
"""Lit raw.jsonl (bench.mjs) et écrit les tableaux médiane / p95 en Markdown, plus un résumé JSON.

Usage : analyse.py <raw.jsonl> <resume.json>  (les tableaux sur la sortie standard)

p95 : rang le plus proche (nearest-rank) sur les répétitions réussies ; les échecs sont comptés à
part, jamais remplacés par une valeur. L'énergie « nette » retire la puissance à vide mesurée (moyenne
des passages « idle » du même fichier) multipliée par la durée de la fenêtre.
"""
import json
import math
import statistics
import sys
from collections import defaultdict


def pct(values, p):
    if not values:
        return None
    s = sorted(values)
    k = max(0, math.ceil(p / 100 * len(s)) - 1)
    return s[k]


def fmt_ms(v):
    return "—" if v is None else f"{v / 1000:.2f} s"


def main():
    raw_path, out_path = sys.argv[1], sys.argv[2]
    rows = [json.loads(l) for l in open(raw_path, encoding="utf8") if l.strip()]
    meta = next((r for r in rows if r["step"] == "meta"), {})
    browsers = {r["profile"]: r["version"] for r in rows if r["step"] == "browser"}
    idle = [r for r in rows if r["step"] == "idle"]
    idle_w = statistics.mean(r["delta"]["energyJ"]["pkg"] / r["delta"]["seconds"] for r in idle) if idle else None
    idle_cpu = (
        {k: statistics.mean((r["delta"]["cpuSeconds"][k] or 0) / r["delta"]["seconds"] for r in idle) for k in idle[0]["delta"]["cpuSeconds"]}
        if idle
        else {}
    )

    summary = {"seed": meta.get("seed"), "browsers": browsers, "idle": {"packageW": idle_w, "cpuCoresByContainer": idle_cpu, "runs": idle}, "open": {}, "seek": {}, "audio": {}, "sustain": {}, "paths": {}}

    def group(step, key_fn):
        g = defaultdict(list)
        for r in rows:
            if r["step"] == step:
                g[key_fn(r)].append(r)
        return g

    # Ce que chaque lecteur a fait chez Jellyfin (méthode, raisons), d'après /Sessions.
    for r in rows:
        if r.get("sessions") and r["sessions"].get("mine"):
            k = f'{r["profile"]}/{r["player"]}/{r["file"]}'
            summary["paths"].setdefault(k, r["sessions"]["mine"])

    print("## Ouverture (appui sur Lire → première image)\n")
    print("| Navigateur | Fichier | Lecteur | n | échecs | médiane | p95 | min | max | lecture établie (médiane) |")
    print("|---|---|---|---|---|---|---|---|---|---|")
    for (prof, f, pl), rs in sorted(group("open", lambda r: (r["profile"], r["file"], r["player"])).items()):
        ok = [r["res"]["firstFrameMs"] for r in rs if r.get("res")]
        est = [r["res"]["playingMs"] for r in rs if r.get("res") and r["res"].get("playingMs") is not None]
        summary["open"][f"{prof}/{f}/{pl}"] = {"n": len(rs), "failures": len(rs) - len(ok), "firstFrameMs": ok, "playingMs": est}
        print(f"| {prof} | {f} | {pl} | {len(rs)} | {len(rs) - len(ok)} | {fmt_ms(statistics.median(ok) if ok else None)} | {fmt_ms(pct(ok, 95))} | {fmt_ms(min(ok) if ok else None)} | {fmt_ms(max(ok) if ok else None)} | {fmt_ms(statistics.median(est) if est else None)} |")

    print("\n## Sauts (clic sur la barre → première image à la nouvelle position)\n")
    print("| Navigateur | Fichier | Lecteur | type | n | échecs | médiane | p95 | reprise de la lecture (médiane) |")
    print("|---|---|---|---|---|---|---|---|---|")
    for (prof, f, pl, kind), rs in sorted(group("seek", lambda r: (r["profile"], r["file"], r["player"], r.get("kind", "?"))).items()):
        ok = [r["res"]["firstFrameMs"] for r in rs if r.get("res") and r["res"].get("firstFrameMs") is not None]
        play = [r["res"]["playingMs"] for r in rs if r.get("res") and r["res"].get("playingMs") is not None]
        summary["seek"][f"{prof}/{f}/{pl}/{kind}"] = {"n": len(rs), "failures": len(rs) - len(ok), "firstFrameMs": ok, "playingMs": play}
        print(f"| {prof} | {f} | {pl} | {kind} | {len(rs)} | {len(rs) - len(ok)} | {fmt_ms(statistics.median(ok) if ok else None)} | {fmt_ms(pct(ok, 95))} | {fmt_ms(statistics.median(play) if play else None)} |")

    print("\n## Changement de piste son (choix → lecture reprise sur la nouvelle piste)\n")
    print("| Navigateur | Fichier | Lecteur | n | échecs | médiane | p95 | ce qui a été vu |")
    print("|---|---|---|---|---|---|---|---|")
    for (prof, f, pl), rs in sorted(group("audio", lambda r: (r["profile"], r["file"], r["player"])).items()):
        ok = [r["res"]["playingMs"] for r in rs if r.get("res") and r["res"].get("playingMs") is not None]
        seen = sorted({(r.get("res") or {}).get("reset") or (r.get("res") or {}).get("why") or r.get("why") or "?" for r in rs})
        summary["audio"][f"{prof}/{f}/{pl}"] = {"n": len(rs), "failures": len(rs) - len(ok), "playingMs": ok, "seen": seen}
        print(f"| {prof} | {f} | {pl} | {len(rs)} | {len(rs) - len(ok)} | {fmt_ms(statistics.median(ok) if ok else None)} | {fmt_ms(pct(ok, 95))} | {', '.join(seen)} |")

    print("\n## Lecture continue (fenêtre mesurée)\n")
    print("| Navigateur | Fichier | Lecteur | durée | film joué | CPU Jellyfin | CPU Laterna (serveur) | CPU navigateur | octets vers le navigateur | énergie paquet | dont au-delà du vide | autres lectures Jellyfin |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for r in rows:
        if r["step"] != "sustain" or not r.get("delta"):
            continue
        d = r["delta"]
        sec = d["seconds"]
        net = d["netBytes"].get("laterna" if r["player"].startswith("laterna") else "relais") or {}
        net_tx = net.get("tx")
        e = d["energyJ"]["pkg"]
        e_net = e - idle_w * sec if idle_w is not None else None
        cpu = d["cpuSeconds"]
        k = f'{r["profile"]}/{r["file"]}/{r["player"]}'
        per_h = 3600 / sec
        summary["sustain"][k] = {
            "seconds": sec,
            "playedS": r.get("playedS"),
            "cpuSeconds": cpu,
            "bytesToBrowser": net_tx,
            "energyJ": d["energyJ"],
            "energyAboveIdleJ": e_net,
            "perHourScaled": {
                "cpuSeconds": {kk: (v * per_h if v is not None else None) for kk, v in cpu.items()},
                "bytesToBrowser": net_tx * per_h if net_tx is not None else None,
                "energyAboveIdleWh": e_net * per_h / 3600 if e_net is not None else None,
            },
            "othersPlayingMax": r.get("othersMax"),
            "othersTranscodingMax": r.get("othersTranscodingMax"),
            "sessions": r.get("sessions"),
        }
        played = r.get("playedS")
        print(
            f"| {r['profile']} | {r['file']} | {r['player']} | {sec:.0f} s | {played:.0f} s |" if played is not None else f"| {r['profile']} | {r['file']} | {r['player']} | {sec:.0f} s | — |",
            f"{cpu['jellyfin']:.1f} s | {cpu['laterna']:.1f} s | {cpu['navigateur']:.1f} s | {(net_tx or 0) / 1e6:.0f} Mo | {e:.0f} J | {'—' if e_net is None else f'{e_net:.0f} J'} | {r.get('othersMax')} ({r.get('othersTranscodingMax')} transcodées) |",
        )
    json.dump(summary, open(out_path, "w", encoding="utf8"), ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
