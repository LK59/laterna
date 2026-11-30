"""La mesure de mémoire après un élément (`heap.py`) : lisible sous glibc, et jamais une exception."""

from app import heap


def test_measure_reads_glibc_and_process():
    fields = heap.measure_and_trim()
    assert fields["rssMB"] > 0
    assert fields["threads"] >= 1
    assert fields["pyObjects"] > 0
    # L'image est une Debian (glibc ≥ 2.33) : mallinfo2 et malloc_trim existent.
    assert fields["inUseMB"] > 0
    assert fields["freeHeldMB"] >= 0
    assert "trimmedMB" in fields


def test_measure_without_libc(monkeypatch):
    monkeypatch.setattr(heap, "_LIBC", None)
    fields = heap.measure_and_trim()
    assert "inUseMB" not in fields and "trimmedMB" not in fields
    assert fields["pyObjects"] > 0


def test_image_limits_glibc_arenas():
    """L'image pose MALLOC_ARENA_MAX=2 (Dockerfile, étage `runtime`) : sans elle, la mémoire libérée par les fils
    de chaque tronçon reste gardée dans une centaine d'arènes et le service grossit sans fin (30/11/2026)."""
    from pathlib import Path
    dockerfile = Path(__file__).resolve().parents[1] / "Dockerfile"
    if dockerfile.exists():
        assert "ENV MALLOC_ARENA_MAX=2" in dockerfile.read_text()
    else:  # dans l'image, le Dockerfile n'est pas copié : la variable est dans l'environnement des tests
        import os
        assert os.environ.get("MALLOC_ARENA_MAX") == "2"
