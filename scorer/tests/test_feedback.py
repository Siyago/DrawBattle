from __future__ import annotations

import csv

from fastapi.testclient import TestClient

from scorer import app as scorer


def test_feedback_is_saved_and_duplicate_votes_are_ignored(tmp_path, monkeypatch):
    monkeypatch.setattr(scorer, "TRAINING_DATA_DIR", tmp_path)
    with (tmp_path / "drawings.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(
            handle,
            fieldnames=["reference_id", "drawing_id", "semantic", "edge", "shape", "composition", "color"],
        )
        writer.writeheader()
        for drawing_id in ("player-a", "player-b"):
            writer.writerow({
                "reference_id": "cat",
                "drawing_id": drawing_id,
                "semantic": 0.5,
                "edge": 0.5,
                "shape": 0.5,
                "composition": 0.5,
                "color": 0.5,
            })

    client = TestClient(scorer.app)
    payload = {
        "reference_id": "cat",
        "winner_id": "player-a",
        "loser_id": "player-b",
        "voter_id": "voter-1",
    }
    first = client.post("/feedback", json=payload)
    second = client.post("/feedback", json=payload)

    assert first.status_code == 200
    assert first.json() == {"accepted": True, "duplicate": False}
    assert second.status_code == 200
    assert second.json() == {"accepted": True, "duplicate": True}

    with (tmp_path / "preferences.csv").open(newline="", encoding="utf-8") as handle:
        rows = list(csv.DictReader(handle))
    assert len(rows) == 1
    assert rows[0]["winner_id"] == "player-a"
    assert rows[0]["loser_id"] == "player-b"
