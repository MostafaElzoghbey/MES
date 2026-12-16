FROM alpine:3.20

ARG PB_VERSION=0.40.6

RUN apk add --no-cache ca-certificates tzdata curl unzip \
 && curl -fsSL -o /tmp/pb.zip "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_amd64.zip" \
 && unzip -q /tmp/pb.zip pocketbase -d /app \
 && chmod +x /app/pocketbase \
 && rm -f /tmp/pb.zip

WORKDIR /app

COPY backend/pb_migrations /app/pb_migrations
COPY backend/pb_hooks /app/pb_hooks
COPY frontend /app/frontend

ENV PORT=8080 \
    PB_DATA_DIR=/data/pb_data

EXPOSE 8080

CMD ["sh", "-c", "exec /app/pocketbase serve --http=0.0.0.0:${PORT} --dir=${PB_DATA_DIR} --migrationsDir=/app/pb_migrations --hooksDir=/app/pb_hooks --publicDir=/app/frontend"]
