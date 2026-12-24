"""L'ouvrier (`worker.py`) quand quelque chose arrive pendant l'analyse : fichier remplacé, fin de fichier sans image,
erreur au milieu d'un tronçon (24/12/2026)."""

import sys
import threading
import time
import types

import numpy as np
import pytest

from app import cast as castmod
from app import decode, scenecuts, voicejob
from app import worker as wmod
from app.config import settings
from app.decode import MediaInfo
from app.jobs import JobStore, validate_job
from conftest import ITEM, FakeModels, job


class _Guard:
    def busy(self):
        return False

    busy_now = busy


def _submit(store, etag):
    return store.submit(validate_job(job(etag=etag, skip=[]), settings.media_root))


@pytest.fixture
def ready(db, monkeypatch):
    """Un ouvrier sans modèles : une commande prise, un fichier de deux tronçons, rien à décoder."""
    store = JobStore(db)
    _submit(store, "etag-1")
    monkeypatch.setattr(decode, "probe", lambda p: MediaInfo(200, "h264", "High", 64, 36, "yuv420p"))
    monkeypatch.setattr(castmod, "photo_embeddings", lambda *a, **k: {})
    monkeypatch.setattr(scenecuts, "probe_chapters", lambda p: {"chapters": []})
    monkeypatch.setattr(wmod.report, "save", lambda *a, **k: None)
    monkeypatch.setattr(wmod.report, "run_facts", lambda *a, **k: {})
    w = wmod.Worker(db, store, FakeModels(), _Guard())
    w.engine = types.SimpleNamespace()
    return store, w


def _empty_chunks(w, monkeypatch):
    monkeypatch.setattr(w, "process_chunk", lambda *a: ([], [], "skip", wmod.StageClock()))


def test_analyse_ordinaire_finit_done(db, ready, monkeypatch):
    store, w = ready
    _empty_chunks(w, monkeypatch)
    w._run_claimed(store.claim("A"))
    it = store.get(ITEM)
    assert it["status"] == "done" and it["error"] is None
    assert db.one("SELECT complete FROM results WHERE item_id=?", (ITEM,))["complete"] == 1


def test_fichier_remplace_en_fin_d_analyse(db, ready, monkeypatch):
    store, w = ready
    _empty_chunks(w, monkeypatch)
    real = scenecuts.store_chapters

    def replaced(*a):
        monkeypatch.setattr(scenecuts, "store_chapters", real)
        _submit(store, "etag-2")
        return real(*a)

    monkeypatch.setattr(scenecuts, "store_chapters", replaced)
    w._run_claimed(store.claim("A"))
    # La nouvelle commande attend son tour, au lieu d'être marquée faite sans aucun résultat…
    it = store.get(ITEM)
    assert (it["etag"], it["status"]) == ("etag-2", "queued")
    # … et elle est servie.
    w._run_claimed(store.claim("A"))
    assert store.get(ITEM)["status"] == "done"
    assert db.one("SELECT etag FROM results WHERE item_id=?", (ITEM,))["etag"] == "etag-2"


def test_fichier_remplace_pendant_la_lecture_du_debut(db, ready, monkeypatch):
    store, w = ready
    _empty_chunks(w, monkeypatch)

    def probe(path):
        if store.get(ITEM)["etag"] == "etag-1":
            _submit(store, "etag-2")
        return MediaInfo(200, "h264", "High", 64, 36, "yuv420p")

    monkeypatch.setattr(decode, "probe", probe)
    w._run_claimed(store.claim("A"))
    it = store.get(ITEM)
    assert (it["etag"], it["status"]) == ("etag-2", "queued")
    # Ni le découpage de l'ancien fichier sous la nouvelle commande.
    assert db.one("SELECT COUNT(*) FROM chunks WHERE item_id=?", (ITEM,))[0] == 0
    assert store.claim("A")["item_id"] == ITEM


def test_echec_de_l_ancien_fichier_ne_touche_pas_la_nouvelle_commande(ready, monkeypatch):
    store, w = ready

    def boom(*a):
        _submit(store, "etag-2")
        raise RuntimeError("illisible")

    monkeypatch.setattr(w, "process_chunk", boom)
    w._run_claimed(store.claim("A"))
    it = store.get(ITEM)
    assert (it["status"], it["error"]) == ("queued", None)


def test_element_fait_sans_troncon_ne_tourne_pas_en_boucle(db, ready, monkeypatch):
    """L'état que laissait l'ancien défaut : `done` sans aucun tronçon. Les voix seules le reprenaient sans fin."""
    store, _ = ready
    store.set_status(ITEM, "done")
    monkeypatch.setattr(voicejob, "track_for", lambda *a: (types.SimpleNamespace(index=1), None))
    row = voicejob.next_voice_only(db, "m")
    presence = lambda row: ([], [])  # noqa: E731
    assert voicejob.run_voice_only(db, row, None, "m", presence, lambda *a: [], lambda: False) == "failed"
    assert voicejob.next_voice_only(db, "m") is None


