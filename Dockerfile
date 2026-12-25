FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . /app

RUN gcc backend/hospital.c -O2 -o backend/hospital
RUN pip install --no-cache-dir -r backend/requirements.txt
RUN useradd -m appuser && chown -R appuser:appuser /app
USER appuser

EXPOSE 5000
CMD ["sh", "-c", "gunicorn --preload --chdir /app/backend -w 1 --worker-class gthread --threads 16 -b 0.0.0.0:${PORT:-5000} app:app"]
