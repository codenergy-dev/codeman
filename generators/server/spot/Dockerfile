# The generator server's spot tests on CPU (docs/development/generator-server.md): each family's
# `cpu` lock in its own virtual environment, as on a pod. The server's code and the weights are
# mounted when it runs, so changing them needs no rebuild. Build from `generators/`:
#
#   docker build --platform linux/amd64 -f generators/server/spot/Dockerfile -t codeman-generators-spot generators
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
COPY locks/diffusers-cpu.json locks/triposr-cpu.json /opt/codeman/locks/
COPY server/spot/requirements.py /opt/codeman/requirements.py
RUN set -eu; for family in diffusers triposr; do \
      python -m venv /opt/codeman/venv/$family; \
      python -I /opt/codeman/requirements.py /opt/codeman/locks/$family-cpu.json > /tmp/$family.txt; \
      /opt/codeman/venv/$family/bin/pip install --disable-pip-version-check --no-cache-dir -q \
        --require-hashes --no-deps --only-binary=:all: -r /tmp/$family.txt; \
    done
RUN useradd --create-home generator
USER generator
WORKDIR /home/generator
