FROM ghcr.io/astral-sh/uv:0.14.0-python3.14-trixie-slim
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-cache
COPY app.py ./
ENV PYTHONUNBUFFERED=1
CMD [".venv/bin/python", "app.py"]