def _fake_ffmpeg(tmp_path, monkeypatch, body):
    p = tmp_path / "ffmpeg"
    p.write_text(f"#!{sys.executable}\nimport sys\nframe = bytes(64 * 36 * 3 // 2)\nout = sys.stdout.buffer\n"
                 f"start = float(sys.argv[sys.argv.index('-ss') + 1])\n{body}\n")
    p.chmod(0o755)
    monkeypatch.setattr(decode.settings, "ffmpeg", str(p))
    monkeypatch.setattr(decode.settings, "frame_width", 64)


def test_fin_de_fichier_sans_image(db, ready, tmp_path, monkeypatch):
    """L'image s'arrête à 100 s, le son à 200 s : le second tronçon est vide, l'élément finit quand même."""
    store, w = ready
    monkeypatch.setattr(wmod.ShotFaces, "add_images", lambda self, *a: [])
    _fake_ffmpeg(tmp_path, monkeypatch, "if start < 100:\n    [out.write(frame) for _ in range(400)]\n    out.flush()")
    w._run_claimed(store.claim("A"))
    it = store.get(ITEM)
    assert it["status"] == "done", it["error"]
    assert db.one("SELECT COUNT(*) FROM shots WHERE item_id=? AND chunk_idx=1", (ITEM,))[0] == 0


def test_troncon_vide_au_milieu_reste_un_echec(ready, tmp_path, monkeypatch):
    store, w = ready
    monkeypatch.setattr(wmod.ShotFaces, "add_images", lambda self, *a: [])
    _fake_ffmpeg(tmp_path, monkeypatch, "if start >= 100:\n    [out.write(frame) for _ in range(320)]\n    out.flush()")
    w._run_claimed(store.claim("A"))
    assert store.get(ITEM)["status"] == "failed"


def test_prefetch_erreur_du_consommateur_libere_le_decodage():
    closed = threading.Event()

    def frames():
        try:
            while True:
                yield 1
        finally:
            closed.set()

    before = threading.active_count()
    with pytest.raises(ValueError):
        for i, _ in enumerate(wmod._prefetch(frames(), depth=4)):
            if i == 3:
                raise ValueError("inférence")
    assert closed.wait(5)  # le fil de lecture a fermé le décodage (ffmpeg arrêté)…
    deadline = time.monotonic() + 5
    while threading.active_count() > before and time.monotonic() < deadline:
        time.sleep(0.05)
    assert threading.active_count() == before  # … et il est sorti


def test_prefetch_fin_normale_et_erreur_du_decodage():
    ended = []

    def frames(fail):
        try:
            yield from range(100)
            if fail:
                raise RuntimeError("ffmpeg")
        finally:
            ended.append(True)

    assert list(wmod._prefetch(frames(False), depth=4)) == list(range(100)) and ended == [True]
    got = []
    with pytest.raises(RuntimeError, match="ffmpeg"):
        for x in wmod._prefetch(frames(True), depth=4):
            got.append(x)
    assert got == list(range(100))


class _Built:
    presence = [(0.0, 1.0, {})]
    scenes = [(0.0, 1.0)]


def test_visages_oublies_a_la_fin_de_l_element(db, monkeypatch):
    seen = []
    monkeypatch.setattr(voicejob, "store_chunk", lambda *a: True)
    monkeypatch.setattr(voicejob, "assemble", lambda db, it, etag, m, s, t, presence, scenes, final: seen.append((len(presence), final)))
    gate = threading.Event()

    class Engine:
        def analyse(self, pcm, start, cancel):
            gate.wait(5)
            raise RuntimeError("son")

    stage = voicejob.VoiceStage(db, Engine(), "m")
    stage.note_faces(ITEM, _Built)
    stage.submit(ITEM, "e", 0, [], None, None)
    stage.finish(ITEM, "e", None, None, _Built)
    assert seen == [(1, False), (1, True)]
    stage.forget(ITEM)
    assert stage.faces == {} and stage.errors == {}
    # Rendu à la file alors que du son attend : les visages servent encore à ce son, puis sont oubliés.
    seen.clear()
    stage.note_faces(ITEM, _Built)
    stage.submit(ITEM, "e", 1, [(0.0, np.zeros(16000, np.int16))], None, None)
    stage.submit(ITEM, "e", 2, [], None, None)
    stage.forget(ITEM)
    assert ITEM in stage.faces
    gate.set()
    stage.wait_item(ITEM)
    assert seen == [(1, False)] and stage.faces == {} and stage.errors == {} and stage._leaving == set()
