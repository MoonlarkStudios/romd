#!/usr/bin/env bash
set -euo pipefail

# Hosted Ubuntu tries the Azure HTTP mirror before Ubuntu's HTTPS archive.
# Use the HTTPS archive directly to avoid HTTP mirror retries during browser setup.
mirrors=/etc/apt/apt-mirrors.txt
if [[ -f "$mirrors" ]]; then
    sudo sed -Ei 's@^http://azure\.archive\.ubuntu\.com/ubuntu([/[:space:]]|$)@https://archive.ubuntu.com/ubuntu\1@' "$mirrors"
fi
