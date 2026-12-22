FROM ghcr.io/astral-sh/uv:0.14.0-python3.14-trixie-slim@sha256:e77ac878fd4efce2e1def4c187ce5c96b81ad57ef7a744adb29e668650479e02
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-cache
COPY app.py ./
ENV PYTHONUNBUFFERED=1
CMD [".venv/bin/python", "app.py"]
