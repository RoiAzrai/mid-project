# The Postgres container for the RAG vectors (decisions 52, 54, 55, 56). Built on the instance like the other
# images, so the deploy never pulls. Tag and digest are checked by deploy/tests/test_dry_run.sh against the
# CI service container in .github/workflows/ci.yaml: change both together, after reading the digest from
# Docker Hub (docker buildx imagetools inspect pgvector/pgvector:0.8.0-pg17).
FROM pgvector/pgvector:0.8.0-pg17@sha256:40b404964359299eefdd5f8518facf1886c562848cf4de13b6eaf91cb70c2b87
# Runs once, on an EMPTY data volume only (docs/runbook-pgvector-extension.md covers a volume that has data).
COPY --chmod=755 initdb/ /docker-entrypoint-initdb.d/
