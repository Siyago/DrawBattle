"""Prototype scoring API for يفنان!!!.

This is deliberately a baseline, not the final judge. Pixel-level similarity is
not fair enough by itself for freehand drawings; scoring needs calibration
against human rankings and multiple visual/structural signals.
"""
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import base64
import cv2
import numpy as np

app = FastAPI(title="Yafnan Drawing Scorer", version="0.1.0")


class ScoreRequest(BaseModel):
    reference_png_base64: str
    drawing_png_base64: str


def decode_image(encoded: str):
    try:
        raw = base64.b64decode(encoded, validate=True)
        array = np.frombuffer(raw, dtype=np.uint8)
        image = cv2.imdecode(array, cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("invalid image")
        return image
    except Exception as exc:
        raise HTTPException(status_code=400, detail="الصورة المرسلة غير صالحة.") from exc


@app.get("/health")
def health():
    return {"ok": True, "service": "yafnan-scorer", "status": "prototype"}


@app.post("/score")
def score(payload: ScoreRequest):
    reference = decode_image(payload.reference_png_base64)
    drawing = decode_image(payload.drawing_png_base64)

    # Temporary diagnostic metric only. Do not use this alone to rank players:
    # drawings may differ in scale, stroke style, and background.
    size = (256, 256)
    ref = cv2.resize(reference, size, interpolation=cv2.INTER_AREA)
    draw = cv2.resize(drawing, size, interpolation=cv2.INTER_AREA)
    ref_gray = cv2.cvtColor(ref, cv2.COLOR_BGR2GRAY)
    draw_gray = cv2.cvtColor(draw, cv2.COLOR_BGR2GRAY)
    difference = cv2.absdiff(ref_gray, draw_gray)
    similarity = float(1.0 - np.mean(difference) / 255.0)

    return {
        "status": "prototype_metric_only",
        "pixel_similarity": round(similarity, 4),
        "message": "هذه قراءة تجريبية وليست نتيجة تحكيم نهائية."
    }
