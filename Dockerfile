FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

RUN gcc hospital.c -O2 -o hospital
RUN pip install --no-cache-dir -r requirements.txt
RUN useradd -m appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 5000
CMD ["sh", "-c", "gunicorn --preload -w 2 -b 0.0.0.0:${PORT:-5000} app:app"]
