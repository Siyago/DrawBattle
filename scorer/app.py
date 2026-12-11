"""Production-oriented visual scoring service for يفنان!!!.

Uses pretrained DINOv2 visual embeddings plus scale-tolerant shape, edge,
composition and color features. A pairwise ranking head can be trained from
human preferences with train_ranker.py. It is intentionally not described as
human-calibrated until that dataset exists.
"""
from __future__ import annotations

import base64
import binascii
import csv
import threading
import json
import os
import secrets
from functools import lru_cache
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from fastapi import FastAPI, Header, HTTPException
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, field_validator

MODEL_ID = os.getenv("VISION_MODEL_ID", "facebook/dinov2-small")
RANKER_PATH = Path(os.getenv("RANKER_PATH", "scorer/models/ranker.json"))
SCORER_API_KEY = os.getenv("SCORER_API_KEY", "")
APP_ENV = os.getenv("APP_ENV", "development").lower()
TRAINING_DATA_DIR = Path(os.getenv("TRAINING_DATA_DIR", "scorer/dataset/collected"))
DATASET_LOCK = threading.Lock()
if APP_ENV == "production" and not SCORER_API_KEY:
    raise RuntimeError("SCORER_API_KEY is required in production.")
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
FEATURES = ("semantic", "edge", "shape", "composition", "color")
DEFAULT_WEIGHTS = {
    "semantic": 0.40,
    "edge": 0.25,
    "shape": 0.20,
    "composition": 0.10,
    "color": 0.05,
}

app = FastAPI(
    title="Yafnan! Drawing Judge",
    version="1.0.0",
    description="Visual comparison and human-preference ranking for drawing rounds.",
)


class ScoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference_png_base64: str = Field(min_length=32, max_length=6_000_000)
    drawing_png_base64: str = Field(min_length=32, max_length=6_000_000)

    @field_validator("reference_png_base64", "drawing_png_base64")
    @classmethod
    def validate_base64_shape(cls, value: str) -> str:
        if value.startswith("data:"):
            value = value.split(",", 1)[-1]
        return value


class DrawingSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    drawing_id: str = Field(min_length=1, max_length=80)
    drawing_png_base64: str = Field(min_length=32, max_length=6_000_000)

    @field_validator("drawing_png_base64")
    @classmethod
    def validate_base64_shape(cls, value: str) -> str:
        if value.startswith("data:"):
            value = value.split(",", 1)[-1]
        return value


class RankRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    reference_svg_base64: str = Field(min_length=32, max_length=1_500_000)
    submissions: list[DrawingSubmission] = Field(min_length=2, max_length=4)

    @field_validator("submissions")
    @classmethod
    def unique_drawing_ids(cls, value: list[DrawingSubmission]) -> list[DrawingSubmission]:
        ids = [item.drawing_id for item in value]
        if len(ids) != len(set(ids)):
            raise ValueError("drawing_id values must be unique")
        return value


class PreferenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference_id: str = Field(min_length=1, max_length=100, pattern=r"^[A-Za-z0-9_-]+$")
    winner_id: str = Field(min_length=1, max_length=80)
    loser_id: str = Field(min_length=1, max_length=80)
    voter_id: str = Field(min_length=1, max_length=80)


