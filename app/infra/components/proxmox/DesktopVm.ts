import * as pulumi from '@pulumi/pulumi';

export interface DesktopVmArgs {
  proxmoxNode: pulumi.Output<proxmoxve.GetNodeResult>;
  ubuntuImageId: pulumi.Input<string>;
  poolId: pulumi.Input<string>;
  cloudInit: proxmoxve.storage.File;
  ram: pulumi.Input<number>;
  cores: pulumi.Input<number>;
  diskMemory: pulumi.Input<number>;
}

function pickLanIp(allIfaces: string[][] | undefined): string {
  const ips = (allIfaces ?? []).flat().filter((candidate) => {
    return Boolean(candidate) && !candidate.startsWith('127.') && !candidate.startsWith('169.254.');
  });
  return (
    ips.find((candidate) => candidate.startsWith('192.168.')) ??
    ips.find((candidate) => /^172\.(1[6-9]|2\d|3[0-1])\./.test(candidate)) ??
    ips.find(
      (candidate) =>
        candidate.startsWith('10.') &&
        !candidate.startsWith('10.42.') &&
        !candidate.startsWith('10.43.'),
    ) ??
    ips[0] ??
    // Don't fail deploy while cloud-init is still installing ubuntu-desktop.
    'pending'
  );
}

/**
 * Ubuntu Desktop VM (GNOME via ubuntu-desktop + xrdp) for Windows Remote Desktop.
 */
export class DesktopVm extends pulumi.ComponentResource {
  readonly vm: proxmoxve.vm.VirtualMachine;
  readonly ip: pulumi.Output<string>;

  constructor(name: string, args: DesktopVmArgs, opts?: pulumi.ComponentResourceOptions) {
    super('custom:infra:DesktopVm', name, {}, opts);

    this.vm = new proxmoxve.vm.VirtualMachine(
      `${name}-vm`,
      {
        name,
        nodeName: args.proxmoxNode.nodeName,
        poolId: args.poolId,
        cpu: { cores: args.cores, type: 'host' },
        memory: { dedicated: args.ram },
        scsiHardware: 'virtio-scsi-pci',
        disks: [
          {
            interface: 'scsi0',
            datastoreId: 'local-lvm',
            fileId: args.ubuntuImageId,
            size: args.diskMemory,
            ssd: true,
          },
        ],
        initialization: {
          datastoreId: 'local-lvm',
          ipConfigs: [{ ipv4: { address: 'dhcp' } }],
          userDataFileId: args.cloudInit.id,
        },
        cdrom: {
          fileId: 'none',
        },
        networkDevices: [
          {
            bridge: 'vmbr0',
            model: 'virtio',
          },
        ],
        operatingSystem: { type: 'l26' },
        // More VRAM helps GNOME over RDP; Proxmox console still available.
        vga: { type: 'virtio', memory: 64 },
        agent: {
          enabled: true,
          // Don't block create on DHCP — ubuntu-desktop apt can delay the guest agent.
          timeout: '10m',
          waitForIp: {
            ipv4: false,
            ipv6: false,
          },
        },
        serialDevices: [{ device: 'socket' }],
        started: true,
        tags: [`desktop-${$app.stage}`],
      },
      { provider: opts?.provider, parent: this },
    );

    this.ip = this.vm.ipv4Addresses.apply(pickLanIp);

    this.registerOutputs({
      vm: this.vm,
      ip: this.ip,
    });
  }
}
