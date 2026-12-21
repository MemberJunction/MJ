# syntax=docker/dockerfile:1
FROM python:3.12-slim

RUN pip install --no-cache-dir \
    pandas \
    polars \
    numpy \
    matplotlib \
    duckdb \
    openpyxl \
    pypdf

WORKDIR /workspace
COPY server.py /usr/local/bin/mj-python-kernel.py
EXPOSE 80
ENTRYPOINT ["python3", "/usr/local/bin/mj-python-kernel.py"]
