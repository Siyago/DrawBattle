"""Train a pairwise drawing-ranker from human preferences.

Input drawings.csv columns:
reference_id,drawing_id,semantic,edge,shape,composition,color
Input preferences.csv columns:
reference_id,winner_id,loser_id

Each preference must compare two drawings made for the SAME reference.
Reference IDs are split into train/holdout groups to prevent image leakage.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

import numpy as np

FEATURES = ["semantic", "edge", "shape", "composition", "color"]


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as handle:
        return list(csv.DictReader(handle))


def sigmoid(values: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(values, -30, 30)))


def fit_pairwise(x: np.ndarray, y: np.ndarray, l2: float = 0.05) -> tuple[np.ndarray, float]:
    weights = np.zeros(x.shape[1], dtype=np.float64)
    bias = 0.0
    for step in range(2500):
        probabilities = sigmoid(x @ weights + bias)
        error = probabilities - y
        rate = 0.08 / (1.0 + step / 500.0)
        weights -= rate * ((x.T @ error) / len(y) + l2 * weights)
        bias -= rate * float(np.mean(error))
    return weights, bias


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--drawings", type=Path, required=True)
    parser.add_argument("--preferences", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("scorer/models/ranker.json"))
    args = parser.parse_args()

    drawings = read_csv(args.drawings)
    preferences = read_csv(args.preferences)
    by_key: dict[tuple[str, str], np.ndarray] = {}
    for row in drawings:
        key = (row["reference_id"], row["drawing_id"])
        by_key[key] = np.array([float(row[name]) for name in FEATURES], dtype=np.float64)
        if not np.all(np.isfinite(by_key[key])) or np.any(by_key[key] < 0) or np.any(by_key[key] > 1):
            raise SystemExit(f"Feature values must be finite and between 0 and 1: {key}")

    pairs = []
    for row in preferences:
        ref = row["reference_id"]
        winner = by_key.get((ref, row["winner_id"]))
        loser = by_key.get((ref, row["loser_id"]))
        if winner is None or loser is None:
            raise SystemExit(f"Missing drawing row for preference: {row}")
        pairs.append((ref, winner - loser))

    groups = sorted({ref for ref, _ in pairs})
    if len(groups) < 25:
        raise SystemExit("Need at least 25 distinct reference images before training.")
    holdout_groups = set(groups[::5])
    train_x = np.stack([diff for ref, diff in pairs if ref not in holdout_groups])
    test_x = np.stack([diff for ref, diff in pairs if ref in holdout_groups])
    if len(train_x) < 160 or len(test_x) < 40:
        raise SystemExit("Need at least 160 training and 40 holdout human comparisons.")

    train_x = np.concatenate([train_x, -train_x], axis=0)
    train_y = np.concatenate([np.ones(len(train_x) // 2), np.zeros(len(train_x) // 2)])
    test_x = np.concatenate([test_x, -test_x], axis=0)
    test_y = np.concatenate([np.ones(len(test_x) // 2), np.zeros(len(test_x) // 2)])
    holdout_weights, holdout_bias = fit_pairwise(train_x, train_y)
    accuracy = float(np.mean((sigmoid(test_x @ holdout_weights + holdout_bias) >= 0.5) == test_y))
    if accuracy < 0.65:
        raise SystemExit(
            f"Holdout pairwise accuracy {accuracy:.3f} is below the 0.65 release gate; "
            "collect cleaner or more human comparisons before publishing a ranker."
        )

    all_x = np.stack([diff for _, diff in pairs])
    all_x = np.concatenate([all_x, -all_x], axis=0)
    all_y = np.concatenate([np.ones(len(all_x) // 2), np.zeros(len(all_x) // 2)])
    weights, bias = fit_pairwise(all_x, all_y)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({
        "feature_names": FEATURES,
        "weights": weights.tolist(),
        "bias": bias,
        "training_preferences": len(pairs),
        "reference_groups": len(groups),
        "holdout_accuracy": accuracy,
        "calibration_method": "pairwise_logistic_human_preferences",
    }, indent=2), encoding="utf-8")
    print(json.dumps({
        "saved": str(args.output),
        "preferences": len(pairs),
        "reference_groups": len(groups),
        "holdout_accuracy": round(accuracy, 4),
    }))


if __name__ == "__main__":
    main()
