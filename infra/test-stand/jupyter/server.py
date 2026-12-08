"""Run a forwarding-only SSH endpoint and the project's Python notebook server."""
import grp
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import pwd
import shutil
import socket
import subprocess
import sys
import tempfile

INPUT = Path("/run/miracle-input")
PROJECT = Path("/project")


def token():
    value = (INPUT / "token").read_text().strip()
    if not value:
        raise ValueError("Missing stand Jupyter token")
    return value


def healthy():
    with socket.create_connection(("127.0.0.1", 2222), timeout=2) as ssh:
        if not ssh.makefile("rb").readline(256).startswith(b"SSH-2.0-"):
            return False
    connection = HTTPConnection("127.0.0.1", 8888, timeout=3)
    try:
        connection.request("GET", "/api/kernelspecs", headers={"Authorization": "token " + token()})
        response = connection.getresponse()
        return response.status == 200 and "python3" in json.load(response)["kernelspecs"]
    finally:
        connection.close()


def start():
    # Keep private host material out of the notebook user's home and project.
    pubkey = "/run/sshd/stand_authorized_keys"
    shutil.copyfile(INPUT / "client.pub", pubkey)
    os.chmod(pubkey, 0o644)
    subprocess.run(["/usr/sbin/sshd", "-e", "-f", "/opt/miracle/sshd_config"], check=True)

    # Run kernels as the owner of the actual bind mount, including rootless Docker mappings.
    owner = PROJECT.stat()
    uid, gid = owner.st_uid, owner.st_gid
    home = tempfile.mkdtemp(prefix="miracle-jupyter-")
    os.chown(home, uid, gid)
    try:
        username = pwd.getpwuid(uid).pw_name
    except KeyError:
        username = "miracle-kernel"
        # UID/GID can differ between macOS, Linux and CI. The kernel's HOME is private.
        try:
            grp.getgrgid(gid)
        except KeyError:
            subprocess.run(["groupadd", "-g", str(gid), username], check=True)
        subprocess.run(["useradd", "-M", "-N", "-u", str(uid), "-g", str(gid),
                        "-d", home, "-s", "/usr/sbin/nologin", username], check=True)
    env = {**os.environ, "HOME": home, "USER": username, "LOGNAME": username,
           "JUPYTER_TOKEN": token()}
    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
    args = [sys.executable, "-Im", "jupyter_server", "--no-browser",
            "--ServerApp.ip=127.0.0.1", "--ServerApp.port=8888", "--ServerApp.port_retries=0",
            "--ServerApp.root_dir=/project", "--ServerApp.log_level=WARN",
            "--ServerApp.answer_yes=True"]
    if uid == 0:
        args.append("--allow-root")
    os.execve(sys.executable, args, env)


if __name__ == "__main__":
    if sys.argv[1:] == ["health"]:
        try:
            sys.exit(0 if healthy() else 1)
        except (HTTPException, OSError, ValueError, KeyError):
            sys.exit(1)
    start()
