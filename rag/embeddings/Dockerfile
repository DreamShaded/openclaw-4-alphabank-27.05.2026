FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/cache/hf \
    UV_LINK_MODE=copy \
    UV_PYTHON_INSTALL_DIR=/opt/uv-python

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl python3.11 python3.11-venv \
    && rm -rf /var/lib/apt/lists/*

ADD https://astral.sh/uv/install.sh /uv-installer.sh
RUN sh /uv-installer.sh && rm /uv-installer.sh
ENV PATH="/root/.local/bin:${PATH}"

WORKDIR /app
COPY pyproject.toml ./
RUN uv venv --python 3.11 .venv \
    && uv pip compile pyproject.toml -o /tmp/requirements.txt \
    && uv pip install --python .venv/bin/python -r /tmp/requirements.txt \
    && rm /tmp/requirements.txt

COPY main.py ./

EXPOSE 7997
HEALTHCHECK --interval=30s --timeout=10s --retries=5 --start-period=120s \
  CMD curl -sf http://127.0.0.1:7997/health | grep -q '"status":"ok"' || exit 1

CMD [".venv/bin/uvicorn", "main:app", "--host", "0.0.0.0", "--port", "7997"]
