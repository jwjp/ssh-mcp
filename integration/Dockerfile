# OpenSSH and the shells an account may log in with, to check what the unit
# tests' server only plays: real signals, exit codes, quoting, and logins.
FROM node:24-bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server openssh-client procps fish tcsh zsh \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /run/sshd \
 && for shell in bash dash fish tcsh zsh; do useradd --create-home --shell "$(command -v $shell)" "u$shell" && echo "u$shell:fixture-password" | chpasswd; done
