"""La mémoire du processus après chaque élément : ce qui est vraiment tenu, et ce que l'allocateur garde sans servir.

Pourquoi (30/11/2026) : relevé sur 19 h de service, la mémoire anonyme du conteneur plus son swap montait sans
plateau, ~0,15 Go/h (4,8 → 7,3 Go), et la limite de 12 Go était touchée 15 000 fois en une nuit. Vu de
l'extérieur (`/proc/1/smaps`), 3 Go dormaient dans une centaine d'arènes de la glibc — une par fil qui a un
jour alloué : fils de lecture de ffmpeg, du son, des voix et des moteurs d'inférence, créés et détruits par
tronçon. Une arène ne rend au système que le haut de son tas : un bloc libre coincé sous un bloc vivant reste
compté, et finit dans le swap. De l'extérieur, une fuite et un tas morcelé se ressemblent. D'ici, non :

- `inUseMB` (`uordblks` + `hblkhd` de `mallinfo2`) est ce que le programme tient vraiment — s'il monte
  d'élément en élément, c'est une fuite (Python, numpy, OpenVINO, OpenCV…) ;
- `freeHeldMB` (`fordblks`) est libéré par le programme mais gardé par les arènes : s'il monte, c'est le
  morcellement ;
- `malloc_trim(0)` rend au système les pages libres de toutes les arènes (swap compris) ; `trimmedMB` dit ce
  qu'il a rendu.

`pyObjects` (le ramasse-miettes) et `threads` situent une fuite éventuelle. `shmemMB` est la mémoire partagée du
conteneur — les tampons de l'iGPU y sont comptés.

Tout est lu dans un garde : une mesure ne fait jamais échouer un élément. Hors glibc (tests ailleurs), rien
n'est rendu et les champs manquent.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import gc
import time
from pathlib import Path

MB = 1 << 20


class _MallInfo2(ctypes.Structure):
    _fields_ = [(name, ctypes.c_size_t) for name in
                ("arena", "ordblks", "smblks", "hblks", "hblkhd", "usmblks", "fsmblks", "uordblks", "fordblks",
                 "keepcost")]


def _libc():
    try:
        libc = ctypes.CDLL(ctypes.util.find_library("c") or "libc.so.6")
        libc.mallinfo2.restype = _MallInfo2
        libc.malloc_trim.argtypes = [ctypes.c_size_t]
        libc.malloc_trim.restype = ctypes.c_int
        return libc
    except (OSError, AttributeError):
        return None


_LIBC = _libc()


def _status() -> dict[str, int]:
    out: dict[str, int] = {}
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            key, _, rest = line.partition(":")
            if key in ("VmRSS", "VmSwap", "Threads"):
                out[key] = int(rest.split()[0])
    except OSError:
        pass
    return out


def _cgroup_shmem_mb() -> float | None:
    try:
        for line in Path("/sys/fs/cgroup/memory.stat").read_text().splitlines():
            if line.startswith("shmem "):
                return round(int(line.split()[1]) / MB, 1)
    except (OSError, ValueError):
        pass
    return None


def measure_and_trim() -> dict:
    """Mesure, rend les pages libres, mesure encore. Les champs absents n'ont pas pu être lus."""
    fields: dict = {}
    before = _status()
    if "VmRSS" in before:
        fields["rssMB"] = round(before["VmRSS"] / 1024, 1)
        fields["swapMB"] = round(before.get("VmSwap", 0) / 1024, 1)
        fields["threads"] = before.get("Threads")
    if _LIBC is not None:
        try:
            mi = _LIBC.mallinfo2()
            fields["inUseMB"] = round((mi.uordblks + mi.hblkhd) / MB, 1)
            fields["freeHeldMB"] = round(mi.fordblks / MB, 1)
            fields["heapMB"] = round(mi.arena / MB, 1)
            t0 = time.monotonic()
            _LIBC.malloc_trim(0)
            fields["trimMs"] = round((time.monotonic() - t0) * 1000)
            after = _status()
            if "VmRSS" in before and "VmRSS" in after:
                held = before["VmRSS"] + before.get("VmSwap", 0)
                kept = after["VmRSS"] + after.get("VmSwap", 0)
                fields["trimmedMB"] = round((held - kept) / 1024, 1)
        except Exception:  # noqa: BLE001 — une mesure ne casse jamais un élément
            pass
    try:
        fields["pyObjects"] = len(gc.get_objects())
    except Exception:  # noqa: BLE001
        pass
    shmem = _cgroup_shmem_mb()
    if shmem is not None:
        fields["shmemMB"] = shmem
    return fields