def append_csv_row(path: Path, fields: list[str], row: dict[str, Any]) -> None:
    TRAINING_DATA_DIR.mkdir(parents=True, exist_ok=True)
    with DATASET_LOCK:
        exists = path.exists()
        with path.open("a", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            if not exists:
                writer.writeheader()
            writer.writerow(row)


def stored_drawing_keys() -> set[tuple[str, str]]:
    path = TRAINING_DATA_DIR / "drawings.csv"
    if not path.exists():
        return set()
    with path.open(newline="", encoding="utf-8") as handle:
        return {(row["reference_id"], row["drawing_id"]) for row in csv.DictReader(handle)}


@lru_cache(maxsize=1)
def vision_model():
    """Load once per process; weights are cached by Hugging Face on disk."""
    import torch
    from transformers import AutoImageProcessor, AutoModel

    processor = AutoImageProcessor.from_pretrained(MODEL_ID)
    model = AutoModel.from_pretrained(MODEL_ID, use_safetensors=True)
    model.eval()
    model.to("cpu")
    return processor, model


def decode_image(encoded: str) -> np.ndarray:
    try:
        raw = base64.b64decode(encoded, validate=True)
        if not raw or len(raw) > MAX_IMAGE_BYTES:
            raise ValueError("image size")
        array = np.frombuffer(raw, dtype=np.uint8)
        image = cv2.imdecode(array, cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("decode")
        height, width = image.shape[:2]
        if width < 32 or height < 32 or width * height > MAX_IMAGE_PIXELS:
            raise ValueError("dimensions")
        return image
    except (ValueError, binascii.Error, cv2.error) as exc:
        raise HTTPException(
            status_code=400,
            detail="الصورة غير صالحة أو حجمها/أبعادها خارج الحدود.",
        ) from exc


def decode_reference_svg(encoded: str) -> np.ndarray:
    try:
        raw = base64.b64decode(encoded, validate=True)
        if not raw or len(raw) > 1_000_000:
            raise ValueError("reference size")
        import cairosvg

        png = cairosvg.svg2png(bytestring=raw, output_width=512, output_height=512)
        image = cv2.imdecode(np.frombuffer(png, dtype=np.uint8), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("reference decode")
        return image
    except (ValueError, binascii.Error, cv2.error, OSError) as exc:
        raise HTTPException(status_code=400, detail="الصورة المرجعية غير صالحة.") from exc


def foreground_mask(image: np.ndarray) -> np.ndarray:
    """Estimate foreground against a mostly uniform canvas/reference background."""
    rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
    border = np.concatenate(
        [rgb[0, :, :], rgb[-1, :, :], rgb[:, 0, :], rgb[:, -1, :]], axis=0
    )
    background = np.median(border, axis=0)
    distance = np.linalg.norm(rgb.astype(np.float32) - background, axis=2)
    mask = (distance > 24).astype(np.uint8) * 255
    ratio = float(np.count_nonzero(mask)) / mask.size
    if ratio < 0.002 or ratio > 0.92:
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    kernel = np.ones((3, 3), np.uint8)
    return cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)


def normalized_edges(mask: np.ndarray, size: int = 256) -> np.ndarray:
    resized = cv2.resize(mask, (size, size), interpolation=cv2.INTER_AREA)
    return cv2.Canny(resized, 40, 120)


def edge_similarity(a: np.ndarray, b: np.ndarray) -> float:
    ea, eb = normalized_edges(a), normalized_edges(b)
    if not np.any(ea) and not np.any(eb):
        return 1.0
    if not np.any(ea) or not np.any(eb):
        return 0.0
    da = cv2.distanceTransform(255 - ea, cv2.DIST_L2, 3)
    db = cv2.distanceTransform(255 - eb, cv2.DIST_L2, 3)
    tolerance = 8.0
    precision = float(np.mean(da[eb > 0] <= tolerance))
    recall = float(np.mean(db[ea > 0] <= tolerance))
    return 0.0 if precision + recall == 0 else 2 * precision * recall / (precision + recall)


def shape_similarity(a: np.ndarray, b: np.ndarray) -> float:
    contours_a, _ = cv2.findContours(a, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours_b, _ = cv2.findContours(b, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contours_a = sorted(contours_a, key=cv2.contourArea, reverse=True)[:12]
    contours_b = sorted(contours_b, key=cv2.contourArea, reverse=True)[:12]
    if not contours_a and not contours_b:
        return 1.0
    if not contours_a or not contours_b:
        return 0.0
    distances = []
    for ca in contours_a:
        distances.append(min(cv2.matchShapes(ca, cb, cv2.CONTOURS_MATCH_I1, 0.0) for cb in contours_b))
    for cb in contours_b:
        distances.append(min(cv2.matchShapes(cb, ca, cv2.CONTOURS_MATCH_I1, 0.0) for ca in contours_a))
    return float(np.exp(-2.0 * np.mean(distances)))


def composition_signature(mask: np.ndarray) -> np.ndarray:
    h, w = mask.shape
    points = cv2.findNonZero(mask)
    if points is None:
        return np.zeros(5, dtype=np.float32)
    x, y, bw, bh = cv2.boundingRect(points)
    area = float(np.count_nonzero(mask)) / (h * w)
    return np.array([
        (x + bw / 2) / w,
        (y + bh / 2) / h,
        bw / w,
        bh / h,
        area,
    ], dtype=np.float32)


def composition_similarity(a: np.ndarray, b: np.ndarray) -> float:
    sa, sb = composition_signature(a), composition_signature(b)
    weights = np.array([1.0, 1.0, 0.8, 0.8, 0.5], dtype=np.float32)
    delta = np.average(np.abs(sa - sb), weights=weights)
    return float(np.exp(-3.0 * delta))


def color_similarity(a: np.ndarray, b: np.ndarray, mask_a: np.ndarray, mask_b: np.ndarray) -> float:
    scores = []
    for channel in range(3):
        ha = cv2.calcHist([a], [channel], mask_a, [32], [0, 256])
        hb = cv2.calcHist([b], [channel], mask_b, [32], [0, 256])
        cv2.normalize(ha, ha)
        cv2.normalize(hb, hb)
        scores.append(cv2.compareHist(ha, hb, cv2.HISTCMP_BHATTACHARYYA))
    return float(np.clip(1.0 - np.mean(scores), 0.0, 1.0))


def semantic_embedding(image: np.ndarray) -> np.ndarray:
    import torch

    processor, model = vision_model()
    pil = Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB))
    inputs = processor(images=pil, return_tensors="pt")
    with torch.inference_mode():
        output = model(**inputs).last_hidden_state[:, 0, :]
        output = torch.nn.functional.normalize(output, p=2, dim=1)
    return output[0].cpu().numpy()


def semantic_similarity(
    a: np.ndarray, b: np.ndarray, embedding_a: np.ndarray | None = None
) -> float:
    left = embedding_a if embedding_a is not None else semantic_embedding(a)
    right = semantic_embedding(b)
    cosine = float(np.dot(left, right))
    return float(np.clip((cosine + 1.0) / 2.0, 0.0, 1.0))


def load_ranker() -> dict[str, Any] | None:
    try:
        data = json.loads(RANKER_PATH.read_text(encoding="utf-8"))
        if data.get("feature_names") != list(FEATURES):
            return None
        weights = np.asarray(data["weights"], dtype=np.float32)
        if weights.shape != (len(FEATURES),) or not np.all(np.isfinite(weights)):
            return None
        return data
    except (OSError, ValueError, TypeError, KeyError):
        return None


def calculate_features(
    reference: np.ndarray,
    drawing: np.ndarray,
    reference_embedding: np.ndarray | None = None,
) -> dict[str, float]:
    ref_mask = foreground_mask(reference)
    draw_mask = foreground_mask(drawing)
    ref_256 = cv2.resize(reference, (256, 256), interpolation=cv2.INTER_AREA)
    draw_256 = cv2.resize(drawing, (256, 256), interpolation=cv2.INTER_AREA)
    ref_mask_256 = cv2.resize(ref_mask, (256, 256), interpolation=cv2.INTER_NEAREST)
    draw_mask_256 = cv2.resize(draw_mask, (256, 256), interpolation=cv2.INTER_NEAREST)
    return {
        "semantic": semantic_similarity(reference, drawing, reference_embedding),
        "edge": edge_similarity(ref_mask_256, draw_mask_256),
        "shape": shape_similarity(ref_mask_256, draw_mask_256),
        "composition": composition_similarity(ref_mask_256, draw_mask_256),
        "color": color_similarity(ref_256, draw_256, ref_mask_256, draw_mask_256),
    }


def rank_score(features: dict[str, float]) -> tuple[float, bool]:
    ranker = load_ranker()
    if ranker:
        weights = np.asarray(ranker["weights"], dtype=np.float32)
        vector = np.array([features[name] for name in FEATURES], dtype=np.float32)
        logit = float(np.dot(weights, vector) + float(ranker.get("bias", 0.0)))
        score = 100.0 / (1.0 + np.exp(-np.clip(logit, -30, 30)))
        return float(score), True
    score = 100.0 * sum(DEFAULT_WEIGHTS[name] * features[name] for name in FEATURES)
    return float(score), False


@app.get("/health")
def health():
    ranker = load_ranker()
    return {
        "ok": True,
        "service": "yafnan-judge",
        "version": app.version,
        "vision_model": MODEL_ID,
        "ranker_trained": ranker is not None,
        "ranking_calibrated": ranker is not None,
        "device": "cpu",
        "model_loaded": vision_model.cache_info().currsize > 0,
    }


def require_api_key(candidate: str | None) -> None:
    if SCORER_API_KEY and not secrets.compare_digest(candidate or "", SCORER_API_KEY):
        raise HTTPException(status_code=401, detail="غير مصرح.")


def public_result(features: dict[str, float], calibrated: bool) -> dict[str, Any]:
    total, _ = rank_score(features)
    return {
        "score": round(total, 2),
        "features": {key: round(value, 4) for key, value in features.items()},
        "model": MODEL_ID,
        "ranker_trained": calibrated,
        "ranking_calibrated": calibrated,
    }


@app.post("/score")
def score(payload: ScoreRequest, x_api_key: str | None = Header(default=None)):
    require_api_key(x_api_key)
    reference = decode_image(payload.reference_png_base64)
    drawing = decode_image(payload.drawing_png_base64)
    try:
        features = calculate_features(reference, drawing)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="تعذر تشغيل نموذج الرؤية حاليًا.") from exc
    calibrated = load_ranker() is not None
    result = public_result(features, calibrated)
    result["calibration_note"] = (
        "ترتيب معاير بتفضيلات بشرية." if calibrated
        else "محرك الرؤية يعمل، لكن ترتيب اللاعبين لم يُعاير بعد بتفضيلات بشرية."
    )
    return result


@app.post("/rank")
def rank(payload: RankRequest, x_api_key: str | None = Header(default=None)):
    require_api_key(x_api_key)
    reference = decode_reference_svg(payload.reference_svg_base64)
    try:
        reference_embedding = semantic_embedding(reference)
        results = []
        calibrated = load_ranker() is not None
        for submission in payload.submissions:
            drawing = decode_image(submission.drawing_png_base64)
            features = calculate_features(reference, drawing, reference_embedding)
            result = public_result(features, calibrated)
            result["drawing_id"] = submission.drawing_id
            append_csv_row(
                TRAINING_DATA_DIR / "drawings.csv",
                ["reference_id", "drawing_id", *FEATURES],
                {"reference_id": payload.reference_id, "drawing_id": submission.drawing_id, **features},
            )
            results.append(result)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="تعذر تشغيل نموذج الرؤية حاليًا.") from exc
    results.sort(key=lambda item: item["score"], reverse=True)
    for index, item in enumerate(results, start=1):
        item["rank"] = index
    return {
        "rankings": results,
        "model": MODEL_ID,
        "ranking_calibrated": calibrated,
        "note": (
            "الترتيب يستخدم طبقة معايرة بتفضيلات بشرية."
            if calibrated else
            "هذا ترتيب آلي أولي متعدد الإشارات، وليس ترتيبًا معايرًا بتقييمات بشرية."
        ),
    }

