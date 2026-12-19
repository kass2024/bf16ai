#!/usr/bin/env bash
set -Eeuo pipefail
. /etc/os-release
[[ "$ID" == almalinux && "$VERSION_ID" == 9.* && "$(id -u)" == 0 ]]

for package in podman-docker runc containerd moby-engine docker; do
    if rpm -q "$package" >/dev/null; then
        printf 'Review conflicting package before installation: %s\n' "$package" >&2
        exit 1
    fi
done

repo_url=https://download.docker.com/linux/alma/docker-ce.repo
key_url=https://download.docker.com/linux/alma/gpg
expected=060A61C51B558A7F742B77AAC52FEB6B621E9F35
work=$(mktemp -d)
trap 'rm -f -- "$work/docker.asc"; rmdir -- "$work"' EXIT
curl -fsSLo "$work/docker.asc" "$key_url"
fingerprint=$(gpg --batch --show-keys --with-colons "$work/docker.asc" | awk -F: '$1 == "fpr" && !seen++ {print $10}')
[[ "$fingerprint" == "$expected" ]]
rpm --import "$work/docker.asc"
if [[ ! -e /etc/yum.repos.d/docker-ce.repo ]]; then
    dnf config-manager --add-repo "$repo_url"
fi
dnf repoinfo docker-ce-stable
dnf repoquery --latest-limit=1 --repo docker-ce-stable docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
docker --version
docker compose version
rpm -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

if [[ "$(getenforce)" != Enforcing ]]; then
    printf 'Docker packages verified. Enable the daemon after SELinux is enforcing.\n'
    exit 0
fi

install -d -m 0755 /etc/docker
python3 - <<'PY'
import json
import os
from pathlib import Path

path = Path("/etc/docker/daemon.json")
config = json.loads(path.read_text()) if path.exists() else {}
if config.get("hosts"):
    raise SystemExit("Review Docker daemon host listeners before starting Docker")
config.setdefault("log-driver", "local")
if config["log-driver"] == "local":
    opts = config.setdefault("log-opts", {})
    opts.setdefault("max-size", "10m")
    opts.setdefault("max-file", "3")
config["selinux-enabled"] = True
temp = path.with_suffix(".tmp")
temp.write_text(json.dumps(config, indent=2) + "\n")
os.chmod(temp, 0o644)
os.replace(temp, path)
PY
restorecon -v /etc/docker/daemon.json
dockerd --validate --config-file=/etc/docker/daemon.json
systemctl enable --now docker
docker version
docker compose version
docker info --format '{{json .SecurityOptions}}'
docker run --rm hello-world
