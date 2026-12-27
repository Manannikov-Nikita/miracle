FROM python:3.12-slim-bookworm

RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server \
 && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* \
 && useradd --system --no-create-home --shell /usr/sbin/nologin --password '*' miracle-tunnel \
 && install -d -m 0755 /run/sshd /opt/miracle \
 && install -d -m 0700 /run/miracle-input
RUN python -m pip install --no-cache-dir --disable-pip-version-check jupyter-server==2.21.1 ipykernel==7.3.0
RUN python -m pip install --no-cache-dir --disable-pip-version-check tqdm==4.70.2 ipywidgets==8.1.9

COPY sshd_config server.py /opt/miracle/
WORKDIR /project
ENTRYPOINT ["python", "-I", "/opt/miracle/server.py"]
