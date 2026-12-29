FROM python:3.14-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
RUN apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 \
        -o APT::Update::Error-Mode=any update \
    && apt-get install -y --no-install-recommends \
        libreoffice-writer libreoffice-impress libreoffice-calc fonts-noto-cjk fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --uid 10001 --create-home drm \
    && mkdir -p /data /work && chown drm:drm /data /work
WORKDIR /app
COPY requirements.lock ./
RUN pip install -r requirements.lock
COPY binu_drm ./binu_drm
USER 10001:10001
EXPOSE 8000
CMD ["uvicorn", "binu_drm.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--limit-concurrency", "64", "--timeout-keep-alive", "5", "--no-access-log", "--no-proxy-headers"]
