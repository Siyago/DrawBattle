FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    APP_ENV=production \
    HF_HOME=/opt/huggingface \
    TRAINING_DATA_DIR=/data/training

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libcairo2 \
    && rm -rf /var/lib/apt/lists/*

COPY scorer/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu "torch>=2.4,<3.0" \
    && pip install --no-cache-dir -r /app/requirements.txt

COPY scorer /app/scorer

VOLUME ["/data"]

EXPOSE 8000
CMD ["uvicorn", "scorer.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