@app.post("/feedback")
def feedback(payload: PreferenceRequest, x_api_key: str | None = Header(default=None)):
    require_api_key(x_api_key)
    if payload.winner_id == payload.loser_id:
        raise HTTPException(status_code=400, detail="لا يمكن مقارنة الرسمة بنفسها.")
    keys = stored_drawing_keys()
    winner = (payload.reference_id, payload.winner_id)
    loser = (payload.reference_id, payload.loser_id)
    if winner not in keys or loser not in keys:
        raise HTTPException(status_code=404, detail="الرسومات المقارنة غير موجودة في مجموعة التدريب.")
    path = TRAINING_DATA_DIR / "preferences.csv"
    fields = ["reference_id", "winner_id", "loser_id", "voter_id"]
    with DATASET_LOCK:
        existing = set()
        if path.exists():
            with path.open(newline="", encoding="utf-8") as handle:
                existing = {
                    (row["reference_id"], row["winner_id"], row["loser_id"], row["voter_id"])
                    for row in csv.DictReader(handle)
                }
        key = (payload.reference_id, payload.winner_id, payload.loser_id, payload.voter_id)
        if key in existing:
            return {"accepted": True, "duplicate": True}
        exists = path.exists()
        with path.open("a", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            if not exists:
                writer.writeheader()
            writer.writerow(dict(zip(fields, key)))
    return {"accepted": True, "duplicate": False}
