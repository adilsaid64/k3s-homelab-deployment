import * as pulumi from '@pulumi/pulumi';
import { node, stagePool, provider, localSnippets } from './proxmox';
import { DesktopVm } from '../components/proxmox/DesktopVm';

/**
 * Optional Ubuntu Desktop (GNOME) VM with xrdp for Windows Remote Desktop.
 * Enable with DEPLOY_DESKTOP_VM=true.
 *
 * Uses Noble (24.04 LTS) cloud image as the automated base, then installs the
 * full `ubuntu-desktop` metapackage (same GNOME desktop as the Desktop ISO).
 */
const deployDesktop = process.env.DEPLOY_DESKTOP_VM === 'true';

/** Dedicated LTS image for the desktop VM (k3s VMs keep the shared stage image). */
export const ubuntuDesktopImage = deployDesktop
  ? new proxmoxve.download.File(
      `${$app.stage}-ubuntu-desktop-cloudimg`,
      {
        contentType: 'iso',
        datastoreId: 'local',
        nodeName: node.nodeName,
        fileName: `${$app.stage}-noble-server-cloudimg-amd64.img`,
        url: 'https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img',
      },
      { provider },
    )
  : undefined;

/**
 * Install + configure in one runcmd script.
 * Packages are installed here (not via cloud-init `packages:`) so we can use
 * noninteractive dpkg options and avoid conffile prompts killing the boot.
 */
const desktopSetupScript = `#!/bin/bash
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
APT_OPTS="-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"

systemctl start qemu-guest-agent || true
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target || true

apt-get update -y
apt-get $APT_OPTS -y upgrade
apt-get $APT_OPTS -y install qemu-guest-agent ubuntu-desktop xrdp xorgxrdp dbus-x11 curl ca-certificates

# Ubuntu's apt "firefox" is a snap stub that often won't launch over xrdp.
# Install real Firefox .deb from Mozilla.
install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://packages.mozilla.org/apt/repo-signing-key.gpg -o /etc/apt/keyrings/packages.mozilla.org.asc
chmod 644 /etc/apt/keyrings/packages.mozilla.org.asc
cat >/etc/apt/sources.list.d/mozilla.list <<'EOF'
deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main
EOF
cat >/etc/apt/preferences.d/mozilla <<'EOF'
Package: *
Pin: origin packages.mozilla.org
Pin-Priority: 1000
EOF
apt-get update -y
apt-get $APT_OPTS -y --allow-downgrades install firefox
snap remove firefox 2>/dev/null || true

cat >/home/ubuntu/.xsession <<'XSESSION'
#!/bin/sh
export GNOME_SHELL_SESSION_MODE=ubuntu
export XDG_CURRENT_DESKTOP=ubuntu:GNOME
export XDG_SESSION_DESKTOP=ubuntu
export XDG_SESSION_TYPE=x11
exec /usr/bin/gnome-session --session=ubuntu
XSESSION
chmod 0755 /home/ubuntu/.xsession
chown ubuntu:ubuntu /home/ubuntu/.xsession

cat >/etc/xrdp/startwm.sh <<'STARTWM'
#!/bin/sh
unset DBUS_SESSION_BUS_ADDRESS
unset XDG_RUNTIME_DIR
export GNOME_SHELL_SESSION_MODE=ubuntu
export XDG_CURRENT_DESKTOP=ubuntu:GNOME
export XDG_SESSION_DESKTOP=ubuntu
export XDG_SESSION_TYPE=x11
exec /usr/bin/gnome-session --session=ubuntu
STARTWM
chmod 0755 /etc/xrdp/startwm.sh

adduser xrdp ssl-cert || true

if [ -f /etc/xrdp/xrdp.ini ]; then
  grep -q '^tcp_keepalive=' /etc/xrdp/xrdp.ini || sed -i '/^\\[Globals\\]/a tcp_keepalive=true' /etc/xrdp/xrdp.ini
  sed -i 's/^tcp_keepalive=.*/tcp_keepalive=true/' /etc/xrdp/xrdp.ini || true
  grep -q '^tcp_nodelay=' /etc/xrdp/xrdp.ini || sed -i '/^\\[Globals\\]/a tcp_nodelay=true' /etc/xrdp/xrdp.ini
  sed -i 's/^tcp_nodelay=.*/tcp_nodelay=true/' /etc/xrdp/xrdp.ini || true
fi
if [ -f /etc/xrdp/sesman.ini ]; then
  sed -i 's/^KillDisconnected=.*/KillDisconnected=false/' /etc/xrdp/sesman.ini || true
  sed -i 's/^DisconnectedTimeLimit=.*/DisconnectedTimeLimit=0/' /etc/xrdp/sesman.ini || true
  sed -i 's/^IdleTimeLimit=.*/IdleTimeLimit=0/' /etc/xrdp/sesman.ini || true
fi

mkdir -p /etc/dconf/db/local.d
cat >/etc/dconf/db/local.d/00-remote-desktop <<'DCONF'
[org/gnome/desktop/session]
idle-delay=uint32 0

[org/gnome/settings-daemon/plugins/power]
sleep-inactive-ac-type='nothing'
sleep-inactive-battery-type='nothing'
DCONF
dconf update || true

systemctl enable xrdp
systemctl restart xrdp
`;

const desktopSetupB64 = Buffer.from(desktopSetupScript).toString('base64');

export const desktopCloudInit = deployDesktop
  ? new proxmoxve.storage.File(
      `${$app.stage}-desktop`,
      {
        contentType: 'snippets',
        datastoreId: 'local',
        nodeName: node.nodeName,
        sourceRaw: {
          fileName: `${$app.stage}-desktop.yml`,
          data: pulumi.interpolate`
#cloud-config
hostname: desktop-${$app.stage}
manage_etc_hosts: true

users:
  - name: ubuntu
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    lock_passwd: false
    passwd: ${process.env.VM_SSH_PASSWORD_HASH}
    ssh_authorized_keys:
      - ${process.env.SSH_PUBLIC_KEY}
    groups: [sudo, adm]
ssh_pwauth: true
disable_root: true

# Install happens in runcmd (noninteractive) — do not use packages: here.
runcmd:
  - [bash, -lc, "echo ${desktopSetupB64} | base64 -d > /usr/local/sbin/homelab-desktop-setup.sh && chmod 0755 /usr/local/sbin/homelab-desktop-setup.sh && /usr/local/sbin/homelab-desktop-setup.sh"]
  `,
        },
      },
      { provider, dependsOn: [localSnippets] },
    )
  : undefined;

export const desktopVm = deployDesktop
  ? new DesktopVm(
      `desktop-${$app.stage}`,
      {
        proxmoxNode: node,
        ubuntuImageId: ubuntuDesktopImage!.id,
        poolId: stagePool.poolId,
        cloudInit: desktopCloudInit!,
        ram: Number(process.env.DESKTOP_VM_RAM_MB ?? '4096'),
        cores: Number(process.env.DESKTOP_VM_CORES ?? '2'),
        diskMemory: Number(process.env.DESKTOP_VM_DISK_GB ?? '40'),
      },
      { provider },
    )
  : undefined;

export const desktopVmIp = desktopVm?.ip;
