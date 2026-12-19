FROM postgres:17.10-alpine3.23@sha256:8189a1f6e40904781fc9e2612687877791d21679866db58b1de996b31fc312e4
RUN apk add --no-cache python3 py3-flask py3-psycopg py3-cryptography py3-gunicorn socat \
    && adduser -D -H -u 10001 flashops
WORKDIR /app
COPY . .
USER 10001
ENTRYPOINT ["gunicorn", "--bind", "0.0.0.0:8080", "--workers", "1", "--threads", "8", "--timeout", "100", "--access-logfile", "-", "--access-logformat", "%(m)s %(s)s"]
CMD ["app:app"]
