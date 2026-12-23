#!/bin/bash
# Starts OpenSSH on loopback in the image and runs the checks against it.
set -euo pipefail
here="$(dirname "$0")"
/usr/sbin/sshd -D -e -p 2222 -o PasswordAuthentication=yes 2>/tmp/sshd.log &
/usr/sbin/sshd -D -e -p 2223 -o PasswordAuthentication=no -o KbdInteractiveAuthentication=yes -o UsePAM=yes 2>/tmp/sshd2.log &
for port in 2222 2223; do
  for _ in $(seq 50); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && break; sleep 0.1; done
done
# A greeting that every login prints, also without a terminal.
sed -i "1i echo GREETING; echo GREETING >&2" /home/ubash/.bashrc
mkdir -p ~/.ssh
ssh-keyscan -H -p 2222 127.0.0.1 > ~/.ssh/known_hosts 2>/dev/null
ssh-keyscan -p 2223 127.0.0.1 >> ~/.ssh/known_hosts 2>/dev/null
ssh-keygen -q -t ed25519 -N phrase -f /tmp/key
ssh-keygen -q -t ed25519 -N '' -f /tmp/agent-key
install -d -m 700 -o ubash -g ubash /home/ubash/.ssh
cat /tmp/key.pub /tmp/agent-key.pub > /home/ubash/.ssh/authorized_keys
chown ubash:ubash /home/ubash/.ssh/authorized_keys
eval "$(ssh-agent -s)" >/dev/null
ssh-add -q /tmp/agent-key
rm /tmp/agent-key
PW=fixture-password PHRASE=phrase node "$here/verify.mjs"
