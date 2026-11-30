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
